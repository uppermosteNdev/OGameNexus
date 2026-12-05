import { ProductionQueueItem, EmpireProductionQueueData, ProductionQueueType } from '../db';
import { fetchGameOnLoad, fetchGameOnUserAction, isPageLoadValid } from '../utils/networkGuard';

const OGAME_TECH_TOKENS: Record<string, number> = {
  // Mines & Facilities
  'metalmine': 1, 'supply1': 1,
  'crystalmine': 2, 'supply2': 2,
  'deuteriumsynthesizer': 3, 'deuteriummine': 3, 'supply3': 3,
  'solarplant': 4, 'fusionplant': 12, 'fusionreactor': 12,
  'roboticsfactory': 14, 'nanitefactory': 15, 'shipyard': 21,
  'metalstorage': 22, 'crystalstorage': 23, 'deuteriumstorage': 24, 'deuteriumtank': 24,
  'researchlaboratory': 31, 'researchlab': 31, 'terraformer': 33, 'alliancedepot': 34,
  'spacedock': 36, 'lunarbase': 41, 'sensorphalanx': 42, 'jumpgate': 43, 'missilesilo': 44,

  // Research
  'espionagetechnology': 106, 'computertechnology': 108, 'weaponstechnology': 109,
  'shieldingtechnology': 110, 'armourtechnology': 111, 'armortechnology': 111, 'energytechnology': 113,
  'hyperspacetechnology': 114, 'combustiondrive': 115, 'impulsedrive': 117,
  'hyperspacedrive': 118, 'lasertechnology': 120, 'iontechnology': 121,
  'plasmatechnology': 122, 'intergalacticresearchnetwork': 123, 'astrophysics': 124,
  'gravitontechnology': 199,

  // Ships
  'smallcargo': 202, 'largecargo': 203, 'lightfighter': 204, 'heavyfighter': 205,
  'cruiser': 206, 'battleship': 207, 'colonyship': 208, 'recycler': 209,
  'espionageprobe': 210, 'bomber': 211, 'solarsatellite': 212, 'destroyer': 213,
  'deathstar': 214, 'battlecruiser': 215, 'crawler': 217, 'reaper': 218, 'pathfinder': 219,

  // Defense
  'rocketlauncher': 401, 'lightlaser': 402, 'lasercannonlight': 402, 'heavylaser': 403, 'lasercannonheavy': 403, 'gausscannon': 404,
  'ioncannon': 405, 'plasmaturret': 406, 'plasmacannon': 406, 'smallshielddome': 407, 'shielddomesmall': 407, 'largeshielddome': 408, 'shielddomelarge': 408,
  'antiballisticmissile': 502, 'antiballisticmissiles': 502,
  'interplanetarymissile': 503, 'interplanetarymissiles': 503
};

let lastSavedQueueFingerprint = '';

function buildQueueFingerprint(queue: EmpireProductionQueueData): string {
  const itemSig = (queue.items || [])
    .map((i) => `${i.type}:${i.planetId}:${i.techId || ''}:${i.itemName}:${i.level || ''}:${i.endTimestamp}`)
    .join('|');
  return `${queue.hasActiveResearch ? '1' : '0'}|${itemSig}`;
}

/**
 * Client-side expiry pruning: drops any queue items whose completion timestamp has passed
 * and recomputes `hasActiveResearch` without making any server requests.
 */
export function pruneExpiredProductionQueue(
  queue: EmpireProductionQueueData | null | undefined,
  nowMs = Date.now()
): EmpireProductionQueueData | null {
  if (!queue) return null;
  const items = Array.isArray(queue.items) ? queue.items : [];
  const offset = Number(queue.serverTimeOffset || 0);
  const nowServerMs = nowMs + offset;

  const activeItems = items.filter((item) => {
    if (!item || !item.endTimestamp) return false;
    return item.endTimestamp > nowServerMs;
  });

  const hasActiveResearch = activeItems.some((i) => i.type === 'research');
  if (activeItems.length === items.length && hasActiveResearch === Boolean(queue.hasActiveResearch)) {
    return queue;
  }

  return {
    ...queue,
    items: activeItems,
    hasActiveResearch
  };
}

