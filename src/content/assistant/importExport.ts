import { ImportExportInfo } from '../../db';
import { cleanUniverseId } from '../../utils/universe';
import { computeNextImportExportResetMs, computeNextServerMidnightMs, markImportExportSynced, markInventoryDirty } from '../syncState';

export function getImportExportContext(explicitPlayerId?: string, explicitUniverse?: string) {
  const playerId = String(
    explicitPlayerId ||
      (typeof document !== 'undefined'
        ? document.querySelector("meta[name='ogame-player-id']")?.getAttribute('content') || ''
        : '')
  ).trim();
  const rawUni =
    explicitUniverse ||
    (typeof document !== 'undefined'
      ? document.querySelector("meta[name='ogame-universe']")?.getAttribute('content') || window.location.hostname
      : '');
  const universe = rawUni ? cleanUniverseId(rawUni) : '';
  return { playerId, universe };
}

function isInfoMatchingScope(info: ImportExportInfo | null | undefined, playerId: string, universe: string): boolean {
  if (!info || typeof info !== 'object') return false;
  if (universe && info.universe && cleanUniverseId(info.universe) !== universe) return false;
  if (playerId && info.playerId && String(info.playerId).trim() !== playerId) return false;
  return true;
}

export async function getStoredImportExportInfo(
  explicitPlayerId?: string,
  explicitUniverse?: string
): Promise<ImportExportInfo | null> {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      const { playerId, universe } = getImportExportContext(explicitPlayerId, explicitUniverse);
      const keys: string[] = [];
      if (playerId && universe) {
        // Strict isolation: never fall back to another universe or global key when both uni & playerId are known
        keys.push(`nexus_import_export_info_${universe}_${playerId}`);
      } else if (playerId) {
        keys.push(`nexus_import_export_info_${playerId}`);
      } else {
        keys.push('nexus_import_export_info');
      }

      const cached = await chrome.storage.local.get(keys);
      for (const k of keys) {
        const candidate = cached?.[k] as ImportExportInfo | undefined;
        if (candidate && isInfoMatchingScope(candidate, playerId, universe)) {
          return candidate;
        }
      }
    }
  } catch {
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
  const nextResetAt = info.nextResetAt || computeNextImportExportResetMs(info.bargainText);
  const enrichedInfo: ImportExportInfo = {
    ...info,
    playerId: playerId || info.playerId,
    universe: universe || info.universe,
    lastUpdated: info.lastUpdated || Date.now(),
    nextResetAt
  };

  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.storage?.local) {
      const updates: Record<string, any> = {};
      if (playerId && universe) {
        updates[`nexus_import_export_info_${universe}_${playerId}`] = enrichedInfo;
      } else if (playerId) {
        updates[`nexus_import_export_info_${playerId}`] = enrichedInfo;
      } else {
        updates['nexus_import_export_info'] = enrichedInfo;
      }
      await chrome.storage.local.set(updates);
    }

    if (playerId && universe) {
      await markImportExportSynced(universe, playerId, nextResetAt);
    }

    if (playerId && typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.runtime.sendMessage) {
      chrome.runtime.sendMessage(
        { type: 'UPDATE_IMPORT_EXPORT_INFO', playerId, universe, info: enrichedInfo },
        () => {
          void chrome.runtime.lastError;
        }
      );
    }

    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('ogame-nexus-importexport-updated', { detail: enrichedInfo }));
    }
  } catch (e: any) {
    if (!e?.message?.includes('Extension context invalidated')) {
      console.warn('OGame Nexus: Error saving Import/Export info', e);
    }
  }
}

function isDomElementHidden(el: Element | null): boolean {
  if (!el) return true;
  if (el.classList.contains('hidden')) return true;
  const styleAttr = (el.getAttribute('style') || '').toLowerCase();
  if (/display\s*:\s*none/.test(styleAttr)) return true;
  const htmlEl = el as HTMLElement;
  if (htmlEl.style?.display?.toLowerCase() === 'none') return true;
  try {
    if (typeof window !== 'undefined' && el.isConnected && window.getComputedStyle(el).display === 'none') {
      return true;
    }
  } catch {
    // ignore outside browser DOM
  }
  return false;
}

/**
 * Parses OGame's live Import/Export container (#div_importexport) without language-specific text checks.
 */
