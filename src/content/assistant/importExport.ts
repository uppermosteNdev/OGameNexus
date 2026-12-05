import { ImportExportInfo } from '../../db';
import { cleanUniverseId } from '../../utils/universe';
import { computeNextServerMidnightMs, markImportExportSynced, markInventoryDirty } from '../syncState';

function getImportExportContext(explicitPlayerId?: string, explicitUniverse?: string) {
  const playerId = explicitPlayerId
    || (typeof document !== 'undefined' ? document.querySelector("meta[name='ogame-player-id']")?.getAttribute('content') || '' : '');
  const rawUni = explicitUniverse
    || (typeof document !== 'undefined' ? document.querySelector("meta[name='ogame-universe']")?.getAttribute('content') || window.location.hostname : '');
  const universe = rawUni ? cleanUniverseId(rawUni) : '';
  return { playerId, universe };
}

export async function getStoredImportExportInfo(
  explicitPlayerId?: string,
  explicitUniverse?: string
): Promise<ImportExportInfo | null> {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      const { playerId, universe } = getImportExportContext(explicitPlayerId, explicitUniverse);
      const keys: string[] = [];
      if (playerId && universe) keys.push(`nexus_import_export_info_${universe}_${playerId}`);
      if (playerId) keys.push(`nexus_import_export_info_${playerId}`);
      keys.push('nexus_import_export_info');

      const cached = await chrome.storage.local.get(keys);
      for (const k of keys) {
        if (cached && cached[k]) {
          return cached[k] as ImportExportInfo;
        }
      }
    }
  } catch (e) {
    // ignore
  }
  return null;
}

export async function saveImportExportInfo(
  info: ImportExportInfo,
  explicitPlayerId?: string,
  explicitUniverse?: string
): Promise<void> {
  const { playerId, universe } = getImportExportContext(explicitPlayerId, explicitUniverse);
  const nextResetAt = info.nextResetAt || computeNextServerMidnightMs();
  const enrichedInfo: ImportExportInfo = {
    ...info,
    lastUpdated: info.lastUpdated || Date.now(),
    nextResetAt
  };

  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.storage?.local) {
      const updates: Record<string, any> = {
        'nexus_import_export_info': enrichedInfo
      };
      if (playerId) {
        updates[`nexus_import_export_info_${playerId}`] = enrichedInfo;
        if (universe) {
          updates[`nexus_import_export_info_${universe}_${playerId}`] = enrichedInfo;
        }
      }
      await chrome.storage.local.set(updates);
    }

    if (playerId && universe) {
      await markImportExportSynced(universe, playerId, nextResetAt);
    }

    if (playerId && typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.runtime.sendMessage) {
      chrome.runtime.sendMessage({ type: "UPDATE_IMPORT_EXPORT_INFO", playerId, info: enrichedInfo }, () => {
        if (chrome.runtime.lastError) {
          // Silent catch
        }
      });
    }
  } catch (e: any) {
    if (!e?.message?.includes('Extension context invalidated')) {
      console.warn('OGame Nexus: Error saving Import/Export info', e);
    }
  }
}

/**
 * Passively scrapes the Import/Export panel when the user visits the Trader page
 */
export function scrapeImportExportDom(doc: Document | HTMLElement = document, playerId?: string): ImportExportInfo | null {
  const container = doc.querySelector('#trader_importexport, .import_export, #importexport, #div_traderImportExport');
  if (!container) return null;

  try {
    const isBought = Boolean(container.querySelector('.bought, .item_bought, .got_item, .take_item'))
      || Boolean(container.querySelector('.pay.disabled, .buy.disabled'));
    const hasItem = Boolean(container.querySelector('.take_item, .got_item'));
    const priceEl = container.querySelector('.price, .costs, .cost_wrapper');
    let price: number | undefined;
    if (priceEl) {
      const text = priceEl.textContent?.replace(/[,.]/g, '').trim() || '';
      const parsed = parseInt(text, 10);
      if (!isNaN(parsed)) price = parsed;
    }

    const nameEl = container.querySelector('.item_name, .title, h4');
    const name = nameEl?.textContent?.trim() || undefined;

    const info: ImportExportInfo = {
      name,
      hasBought: isBought,
      gotItem: hasItem,
      price,
      lastUpdated: Date.now(),
      nextResetAt: computeNextServerMidnightMs()
    };

    saveImportExportInfo(info, playerId);
    return info;
  } catch (err) {
    console.warn('OGame Nexus: Error scraping Import/Export panel', err);
    return null;
  }
}

export function initImportExportListener(): void {
  window.addEventListener('ogame-nexus-ajax-importexport-loaded', (e: any) => {
    const raw = e?.detail?.response;
    const actionUrl = String(e?.detail?.url || '').toLowerCase();
    if (!raw || typeof raw !== 'string') return;

    const { playerId, universe } = getImportExportContext();

    try {
      const trimmed = raw.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        const data = JSON.parse(trimmed);
        // Only treat JSON as Import/Export payload when recognizable Import/Export keys are present
        const hasIeFields =
          data &&
          typeof data === 'object' &&
          (data.hasBought !== undefined ||
            data.gotItem !== undefined ||
            data.offersLeft !== undefined ||
            data.bargainText !== undefined ||
            data.itemText !== undefined);

        if (hasIeFields) {
          const hasBought = data.hasBought === 'true' || data.hasBought === true;
          const gotItem = data.gotItem === 'true' || data.gotItem === true;
          const info: ImportExportInfo = {
            name: data.name || undefined,
            rarity: data.rarity || undefined,
            itemText: data.itemText || undefined,
            bargainText: data.bargainText || undefined,
            hasBought,
            gotItem,
            offersLeft: data.offersLeft !== undefined ? Number(data.offersLeft) : undefined,
            price: data.price !== undefined ? Number(data.price) : undefined,
            newAjaxToken: data.newAjaxToken || undefined,
            lastUpdated: Date.now(),
            nextResetAt: computeNextServerMidnightMs()
          };
          saveImportExportInfo(info, playerId, universe);

          // Flag inventory dirty when an Import/Export item was just claimed/taken
          if (
            playerId &&
            (actionUrl.includes('action=takeitem') || (hasBought && gotItem && actionUrl.includes('action=buyitem')))
          ) {
            markInventoryDirty(universe, playerId, 'Claimed Import/Export item');
          }
        }
      } else if (trimmed.includes('importexport') || trimmed.includes('trader_importexport') || trimmed.includes('div_traderImportExport')) {
        const parsedDoc = new DOMParser().parseFromString(trimmed, 'text/html');
        scrapeImportExportDom(parsedDoc, playerId || undefined);
      }
    } catch (err) {
      // ignore
    }
  });
}