/**
 * Persists empire production queue to chrome.storage.local and notifies background IndexedDB.
 */
export async function saveProductionQueue(
  queueData: EmpireProductionQueueData,
  playerId?: string,
  forceSave = false
): Promise<EmpireProductionQueueData> {
  const targetPlayerId = playerId || document.querySelector("meta[name='ogame-player-id']")?.getAttribute("content") || '';
  const cleaned = pruneExpiredProductionQueue(queueData) || {
    items: [],
    lastUpdated: Date.now(),
    hasActiveResearch: false,
    serverTimeOffset: queueData.serverTimeOffset || 0
  };

  const fp = `${targetPlayerId}|${buildQueueFingerprint(cleaned)}`;
  if (!forceSave && fp === lastSavedQueueFingerprint) {
    return cleaned;
  }
  lastSavedQueueFingerprint = fp;

  const storageKey = targetPlayerId ? `nexus_production_queue_${targetPlayerId}` : 'nexus_production_queue';

  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.storage && chrome.storage.local) {
      await chrome.storage.local.set({
        'nexus_production_queue': cleaned,
        'nexus_production_queue_time': Date.now(),
        'nexus_server_time_offset': cleaned.serverTimeOffset || 0,
        [storageKey]: cleaned
      });
    }

    if (targetPlayerId && typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.runtime.sendMessage) {
      try {
        chrome.runtime.sendMessage({
          type: 'UPDATE_PRODUCTION_QUEUE',
          playerId: targetPlayerId,
          productionQueue: cleaned
        }, () => {
          if (chrome.runtime.lastError) {
            // Silent catch
          }
        });
      } catch {}
    }
  } catch (e: any) {
    if (!e?.message?.includes('Extension context invalidated')) {
      console.warn('[OGame Nexus] Error saving production queue', e);
    }
  }

  return cleaned;
}

/**
 * Parses HTML returned by OGame's `component=productionqueue` AJAX endpoint.
 */