export function parseImportExportFromDom(doc: Document | HTMLElement): ImportExportInfo | null {
  const container = doc.querySelector(
    '#div_importexport, #trader_importexport, .import_export, #importexport, #div_traderImportExport'
  );
  if (!container) return null;

  const paymentEl = container.querySelector('.payment');
  const overlayEl = container.querySelector('.bargain_overlay');
  const priceEl = container.querySelector('.js_import_price, .price, .costs, .cost_wrapper');

  // Guard against empty container shell before OGame renders trader content
  if (!paymentEl && !overlayEl && !priceEl) return null;

  let hasBought = false;
  let gotItem = false;

  if (paymentEl || overlayEl) {
    const paymentVisible = paymentEl ? !isDomElementHidden(paymentEl) : false;
    const overlayVisible = overlayEl ? !isDomElementHidden(overlayEl) : false;
    const takeBtn = container.querySelector('.import_bargain.take');
    const takeVisible = Boolean(takeBtn) && !takeBtn!.classList.contains('hidden') && !takeBtn!.classList.contains('disabled');

    if (overlayVisible || !paymentVisible) {
      hasBought = true;
      gotItem = !takeVisible;
    } else {
      hasBought = false;
      gotItem = false;
    }
  } else {
    hasBought =
      Boolean(container.querySelector('.bought, .item_bought, .got_item, .take_item')) ||
      Boolean(container.querySelector('.pay.disabled, .buy.disabled'));
    gotItem = Boolean(container.querySelector('.bought, .item_bought, .got_item'));
  }

  let price: number | undefined;
  if (priceEl) {
    const digits = (priceEl.textContent || '').replace(/[^\d]/g, '');
    const parsed = parseInt(digits, 10);
    if (!isNaN(parsed) && parsed > 0) price = parsed;
  }

  const itemText = container.querySelector('.got_item_text')?.textContent?.trim() || undefined;
  const bargainText = container.querySelector('.bargain_text')?.textContent?.trim() || undefined;

  let name: string | undefined;
  if (hasBought) {
    const tipAnchor = container.querySelector('.image_140px a.detail_button, .image_140px a');
    const rawTip = tipAnchor?.getAttribute('data-tooltip-title') || tipAnchor?.getAttribute('title') || '';
    const firstLine = rawTip.split('|')[0]?.trim();
    if (firstLine) {
      name = firstLine;
    }
  }

  const clockDoc =
    typeof Document !== 'undefined' && doc instanceof Document
      ? doc
      : typeof document !== 'undefined'
      ? document
      : (doc as unknown as Document);
  const nextResetAt = gotItem
    ? computeNextImportExportResetMs(bargainText, Date.now(), clockDoc)
    : computeNextServerMidnightMs(Date.now(), clockDoc);

  return {
    name,
    itemText,
    bargainText,
    hasBought,
    gotItem,
    price,
    lastUpdated: Date.now(),
    nextResetAt
  };
}

/**
 * Passively scrapes the Import/Export panel when the user visits the Trader page.
 */
export function scrapeImportExportDom(
  doc: Document | HTMLElement = document,
  playerId?: string,
  universe?: string
): ImportExportInfo | null {
  try {
    const info = parseImportExportFromDom(doc);
    if (!info) return null;
    void saveImportExportInfo(info, playerId, universe);
    return info;
  } catch (err) {
    console.warn('OGame Nexus: Error scraping Import/Export panel', err);
    return null;
  }
}

/**
 * Parses any of OGame's Trader Import/Export AJAX responses (HTML or JSON) into ImportExportInfo.
 */