export function parseProductionQueueHtml(html: string, serverTimeOffset = 0): EmpireProductionQueueData {
  const doc = new DOMParser().parseFromString(html, 'text/html');

  // Build planet coordinate/name map from sidebar if available
  const planetMap: Record<string, { name: string; coords: string }> = {};
  document.querySelectorAll('#planetList .smallplanet, .smallplanet').forEach(el => {
    const pId = el.id?.replace(/\D/g, '') || el.getAttribute('data-planet-id')?.replace(/\D/g, '');
    const name = el.querySelector('.planet-name')?.textContent?.trim() || 'Planet';
    const coords = el.querySelector('.planet-koords')?.textContent?.trim() || '';
    if (pId) {
      planetMap[pId] = { name, coords };
    }
  });

  const items: ProductionQueueItem[] = [];
  let hasActiveResearch = false;

  // Parse all active production items
  doc.querySelectorAll('time[data-end], .countdown[data-end]').forEach(timeEl => {
    const cls = timeEl.className || '';
    const prodEl = timeEl.closest('.production') || timeEl.closest('.productionDetails') || timeEl.parentElement;
    const parentQueue = timeEl.closest('.singleQueue');
    const parentPlanet = timeEl.closest('.planetQueues');

    // Extract Planet Info & Planet ID
    const planetNameFromDoc = parentPlanet?.querySelector('.planetName')?.textContent?.trim() || '';
    const coordsFromDoc = parentPlanet?.querySelector('.planetCoods')?.textContent?.trim() || '';
    const targetUrl = parentQueue?.getAttribute('data-target-url') || '';
    let planetId = targetUrl.match(/cp=(\d+)/)?.[1] || '';
    if (!planetId && cls) {
      const idMatch = cls.match(/\d+/);
      if (idMatch) planetId = idMatch[0];
    }

    // Extract Universal Tech ID from <technology-icon>
    const iconEl = prodEl?.querySelector('technology-icon') || prodEl?.querySelector('.productionIcon *');
    const iconHtml = iconEl ? iconEl.outerHTML : (prodEl?.querySelector('.productionIcon')?.outerHTML || '');

    let techId: number | undefined = undefined;
    const lfTechMatch = iconHtml.match(/lifeformtech(\d+)/i);
    const lfBuildMatch = iconHtml.match(/lifeformbuilding(\d+)/i);
    const standardTechMatch = iconHtml.match(/(?:^|\s|["'_])tech(\d+)/i);

    if (lfTechMatch) {
      techId = parseInt(lfTechMatch[1], 10);
    } else if (lfBuildMatch) {
      techId = parseInt(lfBuildMatch[1], 10);
    } else if (standardTechMatch) {
      techId = parseInt(standardTechMatch[1], 10);
    } else {
      const attrTokens = (iconHtml.toLowerCase().match(/[a-z0-9]+/g) || []);
      for (const token of attrTokens) {
        if (OGAME_TECH_TOKENS[token] !== undefined) {
          techId = OGAME_TECH_TOKENS[token];
          break;
        }
      }
    }

    // Extract Name
    const nameEl = prodEl?.querySelector('.productionName');
    let name = '';
    if (nameEl) {
      const clone = nameEl.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('.productionLevel, span').forEach(s => s.remove());
      name = clone.textContent?.trim() || '';
    }
    if (!name) {
      name = prodEl?.querySelector('.productionName')?.childNodes[0]?.textContent?.trim() || 'Unknown';
    }

    // Extract Level
    const levelRaw = prodEl?.querySelector('.productionLevel')?.textContent?.trim() || '';
    const levelNum = parseInt(levelRaw.replace(/\D/g, ''), 10);
    const level = !isNaN(levelNum) ? levelNum : undefined;
    const levelText = levelRaw || (level !== undefined ? `Lvl ${level}` : undefined);

    // Extract Timestamp
    const endSec = parseInt(timeEl.getAttribute('data-end') || '0', 10);
    const endTimestamp = endSec > 0 ? endSec * 1000 : 0;

    // Extract Queue Type & Category
    let type: ProductionQueueType = 'building';
    let typeLabel = 'Base Building';
    const lowerCls = cls.toLowerCase();

    if (lowerCls.includes('lifeformresearch') || (techId && techId > 10000 && String(techId)[2] === '2')) {
      type = 'lifeform_research';
      typeLabel = 'LF Research';
    } else if (lowerCls.includes('lifeformbuilding') || (techId && techId > 10000 && String(techId)[2] === '1')) {
      type = 'lifeform_building';
      typeLabel = 'LF Building';
    } else if (lowerCls.includes('ship_2nd')) {
      type = 'mecha_shipyard';
      typeLabel = 'Mecha Shipyard';
    } else if (lowerCls.includes('ship') || (techId && techId >= 200 && techId < 300)) {
      type = 'shipyard';
      typeLabel = 'Shipyard';
    } else if (lowerCls.includes('research') || (techId && techId >= 100 && techId < 200)) {
      type = 'research';
      typeLabel = 'Research';
      hasActiveResearch = true;
      planetId = 'global';
    } else if (lowerCls.includes('building') || (techId && techId >= 1 && techId < 100)) {
      type = 'building';
      typeLabel = 'Base Building';
    }

    if (!planetId) {
      planetId = (type === 'research' ? 'global' : 'unknown');
    }

    const planetInfo = planetMap[planetId];
    const finalCoords = coordsFromDoc || planetInfo?.coords;
    const finalPlanetName = planetNameFromDoc || planetInfo?.name;

    items.push({
      type,
      typeLabel,
      planetId,
      planetName: finalPlanetName,
      coords: finalCoords,
      itemName: name,
      level,
      levelText,
      endTimestamp,
      techId
    });
  });

  // Sort by soonest completion
  items.sort((a, b) => a.endTimestamp - b.endTimestamp);

  return {
    items,
    lastUpdated: Date.now(),
    hasActiveResearch,
    serverTimeOffset
  };
}

/**
 * Fetches and parses all active in-progress production queues across the empire
 * via OGame's AJAX production queue endpoint (called ONLY on Login Bootstrap or explicit Manual Sync).
 */
export async function fetchEmpireProductionQueue(
  playerId?: string,
  ignoreDelay = false,
  trigger?: Event | OGameRequestGuard.Ticket
): Promise<EmpireProductionQueueData | null> {
  const targetPlayerId = playerId || document.querySelector("meta[name='ogame-player-id']")?.getAttribute("content") || '';
  if (!targetPlayerId) return null;

  const storageKey = `nexus_production_queue_${targetPlayerId}`;

  // 1-minute throttle for automated syncs
  if (!ignoreDelay && typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    try {
      const stored = await chrome.storage.local.get(storageKey);
      const existing = stored?.[storageKey] as EmpireProductionQueueData | undefined;
      if (existing && existing.lastUpdated && (Date.now() - existing.lastUpdated < 60000)) {
        return pruneExpiredProductionQueue(existing);
      }
    } catch (e) {}
  }

  // If no user trigger is available and start-up PAGE_LOAD window has lapsed, quietly fall back to stored cache
  if (!trigger && !isPageLoadValid()) {
    return getStoredProductionQueue(targetPlayerId);
  }

  try {
    const url = '/game/index.php?page=ajax&component=productionqueue&ajax=1';
    const res = trigger
      ? await fetchGameOnUserAction(trigger, url, { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
      : await fetchGameOnLoad(url, { headers: { 'X-Requested-With': 'XMLHttpRequest' } });

    if (!res.ok) {
      console.warn(`[OGame Nexus] Failed to fetch production queue (HTTP ${res.status})`);
      return getStoredProductionQueue(targetPlayerId);
    }

    const html = await res.text();

    // Calculate server time offset to ensure countdowns match OGame's clock down to the exact second
    let serverTimeOffset = 0;
    try {
      const dateHeader = res.headers.get('date');
      if (dateHeader) {
        const serverMs = Date.parse(dateHeader);
        if (!isNaN(serverMs) && serverMs > 0) {
          serverTimeOffset = serverMs - Date.now();
        }
      }
      if (!serverTimeOffset) {
        const metaTs = document.querySelector("meta[name='ogame-timestamp']")?.getAttribute("content");
        if (metaTs) {
          const metaMs = Number(metaTs) * 1000;
          if (!isNaN(metaMs) && metaMs > 0) {
            serverTimeOffset = metaMs - Date.now();
          }
        }
      }
    } catch (e) {}

    const queueData = parseProductionQueueHtml(html, serverTimeOffset);
    const saved = await saveProductionQueue(queueData, targetPlayerId, true);

    console.log(`[OGame Nexus] Empire Production Queue updated: ${saved.items.length} in-progress items tracked.`);
    return saved;
  } catch (err: any) {
    if (err?.name === 'OGameRequestGuardError' || err?.message?.includes('OGameRequestGuard')) {
      console.debug('[OGame Nexus] Production queue fetch skipped or lapsed via guard:', err.message);
      return getStoredProductionQueue(targetPlayerId);
    }
    if (!err?.message?.includes('Extension context invalidated')) {
      console.warn('[OGame Nexus] Error during fetchEmpireProductionQueue', err);
    }
    return getStoredProductionQueue(targetPlayerId);
  }
}

/**
 * Retrieves the cached production queue data for the player from local storage,
 * automatically pruning completed items client-side with 0 network calls.
 */
export async function getStoredProductionQueue(playerId?: string): Promise<EmpireProductionQueueData | null> {
  const targetPlayerId = playerId || document.querySelector("meta[name='ogame-player-id']")?.getAttribute("content") || '';

  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.storage && chrome.storage.local) {
      const storageKey = targetPlayerId ? `nexus_production_queue_${targetPlayerId}` : 'nexus_production_queue';
      const result = await chrome.storage.local.get(storageKey);
      if (result && result[storageKey]) {
        return pruneExpiredProductionQueue(result[storageKey] as EmpireProductionQueueData);
      }
    }
  } catch (e: any) {
    if (!e?.message?.includes('Extension context invalidated')) {
      console.error('[OGame Nexus] Error reading stored production queue', e);
    }
  }

  return null;
}

interface DomProductionBoxSpec {
  type: ProductionQueueType;
  typeLabel: string;
  isGlobal?: boolean;
  selectors: string[];
}

const DOM_PRODUCTION_BOX_SPECS: DomProductionBoxSpec[] = [
  {
    type: 'building',
    typeLabel: 'Base Building',
    selectors: ['#productionboxbuildingcomponent', '.productionboxbuilding']
  },
  {
    type: 'research',
    typeLabel: 'Research',
    isGlobal: true,
    selectors: ['#productionboxresearchcomponent', '.productionboxresearch']
  },
  {
    type: 'shipyard',
    typeLabel: 'Shipyard',
    selectors: ['#productionboxshipyardcomponent', '.productionboxshipyard']
  },
  {
    type: 'lifeform_building',
    typeLabel: 'LF Building',
    selectors: [
      '#productionboxlifeformbuildingcomponent',
      '#productionboxlifeformsbuildingcomponent',
      '#productionboxlfbuildingcomponent',
      '.productionboxlifeformbuilding',
      '.productionboxlfbuilding'
    ]
  },
  {
    type: 'lifeform_research',
    typeLabel: 'LF Research',
    selectors: [
      '#productionboxlifeformresearchcomponent',
      '#productionboxlifeformsresearchcomponent',
      '#productionboxlfresearchcomponent',
      '.productionboxlifeformresearch',
      '.productionboxlfresearch'
    ]
  }
];

function extractTechIdFromDomBox(table: Element, itemName: string): number | undefined {
  // Primary: OGame cancel button onclick="cancelresearch(122, ...)" / "cancelbuilding(1, ...)" / "cancellfbuilding(11101, ...)"
  const onclickNodes = table.querySelectorAll('a[onclick], [onclick]');
  for (const node of Array.from(onclickNodes)) {
    const onclick = node.getAttribute('onclick') || '';
    const match = onclick.match(/cancel\w*\(\s*(\d+)\s*,/i);
    if (match) {
      const parsed = parseInt(match[1], 10);
      if (!isNaN(parsed) && parsed > 0) return parsed;
    }
  }

  // Secondary: technology-icon or class attributes inside the active box
  const html = table.innerHTML;
  const lfTechMatch = html.match(/lifeformtech(\d+)/i);
  if (lfTechMatch) return parseInt(lfTechMatch[1], 10);
  const lfBuildMatch = html.match(/lifeformbuilding(\d+)/i);
  if (lfBuildMatch) return parseInt(lfBuildMatch[1], 10);
  const stdMatch = html.match(/(?:^|\s|["'_])tech(\d+)/i);
  if (stdMatch) return parseInt(stdMatch[1], 10);

  // Tertiary: normalize English item name token
  const norm = itemName.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (norm && OGAME_TECH_TOKENS[norm] !== undefined) {
    return OGAME_TECH_TOKENS[norm];
  }

  return undefined;
}

/**
 * Passively reads OGame's `#productionbox*` widgets on the currently viewed page
 * (Overview, Supplies, Facilities, Research, Shipyard, LF pages) and merges ONLY
 * the active planet's visible queues (+ global Research) into the cached empire queue,
 * preserving all other planets' queues untouched (0 network requests).
 */
export async function scrapeActivePlanetQueuesFromDom(playerId?: string): Promise<EmpireProductionQueueData | null> {
  const targetPlayerId = playerId || document.querySelector("meta[name='ogame-player-id']")?.getAttribute("content") || '';
  const activePlanetId = document.querySelector("meta[name='ogame-planet-id']")?.getAttribute("content") || '';
  if (!targetPlayerId || !activePlanetId) return null;

  const activePlanetName = document.querySelector("meta[name='ogame-planet-name']")?.getAttribute("content") || '';
  const activePlanetCoords = document.querySelector("meta[name='ogame-planet-coordinates']")?.getAttribute("content") || '';

  const observedSpecs: { spec: DomProductionBoxSpec; el: Element }[] = [];
  for (const spec of DOM_PRODUCTION_BOX_SPECS) {
    const el = document.querySelector(spec.selectors.join(', '));
    if (el) {
      observedSpecs.push({ spec, el });
    }
  }

  // No production boxes on this page (e.g. Shop, Galaxy, Messages) -> keep cache intact
  if (observedSpecs.length === 0) return null;

  const existing = await getStoredProductionQueue(targetPlayerId);
  const serverTimeOffset = existing?.serverTimeOffset || 0;
  const nowServerMs = Date.now() + serverTimeOffset;

  // Start with existing active items across all OTHER planets/types
  const observedKeys = new Set<string>();
  const freshActiveItems: ProductionQueueItem[] = [];

  for (const { spec, el } of observedSpecs) {
    const scopePlanetId = spec.isGlobal ? 'global' : activePlanetId;
    observedKeys.add(`${spec.type}::${scopePlanetId}`);

    const table = el.querySelector('table.construction.active') || el;
    const isIdle = Boolean(table.querySelector('td.idle'));
    const timeEl = table.querySelector('time.countdown[data-end], time[data-end], .countdown[data-end]');
    if (isIdle || !timeEl) {
      continue; // Explicitly idle on this planet -> removes stale entry for this (type, planetId)
    }

    const endSec = parseInt(timeEl.getAttribute('data-end') || '0', 10);
    const endTimestamp = endSec > 0 ? endSec * 1000 : 0;
    if (endTimestamp <= nowServerMs) {
      continue;
    }

    const itemName =
      table.querySelector('th')?.textContent?.trim() ||
      table.querySelector('img.queuePic')?.getAttribute('alt')?.trim() ||
      'Unknown';

    const levelRaw = table.querySelector('td.desc.ausbau .level, .level')?.textContent?.trim() || '';
    const levelNum = parseInt(levelRaw.replace(/\D/g, ''), 10);
    const level = !isNaN(levelNum) && levelNum > 0 ? levelNum : undefined;
    const levelText = levelRaw || (level !== undefined ? `Lvl ${level}` : undefined);

    const techId = extractTechIdFromDomBox(table, itemName);

    freshActiveItems.push({
      type: spec.type,
      typeLabel: spec.typeLabel,
      planetId: scopePlanetId,
      planetName: spec.isGlobal ? undefined : activePlanetName || undefined,
      coords: spec.isGlobal ? undefined : activePlanetCoords || undefined,
      itemName,
      level,
      levelText,
      endTimestamp,
      techId
    });
  }

  // Merge: retain all other planets' active items + replace observed (type, planetId) scopes
  const preservedItems = (existing?.items || []).filter((item) => {
    const key = `${item.type}::${item.type === 'research' ? 'global' : item.planetId}`;
    return !observedKeys.has(key);
  });

  const mergedItems = [...preservedItems, ...freshActiveItems].sort((a, b) => a.endTimestamp - b.endTimestamp);
  const mergedQueue: EmpireProductionQueueData = {
    items: mergedItems,
    lastUpdated: Date.now(),
    hasActiveResearch: mergedItems.some((i) => i.type === 'research'),
    serverTimeOffset
  };

  return saveProductionQueue(mergedQueue, targetPlayerId, false);
}

/**
 * Listens for OGame's own `component=productionqueue` AJAX responses intercepted passively by pageContext.ts.
 */
export function initProductionQueueListener(): void {
  window.addEventListener('ogame-nexus-ajax-productionqueue-loaded', (e: any) => {
    const html = e?.detail?.html;
    if (!html || typeof html !== 'string') return;
    if (!html.includes('planetQueues') && !html.includes('singleQueue') && !html.includes('data-end')) return;

    const playerId = document.querySelector("meta[name='ogame-player-id']")?.getAttribute("content") || '';
    if (!playerId) return;

    let serverTimeOffset = 0;
    try {
      const metaTs = document.querySelector("meta[name='ogame-timestamp']")?.getAttribute("content");
      if (metaTs) {
        const metaMs = Number(metaTs) * 1000;
        if (!isNaN(metaMs) && metaMs > 0) serverTimeOffset = metaMs - Date.now();
      }
    } catch {}

    const parsed = parseProductionQueueHtml(html, serverTimeOffset);
    saveProductionQueue(parsed, playerId, false);
  });
}