export async function handleImportExportAjaxPayload(
  raw: string,
  actionUrl: string,
  actionData: string,
  playerId: string,
  universe: string
): Promise<ImportExportInfo | null> {
  const trimmed = raw.trim();
  const actionContext = `${actionUrl} ${actionData}`.toLowerCase();

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const data = JSON.parse(trimmed);

    // 1. Tab load response: { content: { trader: '<div id="div_importexport">...</div>' }, newAjaxToken }
    if (data?.content && typeof data.content.trader === 'string' && data.content.trader.includes('div_importexport')) {
      const parsedDoc = new DOMParser().parseFromString(data.content.trader, 'text/html');
      const scraped = parseImportExportFromDom(parsedDoc);
      if (scraped) {
        if (data.newAjaxToken) scraped.newAjaxToken = data.newAjaxToken;
        await saveImportExportInfo(scraped, playerId, universe);
        return scraped;
      }
    }

    const prev = await getStoredImportExportInfo(playerId, universe);
    const now = Date.now();

    // 2. Trader action endpoints: importExportTrade / importExportBargain / importExportTakeItem
    if (data?.success && data?.item && typeof data.item === 'object') {
      const item = data.item;

      // 2a. Claiming item (Take Item button)
      if (actionContext.includes('importexporttakeitem') || actionContext.includes('action=takeitem') || item.newOffer !== undefined) {
        if (item.newOffer && typeof item.newOffer === 'object') {
          // Multi-offer event immediately reset a fresh container
          const nextPrice = item.newOffer.price !== undefined ? Number(item.newOffer.price) : undefined;
          const info: ImportExportInfo = {
            rarity: item.newOffer.rarity || undefined,
            hasBought: false,
            gotItem: false,
            price: !isNaN(nextPrice as number) ? nextPrice : undefined,
            newAjaxToken: data.newAjaxToken || undefined,
            lastUpdated: now,
            nextResetAt: computeNextServerMidnightMs(now)
          };
          await saveImportExportInfo(info, playerId, universe);
          if (playerId) markInventoryDirty(universe, playerId, 'Claimed Import/Export item');
          return info;
        }

        const noOfferMsg = typeof item.noOfferMessage === 'string' ? item.noOfferMessage : (item.bargainText || prev?.bargainText);
        const info: ImportExportInfo = {
          ...(prev || {}),
          bargainText: noOfferMsg || undefined,
          hasBought: true,
          gotItem: true,
          offersLeft: 0,
          newAjaxToken: data.newAjaxToken || prev?.newAjaxToken,
          lastUpdated: now,
          nextResetAt: computeNextImportExportResetMs(noOfferMsg, now)
        };
        await saveImportExportInfo(info, playerId, universe);
        if (playerId) markInventoryDirty(universe, playerId, 'Claimed Import/Export item');
        return info;
      }

      // 2b. Buying or swapping/bargaining item (awaiting Take Item)
      if (
        actionContext.includes('importexporttrade') ||
        actionContext.includes('importexportbargain') ||
        actionContext.includes('action=buyitem') ||
        item.itemText !== undefined
      ) {
        const tipTitle = typeof item.tooltip === 'string' ? item.tooltip.split('|')[0]?.trim() : prev?.name;
        const info: ImportExportInfo = {
          ...(prev || {}),
          name: tipTitle || prev?.name,
          itemText: item.itemText || prev?.itemText,
          bargainText: item.bargainText || prev?.bargainText,
          hasBought: true,
          gotItem: false,
          offersLeft: item.offersLeft !== undefined ? Number(item.offersLeft) : prev?.offersLeft,
          newAjaxToken: data.newAjaxToken || prev?.newAjaxToken,
          lastUpdated: now,
          nextResetAt: computeNextServerMidnightMs(now)
        };
        await saveImportExportInfo(info, playerId, universe);
        return info;
      }
    }

    // 3. Direct externaldataexport / flat ImportExport JSON payload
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
        lastUpdated: now,
        nextResetAt: gotItem
          ? computeNextImportExportResetMs(data.bargainText, now)
          : computeNextServerMidnightMs(now)
      };
      await saveImportExportInfo(info, playerId, universe);

      if (
        playerId &&
        (actionContext.includes('takeitem') || (hasBought && gotItem && actionContext.includes('buyitem')))
      ) {
        markInventoryDirty(universe, playerId, 'Claimed Import/Export item');
      }
      return info;
    }
  } else if (
    trimmed.includes('div_importexport') ||
    trimmed.includes('importexport') ||
    trimmed.includes('trader_importexport') ||
    trimmed.includes('div_traderImportExport')
  ) {
    const parsedDoc = new DOMParser().parseFromString(trimmed, 'text/html');
    const scraped = parseImportExportFromDom(parsedDoc);
    if (scraped) {
      await saveImportExportInfo(scraped, playerId, universe);
      return scraped;
    }
  }

  return null;
}

export function initImportExportListener(): void {
  window.addEventListener('ogame-nexus-ajax-importexport-loaded', (e: any) => {
    const raw = e?.detail?.response;
    const actionUrl = String(e?.detail?.url || '');
    const actionData = String(e?.detail?.data || '');
    if (!raw || typeof raw !== 'string') return;

    const { playerId, universe } = getImportExportContext();
    void handleImportExportAjaxPayload(raw, actionUrl, actionData, playerId, universe).catch(() => {});
  });
}
