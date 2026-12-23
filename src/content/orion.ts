
let activeNexusTooltipEl: HTMLElement | null = null;

export function initOrionNativeTooltipEngine(): void {
  if (typeof window === 'undefined' || (window as any).__nexusOrionTooltipEngineAttached) {
    return;
  }
  (window as any).__nexusOrionTooltipEngineAttached = true;

  const hideActiveTooltip = () => {
    if (activeNexusTooltipEl) {
      activeNexusTooltipEl.classList.remove('visible');
      const el = activeNexusTooltipEl;
      activeNexusTooltipEl = null;
      setTimeout(() => el.remove(), 150);
    }
  };

  const handleTooltipHover = (e: MouseEvent) => {
    const target = (e.target as Element | null)?.closest<HTMLElement>(
      '.nexus-tooltip-trigger, .nexus-ranking-switch-pill .infoIcon, .nexus-briefing-info-icon'
    );
    if (!target) {
      if (activeNexusTooltipEl && !(e.target as Element | null)?.closest('.nexus-native-tooltip-popup')) {
        hideActiveTooltip();
      }
      return;
    }

    // Stop event propagation in window capture phase so OGLight and third-party scripts never receive it
    e.stopPropagation();
    e.stopImmediatePropagation();

    // Strip native browser title attribute to prevent OS-level white box
    if (target.hasAttribute('title')) {
      const t = target.getAttribute('title');
      if (t && !target.hasAttribute('data-nexus-tooltip-title')) {
        target.setAttribute('data-nexus-tooltip-title', t);
      }
      target.removeAttribute('title');
    }

    let titleText = '';
    let bodyText = '';

    if (target.hasAttribute('data-nexus-tooltip-body')) {
      titleText = target.getAttribute('data-nexus-tooltip-title') || '';
      bodyText = target.getAttribute('data-nexus-tooltip-body') || '';
    } else {
      const rawTitle = target.getAttribute('data-nexus-tooltip-title') ||
                       target.getAttribute('data-tooltip-title') ||
                       '';
      if (!rawTitle) return;
      const parts = rawTitle.split('|').map((s) => s.trim());
      titleText = parts.length > 1 ? parts[0] : '';
      bodyText = parts.length > 1 ? parts.slice(1).join(' | ') : parts[0];
    }

    if (!titleText && !bodyText) return;

    // Suppress any stray cluetip or OGLight tooltip containers in the DOM
    document.querySelectorAll('#cluetip, .ogl_tooltip, .ui-tooltip, #ogl_tooltip').forEach((ct) => {
      (ct as HTMLElement).style.setProperty('display', 'none', 'important');
    });

    // Remove any existing active tooltip
    activeNexusTooltipEl?.remove();

    const isHtml = target.getAttribute('data-nexus-tooltip-html') === 'true';

    const tip = document.createElement('div');
    tip.className = `nexus-native-tooltip-popup ${isHtml ? 'nexus-tooltip-rich' : ''}`;
    tip.innerHTML = `
      ${titleText ? `<div class="nexus-native-tooltip-title">${escapeHtml(titleText)}</div>` : ''}
      <div class="nexus-native-tooltip-body">${isHtml ? bodyText : escapeHtml(bodyText).replace(/\r?\n/g, '<br>')}</div>
      <div class="nexus-native-tooltip-arrow"></div>
    `;

    document.body.appendChild(tip);
    activeNexusTooltipEl = tip;

    // Position above target element
    const rect = target.getBoundingClientRect();
    const tipRect = tip.getBoundingClientRect();

    let top = rect.top - tipRect.height - 8;
    let left = rect.left + rect.width / 2 - tipRect.width / 2;

    // Keep within viewport boundaries
    if (top < 10) {
      top = rect.bottom + 8;
      tip.classList.add('placement-down');
    }
    if (left < 10) left = 10;
    if (left + tipRect.width > window.innerWidth - 10) {
      left = window.innerWidth - tipRect.width - 10;
    }

    tip.style.top = `${top + window.scrollY}px`;
    tip.style.left = `${left + window.scrollX}px`;

    requestAnimationFrame(() => {
      tip.classList.add('visible');
    });

    const removeTooltip = () => {
      hideActiveTooltip();
      target.removeEventListener('mouseleave', removeTooltip);
    };
    target.addEventListener('mouseleave', removeTooltip, { once: true });
  };

  // Attach to window in capture phase for earliest possible interception before OGLight/page handlers
  window.addEventListener('mouseover', handleTooltipHover, true);
  window.addEventListener('mouseenter', handleTooltipHover, true);
}

export function triggerSiteTooltips(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('ogame-nexus-trigger-tooltips'));
  }
}
/**
 * OGameNexus - Project Orion Tactical Mission Enhancer
 * Seamless, DOM-native intelligence for Project Orion anomaly missions.
 * Perfectly integrates into OGame's DOM hierarchy without obstructing flight routes or canvases.
 */

import {
  db,
  AnomalyMission,
  AnomalyWaveReceipt,
  ScannedAnomalyRecord,
  saveScannedAnomalyToDB,
  getScannedAnomalies,
  exportScannedAnomaliesAsCsv,
  exportScannedAnomaliesAsJson,
  cleanRewardString,
  migrateScannedAnomaliesPureStatus
} from '../db';
import {
  openAnomalyWaveSimModal,
  computeAnomalyFlightSeconds,
  computeRecommendedHoldTime,
} from './orionWaveSimModal';
import {
  extractAnomalyDespawnSeconds,
  getPlayerCombatProfile,
  calculatePlayerLifeformShipBonuses,
} from './orionWaveParser';
import { isSameUniverse, cleanUniverseId } from '../utils/universe';
import { getPlanetTechMultiplier } from '../utils/amortizationCalc';
import { getLfTech } from '../db/lifeformTechData';
import {
  ICON_ATTR_TO_SHIP,
  SHIP_ID_TO_BASE_CARGO,
  SHIP_COST_MAP,
  SHIP_MSU_MAP,
  normalizeShipEntityLabel,
  resolveShipFromLabel,
  resolveShipFromElement,
  resolveShipFromIconElement,
  resolveRewardResourceType
} from '../utils/orionShipResolver';
import {
  OrionPlaystyleFilter,
  OrionScanCutoffResult,
  classifyMissionVerdict,
  matchesPlaystyleFilter,
  isEnglishOrionMissionName
} from '../utils/orionScanOptimizer';
import {
  getOrionLoca,
  isGenericOrionMissionName,
  resolveCanonicalOrionMissionName,
  parseExactOgameInt,
  parseShipCountRange,
  parseLocalizedOgameAmount,
  parseLocalizedDurationHours,
  isRewardLineEmpty,
} from '../i18n/orionMissions';

export { ICON_ATTR_TO_SHIP, SHIP_ID_TO_BASE_CARGO, SHIP_COST_MAP, SHIP_MSU_MAP };

/**
 * Resolves the canonical technology-icon attribute for any ship name or alias.
 */
export function getShipIconAttribute(shipName: string): string {
  if (!shipName) return 'interceptor';

  const exactResolved = resolveShipFromLabel(shipName);
  if (exactResolved) {
    return exactResolved.iconAttr;
  }

  const norm = shipName.toLowerCase().replace(/[\s\-_]/g, '');

  if (norm in ICON_ATTR_TO_SHIP) {
    return norm;
  }

  for (const [attr, val] of Object.entries(ICON_ATTR_TO_SHIP)) {
    const normVal = val.toLowerCase().replace(/[\s\-_]/g, '');
    if (norm === normVal || (normVal.length >= 4 && norm.includes(normVal))) {
      return attr;
    }
  }

  if (norm.includes('lightfighter') || norm.includes('chasseurléger') || norm.includes('chasseurleger') || norm.includes('cazadorligero') || norm.includes('leichterjaeger') || norm.includes('leichterjäger')) return 'fighterlight';
  if (norm.includes('heavyfighter') || norm.includes('chasseurlourd') || norm.includes('cazadorpesado') || norm.includes('schwererjaeger') || norm.includes('schwererjäger')) return 'fighterheavy';
  if (norm.includes('cruiser') || norm.includes('croiseur') || norm.includes('crucero') || norm.includes('kreuzer')) return 'cruiser';
  if (norm.includes('battlecruiser') || norm.includes('traqueur') || norm.includes('acorazado') || norm.includes('schlachtkreuzer') || norm.includes('interceptor')) return 'interceptor';
  if (norm.includes('battleship') || norm.includes('vaisseaudebataille') || norm.includes('navesdebatalla') || norm.includes('schlachtschiff')) return 'battleship';
  if (norm.includes('smallcargo') || norm.includes('petittransporteur') || norm.includes('cargapequeña') || norm.includes('cargapequena') || norm.includes('kleinertransporter') || norm.includes('transportersmall')) return 'transportersmall';
  if (norm.includes('largecargo') || norm.includes('grandtransporteur') || norm.includes('cargagrande') || norm.includes('grossertransporter') || norm.includes('großertransporter') || norm.includes('transporterlarge')) return 'transporterlarge';
  if (norm.includes('colonyship') || norm.includes('vaisseaucolonisateur') || norm.includes('colonizador') || norm.includes('kolonieschiff')) return 'colonyship';
  if (norm.includes('recycler') || norm.includes('recycleur') || norm.includes('reciclador')) return 'recycler';
  if (norm.includes('probe') || norm.includes('sonde') || norm.includes('sonda') || norm.includes('spionagesonde')) return 'espionageprobe';
  if (norm.includes('bomber') || norm.includes('bombardier') || norm.includes('bombardero')) return 'bomber';
  if (norm.includes('destroyer') || norm.includes('destructeur') || norm.includes('destructor') || norm.includes('zerstörer') || norm.includes('zerstoerer')) return 'destroyer';
  if (norm.includes('deathstar') || norm.includes('rip') || norm.includes('étoiledelamort') || norm.includes('estrelladelamuerte') || norm.includes('todesstern')) return 'deathstar';
  if (norm.includes('reaper') || norm.includes('faucheur') || norm.includes('segador')) return 'reaper';
  if (norm.includes('pathfinder') || norm.includes('eclaireur') || norm.includes('éclaireur') || norm.includes('explorador') || norm.includes('entdecker') || norm.includes('explorer')) return 'pathfinder';
  if (norm.includes('crawler') || norm.includes('foreuse')) return 'crawler';
  if (norm.includes('solarsatellite') || norm.includes('satellite') || norm.includes('satélite') || norm.includes('solarsatellit')) return 'solarsatellite';

  return 'interceptor';
}

/**
 * Returns a clean, capitalized display name for a ship.
 */
export function getShipDisplayName(shipName: string): string {
  const attr = getShipIconAttribute(shipName);
  const mapped = ICON_ATTR_TO_SHIP[attr];
  if (mapped) {
    return mapped.split(' ').map((s) => s.charAt(0).toUpperCase() + s.slice(1)).join(' ');
  }
  return shipName.charAt(0).toUpperCase() + shipName.slice(1);
}

export const SHIP_CANONICAL_ORDER: string[] = [
  'small cargo',
  'large cargo',
  'light fighter',
  'heavy fighter',
  'cruiser',
  'battleship',
  'colony ship',
  'recycler',
  'espionage probe',
  'bomber',
  'solar satellite',
  'destroyer',
  'deathstar',
  'battlecruiser',
  'crawler',
  'reaper',
  'pathfinder'
];

/**
 * Resolves the base cargo capacity for a ship listed in a wave or fleet tooltip row.
 * Uses <technology-icon> first, skips iconless summary rows when icons are present,
 * and falls back strictly to exact localized ship-name matching.
 */
export function getShipBaseCargoFromTooltipRow(row: Element, tooltipContainer?: Element | null): number {
  return resolveShipFromElement(row, { tooltipContainer })?.baseCargo ?? 0;
}

export function isExtensionStillValid(): boolean {
  try {
    return !!(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
  } catch {
    return false;
  }
}

export function getSafeExtensionUrl(path: string): string {
  try {
    if (isExtensionStillValid() && chrome.runtime?.getURL) {
      return chrome.runtime.getURL(path);
    }
  } catch {
    // Context invalidated or extension reloading
  }
  return '';
}

interface StationedFleetInfo {
  smallCargo: number;
  largeCargo: number;
  totalCapacity: number;
  otherCapacity?: number;
  otherShips?: Record<string, number>;
}

interface OrionMissionData {
  id: string;
  name: string;
  level: number;
  stars: number;
  category: 'delivery' | 'combat' | 'other';
  environment: 'pve' | 'pvp';
  currentWave: number;
  totalWaves: number;
  lithiumCost: number;
  rewardsMsu: number;
  totalPossibleMsu?: number;
  shipBudgetMsu?: number;
  rewardSummaryText: string;
  efficiencyRatio: number;
  maxWaveCargo: number;
  peakWaveNum: number;
  stationedFleet: StationedFleetInfo;
  galaxy?: number;
  system?: number;
  position?: number;
  isCompletedCard?: boolean;
  despawnSeconds?: number;
  completionLithiumCost?: number;
}

/**
 * Extracts wave progression using Gameforge's embedded DOM ID contracts:
 * - id="incoming_${missionId}_w${wave}" (active incoming wave)
 * - id="upcoming_${missionId}_w${wave}" (queued upcoming waves)
 * - query param &wave=${wave} on the combat simulator button
 */
export function parseWaveNumberFromElement(
  el: HTMLElement,
  missionId: string
): { activeWave: number; upcomingWaves: number[]; totalWaves: number } {
  let activeWave = 1;
  const upcomingWaves: number[] = [];
  let totalWaves = 1;

  // 1. Check native incoming countdown ID
  const incomingEl = el.querySelector(`[id^="incoming_${missionId}_w"]`) || document.querySelector(`[id^="incoming_${missionId}_w"]`);
  if (incomingEl?.id) {
    const match = incomingEl.id.match(/_w(\d+)$/i);
    if (match) {
      activeWave = parseInt(match[1], 10);
    }
  }

  // 2. Check native upcoming countdown IDs
  const upcomingEls = el.querySelectorAll(`[id^="upcoming_${missionId}_w"]`);
  const targetUpcoming = upcomingEls.length > 0 ? upcomingEls : document.querySelectorAll(`[id^="upcoming_${missionId}_w"]`);
  targetUpcoming.forEach((item) => {
    const match = item.id.match(/_w(\d+)$/i);
    if (match) {
      const w = parseInt(match[1], 10);
      if (!upcomingWaves.includes(w)) {
        upcomingWaves.push(w);
      }
    }
  });

  // 3. Check simulator button query params
  el.querySelectorAll<HTMLElement>('.waveSimButton').forEach((btn) => {
    const onclickStr = btn.getAttribute('onclick') || '';
    const m = onclickStr.match(/wave=(\d+)/i);
    if (m) {
      const w = parseInt(m[1], 10);
      if (!upcomingWaves.includes(w)) {
        upcomingWaves.push(w);
      }
    }
  });

  // 4. Check details table rows for explicit wave headers (locale-safe)
  const locaWave = getOrionLoca('LOCA_ORION_WAVE').trim();
  const escapedWave = locaWave ? locaWave.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';
  const waveHeaderRe = escapedWave
    ? new RegExp(`^(?:${escapedWave}|wave|welle|vague|fala|oleada|ondata|val|волна|dalga|onda|vlna)\\s*(\\d+)$`, 'i')
    : /^(?:wave|welle|vague|fala|oleada|ondata|val|волна|dalga|onda|vlna)\s*(\d+)$/i;

  el.querySelectorAll<HTMLElement>('.missionDetailsTable .cell').forEach((cell) => {
    const m = cell.textContent?.trim().match(waveHeaderRe);
    if (m) {
      const w = parseInt(m[1], 10);
      if (!upcomingWaves.includes(w)) {
        upcomingWaves.push(w);
      }
    }
  });

  // 5. Check tooltips for wave shiptip IDs
  document.querySelectorAll(`[id*="${missionId}"][id*="shiptip_w"], [id*="${missionId}"][id*="_w"]`).forEach((tt) => {
    const m = tt.id.match(/_w(\d+)/i);
    if (m) {
      const w = parseInt(m[1], 10);
      if (!upcomingWaves.includes(w)) {
        upcomingWaves.push(w);
      }
    }
  });

  // 6. Check .nodeWave, route text, and briefing for wave progress (e.g. "Wave: 2 / 4", "Fala: 2 / 4", "Vague : 2 / 4")
  const waveProgressRe = escapedWave
    ? new RegExp(`(?:${escapedWave}|wave|welle|vague|fala|oleada|ondata|val|волна|dalga|onda|vlna)\\s*:?\\s*(\\d+)\\s*\\/\\s*(\\d+)`, 'i')
    : /(?:wave|welle|vague|fala|oleada|ondata|val|волна|dalga|onda|vlna)\s*:?\s*(\d+)\s*\/\s*(\d+)/i;

  const candidateTexts = el.querySelectorAll('.nodeWave, .nodeLabel, .missionRoute, .briefingText');
  candidateTexts.forEach((node) => {
    const text = node.textContent || '';
    const match = node.classList.contains('nodeWave')
      ? text.match(/(\d+)\s*\/\s*(\d+)/)
      : text.match(waveProgressRe);
    if (match) {
      const wActive = parseInt(match[1], 10);
      const wTotal = parseInt(match[2], 10);
      activeWave = Math.max(activeWave, wActive);
      totalWaves = Math.max(totalWaves, wTotal);
    }
  });

  const realUpcoming = upcomingWaves.filter((w) => w > activeWave);
  totalWaves = Math.max(totalWaves, activeWave, ...upcomingWaves);

  return { activeWave, upcomingWaves: realUpcoming, totalWaves };
}

/**
 * Computes the server-local epoch (in seconds) at page load from `.OGameClock`,
 * matching the server-local time basis used by CombatReport timestamps.
 */
function getServerPageLoadEpochSec(): number {
  const perfNowSec = typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? Math.floor(performance.now() / 1000)
    : 0;
  try {
    const clockText = document.querySelector('.OGameClock')?.textContent?.trim() || '';
    const m = clockText.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})/);
    if (m) {
      const serverNowMs = new Date(
        parseInt(m[3], 10),
        parseInt(m[2], 10) - 1,
        parseInt(m[1], 10),
        parseInt(m[4], 10),
        parseInt(m[5], 10),
        parseInt(m[6], 10)
      ).getTime();
      if (isFinite(serverNowMs) && serverNowMs > 0) {
        return Math.floor(serverNowMs / 1000) - perfNowSec;
      }
    }
  } catch {}
  return Math.floor(((typeof performance !== 'undefined' && performance.timeOrigin) || Date.now()) / 1000);
}

/**
 * Extracts per-wave hit timestamps (seconds) from active `#incoming_<id>_w*`
 * and `#upcoming_<id>_w*` countdown elements that still have `data-seconds > 0`.
 */
export function parseWaveArrivalTimesFromElement(
  el: HTMLElement,
  missionId: string
): Record<number, number> {
  const arrivals: Record<number, number> = {};
  const pageLoadSec = getServerPageLoadEpochSec();
  const selectors = `[id^="incoming_${missionId}_w"], [id^="upcoming_${missionId}_w"]`;
  const nodes = el.querySelectorAll<HTMLElement>(selectors);
  const targets = nodes.length > 0 ? nodes : document.querySelectorAll<HTMLElement>(selectors);

  targets.forEach((node) => {
    const idMatch = node.id.match(/_w(\d+)$/i);
    if (!idMatch) return;
    const waveNum = parseInt(idMatch[1], 10);
    const secAttr = node.getAttribute('data-seconds');
    const sec = secAttr ? parseInt(secAttr, 10) : 0;
    if (waveNum > 0 && Number.isFinite(sec) && sec > 0) {
      arrivals[waveNum] = pageLoadSec + sec;
    }
  });

  return arrivals;
}

export interface CumulativeRewardData {
  rawMetal: number;
  rawCrystal: number;
  rawDeut: number;
  shipMetal: number;
  shipCrystal: number;
  shipDeut: number;
  shipMsu: number;
  ships: Record<string, number>;
  artifacts: number;
  lifeformXp: number;
  totalMetal: number;
  totalCrystal: number;
  totalDeut: number;
  totalMsu: number;
  claimedLithium?: number;
  dbMission?: AnomalyMission;
}

export function parseCumulativeRewardsFromElement(container: HTMLElement): CumulativeRewardData {
  let rawMetal = 0;
  let rawCrystal = 0;
  let rawDeut = 0;
  let shipMetal = 0;
  let shipCrystal = 0;
  let shipDeut = 0;
  let shipMsu = 0;
  const ships: Record<string, number> = {};
  let artifacts = 0;
  let lifeformXp = 0;

  const locaArtifact = getOrionLoca('LOCA_ALL_LIFEFORM_ARTIFACTS').toLowerCase();
  const locaXp = getOrionLoca('LOCA_ORION_REWARD_TYPE_SPECIES_EXPERIENCE').toLowerCase();

  const rewardLines = container.querySelectorAll<HTMLElement>('.rewardLine');
  rewardLines.forEach((line) => {
    if (isRewardLineEmpty(line)) {
      return;
    }

    const nameEl = line.querySelector('.rewardName');
    const nameText = nameEl?.textContent?.trim().toLowerCase() || '';

    const amountEl = line.querySelector('.rewardAmount');
    const rawAmountStr = amountEl?.getAttribute('data-tooltip-title') ||
                         amountEl?.getAttribute('title') ||
                         amountEl?.textContent?.trim();
    const amount = parseOgameAmount(rawAmountStr);
    if (amount <= 0) return;

    const resourceType = resolveRewardResourceType(line, nameText);
    if (resourceType === 'metal') {
      rawMetal += amount;
      return;
    }
    if (resourceType === 'crystal') {
      rawCrystal += amount;
      return;
    }
    if (resourceType === 'deuterium') {
      rawDeut += amount;
      return;
    }

    const resolvedShip = resolveShipFromElement(line, { tooltipContainer: container });
    if (resolvedShip) {
      shipMetal += resolvedShip.cost.metal * amount;
      shipCrystal += resolvedShip.cost.crystal * amount;
      shipDeut += resolvedShip.cost.deuterium * amount;
      shipMsu += resolvedShip.msu * amount;
      ships[resolvedShip.canonicalName] = (ships[resolvedShip.canonicalName] || 0) + amount;
      return;
    }

    const isArtifact = line.querySelector('.artefact, .artifact, [class*="artefact"], [class*="artifact"]') !== null ||
                       line.querySelector('resource-icon.artifact, resource-icon[class*="artifact"]') !== null ||
                       (!!locaArtifact && nameText.includes(locaArtifact)) ||
                       nameText.includes('artefact') ||
                       nameText.includes('artifact') ||
                       line.querySelector('[data-tooltip-title*="Artifact"], [data-tooltip-title*="Artefact"]') !== null;
    if (isArtifact) {
      artifacts += amount;
      return;
    }

    const isLfXp = line.querySelector('.speciesExperience, .lifeform, .xp, [class*="speciesExperience"], [class*="lifeform"], [class*="xp"]') !== null ||
                   line.querySelector('resource-icon.speciesExperience, resource-icon[class*="speciesExperience"]') !== null ||
                   (!!locaXp && nameText.includes(locaXp)) ||
                   nameText.includes('lifeform') ||
                   nameText.includes('xp') ||
                   nameText.includes('experience') ||
                   line.querySelector('[data-tooltip-title*="Lifeform"], [data-tooltip-title*="Experience"], [data-tooltip-title*="XP"]') !== null;
    if (isLfXp) {
      lifeformXp += amount;
      return;
    }
  });

  const totalMetal = rawMetal + shipMetal;
  const totalCrystal = rawCrystal + shipCrystal;
  const totalDeut = rawDeut + shipDeut;
  const totalMsu = totalMetal * 1.0 + totalCrystal * 1.5 + totalDeut * 3.0;

  return {
    rawMetal,
    rawCrystal,
    rawDeut,
    shipMetal,
    shipCrystal,
    shipDeut,
    shipMsu,
    ships,
    artifacts,
    lifeformXp,
    totalMetal,
    totalCrystal,
    totalDeut,
    totalMsu
  };
}

export interface PlayerCargoCapabilities {
  hyperspaceTech: number;
  isCollector: boolean;
  totalLcBonusPct: number;
  totalScBonusPct: number;
  lcCapacity: number;
  scCapacity: number;
}

// In-memory cache to avoid repeated queries during the same session
let cachedCargoCaps: PlayerCargoCapabilities | null = null;

/**
 * Retrieves the player's true ship cargo capacities considering:
 * 1. Hyperspace Technology (+5% base per level, or server-configured multiplier)
 * 2. Character Class (Collector provides +25% cargo capacity to transports)
 * 3. Lifeform Technologies (accumulated ship-specific bonuses across player's empire)
 */
export async function getPlayerCargoCapabilities(): Promise<PlayerCargoCapabilities> {
  if (cachedCargoCaps !== null) {
    return cachedCargoCaps;
  }

  const metaPlayerId = document.querySelector('meta[name="ogame-player-id"]')?.getAttribute('content')?.trim() || '';
  const metaUniverse = cleanUniverseId(document.querySelector('meta[name="ogame-universe"]')?.getAttribute('content')?.trim() || '');

  // 1. Primary: Central background database query (calculates Hyperspace Tech + Collector + Lifeforms)
  if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.runtime.sendMessage) {
    try {
      const resp = await new Promise<any>((resolve) => {
        chrome.runtime.sendMessage({
          type: 'GET_PLAYER_CARGO_BONUSES',
          playerId: metaPlayerId,
          universe: metaUniverse
        }, (res) => resolve(res));
      });

      if (resp?.success && (resp.hyperspaceTech > 0 || resp.lcCapacity > 25000)) {
        // Sanity check: LC capacity should be realistic (between 25k and 300k, not millions)
        const validLc = (resp.lcCapacity >= 25000 && resp.lcCapacity < 300000) ? resp.lcCapacity : 25000;
        const validSc = (resp.scCapacity >= 5000 && resp.scCapacity < 100000) ? resp.scCapacity : 5000;
        cachedCargoCaps = {
          hyperspaceTech: resp.hyperspaceTech || 0,
          isCollector: !!resp.isCollector,
          totalLcBonusPct: resp.totalLcBonusPct || 0,
          totalScBonusPct: resp.totalScBonusPct || 0,
          lcCapacity: validLc,
          scCapacity: validSc
        };
        return cachedCargoCaps;
      }
    } catch {
      // background worker may be busy or reloading
    }
  }

  // 2. Fallback to default base capacities until login bootstrap syncs accountInfo into DB
  // (No redundant accountInfo fetch here — login bootstrap owns all startup endpoint calls.)
  return {
    hyperspaceTech: 0,
    isCollector: false,
    totalLcBonusPct: 0,
    totalScBonusPct: 0,
    lcCapacity: 25000,
    scCapacity: 5000
  };
}

/**
 * Parses raw text or attribute values into standard numeric amounts.
 */
/**
 * Accurately parses OGame resource/cost amounts across all OGame locales,
 * handling thousands separators (comma/dot/space) and localized abbreviations
 * (Mrd/Mld/Bn/B, Mio/Mn/Mln/M, Tsd/Tys/k) via window.LocalizationStrings.
 */
function parseOgameAmount(str: string | null | undefined): number {
  return parseLocalizedOgameAmount(str);
}

/**
 * Parses raw text or attribute values into standard numeric amounts.
 */
function cleanNumber(str: string | null | undefined): number {
  return parseOgameAmount(str);
}

/**
 * Formats numbers into clean, human-readable representations (e.g. 144.6M, 3,405).
 */
function formatHuman(num: number): string {
  if (num >= 1_000_000_000) {
    return (num / 1_000_000_000).toFixed(1).replace(/\.0$/, '') + 'B';
  }
  if (num >= 1_000_000) {
    return (num / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M';
  }
  if (num >= 10_000) {
    return (num / 1_000).toFixed(1).replace(/\.0$/, '') + 'k';
  }
  return num.toLocaleString();
}

interface ParsedRewards {
  metal: number;
  crystal: number;
  deut: number;
  shipsMsu?: number;
  items: string[];
  msu: number;
  summaryText: string;
}

/**
 * Calculates MSU strictly for Metal, Crystal, Deuterium, and Ships (3:2:1 trade standard).
 * Excludes Lifeform XP, Artifacts, and generic items (which yield 0 MSU).
 */
export function calculateRewardItemMsu(line: HTMLElement): {
  msu: number;
  isResource: boolean;
  isShip: boolean;
  name: string;
  amount: number;
} {
  const nameEl = line.querySelector('.rewardName');
  const nameText = nameEl?.textContent?.trim().toLowerCase() || '';

  const amountEl = line.querySelector('.rewardAmount');
  const rawAmountStr = amountEl?.getAttribute('data-tooltip-title') ||
                       amountEl?.getAttribute('title') ||
                       amountEl?.textContent?.trim();
  const amount = parseOgameAmount(rawAmountStr);

  // 1. Raw Resources (3:2:1 ratio) with localized OGame resource names
  const resourceType = resolveRewardResourceType(line, nameText);
  if (resourceType === 'metal' && amount > 0) {
    return { msu: amount * 1.0, isResource: true, isShip: false, name: 'Metal', amount };
  }
  if (resourceType === 'crystal' && amount > 0) {
    return { msu: amount * 1.5, isResource: true, isShip: false, name: 'Crystal', amount };
  }
  if (resourceType === 'deuterium' && amount > 0) {
    return { msu: amount * 3.0, isResource: true, isShip: false, name: 'Deuterium', amount };
  }

  // 2. Ships (via technology-icon attribute/class or exact localized name)
  const resolvedShip = resolveShipFromElement(line);
  if (resolvedShip && amount > 0) {
    return { msu: resolvedShip.msu * amount, isResource: false, isShip: true, name: resolvedShip.canonicalName, amount };
  }

  // 3. Lifeform XP, Artifacts, or generic items -> 0 MSU
  return { msu: 0, isResource: false, isShip: false, name: nameText || 'Special Loot', amount };
}

/**
 * Parses all rewards individually per .rewardLine so multiple resources
 * and item/ship drops are not accidentally string-concatenated together.
 */
function parseMissionRewards(el: HTMLElement): ParsedRewards {
  let metal = 0;
  let crystal = 0;
  let deut = 0;
  let shipsMsu = 0;
  const items: string[] = [];

  // When el is a full mission card containing both possible and won rewards,
  // ensure we do not double-count by selecting won rewards if available, otherwise possible rewards.
  let rewardLines: NodeListOf<HTMLElement> | HTMLElement[];
  if (el.classList.contains('rewardLine')) {
    rewardLines = [el];
  } else {
    const wonCell = el.querySelector<HTMLElement>('.rewardsCell');
    const possibleCell = el.querySelector<HTMLElement>('.possibleRewardsList, .possibleRewardsCell');

    const wonList = wonCell ? wonCell.querySelectorAll<HTMLElement>('.rewardLine') : null;
    const hasActiveWonRewards =
      wonList &&
      wonList.length > 0 &&
      Array.from(wonList).some((l) => !isRewardLineEmpty(l));

    if (hasActiveWonRewards && wonCell) {
      rewardLines = wonCell.querySelectorAll<HTMLElement>('.rewardLine');
    } else if (possibleCell && possibleCell.querySelectorAll('.rewardLine').length > 0) {
      rewardLines = possibleCell.querySelectorAll<HTMLElement>('.rewardLine');
    } else {
      rewardLines = el.querySelectorAll<HTMLElement>('.rewardLine');
    }
  }

  rewardLines.forEach((line) => {
    if (isRewardLineEmpty(line)) {
      return;
    }

    const res = calculateRewardItemMsu(line);
    if (res.isResource) {
      if (res.name === 'Metal') metal += res.amount;
      if (res.name === 'Crystal') crystal += res.amount;
      if (res.name === 'Deuterium') deut += res.amount;
    } else if (res.isShip) {
      shipsMsu += res.msu;
      const displayLabel = `${res.name} (${res.amount.toLocaleString()})`;
      if (!items.includes(displayLabel)) {
        items.push(displayLabel);
      }
    } else {
      const nameEl = line.querySelector('.rewardName');
      const baseName = nameEl?.textContent?.trim() ||
                       line.querySelector('[data-tooltip-title]')?.getAttribute('data-tooltip-title')?.split('|')[0] ||
                       line.getAttribute('data-tooltip-title')?.split('|')[0] ||
                       'Bonus Loot';
      const amtEl = line.querySelector('.rewardAmount');
      const rawAmountStr = amtEl?.getAttribute('data-tooltip-title') ||
                           amtEl?.getAttribute('title') ||
                           amtEl?.textContent?.trim();
      const cleanAmt = cleanRewardString(rawAmountStr);
      const displayLabel = cleanAmt && !baseName.includes(cleanAmt) ? `${baseName} (${cleanAmt})` : baseName;
      if (displayLabel && !items.includes(displayLabel)) {
        items.push(displayLabel);
      }
    }
  });

  // Standard OGame MSU (3:2:1 trade standard): 1 Metal = 1.0, 1 Crystal = 1.5, 1 Deuterium = 3.0, Ships = build costs
  const msu = metal * 1.0 + crystal * 1.5 + deut * 3.0 + shipsMsu;

  const parts: string[] = [];
  if (metal > 0) parts.push(`${formatHuman(metal)} M`);
  if (crystal > 0) parts.push(`${formatHuman(crystal)} C`);
  if (deut > 0) parts.push(`${formatHuman(deut)} D`);
  if (items.length > 0) parts.push(items.join(', '));

  const summaryText = parts.length > 0 ? `+${parts.join(' / ')}` : '';

  return { metal, crystal, deut, shipsMsu, items, msu, summaryText };
}

/**
 * Parses Lithium claim costs accurately across tooltip titles and collect buttons.
 */
function parseMissionLithiumCost(el: HTMLElement): number {
  const costEl = el.querySelector('.rewardCostsValue');
  if (costEl) {
    const raw = costEl.getAttribute('data-tooltip-title') ||
                costEl.querySelector('[data-tooltip-title]')?.getAttribute('data-tooltip-title') ||
                costEl.getAttribute('title') ||
                costEl.textContent?.trim();
    const val = parseOgameAmount(raw);
    if (val > 0) return val;
  }

  const completedCost = el.querySelector('.missionCompletedCost');
  if (completedCost) {
    const raw = completedCost.getAttribute('data-tooltip-title') ||
                completedCost.querySelector('[data-tooltip-title]')?.getAttribute('data-tooltip-title') ||
                completedCost.getAttribute('title') ||
                completedCost.textContent?.trim();
    const val = parseOgameAmount(raw);
    if (val > 0) return val;
  }

  const collectSub = el.querySelector('.collectRewards .btnSub, .actionCenter .btnSub');
  if (collectSub) {
    const raw = collectSub.getAttribute('data-tooltip-title') ||
                collectSub.querySelector('[data-tooltip-title]')?.getAttribute('data-tooltip-title') ||
                collectSub.getAttribute('title') ||
                collectSub.textContent?.trim();
    const val = parseOgameAmount(raw);
    if (val > 0) return val;
  }

  return 0;
}

/**
 * Accurately extracts the Lithium cost from a collect modal wave row (.cwCost).
 * Strips any injected Nexus badges or DOM decorations before reading to prevent regex pollution.
 * Works across all OGame locales via tooltip attributes, OGame loca keywords, and localized numbers.
 */
function extractWaveLithiumCost(el: HTMLElement | null | undefined): number {
  if (!el) return 0;
  // Clone element so we don't mutate the live DOM, and strip any injected Nexus badges/decorations
  const clone = el.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('.nexus-wave-msu-badge, .nexus-yield-accent, [class*="nexus-"]').forEach((b) => b.remove());

  // 0. Exact tooltip value if present on element or inner span
  const tipRaw = clone.getAttribute('data-tooltip-title') ||
                 clone.querySelector('[data-tooltip-title]')?.getAttribute('data-tooltip-title') ||
                 clone.getAttribute('title');
  if (tipRaw) {
    const tipVal = parseOgameAmount(tipRaw);
    if (tipVal > 0) return tipVal;
  }

  const rawText = clone.textContent?.trim() || '';
  if (!rawText) return 0;

  // 1. Multilingual explicit cost label (including dynamic OGame LOCA_ALL_COST / LOCA_ALL_LITHIUM)
  const locaCost = getOrionLoca('LOCA_ALL_COST').trim();
  const locaLith = getOrionLoca('LOCA_ALL_LITHIUM').trim();
  const extraKeys = [locaCost, locaLith]
    .filter(Boolean)
    .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const kwPattern = [
    ...extraKeys,
    'cost[s]?', 'kosten', 'coût[s]?', 'cout[s]?', 'coste[s]?', 'costo[s]?',
    'koszt[y]?', 'maliyet', 'стоимость', 'lithium', 'lit(?:u|io)?'
  ].join('|');
  const explicitRe = new RegExp(`(?:${kwPattern})\\D*(\\d[\\d.,'\\u00A0\\u202F ]*(?:\\s*(?:mrd|mld|bln|bn|mio|mln|mn|tsd|tys|млрд|млн|тыс|[kmb])\\.?)?)`, 'i');
  const explicitMatch = rawText.match(explicitRe);
  if (explicitMatch) {
    const val = parseOgameAmount(explicitMatch[1]);
    if (val > 0) return val;
  }

  // 2. Structured numeric amounts with thousands separators (e.g. "507,791", "1.103.755", "507 791")
  const structuredMatch = rawText.match(/\b\d{1,3}(?:[.,\u00A0\u202F ]\d{3})+\b/);
  if (structuredMatch) {
    const val = parseExactOgameInt(structuredMatch[0]);
    if (val > 1000) return val;
  }

  // 3. Localized compact units (e.g. "508k", "1.1M", "4,04m", "2.596Mn", "1,2Mrd")
  const unitVal = parseOgameAmount(rawText);
  if (unitVal > 1000) return unitVal;

  return 0;
}

/**
 * Inspects all tooltips associated with a mission ID to calculate wave requirements
 * and player stationed fleets.
 */
function parseWaveAndFleetDetails(
  missionId: string,
  cargoCaps: PlayerCargoCapabilities
): { maxWaveCargo: number; peakWaveNum: number; stationedFleet: StationedFleetInfo } {
  const lcPlayerCap = cargoCaps.lcCapacity;
  const scPlayerCap = cargoCaps.scCapacity;

  let maxWaveCargo = 0;
  let peakWaveNum = 1;

  // 1. Parse Wave Tooltips (NPC waves have base cargo: SC=5,000, LC=25,000, Probe=5, Recycler=20,000, Pathfinder=10,000, etc.)
  // Tooltips can match: incoming_<id>_shiptip_w*, upcoming_<id>_shiptip_w*, fleetTip_<id>_npc_*, fleetEvents_<id>_*
  const waveTooltips = document.querySelectorAll(
    `[id*="${missionId}"][id*="shiptip_w"], [id*="fleetTip_${missionId}_npc_"], [id*="fleetEvents_${missionId}_"]`
  );

  const waveCargoMap = new Map<number, number>();

  waveTooltips.forEach((tt) => {
    // Only parse true NPC wave tooltips — skip own, enemy, and any non-NPC fleetEventRow (e.g. ACS/allied)
    if (
      tt.id.includes('_own_') ||
      tt.id.includes('_enemy_') ||
      tt.closest('.fleetEventRow.own, .fleetEventRow.enemy') ||
      (tt.closest('.fleetEventRow') && !tt.closest('.fleetEventRow.npc'))
    ) return;

    let waveNum = 1;
    const waveMatch = tt.id.match(/shiptip_w(\d+)/i);
    if (waveMatch) {
      waveNum = parseInt(waveMatch[1], 10);
    } else {
      const h1Text = tt.querySelector('h1')?.textContent || '';
      const locaWave = getOrionLoca('LOCA_ORION_WAVE').trim();
      const escapedWave = locaWave ? locaWave.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';
      const waveH1Re = escapedWave
        ? new RegExp(`(?:${escapedWave}|wave|welle|vague|fala|oleada|ondata|val|волна|dalga|onda|vlna)\\s*(\\d+)`, 'i')
        : /(?:wave|welle|vague|fala|oleada|ondata|val|волна|dalga|onda|vlna)\s*(\d+)/i;
      const h1Match = h1Text.match(waveH1Re) || h1Text.match(/(\d+)/);
      if (h1Match) {
        waveNum = parseInt(h1Match[1], 10);
      }
    }

    let waveCargo = 0;
    const rows = tt.querySelectorAll('.fleetTooltipRow');
    rows.forEach((row) => {
      if (row.classList.contains('fleetTooltipArrival')) return;
      const countText = row.querySelector('.fleetTooltipCount')?.textContent?.trim();
      const count = cleanNumber(countText);
      if (count <= 0) return;

      const baseCargo = getShipBaseCargoFromTooltipRow(row, tt);
      waveCargo += count * baseCargo;
    });

    if (waveCargo > 0) {
      const existing = waveCargoMap.get(waveNum) || 0;
      if (waveCargo > existing) {
        waveCargoMap.set(waveNum, waveCargo);
      }
    }
  });

  waveCargoMap.forEach((cargo, wNum) => {
    if (cargo > maxWaveCargo) {
      maxWaveCargo = cargo;
      peakWaveNum = wNum;
    }
  });

  // 2. Parse Stationed / En Route Player Fleets
  let stationedSC = 0;
  let stationedLC = 0;
  let stationedOtherCapacity = 0;
  const stationedOtherShips: Record<string, number> = {};
  const playerTechMultiplier = 1 + (cargoCaps.hyperspaceTech || 0) * 0.05;

  const parsePlayerFleetRow = (row: Element, tooltipContainer?: Element | null) => {
    if (row.classList.contains('fleetTooltipArrival')) return;
    const countText = row.querySelector('.fleetTooltipCount')?.textContent?.trim();
    const count = cleanNumber(countText);
    if (count <= 0) return;

    const resolved = resolveShipFromElement(row, { tooltipContainer });
    if (!resolved) return;

    if (resolved.shipId === 202) {
      stationedSC += count;
    } else if (resolved.shipId === 203) {
      stationedLC += count;
    } else if (resolved.baseCargo > 0) {
      stationedOtherCapacity += count * Math.floor(resolved.baseCargo * playerTechMultiplier);
      const rawName = row.querySelector('.fleetTooltipName')?.textContent || '';
      const cleanLabel = normalizeShipEntityLabel(rawName) || resolved.canonicalName;
      stationedOtherShips[cleanLabel] = (stationedOtherShips[cleanLabel] || 0) + count;
    }
  };

  // Primary: Dedicated route tooltips for player's own fleets stationed or flying to the anomaly.
  const ownMapTooltips = document.querySelectorAll<HTMLElement>(`[id*="fleetTip_${missionId}_own_"]`);

  if (ownMapTooltips.length > 0) {
    ownMapTooltips.forEach((tt) => {
      if (tt.id.includes('npc') || tt.closest('.fleetEventRow.npc')) return;
      const rows = tt.querySelectorAll('.fleetTooltipRow');
      rows.forEach((row) => parsePlayerFleetRow(row, tt));
    });
  } else {
    // Secondary fallback: Parse Fleets table inside expanded details (.anomalyMissionDetails)
    const ownTableRows = document.querySelectorAll<HTMLElement>(
      `.fleetEventRow.own.holding, .fleetEventRow.own.flying, .fleetEventRow.own:not(.returning):not(.npc)`
    );

    const processedIds = new Set<string>();

    ownTableRows.forEach((rowEl) => {
      if (rowEl.classList.contains('returning') || rowEl.classList.contains('npc')) return;

      const ttEl = rowEl.querySelector<HTMLElement>(`[id*="fleetEvents_${missionId}_"]`);
      if (ttEl && !processedIds.has(ttEl.id)) {
        processedIds.add(ttEl.id);
        const rows = ttEl.querySelectorAll('.fleetTooltipRow');
        rows.forEach((row) => parsePlayerFleetRow(row, ttEl));
      }
    });
  }

  const stationedCapacity = stationedSC * scPlayerCap + stationedLC * lcPlayerCap + stationedOtherCapacity;

  return {
    maxWaveCargo,
    peakWaveNum,
    stationedFleet: {
      smallCargo: stationedSC,
      largeCargo: stationedLC,
      totalCapacity: stationedCapacity,
      otherCapacity: stationedOtherCapacity,
      otherShips: stationedOtherShips
    },
  };
}

/**
 * Resolves the destination coordinates [galaxy:system:position] for an anomaly mission card.
 * In OGame's route diagram:
 * - 1st cell (originNode / routeLabelCell:first-child) is the player's departure planet/moon.
 * - 2nd cell (deepSpaceNode / routeLabelCell:nth-child(2)) is the ANOMALY destination.
 * - 3rd cell (targetNode / routeLabelCell:nth-child(3)) is the active threat / wave info.
 */
export function extractMissionCoords(el: Element): { galaxy?: number; system?: number; position?: number } {
  // Method 1: Check the 2nd cell in .missionRouteLabels (The Anomaly Destination)
  const anomalyCell = el.querySelector('.missionRouteLabels .routeLabelCell:nth-child(2)');
  if (anomalyCell) {
    const coordsLink = anomalyCell.querySelector('a.nodeCoords, .nodeCoords');
    const text = coordsLink?.textContent?.trim() || anomalyCell.textContent || '';
    const match = text.match(/(\d+):(\d+):(\d+)/);
    if (match) {
      return {
        galaxy: parseInt(match[1], 10),
        system: parseInt(match[2], 10),
        position: parseInt(match[3], 10),
      };
    }
  }

  // Method 2: Check all .routeLabelCell elements by array index (index 1 is the 2nd cell)
  const routeLabelCells = el.querySelectorAll('.missionRouteLabels .routeLabelCell');
  if (routeLabelCells.length >= 2) {
    const coordsLink = routeLabelCells[1].querySelector('a.nodeCoords, .nodeCoords');
    const text = coordsLink?.textContent?.trim() || routeLabelCells[1].textContent || '';
    const match = text.match(/(\d+):(\d+):(\d+)/);
    if (match) {
      return {
        galaxy: parseInt(match[1], 10),
        system: parseInt(match[2], 10),
        position: parseInt(match[3], 10),
      };
    }
  }

  // Method 3: Check deepSpaceNode or routeNode 2nd child in the route graphics
  const deepSpace = el.querySelector('.routeNode.deepSpaceNode, .routeNode:nth-child(2)');
  if (deepSpace) {
    const rawAttr =
      (deepSpace.getAttribute('title') || '') +
      ' ' +
      (deepSpace.getAttribute('data-tooltip-title') || '') +
      ' ' +
      (deepSpace.getAttribute('onclick') || '');
    const match = rawAttr.match(/(\d+):(\d+):(\d+)/);
    if (match) {
      return {
        galaxy: parseInt(match[1], 10),
        system: parseInt(match[2], 10),
        position: parseInt(match[3], 10),
      };
    }
  }

  // Method 4: Scan distinct coordinates across native card content (excluding nexus injected markup)
  const cleanClone = el.cloneNode(true) as HTMLElement;
  cleanClone
    .querySelectorAll(
      '.nexus-mission-intel-bar, .nexus-native-advisory-section, .nexus-tag, a[href*="fleetdispatch"]'
    )
    .forEach((n) => n.remove());
  const allText = cleanClone.textContent || '';
  const distinctMatches: Array<{ galaxy: number; system: number; position: number }> = [];
  const seen = new Set<string>();
  for (const m of allText.matchAll(/(\d+):(\d+):(\d+)/g)) {
    const key = `${m[1]}:${m[2]}:${m[3]}`;
    if (!seen.has(key)) {
      seen.add(key);
      distinctMatches.push({
        galaxy: parseInt(m[1], 10),
        system: parseInt(m[2], 10),
        position: parseInt(m[3], 10),
      });
    }
  }

  // Index 0 is origin, Index 1 is the anomaly destination
  if (distinctMatches.length >= 2) {
    return distinctMatches[1];
  } else if (distinctMatches.length === 1) {
    return distinctMatches[0];
  }

  return {};
}

/**
 * Builds the generic fleet dispatch URL for an anomaly destination with pre-filled ships.
 * Compatible with any OGame universe (e.g. s808-en.ogame.gameforge.com).
 * Mission type for anomalies is 14; Target type is 4 (Anomaly body).
 * Supports single ship (shipId, amount) or multiple ships (Record<number, number>).
 * Never includes `cp` (planet switching) per OGame Origin rules — always dispatches from the active planet/moon.
 */
export function buildAnomalyFleetDispatchUrl(
  coords: { galaxy?: number; system?: number; position?: number },
  shipIdOrShips: number | Record<number, number>,
  amount?: number,
  holdTime?: number
): string {
  const host = window.location.host;
  const params = new URLSearchParams();
  params.set('page', 'ingame');
  params.set('component', 'fleetdispatch');
  if (coords.galaxy) params.set('galaxy', String(coords.galaxy));
  if (coords.system) params.set('system', String(coords.system));
  if (coords.position) params.set('position', String(coords.position));
  params.set('type', '4');
  params.set('mission', '14');

  if (typeof shipIdOrShips === 'number') {
    if (amount !== undefined && amount > 0) {
      params.set(`am${shipIdOrShips}`, String(amount));
    }
  } else if (shipIdOrShips && typeof shipIdOrShips === 'object') {
    for (const [sId, amt] of Object.entries(shipIdOrShips)) {
      const parsedAmt = typeof amt === 'number' ? amt : parseInt(String(amt), 10);
      if (!isNaN(parsedAmt) && parsedAmt > 0) {
        params.set(`am${sId}`, String(parsedAmt));
      }
    }
  }

  if (typeof holdTime === 'number' && holdTime > 0) {
    params.set('holdtime', String(holdTime));
  }

  return `https://${host}/game/index.php?${params.toString()}`;
}

/**
 * Dispatches the player to the fleet dispatch screen with pre-filled ships and coordinates.
 * Persists payload in sessionStorage as fallback and navigates to the generic URL.
 * Supports single ship dispatch (coords, 203, neededLC) or multi-ship dispatch (coords, ships, planetId).
 */
export function dispatchFleetToAnomaly(
  coords: { galaxy?: number; system?: number; position?: number },
  shipIdOrShips: number | Record<number, number>,
  amount?: number,
  holdTime?: number,
  anomalyDurationSeconds?: number
): void {
  const shipsMap: Record<number, number> = {};

  if (typeof shipIdOrShips === 'number') {
    if (typeof amount === 'number' && amount > 0) {
      shipsMap[shipIdOrShips] = amount;
    }
  } else if (shipIdOrShips && typeof shipIdOrShips === 'object') {
    for (const [idStr, val] of Object.entries(shipIdOrShips)) {
      const amt = Number(val);
      const sid = parseInt(idStr, 10);
      if (!isNaN(sid) && !isNaN(amt) && amt > 0) {
        shipsMap[sid] = amt;
      }
    }
  }

  const primaryShipId = typeof shipIdOrShips === 'number' ? shipIdOrShips : (Object.keys(shipsMap).map(Number)[0] || 0);
  const primaryAmount = typeof shipIdOrShips === 'number' && typeof amount === 'number'
    ? amount
    : (Object.values(shipsMap)[0] || 0);

  try {
    sessionStorage.setItem(
      'ognexus_orion_auto_fleet',
      JSON.stringify({
        galaxy: coords.galaxy,
        system: coords.system,
        position: coords.position,
        type: 4,
        mission: 14,
        ships: shipsMap,
        shipId: primaryShipId,
        amount: primaryAmount,
        ...(typeof holdTime === 'number' && holdTime > 0 ? { holdTime } : {}),
        ...(typeof anomalyDurationSeconds === 'number' && anomalyDurationSeconds > 0
          ? { anomalyDurationSeconds }
          : {}),
        timestamp: Date.now(),
      })
    );
  } catch (err) {
    console.debug('[OGameNexus Orion] Failed to set auto fleet sessionStorage:', err);
  }

  const targetUrl = buildAnomalyFleetDispatchUrl(coords, shipsMap, undefined, holdTime);
  window.location.href = targetUrl;
}

/**
 * Convenience helper to dispatch multiple ships to an anomaly from the currently active planet/moon.
 */
export function dispatchMultiFleetToAnomaly(
  coords: { galaxy?: number; system?: number; position?: number },
  ships: Record<number, number>,
  holdTime?: number,
  anomalyDurationSeconds?: number
): void {
  dispatchFleetToAnomaly(coords, ships, undefined, holdTime, anomalyDurationSeconds);
}

let cargoDispatchInFlight = false;

/**
 * Dispatches Large Cargo (203) or Small Cargo (202) to a delivery anomaly with
 * automatic holding time selection matching the Combat Sim calculation:
 *   flightSeconds + holdHours * 3600 >= liveAnomalyDurationSeconds + 30s
 * Also passes liveAnomalyDurationSeconds so fleet2 refines against OGame's live fleetDispatcher.
 */
async function dispatchCargoToAnomalyWithHoldTime(
  missionEl: HTMLElement,
  missionId: string,
  coords: { galaxy?: number; system?: number; position?: number },
  shipId: number,
  amount: number
): Promise<void> {
  if (cargoDispatchInFlight) return;
  cargoDispatchInFlight = true;
  try {
    const liveDespawnSeconds = extractAnomalyDespawnSeconds(missionEl, missionId) || 0;
    const originCoordsStr =
      document.querySelector('meta[name="ogame-planet-coordinates"]')?.getAttribute('content') || '';

    let flightSeconds = 0;
    if (liveDespawnSeconds > 0 && originCoordsStr) {
      try {
        const [profile, lfBonuses] = await Promise.all([
          getPlayerCombatProfile(),
          calculatePlayerLifeformShipBonuses(),
        ]);
        flightSeconds = computeAnomalyFlightSeconds(
          originCoordsStr,
          coords,
          { [shipId]: amount },
          profile,
          lfBonuses
        );
      } catch {
        flightSeconds = 0;
      }
    }

    const chosenHoldTime =
      liveDespawnSeconds > 0
        ? computeRecommendedHoldTime([], new Set(), flightSeconds / 3600, liveDespawnSeconds)
        : undefined;

    dispatchFleetToAnomaly(
      coords,
      shipId,
      amount,
      chosenHoldTime,
      liveDespawnSeconds > 0 ? liveDespawnSeconds : undefined
    );
  } finally {
    cargoDispatchInFlight = false;
  }
}

/**
 * Extracts all core parameters from a mission card DOM element.
 */
function parseMissionElement(el: HTMLElement, cargoCaps: PlayerCargoCapabilities): OrionMissionData | null {
  let missionId = el.getAttribute('data-space-object-id') || el.dataset.spaceObjectId || el.querySelector('[data-space-object-id]')?.getAttribute('data-space-object-id');
  if (!missionId) {
    const targetUrl = el.querySelector('[data-target*="spaceObjectId="]')?.getAttribute('data-target') ||
                      el.querySelector('[data-target*="target="]')?.getAttribute('data-target') || '';
    const matchId = targetUrl.match(/[?&](?:spaceObjectId|target)=(\d+)/);
    if (matchId) missionId = matchId[1];
  }
  if (!missionId) return null;

  // 1. Mission Name parsing: check title selectors first, only fall back to route label if non-generic
  const titleCandidates = [
    el.querySelector('.missionDetailsTitle .missionNameText')?.textContent?.trim(),
    el.querySelector('.missionDetailsTitle input.missionNameInput')?.getAttribute('value')?.trim(),
    el.querySelector('.missionNameText')?.textContent?.trim(),
    el.querySelector('.missionRouteLabels .routeLabelCell:nth-child(2) .nodeLabel')?.textContent?.trim(),
  ].filter((v): v is string => Boolean(v));

  let rawName =
    titleCandidates.find((c) => Boolean(resolveCanonicalOrionMissionName(c))) ||
    titleCandidates.find((c) => !isGenericOrionMissionName(c)) ||
    'Anomaly Mission';

  // 2. Subtitle Tag Inspection (PvE vs PvP, Combat vs Delivery)
  // Gameforge renders text in subtitle icons: <span class="scannerResultTypeIcon pve titleTypeIcon">PvE</span>
  // Note: Gameforge reuses .pvp class on Combat tags for red styling, so we check PvP/PvE first,
  // then treat .delivery as Delivery and any non-PvP/PvE .pvp/.combat badge as Combat (works in all languages!).
  const subtitleSpans = el.querySelectorAll<HTMLElement>('.missionDetailsSubtitle .titleTypeIcon, .missionDetailsSubtitle .scannerResultTypeIcon');
  let environment: 'pve' | 'pvp' = 'pve';
  let category: 'delivery' | 'combat' | 'other' = 'other';
  let foundCategoryInSubtitle = false;
  let foundEnvInSubtitle = false;

  const locaPvp = getOrionLoca('LOCA_ALL_PVP').toLowerCase();
  const locaPve = getOrionLoca('LOCA_ALL_PVE').toLowerCase();
  const locaDelivery = getOrionLoca('LOCA_ORION_DELIVERY').toLowerCase();
  const locaCombat = (getOrionLoca('LOCA_ORION_COMBAT') || getOrionLoca('LOCA_ALL_COMBAT')).toLowerCase();

  subtitleSpans.forEach((span) => {
    if (span.classList.contains('nexus-tag')) return;

    const txt = span.textContent?.trim().toLowerCase() || '';
    const isPvpText = txt === 'pvp' || (!!locaPvp && txt === locaPvp);
    const isPveText = txt === 'pve' || (!!locaPve && txt === locaPve);

    if (isPvpText) {
      environment = 'pvp';
      foundEnvInSubtitle = true;
    } else if (isPveText || span.classList.contains('pve')) {
      environment = 'pve';
      foundEnvInSubtitle = true;
    } else if (span.classList.contains('delivery') || txt === 'delivery' || (!!locaDelivery && txt === locaDelivery)) {
      category = 'delivery';
      foundCategoryInSubtitle = true;
    } else if (span.classList.contains('combat') || span.classList.contains('pvp') || txt === 'combat' || (!!locaCombat && txt === locaCombat)) {
      category = 'combat';
      foundCategoryInSubtitle = true;
    }
  });

  // Fallbacks if not explicitly found in subtitle badges
  if (!foundCategoryInSubtitle) {
    const canonicalFromName = resolveCanonicalOrionMissionName(rawName);
    const canonMeta = canonicalFromName ? ORION_MISSION_MULTIPLIERS[canonicalFromName] : undefined;
    const lowerName = rawName.toLowerCase();
    if (canonMeta) {
      category = canonMeta.isDelivery ? 'delivery' : 'combat';
    } else if (lowerName.includes('delivery') || (!!locaDelivery && lowerName.includes(locaDelivery))) {
      category = 'delivery';
    } else if (
      lowerName.includes('rescue') ||
      lowerName.includes('combat') ||
      lowerName.includes('resource:') ||
      lowerName.includes('encounter') ||
      lowerName.includes('defend') ||
      lowerName.includes('chaos') ||
      !!el.querySelector('.waveSimButton, [onclick*="combatsim"], .waveMissionIcon.combat')
    ) {
      category = 'combat';
    } else if (el.classList.contains('combat')) {
      category = 'combat';
    } else if (el.classList.contains('delivery')) {
      category = 'delivery';
    }
  }

  if (!foundEnvInSubtitle) {
    if (el.classList.contains('pve') || !!el.querySelector('.scannerResultTypeIcon.pve')) {
      environment = 'pve';
    } else if (el.classList.contains('pvp') && !el.querySelector('.scannerResultTypeIcon.pve')) {
      environment = 'pvp';
    }
  }

  // Level (locale-safe: works for "Level 367", "Poziom 629", "Niveau 667", "Stufe 500", etc.)
  const levelEl = el.querySelector('.missionLevel');
  const level = parseExactOgameInt(levelEl?.textContent);

  // Star Rating
  const starsCount = el.querySelectorAll('.missionDifficultyStars img').length;

  // Waves count (e.g. Wave: 1 / 5 or from incoming_${missionId}_w*)
  const waveInfo = parseWaveNumberFromElement(el, missionId);
  const currentWave = waveInfo.activeWave;
  const totalWaves = Math.max(waveInfo.totalWaves, 1);

  // Lithium Cost & Yield calculation
  const totalLithiumCost = parseMissionLithiumCost(el);
  const collectSub = el.querySelector('.collectRewards .btnSub, .actionCenter .btnSub');
  const collectCost = parseOgameAmount(
    collectSub?.getAttribute('data-tooltip-title') ||
    collectSub?.getAttribute('title') ||
    collectSub?.textContent
  );

  // Rewards & MSU conversion
  const wonCell = el.querySelector<HTMLElement>('.rewardsCell');
  const wonList = wonCell ? wonCell.querySelectorAll<HTMLElement>('.rewardLine') : null;
  const hasActiveWonRewards =
    wonList &&
    wonList.length > 0 &&
    Array.from(wonList).some((l) => !isRewardLineEmpty(l));

  const rewards = parseMissionRewards(el);

  // Extract possible rewards pool (even if active won rewards exist in wonCell)
  let possibleRewards = rewards;
  if (hasActiveWonRewards) {
    const possibleCell = el.querySelector<HTMLElement>('.possibleRewardsList, .possibleRewardsCell');
    if (possibleCell && possibleCell.querySelectorAll('.rewardLine').length > 0) {
      possibleRewards = parseMissionRewards(possibleCell);
    }
  }

  const extras = parseScannedExtras(el);
  const rawShipText = extras.shipAmount ||
    (possibleRewards.items || []).filter((it) => /ship|vessel|fighter|cruiser|battleship|battlecruiser|bomber|destroyer|deathstar|reaper|pathfinder/i.test(it)).join('; ') ||
    (extras.hasShips ? 'Random Ships' : '');
  const shipsText = cleanRewardString(rawShipText);

  const budget = calculateAnomalyShipBudget({
    name: rawName,
    level,
    stars: starsCount,
    category,
    environment,
    waves: totalWaves,
    lithiumCost: totalLithiumCost,
    rewards: possibleRewards,
    shipsText,
    hasShips: extras.hasShips || !!shipsText,
    hasArtifacts: extras.hasArtifacts,
    hasExperience: extras.hasExperience,
    artifactAmount: extras.artifactAmount,
    experienceAmount: extras.experienceAmount,
    hasPremiumItem: extras.hasPremiumItem,
    economySpeed: cachedPlayerClassIntel.universeSpeed,
  });

  const isCompletedCard = !!el.querySelector('.missionCompleted');
  const completedTimerEl = el.querySelector<HTMLElement>('.missionCompletedTimer, [id^="rewardTimer_"]');
  const despawnSeconds = completedTimerEl ? parseInt(completedTimerEl.getAttribute('data-seconds') || '0', 10) : undefined;

  let completionLithiumCost: number | undefined;
  const completedCost = el.querySelector('.missionCompletedCost');
  if (completedCost) {
    const rawCompletedCost =
      completedCost.getAttribute('data-tooltip-title') ||
      completedCost.querySelector('[data-tooltip-title]')?.getAttribute('data-tooltip-title') ||
      completedCost.getAttribute('title') ||
      completedCost.textContent;
    const match = rawCompletedCost?.match(/costs?:\s*([\d.,' \u00A0\u202F]+(?:\s*(?:mrd|mld|bn|mio|mln|mn|k|m|b)\.?)?)/i) ||
                  rawCompletedCost?.match(/([\d.,' \u00A0\u202F]+(?:\s*(?:mrd|mld|bn|mio|mln|mn|k|m|b)\.?)?)/i);
    const val = parseOgameAmount(match ? match[1] : rawCompletedCost);
    if (val > 0) completionLithiumCost = val;
  }

  const totalPossibleMsu = budget.totalEffectiveMsu;
  const shipBudgetMsu = budget.shipBudgetMsu;
  const missionRewardsMsu = hasActiveWonRewards ? rewards.msu : totalPossibleMsu;

  // Standard OGame MSU: 1 M : 1.5 C : 3.0 D (3:2:1 standard)
  const ecoSpeed = Math.max(1, cachedPlayerClassIntel.universeSpeed || 1);
  const minYieldClamp = 0.005 * ecoSpeed;
  const maxYieldClamp = 100.0 * ecoSpeed;
  let efficiencyRatio = 0;
  const effectiveWonLithiumCost = collectCost > 0
    ? collectCost
    : (isCompletedCard ? (completionLithiumCost || totalLithiumCost) : 0);

  if (hasActiveWonRewards && effectiveWonLithiumCost > 0 && rewards.msu > 0) {
    // Completed wave(s) or completed card with won rewards: measure exact yield (won MSU / claim Lithium)
    const rawRatio = rewards.msu / effectiveWonLithiumCost;
    if (isFinite(rawRatio) && rawRatio >= minYieldClamp && rawRatio <= maxYieldClamp) {
      efficiencyRatio = rawRatio;
    }
  } else if (totalLithiumCost > 0 && totalPossibleMsu > 0) {
    // Otherwise measure overall mission yield (including ship valuation)
    const rawRatio = totalPossibleMsu / totalLithiumCost;
    if (isFinite(rawRatio) && rawRatio >= minYieldClamp && rawRatio <= maxYieldClamp) {
      efficiencyRatio = rawRatio;
    }
  }

  // Parse Waves & Stationed Fleet
  const { maxWaveCargo, peakWaveNum, stationedFleet } = parseWaveAndFleetDetails(missionId, cargoCaps);

  // Target coordinates parsing
  const targetCoords = extractMissionCoords(el);
  const galaxy = targetCoords.galaxy;
  const system = targetCoords.system;
  const position = targetCoords.position;

  return {
    id: missionId,
    name: rawName,
    level,
    stars: starsCount,
    category,
    environment,
    currentWave: isCompletedCard ? totalWaves : currentWave,
    totalWaves,
    lithiumCost: hasActiveWonRewards && effectiveWonLithiumCost > 0 ? effectiveWonLithiumCost : totalLithiumCost,
    rewardsMsu: missionRewardsMsu,
    totalPossibleMsu,
    shipBudgetMsu,
    rewardSummaryText: rewards.summaryText,
    efficiencyRatio,
    maxWaveCargo,
    peakWaveNum,
    stationedFleet,
    galaxy,
    system,
    position,
    isCompletedCard,
    despawnSeconds,
    completionLithiumCost
  };
}

interface MissionRewardDetail {
  name: string;
  amountText: string;
  iconHtml: string;
  color: string;
}

let activeRewardsTooltip: HTMLElement | null = null;

function hideRewardsTooltip(): void {
  if (activeRewardsTooltip) {
    activeRewardsTooltip.remove();
    activeRewardsTooltip = null;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('scroll', hideRewardsTooltip, { passive: true });
}

function positionRewardsTooltip(e: MouseEvent, tip: HTMLElement): void {
  const pad = 14;
  let x = e.clientX + pad;
  let y = e.clientY + pad;
  const rect = tip.getBoundingClientRect();
  if (x + rect.width > window.innerWidth - 10) {
    x = e.clientX - rect.width - pad;
  }
  if (y + rect.height > window.innerHeight - 10) {
    y = e.clientY - rect.height - pad;
  }
  tip.style.left = `${Math.max(10, x)}px`;
  tip.style.top = `${Math.max(10, y)}px`;
}

const ICON_REWARD_POOL_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><polyline points="3.29 7 12 12 20.71 7"/><line x1="12" y1="22" x2="12" y2="12"/></svg>`;

const ICON_CLAIMED_REWARDS_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m16 16 2 2 4-4"/><path d="M21 10V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l2-1.14"/><path d="m7.5 4.27 9 5.15"/><polyline points="3.29 7 12 12 20.71 7"/><line x1="12" y1="22" x2="12" y2="12"/></svg>`;

const ICON_WAVE_SIM_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="14.5 17.5 3 6 3 3 6 3 17.5 14.5"/><line x1="13" y1="19" x2="19" y2="13"/><line x1="16" y1="16" x2="20" y2="20"/><line x1="19" y1="21" x2="21" y2="19"/><polyline points="14.5 6.5 18 3 21 3 21 6 17.5 9.5"/><line x1="5" y1="14" x2="9" y2="18"/><line x1="7" y1="17" x2="4" y2="20"/><line x1="3" y1="19" x2="5" y2="21"/></svg>`;

function showRewardPoolTooltip(e: MouseEvent, el: HTMLElement, mission: OrionMissionData): void {
  hideRewardsTooltip();

  const details = extractPossibleRewardDetails(el, mission);
  const totalMsu = mission.totalPossibleMsu || mission.rewardsMsu;

  const tip = document.createElement('div');
  tip.id = 'nexus-floating-rewards-tooltip';
  tip.className = 'nexus-floating-rewards-tooltip';

  let rowsHtml = '';
  details.forEach((d) => {
    rowsHtml += `
      <div class="nexus-reward-row" style="display: flex !important; align-items: center !important; justify-content: space-between !important; gap: 14px !important; white-space: nowrap !important; line-height: 22px !important;">
        <div class="nexus-reward-left" style="display: inline-flex !important; align-items: center !important; gap: 6px !important; flex-shrink: 0 !important;">
          ${d.iconHtml}
          <span class="nexus-reward-name" style="color: #cbd5e1; font-weight: 600; font-size: 11px;">${d.name}</span>
        </div>
        <span class="nexus-reward-amount" style="color: ${d.color}; font-weight: 700; font-family: monospace, sans-serif; font-size: 11px; white-space: nowrap !important; margin-left: auto !important; text-align: right !important;">${d.amountText}</span>
      </div>
    `;
  });

  const msuBadge = totalMsu > 0
    ? `<span style="margin-left: auto; font-size: 10px; color: #fbbf24; font-weight: 700; background: rgba(245, 158, 11, 0.15); padding: 1px 5px; border-radius: 3px; border: 1px solid rgba(245, 158, 11, 0.35);">${formatHuman(totalMsu)} MSU</span>`
    : '';

  tip.innerHTML = `
    <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 7px; padding-bottom: 5px; border-bottom: 1px solid rgba(255, 255, 255, 0.1);">
      <span style="color: #fbbf24; display: flex; align-items: center;">${ICON_REWARD_POOL_SVG}</span>
      <span style="font-weight: 700; color: #e2e8f0; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em;">Reward Pool</span>
      ${msuBadge}
    </div>
    <div style="display: flex; flex-direction: column; gap: 5px;">
      ${rowsHtml || '<span style="color: #94a3b8; font-size: 11px;">No rewards detected</span>'}
    </div>
  `;

  document.body.appendChild(tip);
  activeRewardsTooltip = tip;

  positionRewardsTooltip(e, tip);
}

let activeClaimedTooltipRequestId = 0;

async function showClaimedRewardsTooltip(e: MouseEvent, el: HTMLElement, mission: OrionMissionData): Promise<void> {
  const reqId = ++activeClaimedTooltipRequestId;
  hideRewardsTooltip();

  const cumul = await extractClaimedRewardData(el, mission);

  // If another hover triggered or mouse already left the button, abandon render
  if (reqId !== activeClaimedTooltipRequestId) return;
  const btn = el.querySelector<HTMLElement>('.nexus-btn-claimed-rewards');
  if (btn && !btn.matches(':hover')) return;

  const totalMsu = cumul.totalMsu;
  const msuFormatted = totalMsu > 0 ? formatHuman(totalMsu) : '0';
  const metalFormatted = formatHuman(cumul.totalMetal);
  const crystalFormatted = formatHuman(cumul.totalCrystal);
  const deutFormatted = formatHuman(cumul.totalDeut);
  const artifactsFormatted = cumul.artifacts > 0 ? cumul.artifacts.toLocaleString() : '0';
  const lfXpFormatted = cumul.lifeformXp > 0 ? formatHuman(cumul.lifeformXp) : '0';

  const msuTitle = `Total Valuation: ${totalMsu.toLocaleString()} MSU (3:2:1 Trade Standard)\n• Raw Resources: ${formatHuman(cumul.rawMetal * 1.0 + cumul.rawCrystal * 1.5 + cumul.rawDeut * 3.0)} MSU\n• Ship Fleet: ${formatHuman(cumul.shipMsu)} MSU`;
  const metalTitle = `Total Metal: ${cumul.totalMetal.toLocaleString()}\n• Raw Metal: ${cumul.rawMetal.toLocaleString()}\n• Ship Construction Metal: ${cumul.shipMetal.toLocaleString()}`;
  const crystalTitle = `Total Crystal: ${cumul.totalCrystal.toLocaleString()}\n• Raw Crystal: ${cumul.rawCrystal.toLocaleString()}\n• Ship Construction Crystal: ${cumul.shipCrystal.toLocaleString()}`;
  const deutTitle = `Total Deuterium: ${cumul.totalDeut.toLocaleString()}\n• Raw Deuterium: ${cumul.rawDeut.toLocaleString()}\n• Ship Construction Deut: ${cumul.shipDeut.toLocaleString()}`;
  const artTitle = cumul.artifacts > 0 ? `Artifacts: ${cumul.artifacts.toLocaleString()}` : 'No artifacts found in waves';
  const xpTitle = cumul.lifeformXp > 0 ? `Lifeform XP: ${cumul.lifeformXp.toLocaleString()}` : 'No Lifeform XP found in waves';

  let shipsHtml = '';
  // Normalize and group ships by canonical name
  const canonicalShips: Record<string, number> = {};
  for (const [rawKey, count] of Object.entries(cumul.ships)) {
    if (count <= 0) continue;
    const attr = getShipIconAttribute(rawKey);
    const canon = ICON_ATTR_TO_SHIP[attr] || rawKey.toLowerCase().trim();
    canonicalShips[canon] = (canonicalShips[canon] || 0) + count;
  }

  const shipEntries = Object.entries(canonicalShips).filter(([_, count]) => count > 0);
  if (shipEntries.length > 0) {
    shipEntries.sort((a, b) => {
      const idxA = SHIP_CANONICAL_ORDER.indexOf(a[0].toLowerCase());
      const idxB = SHIP_CANONICAL_ORDER.indexOf(b[0].toLowerCase());
      return (idxA !== -1 ? idxA : 99) - (idxB !== -1 ? idxB : 99);
    });

    const totalShipsCount = shipEntries.reduce((sum, [_, count]) => sum + count, 0);
    const shipCells = shipEntries.map(([shipName, count]) => {
      const iconAttr = getShipIconAttribute(shipName);
      const dispName = getShipDisplayName(shipName);
      return `
        <div class="nexus-claimed-ship-cell nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="${escapeHtml(dispName)} | ${count.toLocaleString()} vessels recovered">
          <technology-icon regular="" ${iconAttr}="" sq20=""></technology-icon>
          <span class="nexus-ship-count">${count.toLocaleString()}</span>
        </div>
      `;
    }).join('');

    shipsHtml = `
      <div class="nexus-claimed-ships-container">
        <div class="nexus-claimed-ships-header">
          <span>Claimed Ships</span>
          <span style="color: #38bdf8 !important; font-size: 9.5px !important; font-weight: 600 !important;">${totalShipsCount.toLocaleString()} Total</span>
        </div>
        <div class="nexus-claimed-ships-grid">
          ${shipCells}
        </div>
      </div>
    `;
  }

  const hasAnyClaimed = totalMsu > 0 || cumul.artifacts > 0 || cumul.lifeformXp > 0 || shipEntries.length > 0;
  const noRewardsNote = !hasAnyClaimed
    ? `<div style="text-align: center; color: #64748b; font-size: 10px; margin-top: 6px; font-style: italic;">No rewards claimed yet from active waves</div>`
    : '';

  const hasCollectAction = hasActiveCollectRewardsButton(el);
  const confirmedWaves = (cumul.dbMission?.waves || []).filter(
    (w) => w.claimMethod === 'modal_confirmation' || (!hasCollectAction && (w.lithiumCost || 0) > 0)
  );
  const completedWavesCount = confirmedWaves.length;
  const totalWaves = Math.max(mission.totalWaves || cumul.dbMission?.totalWaves || 1, 1);
  const currentWave = mission.currentWave || cumul.dbMission?.currentWave || 1;
  const hasActiveWaveElement = !!(
    el.querySelector('.routeNode.deepSpaceNode') ||
    el.querySelector('.nodeWave') ||
    el.querySelector('[id^="npcTimer_"]') ||
    el.querySelector('.actionRight button.primaryAction')
  );

  const isTrulyCompleted = (mission.isCompletedCard ||
    (cumul.dbMission?.status === 'completed' && !hasActiveWaveElement) ||
    (completedWavesCount >= totalWaves && totalWaves >= 1 && !hasActiveWaveElement)) && !hasCollectAction;

  let waveLabel: string;
  let wavesDoneCount = 0;
  if (isTrulyCompleted) {
    waveLabel = 'All Waves Completed';
    wavesDoneCount = totalWaves;
  } else if (totalWaves > 1) {
    wavesDoneCount = Math.min(totalWaves - 1, completedWavesCount);
    waveLabel = `Wave ${wavesDoneCount} / ${totalWaves}`;
  } else {
    wavesDoneCount = completedWavesCount > 0 ? 1 : 0;
    waveLabel = completedWavesCount > 0 ? 'Wave 1 / 1' : 'Wave 0 / 1';
  }

  // Calculate claimed Lithium fuel spent across confirmed waves
  const collectSub = el.querySelector('.collectRewards .btnSub, .actionCenter .btnSub, [class*="collect"] .btnSub');
  const activeCollectCost = parseOgameAmount(collectSub?.textContent);

  const canonicalWaveCost =
    confirmedWaves.find((w) => (w.lithiumCost || 0) >= 1000)?.lithiumCost ||
    (cumul.dbMission?.waves || []).find((w) => (w.lithiumCost || 0) >= 1000)?.lithiumCost ||
    (activeCollectCost >= 1000 ? activeCollectCost : 0) ||
    (cumul.dbMission?.completionLithiumCost && totalWaves > 0 ? Math.round(cumul.dbMission.completionLithiumCost / totalWaves) : 0) ||
    (cumul.dbMission?.totalLithiumBudget && totalWaves > 0 ? Math.round(cumul.dbMission.totalLithiumBudget / totalWaves) : 0) ||
    (mission.lithiumCost > 0 && totalWaves > 0 ? (totalWaves > 1 && mission.lithiumCost > 10000000 ? Math.round(mission.lithiumCost / totalWaves) : mission.lithiumCost) : 0);

  let claimedLithium = cumul.claimedLithium || 0;
  if (claimedLithium === 0 && confirmedWaves.length > 0) {
    claimedLithium = confirmedWaves.reduce((sum, w) => {
      const c = (w.lithiumCost && w.lithiumCost >= 1000) ? w.lithiumCost : canonicalWaveCost;
      return sum + c;
    }, 0);
  }

  if (cumul.dbMission?.totalClaimedLithium && cumul.dbMission.totalClaimedLithium > claimedLithium) {
    claimedLithium = cumul.dbMission.totalClaimedLithium;
  }

  if (claimedLithium === 0 && wavesDoneCount > 0 && canonicalWaveCost > 0) {
    claimedLithium = wavesDoneCount * canonicalWaveCost;
  }

  // Compute claimed yield ratio: (MSU Claimed / Lithium)
  let claimedYield = (claimedLithium > 0 && totalMsu > 0) ? (totalMsu / claimedLithium) : 0;
  if (claimedYield === 0 && totalMsu > 0 && mission.efficiencyRatio > 0) {
    claimedYield = mission.efficiencyRatio;
  }

  const yieldBadgeText = claimedYield > 0 ? `${claimedYield.toFixed(1)} MSU / Lithium` : '0.0 MSU / Lithium';
  const yieldTooltipTitle = `Claimed Yield | ${totalMsu > 0 ? `+${formatHuman(totalMsu)} MSU Claimed` : '0 MSU'}${claimedLithium > 0 ? ` vs ${formatHuman(claimedLithium)} Lithium spent` : ''} (${claimedYield > 0 ? `${claimedYield.toFixed(1)} MSU per Lithium` : '0.0'})`;

  // Pending collection notice
  let pendingNoticeHtml = '';
  if (hasCollectAction) {
    const pendingWaveNum = currentWave > 1 ? currentWave - 1 : currentWave;
    pendingNoticeHtml = `
      <div style="margin-top: 8px; padding: 5px 8px; background: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.28); border-radius: 4px; display: flex; align-items: center; justify-content: space-between; gap: 6px;">
        <div style="display: flex; align-items: center; gap: 5px;">
          <span style="font-size: 11px;">⏳</span>
          <span style="font-size: 10px; color: #fbbf24; font-weight: 700;">Wave ${pendingWaveNum} Awaiting Collection</span>
        </div>
        ${activeCollectCost > 0 ? `<span style="font-size: 9.5px; color: #cbd5e1; font-family: monospace; font-weight: 600;">${formatHuman(activeCollectCost)} Lithium</span>` : ''}
      </div>
    `;
  }

  const tip = document.createElement('div');
  tip.id = 'nexus-floating-rewards-tooltip';
  tip.className = 'nexus-floating-rewards-tooltip nexus-claimed-floating-tooltip';
  tip.innerHTML = `
    <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; padding-bottom: 6px; border-bottom: 1px solid rgba(255, 255, 255, 0.12);">
      <div style="display: flex; align-items: center; gap: 6px;">
        <span style="color: #34d399; display: flex; align-items: center;">${ICON_CLAIMED_REWARDS_SVG}</span>
        <span style="font-weight: 700; color: #e2e8f0; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em;">Claimed Rewards</span>
        <span style="font-size: 10px; color: #94a3b8; font-weight: 600;">(${waveLabel})</span>
      </div>
      <span class="nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="${escapeHtml(yieldTooltipTitle)}" title="${escapeHtml(yieldTooltipTitle)}" style="font-size: 10px; color: #34d399; font-weight: 700; background: rgba(16, 185, 129, 0.15); padding: 1px 6px; border-radius: 3px; border: 1px solid rgba(16, 185, 129, 0.35); white-space: nowrap;">${yieldBadgeText}</span>
    </div>

    <div class="nexus-mission-rewards-summary" style="margin: 0 !important; background: transparent !important; border: none !important; padding: 0 !important;">
      <div class="nexus-rsc-tile msu nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="${escapeHtml(msuTitle)}">
        <div class="nexus-rsc-icon-wrap">
          <span class="nexus-msu-icon">MSU</span>
        </div>
        <span class="nexus-rsc-amount text-emerald">${msuFormatted}</span>
      </div>
      <div class="nexus-rsc-tile metal nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="${escapeHtml(metalTitle)}">
        <div class="nexus-rsc-icon-wrap">
          <resource-icon class="metal"></resource-icon>
        </div>
        <span class="nexus-rsc-amount text-metal">${metalFormatted}</span>
      </div>
      <div class="nexus-rsc-tile crystal nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="${escapeHtml(crystalTitle)}">
        <div class="nexus-rsc-icon-wrap">
          <resource-icon class="crystal"></resource-icon>
        </div>
        <span class="nexus-rsc-amount text-crystal">${crystalFormatted}</span>
      </div>
      <div class="nexus-rsc-tile deut nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="${escapeHtml(deutTitle)}">
        <div class="nexus-rsc-icon-wrap">
          <resource-icon class="deuterium"></resource-icon>
        </div>
        <span class="nexus-rsc-amount text-deut">${deutFormatted}</span>
      </div>
      <div class="nexus-rsc-tile artifacts nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="${escapeHtml(artTitle)}">
        <div class="nexus-rsc-icon-wrap">
          <resource-icon class="artifact"></resource-icon>
        </div>
        <span class="nexus-rsc-amount text-artifact">${artifactsFormatted}</span>
      </div>
      <div class="nexus-rsc-tile lifeform nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="${escapeHtml(xpTitle)}">
        <div class="nexus-rsc-icon-wrap">
          <resource-icon class="speciesExperience"></resource-icon>
        </div>
        <span class="nexus-rsc-amount text-experience">${lfXpFormatted}</span>
      </div>
    </div>
    ${shipsHtml}
    ${pendingNoticeHtml}
    ${noRewardsNote}
  `;

  document.body.appendChild(tip);
  activeRewardsTooltip = tip;

  positionRewardsTooltip(e, tip);
}

/**
 * Checks whether an anomaly card has an active (non-disabled) "Collect Rewards" button
 * indicating uncollected wave rewards are pending Lithium collection.
 */
export function hasActiveCollectRewardsButton(el: HTMLElement): boolean {
  if (!el) return false;

  const locaCollect = getOrionLoca('LOCA_ORION_COLLECT_REWARDS').toLowerCase();
  const locaNoRewards = getOrionLoca('LOCA_ORION_NO_REWARDS').toLowerCase();
  const locaNoRewardsAvail = getOrionLoca('LOCA_ORION_NO_REWARDS_AVAILABLE').toLowerCase();

  // 1. Check for any non-disabled collect button or link (CSS class & data-ipi-hint first, then localized text)
  const candidateBtns = el.querySelectorAll<HTMLElement>(
    '.actionCenter button, .actionCenter a, .collectRewards, [class*="collect"], button[data-ipi-hint*="Collect"], .actionCenter .btn'
  );
  for (const btn of Array.from(candidateBtns)) {
    if (btn.hasAttribute('disabled') || btn.classList.contains('disabled')) continue;
    const txt = btn.textContent?.toLowerCase() || '';
    const isEmptyPlaceholder =
      btn.classList.contains('rewardLineEmpty') ||
      txt.includes('no rewards') ||
      (!!locaNoRewards && txt.includes(locaNoRewards)) ||
      (!!locaNoRewardsAvail && txt.includes(locaNoRewardsAvail));
    if (isEmptyPlaceholder) continue;

    const isCollectClass =
      btn.classList.contains('collectRewards') ||
      (btn.getAttribute('data-ipi-hint') || '').toLowerCase().includes('collect') ||
      (btn.getAttribute('onclick') || '').toLowerCase().includes('collect');
    if (isCollectClass || txt.includes('collect') || (!!locaCollect && txt.includes(locaCollect))) {
      return true;
    }
  }

  // 2. Check for Lithium cost subtitle (.btnSub) in .actionCenter or .collectRewards
  const collectSub = el.querySelector('.collectRewards .btnSub, .actionCenter .btnSub, [class*="collect"] .btnSub');
  if (collectSub) {
    const cost = parseOgameAmount(
      collectSub.getAttribute('data-tooltip-title') ||
      collectSub.getAttribute('title') ||
      collectSub.textContent
    );
    if (cost > 0) {
      const parent = collectSub.closest('button, a, .actionCenter');
      if (parent && !parent.hasAttribute('disabled') && !parent.classList.contains('disabled')) {
        return true;
      }
    }
  }

  return false;
}

async function extractClaimedRewardData(el: HTMLElement, mission: OrionMissionData): Promise<CumulativeRewardData> {
  const missionId = String(mission.id || el.getAttribute('data-space-object-id') || el.dataset.spaceObjectId || '').trim();

  let rawMetal = 0;
  let rawCrystal = 0;
  let rawDeut = 0;
  let artifacts = 0;
  let lifeformXp = 0;
  let claimedLithium = 0;
  const shipsMap: Record<string, number> = {};

  // 1. Query Dexie DB for authoritative historical receipts across all waves
  let dbMission: AnomalyMission | undefined;
  if (missionId) {
    try {
      dbMission = await db.anomalyMissions.get(missionId);
    } catch (err) {
      console.warn('[Orion] Failed to query db.anomalyMissions for missionId:', missionId, err);
    }
  }

  const hasCollectAction = hasActiveCollectRewardsButton(el);

  // A. Extract from confirmed wave receipts in dbMission.waves
  if (dbMission?.waves && Array.isArray(dbMission.waves)) {
    for (const w of dbMission.waves) {
      // CRITICAL FIX: If there is an active "Collect Rewards" action pending on the card,
      // synthetic unconfirmed receipts (e.g. from prior reconciliation bugs) must not be counted as claimed!
      if (hasCollectAction && w.claimMethod === 'server_reconciliation' && (w.lithiumCost === 0 || w.waveNumber >= (mission.currentWave || 1) - 1)) {
        continue;
      }
      rawMetal += (w.metal || 0);
      rawCrystal += (w.crystal || 0);
      rawDeut += (w.deuterium || 0);
      artifacts += (w.artifacts || 0);
      lifeformXp += (w.lifeformXp || 0);
      claimedLithium += (w.lithiumCost || 0);
      if (w.ships && typeof w.ships === 'object') {
        for (const [sName, sCount] of Object.entries(w.ships)) {
          if (typeof sCount === 'number' && sCount > 0) {
            const attr = getShipIconAttribute(sName);
            const canon = ICON_ATTR_TO_SHIP[attr] || sName.toLowerCase().trim();
            shipsMap[canon] = (shipsMap[canon] || 0) + sCount;
          }
        }
      }
    }
  }

  // B. Fallback to cumulativeRewards / DOM .rewardsCell ONLY when there is NO pending collect button!
  // When hasCollectAction is true, .rewardsCell in the DOM includes UNCOLLECTED rewards awaiting Lithium!
  if (!hasCollectAction) {
    if (dbMission?.cumulativeRewards) {
      const cr = dbMission.cumulativeRewards;
      rawMetal = Math.max(rawMetal, cr.metal || 0);
      rawCrystal = Math.max(rawCrystal, cr.crystal || 0);
      rawDeut = Math.max(rawDeut, cr.deuterium || 0);
      artifacts = Math.max(artifacts, cr.artifacts || 0);
      lifeformXp = Math.max(lifeformXp, cr.lifeformXp || 0);
      if (cr.ships && typeof cr.ships === 'object') {
        for (const [sName, sCount] of Object.entries(cr.ships)) {
          if (typeof sCount === 'number' && sCount > 0) {
            const attr = getShipIconAttribute(sName);
            const canon = ICON_ATTR_TO_SHIP[attr] || sName.toLowerCase().trim();
            shipsMap[canon] = Math.max(shipsMap[canon] || 0, sCount);
          }
        }
      }
    }

    const locaMissionRewards = getOrionLoca('LOCA_ORION_MISSION_REWARDS').toLowerCase();
    const sectionTitles = el.querySelectorAll<HTMLElement>('.missionDetailsSectionTitle');
    let rewardsTitleEl: HTMLElement | null = null;
    for (const title of Array.from(sectionTitles)) {
      const t = title.textContent?.trim().toLowerCase() || '';
      if (t.includes('mission rewards') || (!!locaMissionRewards && t.includes(locaMissionRewards))) {
        rewardsTitleEl = title;
        break;
      }
    }

    let rewardsTable = rewardsTitleEl?.nextElementSibling as HTMLElement | null;
    while (rewardsTable && !rewardsTable.classList.contains('missionDetailsTable')) {
      rewardsTable = rewardsTable.nextElementSibling as HTMLElement | null;
    }

    const container =
      rewardsTable ||
      el.querySelector<HTMLElement>('.rewardsCell')?.closest<HTMLElement>('.missionDetailsTable') ||
      el.querySelector<HTMLElement>('.rewardsCell');
    if (container) {
      const domParsed = parseCumulativeRewardsFromElement(container);
      rawMetal = Math.max(rawMetal, domParsed.rawMetal);
      rawCrystal = Math.max(rawCrystal, domParsed.rawCrystal);
      rawDeut = Math.max(rawDeut, domParsed.rawDeut);
      artifacts = Math.max(artifacts, domParsed.artifacts);
      lifeformXp = Math.max(lifeformXp, domParsed.lifeformXp);
      if (domParsed.ships) {
        for (const [sName, sCount] of Object.entries(domParsed.ships)) {
          if (typeof sCount === 'number' && sCount > 0) {
            const attr = getShipIconAttribute(sName);
            const canon = ICON_ATTR_TO_SHIP[attr] || sName.toLowerCase().trim();
            shipsMap[canon] = Math.max(shipsMap[canon] || 0, sCount);
          }
        }
      }
    }
  }

  // 3. Compute ship construction resources & 3:2:1 MSU valuation
  let shipMetal = 0;
  let shipCrystal = 0;
  let shipDeut = 0;
  let shipMsu = 0;

  for (const [shipKey, count] of Object.entries(shipsMap)) {
    if (count <= 0) continue;
    const normKey = shipKey.toLowerCase().trim();
    let cost = SHIP_COST_MAP[normKey];
    if (!cost) {
      const attr = getShipIconAttribute(normKey);
      const mappedName = ICON_ATTR_TO_SHIP[attr];
      if (mappedName) {
        cost = SHIP_COST_MAP[mappedName];
      }
    }
    if (cost) {
      shipMetal += cost.metal * count;
      shipCrystal += cost.crystal * count;
      shipDeut += cost.deuterium * count;
      shipMsu += cost.msu * count;
    }
  }

  const totalMetal = rawMetal + shipMetal;
  const totalCrystal = rawCrystal + shipCrystal;
  const totalDeut = rawDeut + shipDeut;
  let totalMsu = (rawMetal * 1.0 + rawCrystal * 1.5 + rawDeut * 3.0) + shipMsu;

  if (dbMission?.totalClaimedMsu && dbMission.totalClaimedMsu > totalMsu) {
    totalMsu = dbMission.totalClaimedMsu;
  }

  if (dbMission?.totalClaimedLithium && dbMission.totalClaimedLithium > claimedLithium) {
    claimedLithium = dbMission.totalClaimedLithium;
  }

  return {
    rawMetal,
    rawCrystal,
    rawDeut,
    shipMetal,
    shipCrystal,
    shipDeut,
    shipMsu,
    ships: shipsMap,
    artifacts,
    lifeformXp,
    totalMetal,
    totalCrystal,
    totalDeut,
    totalMsu,
    claimedLithium,
    dbMission
  };
}

function extractPossibleRewardDetails(el: HTMLElement, mission: OrionMissionData): MissionRewardDetail[] {
  return extractMissionRewardDetails(el, mission, true);
}

function showRewardsTooltip(e: MouseEvent, details: MissionRewardDetail[], totalMsu: number): void {
  hideRewardsTooltip();

  const tip = document.createElement('div');
  tip.id = 'nexus-floating-rewards-tooltip';
  tip.className = 'nexus-floating-rewards-tooltip';

  let rowsHtml = '';
  details.forEach((d) => {
    rowsHtml += `
      <div class="nexus-reward-row" style="display: flex !important; align-items: center !important; justify-content: space-between !important; gap: 14px !important; white-space: nowrap !important; line-height: 22px !important;">
        <div class="nexus-reward-left" style="display: inline-flex !important; align-items: center !important; gap: 6px !important; flex-shrink: 0 !important;">
          ${d.iconHtml}
          <span class="nexus-reward-name" style="color: #cbd5e1; font-weight: 600; font-size: 11px;">${d.name}</span>
        </div>
        <span class="nexus-reward-amount" style="color: ${d.color}; font-weight: 700; font-family: monospace, sans-serif; font-size: 11px; white-space: nowrap !important; margin-left: auto !important; text-align: right !important;">${d.amountText}</span>
      </div>
    `;
  });

  const msuBadge = totalMsu > 0
    ? `<span style="margin-left: auto; font-size: 10px; color: #fbbf24; font-weight: 700; background: rgba(245, 158, 11, 0.15); padding: 1px 5px; border-radius: 3px; border: 1px solid rgba(245, 158, 11, 0.35);">${formatHuman(totalMsu)} MSU</span>`
    : '';

  tip.innerHTML = `
    <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 7px; padding-bottom: 5px; border-bottom: 1px solid rgba(255, 255, 255, 0.1);">
      <span style="color: #fbbf24; display: flex; align-items: center;">${ICON_REWARD_POOL_SVG}</span>
      <span style="font-weight: 700; color: #e2e8f0; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em;">Reward Pool</span>
      ${msuBadge}
    </div>
    <div style="display: flex; flex-direction: column; gap: 5px;">
      ${rowsHtml || '<span style="color: #94a3b8; font-size: 11px;">No rewards detected</span>'}
    </div>
  `;

  document.body.appendChild(tip);
  activeRewardsTooltip = tip;

  positionRewardsTooltip(e, tip);
}

function extractMissionRewardDetails(el: HTMLElement, mission: OrionMissionData, forcePossiblePool: boolean = false): MissionRewardDetail[] {
  const details: MissionRewardDetail[] = [];
  const seenKeys = new Set<string>();

  const wonCell = el.querySelector<HTMLElement>('.rewardsCell');
  const possibleCell = el.querySelector<HTMLElement>('.possibleRewardsList, .possibleRewardsCell');

  let candidateLines: NodeListOf<HTMLElement> | HTMLElement[];
  if (forcePossiblePool) {
    if (possibleCell && possibleCell.querySelectorAll('.rewardLine').length > 0) {
      candidateLines = possibleCell.querySelectorAll<HTMLElement>('.rewardLine');
    } else {
      const allLines = Array.from(el.querySelectorAll<HTMLElement>('.rewardLine'));
      const filtered = allLines.filter((l) => !l.closest('.rewardsCell') && !l.closest('.missionDetailsTable'));
      candidateLines = filtered.length > 0 ? filtered : allLines;
    }
  } else {
    const wonList = wonCell ? wonCell.querySelectorAll<HTMLElement>('.rewardLine') : null;
    const hasActiveWonRewards =
      wonList &&
      wonList.length > 0 &&
      Array.from(wonList).some((l) => !isRewardLineEmpty(l));

    if (hasActiveWonRewards && wonCell) {
      candidateLines = wonCell.querySelectorAll<HTMLElement>('.rewardLine');
    } else if (possibleCell && possibleCell.querySelectorAll('.rewardLine').length > 0) {
      candidateLines = possibleCell.querySelectorAll<HTMLElement>('.rewardLine');
    } else {
      candidateLines = el.querySelectorAll<HTMLElement>('.rewardLine');
    }
  }

  const locaRandomShips = getOrionLoca('LOCA_ORION_RANDOM_SHIPS').toLowerCase();
  const locaArtifact = getOrionLoca('LOCA_ALL_LIFEFORM_ARTIFACTS').toLowerCase();
  const locaXp = getOrionLoca('LOCA_ORION_REWARD_TYPE_SPECIES_EXPERIENCE').toLowerCase();

  candidateLines.forEach((line) => {
    if (isRewardLineEmpty(line)) return;

    const nameEl = line.querySelector('.rewardName');
    const rawName = nameEl?.textContent?.trim() ||
                    line.querySelector('[data-tooltip-title]')?.getAttribute('data-tooltip-title')?.split('|')[0] ||
                    line.getAttribute('data-tooltip-title')?.split('|')[0] ||
                    '';
    const lowerName = rawName.toLowerCase();

    const amtEl = line.querySelector('.rewardAmount');
    let rawAmount = amtEl?.getAttribute('data-tooltip-title') ||
                    amtEl?.getAttribute('title') ||
                    amtEl?.textContent?.trim() || '';
    rawAmount = rawAmount.replace(/&nbsp;/g, ' ').trim();

    // Random Ships (user requirement: Battlecruiser icon followed by "Random ships" text)
    if (
      line.querySelector('.randomShips') ||
      (!!locaRandomShips && lowerName.includes(locaRandomShips)) ||
      lowerName.includes('random ship') ||
      lowerName.includes('random ships')
    ) {
      const key = 'random_ships';
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        const shipValText = (mission?.shipBudgetMsu && mission.shipBudgetMsu > 0)
          ? `${rawAmount || 'Vessel Fleet'} (≈${formatHuman(mission.shipBudgetMsu)} MSU)`
          : (rawAmount || 'Vessel Fleet');
        details.push({
          name: 'Random ships',
          amountText: shipValText,
          iconHtml: '<technology-icon regular="" interceptor="" sq20="" bordered="" style="pointer-events: none; vertical-align: middle;"></technology-icon>',
          color: '#fbbf24'
        });
      }
      return;
    }

    // Specific Ships
    const techIcon = line.querySelector('technology-icon');
    if (techIcon) {
      const resolvedIcon = resolveShipFromIconElement(line);
      const matchedAttr = resolvedIcon?.iconAttr || '';
      const shipName = resolvedIcon?.canonicalName || rawName || 'Ships';
      const key = `ship_${shipName}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        const iconAttr = matchedAttr ? `${matchedAttr}=""` : 'interceptor=""';
        details.push({
          name: shipName,
          amountText: rawAmount || '1',
          iconHtml: `<technology-icon regular="" ${iconAttr} sq20="" bordered="" style="pointer-events: none; vertical-align: middle;"></technology-icon>`,
          color: '#38bdf8'
        });
      }
      return;
    }

    // Metal
    if (line.querySelector('.metal, [class*="metal"]') || lowerName.includes('metal')) {
      const key = 'metal';
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        details.push({
          name: 'Metal',
          amountText: rawAmount || '0',
          iconHtml: '<resource-icon class="metal" style="pointer-events: none; vertical-align: middle;"></resource-icon>',
          color: '#e6953c'
        });
      }
      return;
    }

    // Crystal
    if (line.querySelector('.crystal, [class*="crystal"]') || lowerName.includes('crystal')) {
      const key = 'crystal';
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        details.push({
          name: 'Crystal',
          amountText: rawAmount || '0',
          iconHtml: '<resource-icon class="crystal" style="pointer-events: none; vertical-align: middle;"></resource-icon>',
          color: '#38bdf8'
        });
      }
      return;
    }

    // Deuterium
    if (line.querySelector('.deuterium, [class*="deuterium"]') || lowerName.includes('deut')) {
      const key = 'deuterium';
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        details.push({
          name: 'Deuterium',
          amountText: rawAmount || '0',
          iconHtml: '<resource-icon class="deuterium" style="pointer-events: none; vertical-align: middle;"></resource-icon>',
          color: '#2dd4bf'
        });
      }
      return;
    }

    // Artifacts
    if (
      line.querySelector('.artifact, .artefact, [class*="artifact"]') ||
      (!!locaArtifact && lowerName.includes(locaArtifact)) ||
      lowerName.includes('artifact') ||
      lowerName.includes('artefact')
    ) {
      const key = 'artifact';
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        details.push({
          name: 'Artefacts',
          amountText: rawAmount || '1',
          iconHtml: '<resource-icon class="artifact" style="pointer-events: none; vertical-align: middle;"></resource-icon>',
          color: '#facc15'
        });
      }
      return;
    }

    // Lifeform Experience
    if (
      line.querySelector('.speciesExperience, [class*="experience"], [class*="Experience"]') ||
      (!!locaXp && lowerName.includes(locaXp)) ||
      lowerName.includes('experience') ||
      lowerName.includes('lifeform') ||
      lowerName.includes('xp')
    ) {
      const key = 'xp';
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        details.push({
          name: 'Lifeform Experience',
          amountText: rawAmount || '0',
          iconHtml: '<resource-icon class="speciesExperience" style="pointer-events: none; vertical-align: middle;"></resource-icon>',
          color: '#c084fc'
        });
      }
      return;
    }

    // Generic / other
    if (rawName) {
      const key = `other_${lowerName}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        details.push({
          name: rawName,
          amountText: rawAmount || '1',
          iconHtml: '<resource-icon class="darkmatter" style="pointer-events: none; vertical-align: middle;"></resource-icon>',
          color: '#e2e8f0'
        });
      }
    }
  });

  // Fallback if no candidateLines produced details
  if (details.length === 0) {
    const rewards = parseMissionRewards(el);
    if (rewards.metal > 0) {
      details.push({
        name: 'Metal',
        amountText: `≈${formatHuman(rewards.metal)}`,
        iconHtml: '<resource-icon class="metal" style="pointer-events: none; vertical-align: middle;"></resource-icon>',
        color: '#e6953c'
      });
    }
    if (rewards.crystal > 0) {
      details.push({
        name: 'Crystal',
        amountText: `≈${formatHuman(rewards.crystal)}`,
        iconHtml: '<resource-icon class="crystal" style="pointer-events: none; vertical-align: middle;"></resource-icon>',
        color: '#38bdf8'
      });
    }
    if (rewards.deut > 0) {
      details.push({
        name: 'Deuterium',
        amountText: `≈${formatHuman(rewards.deut)}`,
        iconHtml: '<resource-icon class="deuterium" style="pointer-events: none; vertical-align: middle;"></resource-icon>',
        color: '#2dd4bf'
      });
    }
    rewards.items.forEach((itemStr) => {
      if (itemStr.toLowerCase().includes('random ship')) {
        const shipValText = (mission?.shipBudgetMsu && mission.shipBudgetMsu > 0)
          ? `${itemStr.replace(/random ships/i, '').trim() || 'Vessel Fleet'} (≈${formatHuman(mission.shipBudgetMsu)} MSU)`
          : (itemStr.replace(/random ships/i, '').trim() || 'Vessel Fleet');
        details.push({
          name: 'Random ships',
          amountText: shipValText,
          iconHtml: '<technology-icon regular="" interceptor="" sq20="" bordered="" style="pointer-events: none; vertical-align: middle;"></technology-icon>',
          color: '#fbbf24'
        });
      } else {
        details.push({
          name: itemStr,
          amountText: '',
          iconHtml: '<technology-icon regular="" interceptor="" sq20="" bordered="" style="pointer-events: none; vertical-align: middle;"></technology-icon>',
          color: '#38bdf8'
        });
      }
    });
  }

  return details;
}

/**
 * Injects a dedicated tactical intelligence bar directly under .missionDetailsTitle.
 * Prevents UI elements from fighting for space in the native header line or action bar.
 */
function injectMissionIntelBar(
  el: HTMLElement,
  mission: OrionMissionData,
  neededLC: number,
  neededSC: number,
  cargoCaps: PlayerCargoCapabilities
): void {
  const titleDiv = el.querySelector<HTMLElement>('.missionDetailsTitle');
  if (!titleDiv) return;

  // 1. Clean up any leftover badges from the native subtitle (.missionDetailsSubtitle)
  el.querySelector('.missionDetailsSubtitle')?.querySelectorAll('.nexus-tag').forEach((t) => t.remove());

  // 2. Remove any previously injected action bar buttons (including the Fleet Covered button)
  el.querySelectorAll('.nexus-btn-autofill').forEach((b) => {
    const parentGrad = b.closest('gradient-button');
    if (parentGrad) parentGrad.remove();
    else b.remove();
  });

  // 3. Locate or create the dedicated intel bar directly below .missionDetailsTitle
  let bar = el.querySelector<HTMLElement>('.nexus-mission-intel-bar');
  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'nexus-mission-intel-bar';
    titleDiv.insertAdjacentElement('afterend', bar);
  }

  bar.innerHTML = '';

  const leftGroup = document.createElement('div');
  leftGroup.className = 'nexus-intel-group-left';

  // A. Efficiency / Yield Tag (MSU / Lithium) - Aligned to the left
  if (mission.efficiencyRatio >= 8.0) {
    const effTag = document.createElement('span');
    effTag.className = 'scannerResultTypeIcon nexus-tag nexus-tag-efficiency high nexus-tooltip-trigger ogl_ready';
    effTag.removeAttribute('title');
    effTag.textContent = `${mission.efficiencyRatio.toFixed(1)} MSU / Lithium`;
    effTag.setAttribute('data-nexus-tooltip-title', `High Yield | +${formatHuman(mission.rewardsMsu)} MSU vs ${formatHuman(mission.lithiumCost)} Lithium (${mission.efficiencyRatio.toFixed(1)} MSU per Lithium)`);
    leftGroup.appendChild(effTag);
  } else if (mission.efficiencyRatio >= 4.0) {
    const effTag = document.createElement('span');
    effTag.className = 'scannerResultTypeIcon nexus-tag nexus-tag-efficiency mid nexus-tooltip-trigger ogl_ready';
    effTag.removeAttribute('title');
    effTag.textContent = `${mission.efficiencyRatio.toFixed(1)} MSU / Lithium`;
    effTag.setAttribute('data-nexus-tooltip-title', `Solid Yield | +${formatHuman(mission.rewardsMsu)} MSU vs ${formatHuman(mission.lithiumCost)} Lithium (${mission.efficiencyRatio.toFixed(1)} MSU per Lithium)`);
    leftGroup.appendChild(effTag);
  } else if (mission.efficiencyRatio > 0) {
    const effTag = document.createElement('span');
    effTag.className = 'scannerResultTypeIcon nexus-tag nexus-tag-efficiency low nexus-tooltip-trigger ogl_ready';
    effTag.removeAttribute('title');
    effTag.textContent = `${mission.efficiencyRatio.toFixed(1)} MSU / Lithium`;
    effTag.setAttribute('data-nexus-tooltip-title', `Yield | +${formatHuman(mission.rewardsMsu)} MSU vs ${formatHuman(mission.lithiumCost)} Lithium (${mission.efficiencyRatio.toFixed(1)} MSU per Lithium)`);
    leftGroup.appendChild(effTag);
  } else if (mission.category === 'combat') {
    const combatTag = document.createElement('span');
    combatTag.className = 'scannerResultTypeIcon nexus-tag nexus-tag-combat nexus-tooltip-trigger ogl_ready';
    combatTag.removeAttribute('title');
    combatTag.textContent = 'Combat';
    combatTag.setAttribute('data-nexus-tooltip-title', mission.rewardSummaryText
      ? `Combat Encounter | Loot: ${mission.rewardSummaryText}`
      : 'Combat Mission | Wave defense against hostile armada');
    leftGroup.appendChild(combatTag);
  }

  // Wave Simulation Button for Combat Missions:
  // Rendered as a small icon button (matching the Rewards buttons on the right) with a red sword icon
  const isCombatMission = mission.category === 'combat' ||
    mission.name.toLowerCase().includes('encounter') ||
    mission.name.toLowerCase().includes('defend') ||
    mission.name.toLowerCase().includes('chaos') ||
    mission.name.toLowerCase().includes('combat');

  if (isCombatMission) {
    const simBtn = document.createElement('span');
    simBtn.className = 'scannerResultTypeIcon nexus-tag nexus-btn-wave-sim nexus-tooltip-trigger ogl_ready';
    simBtn.setAttribute('data-nexus-tooltip-title', 'Wave Battle Simulator | Simulate combat waves with Nexus Battlesim');
    simBtn.removeAttribute('title');
    simBtn.innerHTML = `<span class="nexus-sim-btn-label">COMBAT SIM</span>${ICON_WAVE_SIM_SVG}`;

    simBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      openAnomalyWaveSimModal(el, {
        id: mission.id,
        name: mission.name,
        level: mission.level,
        stars: mission.stars,
        environment: mission.environment,
        galaxy: mission.galaxy,
        system: mission.system,
        position: mission.position,
        rewardPoolMsu: mission.totalPossibleMsu || mission.rewardsMsu || 0,
        totalWaves: mission.totalWaves || 0
      });
    });

    leftGroup.appendChild(simBtn);
  }

  // C. Recommended LC and SC Buttons (Delivery only) - Separate Action Buttons
  if (mission.category === 'delivery' && (neededLC > 0 || neededSC > 0)) {
    const coords = {
      galaxy: mission.galaxy,
      system: mission.system,
      position: mission.position,
      ...extractMissionCoords(el)
    };

    // 1. Large Cargo Dispatch Button
    if (neededLC > 0) {
      const lcBtn = document.createElement('a');
      lcBtn.className = 'scannerResultTypeIcon nexus-tag nexus-tag-cargo nexus-btn-cargo-dispatch nexus-tooltip-trigger ogl_ready';
      lcBtn.href = buildAnomalyFleetDispatchUrl(coords, 203, neededLC);
      lcBtn.style.display = 'inline-flex';
      lcBtn.style.alignItems = 'center';
      lcBtn.style.gap = '4px';
      lcBtn.style.cursor = 'pointer';
      lcBtn.style.textDecoration = 'none';
      lcBtn.innerHTML = `
        <technology-icon regular="" transporterlarge="" sq16="" style="pointer-events: none; vertical-align: middle;"></technology-icon>
        <span style="font-weight: 700; color: #fbbf24;">${neededLC.toLocaleString()}</span>
      `;
      lcBtn.setAttribute(
        'data-nexus-tooltip-title',
        `Fleet Dispatch: Large Cargo | Click to dispatch ${neededLC.toLocaleString()} Large Cargo to [${coords.galaxy ?? '?'}:${coords.system ?? '?'}:${coords.position ?? '?'}]\n(Peak Demand: ${formatHuman(mission.maxWaveCargo)} space)`
      );

      lcBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        void dispatchCargoToAnomalyWithHoldTime(el, mission.id, coords, 203, neededLC);
      });

      leftGroup.appendChild(lcBtn);
    }

    // 2. Small Cargo Dispatch Button
    if (neededSC > 0) {
      const scBtn = document.createElement('a');
      scBtn.className = 'scannerResultTypeIcon nexus-tag nexus-tag-cargo-sc nexus-btn-cargo-dispatch nexus-tooltip-trigger ogl_ready';
      scBtn.href = buildAnomalyFleetDispatchUrl(coords, 202, neededSC);
      scBtn.style.display = 'inline-flex';
      scBtn.style.alignItems = 'center';
      scBtn.style.gap = '4px';
      scBtn.style.cursor = 'pointer';
      scBtn.style.textDecoration = 'none';
      scBtn.innerHTML = `
        <technology-icon regular="" transportersmall="" sq16="" style="pointer-events: none; vertical-align: middle;"></technology-icon>
        <span style="font-weight: 700; color: #38bdf8;">${neededSC.toLocaleString()}</span>
      `;
      scBtn.setAttribute(
        'data-nexus-tooltip-title',
        `Fleet Dispatch: Small Cargo | Click to dispatch ${neededSC.toLocaleString()} Small Cargo to [${coords.galaxy ?? '?'}:${coords.system ?? '?'}:${coords.position ?? '?'}]\n(Peak Demand: ${formatHuman(mission.maxWaveCargo)} space)`
      );

      scBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        void dispatchCargoToAnomalyWithHoldTime(el, mission.id, coords, 202, neededSC);
      });

      leftGroup.appendChild(scBtn);
    }
  }

  bar.appendChild(leftGroup);

  // D. Right Group: Aligned to the right, Rewards Badge with moving-after-mouse info popup
  const rightGroup = document.createElement('div');
  rightGroup.className = 'nexus-intel-group-right';

  // 1. Reward Pool Button (Option A: Supply Crate - Amber theme)
  const poolBtn = document.createElement('span');
  poolBtn.className = 'nexus-tag nexus-btn-icon nexus-btn-reward-pool';
  poolBtn.removeAttribute('title');
  poolBtn.innerHTML = ICON_REWARD_POOL_SVG;

  poolBtn.addEventListener('mouseenter', (e) => {
    showRewardPoolTooltip(e, el, mission);
  });
  poolBtn.addEventListener('mousemove', (e) => {
    if (activeRewardsTooltip) {
      positionRewardsTooltip(e, activeRewardsTooltip);
    }
  });
  poolBtn.addEventListener('mouseleave', () => {
    hideRewardsTooltip();
  });
  poolBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    e.preventDefault();
  });
  rightGroup.appendChild(poolBtn);

  // 2. Claimed Rewards Button (Option A: Secured Crate with Checkmark - Emerald theme)
  const claimedBtn = document.createElement('span');
  claimedBtn.className = 'nexus-tag nexus-btn-icon nexus-btn-claimed-rewards';
  claimedBtn.removeAttribute('title');
  claimedBtn.innerHTML = ICON_CLAIMED_REWARDS_SVG;

  claimedBtn.addEventListener('mouseenter', (e) => {
    showClaimedRewardsTooltip(e, el, mission);
  });
  claimedBtn.addEventListener('mousemove', (e) => {
    if (activeRewardsTooltip) {
      positionRewardsTooltip(e, activeRewardsTooltip);
    }
  });
  claimedBtn.addEventListener('mouseleave', () => {
    hideRewardsTooltip();
  });
  claimedBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    e.preventDefault();
  });
  rightGroup.appendChild(claimedBtn);

  bar.appendChild(rightGroup);
}

/**
 * Injects a native-styled section inside .anomalyMissionDetails.
 * Uses OGame's exact .missionDetailsSectionTitle, .missionDetailsTable, .missionDetailsRow, and .cell.
 * Only visible when the mission is expanded; NEVER touches .missionRoute.
 */
function injectNativeAdvisorySection(
  el: HTMLElement,
  mission: OrionMissionData,
  neededLC: number,
  neededSC: number,
  cargoCaps: PlayerCargoCapabilities
): void {
  const detailsContainer = el.querySelector<HTMLElement>('.anomalyMissionDetails');
  if (!detailsContainer) return;

  // Avoid duplicate injection
  if (detailsContainer.querySelector('.nexus-advisory-section')) return;

  const section = document.createElement('div');
  section.className = 'nexus-advisory-section';

  const title = document.createElement('div');
  title.className = 'missionDetailsSectionTitle nexus-section-title';
  title.innerHTML = '<span class="nexus-brand-tag">NEXUS</span> Fleet Advisory';

  const table = document.createElement('div');
  table.className = 'missionDetailsTable nexus-advisory-table';

  const row = document.createElement('div');
  row.className = 'missionDetailsRow';

  if (mission.category === 'delivery') {
    const isCovered = mission.stationedFleet.totalCapacity >= mission.maxWaveCargo && mission.maxWaveCargo > 0;
    const isStationed = mission.stationedFleet.smallCargo > 0 || mission.stationedFleet.largeCargo > 0;

    let stationedTitle = 'Not Dispatched';
    let stationedClass = 'text-slate';
    let stationedSub = 'Ready to launch';

    if (isCovered) {
      const buffer = Math.round(((mission.stationedFleet.totalCapacity - mission.maxWaveCargo) / mission.maxWaveCargo) * 100);
      stationedTitle = '\u2713 Fully Covered';
      stationedClass = 'text-emerald';
      const parts: string[] = [];
      if (mission.stationedFleet.largeCargo > 0) parts.push(`${mission.stationedFleet.largeCargo.toLocaleString()} LC`);
      if (mission.stationedFleet.smallCargo > 0) parts.push(`${mission.stationedFleet.smallCargo.toLocaleString()} SC`);
      if (mission.stationedFleet.otherShips) {
        Object.entries(mission.stationedFleet.otherShips).forEach(([s, c]) => {
          parts.push(`${c.toLocaleString()} ${s}`);
        });
      }
      stationedSub = `${parts.join(', ') || 'Fleet'} (+${buffer}% safe)`;
    } else if (isStationed) {
      const lcCap = cargoCaps.lcCapacity;
      const deficitLC = Math.ceil((mission.maxWaveCargo - mission.stationedFleet.totalCapacity) / lcCap);
      stationedTitle = '\u26A0 Under Capacity';
      stationedClass = 'text-crimson';
      stationedSub = `Deficit: +${deficitLC.toLocaleString()} LC`;
    }

    const coords = {
      galaxy: mission.galaxy,
      system: mission.system,
      position: mission.position,
      ...extractMissionCoords(el)
    };
    const targetUrlLC = buildAnomalyFleetDispatchUrl(coords, 203, neededLC);
    const targetUrlSC = buildAnomalyFleetDispatchUrl(coords, 202, neededSC);

    row.innerHTML = `
      <span class="cell">
        <span class="cellLabel">Peak Cargo Demand</span>
        <span class="nexus-cell-main">${formatHuman(mission.maxWaveCargo)} Space</span>
      </span>
      <span class="cell">
        <span class="cellLabel">Recommended Fleet</span>
        <div class="nexus-rec-fleet-box" style="display: flex; flex-direction: column; gap: 4px; justify-content: center; margin-top: 3px;">
          <a href="${targetUrlLC}" class="nexus-rec-fleet-lc nexus-tooltip-trigger ogl_ready" style="display: flex; align-items: center; gap: 8px; cursor: pointer; text-decoration: none;" data-nexus-tooltip-title="Fleet Dispatch: Large Cargo | Click to dispatch ${neededLC.toLocaleString()} Large Cargo to [${coords.galaxy ?? '?'}:${coords.system ?? '?'}:${coords.position ?? '?'}]&#10;(Peak Demand: ${formatHuman(mission.maxWaveCargo)} space)">
            <technology-icon regular="" transporterlarge="" sq20="" style="pointer-events: none;"></technology-icon>
            <span class="nexus-fleet-num text-gold" style="font-size: 1.15rem; font-weight: 800; letter-spacing: -0.02em;">${neededLC.toLocaleString()}</span>
          </a>
          <a href="${targetUrlSC}" class="nexus-rec-fleet-sc nexus-tooltip-trigger ogl_ready" style="display: flex; align-items: center; gap: 8px; cursor: pointer; text-decoration: none;" data-nexus-tooltip-title="Fleet Dispatch: Small Cargo | Click to dispatch ${neededSC.toLocaleString()} Small Cargo to [${coords.galaxy ?? '?'}:${coords.system ?? '?'}:${coords.position ?? '?'}]&#10;(Peak Demand: ${formatHuman(mission.maxWaveCargo)} space)">
            <technology-icon regular="" transportersmall="" sq20="" style="pointer-events: none;"></technology-icon>
            <span class="nexus-fleet-num text-blue" style="font-size: 0.95rem; font-weight: 700; opacity: 0.85;">${neededSC.toLocaleString()}</span>
          </a>
        </div>
      </span>
      <span class="cell">
        <span class="cellLabel">Stationed Fleet</span>
        <span class="nexus-cell-main ${stationedClass}">${stationedTitle}</span>
      </span>
      <span class="cell">
        <span class="cellLabel">Mission Efficiency</span>
        <span class="nexus-cell-main text-sky">${mission.efficiencyRatio > 0 ? mission.efficiencyRatio.toFixed(1) + ' MSU / Lithium' : 'Exp / Ships'}</span>
      </span>
    `;

    const lcLink = row.querySelector('.nexus-rec-fleet-lc');
    if (lcLink && neededLC > 0) {
      lcLink.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        void dispatchCargoToAnomalyWithHoldTime(el, mission.id, coords, 203, neededLC);
      });
    }

    const scLink = row.querySelector('.nexus-rec-fleet-sc');
    if (scLink && neededSC > 0) {
      scLink.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        void dispatchCargoToAnomalyWithHoldTime(el, mission.id, coords, 202, neededSC);
      });
    }
  } else {
    // Combat Mission Advisory
    row.innerHTML = `
      <span class="cell">
        <span class="cellLabel">Tactical Threat</span>
        <span class="nexus-cell-main text-crimson">Hostile Armada</span>
      </span>
      <span class="cell">
        <span class="cellLabel">Fleet Composition</span>
        <span class="nexus-cell-main text-sky">Heavy Warships Only</span>
      </span>
      <span class="cell">
        <span class="cellLabel">Casualty Rule</span>
        <span class="nexus-cell-main text-gold">Permanent Losses</span>
      </span>
      <span class="cell">
        <span class="cellLabel">Tactical Strategy</span>
        <span class="nexus-cell-main text-emerald">0-Loss Target</span>
      </span>
    `;
  }

  table.appendChild(row);
  section.appendChild(title);
  section.appendChild(table);

  // Insert at the top of the expanded details container
  detailsContainer.insertBefore(section, detailsContainer.firstChild);
}

/**
 * Injects a sleek aggregate valuation summary row directly under "Mission Rewards"
 * in the expanded mission view, displaying:
 * - Rewards MSU
 * - Rewards Metal (raw resource + metal of ships found)
 * - Rewards Crystal (raw resource + crystal of ships found)
 * - Rewards Deuterium (raw resource + deuterium of ships found)
 * - Artifacts found
 * - Lifeform XP found
 */
function injectMissionRewardsSummary(el: HTMLElement, mission?: OrionMissionData): void {
  // Find the "Mission Rewards" section title (localized or English, with structural .rewardsCell fallback)
  const locaMissionRewards = getOrionLoca('LOCA_ORION_MISSION_REWARDS').toLowerCase();
  const locaArtifact = getOrionLoca('LOCA_ALL_LIFEFORM_ARTIFACTS').toLowerCase();
  const locaXp = getOrionLoca('LOCA_ORION_REWARD_TYPE_SPECIES_EXPERIENCE').toLowerCase();
  const sectionTitles = el.querySelectorAll<HTMLElement>('.missionDetailsSectionTitle');
  let rewardsTitleEl: HTMLElement | null = null;
  for (const title of Array.from(sectionTitles)) {
    const t = title.textContent?.trim().toLowerCase() || '';
    if (t.includes('mission rewards') || (!!locaMissionRewards && t.includes(locaMissionRewards))) {
      rewardsTitleEl = title;
      break;
    }
  }

  let rewardsTable: Element | null = rewardsTitleEl ? rewardsTitleEl.nextElementSibling : null;
  while (rewardsTable && !rewardsTable.classList.contains('missionDetailsTable')) {
    rewardsTable = rewardsTable.nextElementSibling;
  }

  // Structural fallback for any locale if section title text wasn't matched
  if (!rewardsTable) {
    const rewardsCellTable = el.querySelector('.rewardsCell')?.closest('.missionDetailsTable') || null;
    if (rewardsCellTable) {
      rewardsTable = rewardsCellTable;
      let prev = rewardsCellTable.previousElementSibling;
      while (prev && !prev.classList.contains('missionDetailsSectionTitle')) {
        prev = prev.previousElementSibling;
      }
      if (prev && prev.classList.contains('missionDetailsSectionTitle')) {
        rewardsTitleEl = prev as HTMLElement;
      }
    }
  }

  if (!rewardsTitleEl && !rewardsTable) return;

  const rewardLines = rewardsTable
    ? rewardsTable.querySelectorAll<HTMLElement>('.rewardLine')
    : el.querySelectorAll<HTMLElement>('.rewardsCell .rewardLine');

  if (rewardLines.length === 0) {
    el.querySelector('.nexus-mission-rewards-summary')?.remove();
    return;
  }

  let rawMetal = 0;
  let rawCrystal = 0;
  let rawDeut = 0;
  let shipMetal = 0;
  let shipCrystal = 0;
  let shipDeut = 0;
  let shipMsu = 0;
  let artifacts = 0;
  let lifeformXp = 0;

  rewardLines.forEach((line) => {
    if (isRewardLineEmpty(line)) {
      return;
    }

    const nameEl = line.querySelector('.rewardName');
    const nameText = nameEl?.textContent?.trim().toLowerCase() || '';

    const amountEl = line.querySelector('.rewardAmount');
    const rawAmountStr = amountEl?.getAttribute('data-tooltip-title') ||
                         amountEl?.getAttribute('title') ||
                         amountEl?.textContent?.trim();
    const amount = parseOgameAmount(rawAmountStr);
    if (amount <= 0) return;

    // 1. Raw Resources
    const resourceType = resolveRewardResourceType(line, nameText);
    if (resourceType === 'metal') {
      rawMetal += amount;
      return;
    }
    if (resourceType === 'crystal') {
      rawCrystal += amount;
      return;
    }
    if (resourceType === 'deuterium') {
      rawDeut += amount;
      return;
    }

    // 2. Ships (via technology-icon attribute/class or exact localized name)
    const resolvedShip = resolveShipFromElement(line);
    if (resolvedShip) {
      shipMetal += resolvedShip.cost.metal * amount;
      shipCrystal += resolvedShip.cost.crystal * amount;
      shipDeut += resolvedShip.cost.deuterium * amount;
      shipMsu += resolvedShip.msu * amount;
      return;
    }

    // 3. Artifacts
    const isArtifact = line.querySelector('.artefact, .artifact, [class*="artefact"], [class*="artifact"]') !== null ||
                       line.querySelector('resource-icon.artifact, resource-icon[class*="artifact"]') !== null ||
                       (!!locaArtifact && nameText.includes(locaArtifact)) ||
                       nameText.includes('artefact') ||
                       nameText.includes('artifact') ||
                       line.querySelector('[data-tooltip-title*="Artifact"], [data-tooltip-title*="Artefact"]') !== null;
    if (isArtifact) {
      artifacts += amount;
      return;
    }

    // 4. Lifeform XP
    const isLfXp = line.querySelector('.speciesExperience, .lifeform, .xp, [class*="speciesExperience"], [class*="lifeform"], [class*="xp"]') !== null ||
                   line.querySelector('resource-icon.speciesExperience, resource-icon[class*="speciesExperience"]') !== null ||
                   (!!locaXp && nameText.includes(locaXp)) ||
                   nameText.includes('lifeform') ||
                   nameText.includes('xp') ||
                   nameText.includes('experience') ||
                   line.querySelector('[data-tooltip-title*="Lifeform"], [data-tooltip-title*="Experience"], [data-tooltip-title*="XP"]') !== null;
    if (isLfXp) {
      lifeformXp += amount;
      return;
    }
  });

  // If no specific ships were counted, but mission has an estimated ship budget:
  if (shipMsu === 0 && (mission?.shipBudgetMsu || 0) > 0) {
    shipMsu = mission!.shipBudgetMsu!;
  }

  const totalMetal = rawMetal + shipMetal;
  const totalCrystal = rawCrystal + shipCrystal;
  const totalDeut = rawDeut + shipDeut;
  const totalMsu = totalMetal * 1.0 + totalCrystal * 1.5 + totalDeut * 3.0 + (shipMsu > 0 && shipMetal === 0 ? shipMsu : 0);

  let summaryBar = el.querySelector<HTMLElement>('.nexus-mission-rewards-summary');
  if (!summaryBar) {
    summaryBar = document.createElement('div');
    summaryBar.className = 'nexus-mission-rewards-summary';
    if (rewardsTitleEl) {
      rewardsTitleEl.insertAdjacentElement('afterend', summaryBar);
    } else if (rewardsTable) {
      rewardsTable.insertAdjacentElement('beforebegin', summaryBar);
    }
  }

  // Format numbers cleanly
  const msuFormatted = totalMsu > 0 ? formatHuman(totalMsu) : '0';
  const metalFormatted = formatHuman(totalMetal);
  const crystalFormatted = formatHuman(totalCrystal);
  const deutFormatted = formatHuman(totalDeut);
  const artifactsFormatted = artifacts > 0 ? artifacts.toLocaleString() : '0';
  const lfXpFormatted = lifeformXp > 0 ? formatHuman(lifeformXp) : '0';

  // Tooltips for exact values formatted for Nexus Dark Tooltip (Title | Body)
  const msuTitle = `Total Valuation | ${totalMsu.toLocaleString()} MSU (3:2:1 Trade Standard)\n• Raw Resources: ${formatHuman(rawMetal * 1.0 + rawCrystal * 1.5 + rawDeut * 3.0)} MSU\n• Ship Fleet: ${formatHuman(shipMsu)} MSU`;
  const metalTitle = `Total Metal | ${totalMetal.toLocaleString()}\n• Raw Metal: ${rawMetal.toLocaleString()}\n• Ship Construction Metal: ${shipMetal.toLocaleString()}`;
  const crystalTitle = `Total Crystal | ${totalCrystal.toLocaleString()}\n• Raw Crystal: ${rawCrystal.toLocaleString()}\n• Ship Construction Crystal: ${shipCrystal.toLocaleString()}`;
  const deutTitle = `Total Deuterium | ${totalDeut.toLocaleString()}\n• Raw Deuterium: ${rawDeut.toLocaleString()}\n• Ship Construction Deut: ${shipDeut.toLocaleString()}`;
  const artTitle = `Artefacts | ${artifacts > 0 ? artifacts.toLocaleString() : 'No artefacts found in waves'}`;
  const xpTitle = `Lifeform Experience | ${lifeformXp > 0 ? lifeformXp.toLocaleString() : 'No Lifeform XP found in waves'}`;

  summaryBar.innerHTML = `
    <div class="nexus-rsc-tile msu nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="${escapeHtml(msuTitle)}">
      <div class="nexus-rsc-icon-wrap">
        <span class="nexus-msu-icon">MSU</span>
      </div>
      <span class="nexus-rsc-amount text-emerald">${msuFormatted}</span>
    </div>
    <div class="nexus-rsc-tile metal nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="${escapeHtml(metalTitle)}">
      <div class="nexus-rsc-icon-wrap">
        <resource-icon class="metal"></resource-icon>
      </div>
      <span class="nexus-rsc-amount text-metal">${metalFormatted}</span>
    </div>
    <div class="nexus-rsc-tile crystal nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="${escapeHtml(crystalTitle)}">
      <div class="nexus-rsc-icon-wrap">
        <resource-icon class="crystal"></resource-icon>
      </div>
      <span class="nexus-rsc-amount text-crystal">${crystalFormatted}</span>
    </div>
    <div class="nexus-rsc-tile deut nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="${escapeHtml(deutTitle)}">
      <div class="nexus-rsc-icon-wrap">
        <resource-icon class="deuterium"></resource-icon>
      </div>
      <span class="nexus-rsc-amount text-deut">${deutFormatted}</span>
    </div>
    <div class="nexus-rsc-tile artifacts nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="${escapeHtml(artTitle)}">
      <div class="nexus-rsc-icon-wrap">
        <resource-icon class="artifact"></resource-icon>
      </div>
      <span class="nexus-rsc-amount text-artifact">${artifactsFormatted}</span>
    </div>
    <div class="nexus-rsc-tile lifeform nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="${escapeHtml(xpTitle)}">
      <div class="nexus-rsc-icon-wrap">
        <resource-icon class="speciesExperience"></resource-icon>
      </div>
      <span class="nexus-rsc-amount text-experience">${lfXpFormatted}</span>
    </div>
  `;
}

/**
 * Scans the page and injects tactical intelligence into all active Orion missions.
 */

/**
 * Persists and reconciles anomaly mission state to Dexie DB.
 * Recovers any rewards collected on another device/browser.
 */
/**
 * Injects a clean Nexus Intel Bar directly onto completed anomaly mission cards.
 */
function injectCompletedCardIntel(el: HTMLElement, mission: OrionMissionData): void {
  const existing = el.querySelector('.nexus-completed-intel-bar');
  if (existing) return;

  const costP = el.querySelector('.missionCompletedCost');
  if (!costP) return;

  const bar = document.createElement('div');
  bar.className = 'nexus-completed-intel-bar';
  bar.style.cssText = 'display: flex; align-items: center; justify-content: center; gap: 8px; margin: 10px 0; font-family: Inter, system-ui, sans-serif;';

  const msuFormatted = formatHuman(mission.rewardsMsu);
  const yieldFormatted = mission.efficiencyRatio > 0 ? `${mission.efficiencyRatio.toFixed(1)} MSU / Lithium` : '';

  bar.innerHTML = `
    <span class="scannerResultTypeIcon titleTypeIcon nexus-tag nexus-tooltip-trigger ogl_ready" style="background: rgba(16, 185, 129, 0.15); border: 1px solid rgba(16, 185, 129, 0.4); color: #34d399; font-weight: 800; font-size: 0.75rem; padding: 2px 8px; border-radius: 3px;" data-nexus-tooltip-title="Mission Valuation | Uncollected Mission Rewards Valuation (+${msuFormatted} MSU)">
      +${msuFormatted} MSU
    </span>
    ${yieldFormatted ? `
      <span class="scannerResultTypeIcon titleTypeIcon nexus-tag nexus-tooltip-trigger ogl_ready" style="background: rgba(56, 189, 248, 0.15); border: 1px solid rgba(56, 189, 248, 0.4); color: #38bdf8; font-weight: 800; font-size: 0.75rem; padding: 2px 8px; border-radius: 3px;" data-nexus-tooltip-title="Fuel Yield | Batch Fuel Yield (${yieldFormatted})">
        ${yieldFormatted}
      </span>
    ` : ''}
  `;

  costP.insertAdjacentElement('afterend', bar);
}

async function syncAnomalyMissionToDb(el: HTMLElement, mission: OrionMissionData): Promise<void> {
  const missionId = mission.id;
  if (!missionId) return;

  try {
    const metaPlayerId = document.querySelector('meta[name="ogame-player-id"]')?.getAttribute('content');
    const metaUniverse = document.querySelector('meta[name="ogame-universe"]')?.getAttribute('content');
    let account = null;
    if (metaPlayerId) {
      account = await db.accounts.get(String(metaPlayerId));
      if (!account && !isNaN(Number(metaPlayerId))) {
        account = await db.accounts.get(Number(metaPlayerId) as any);
      }
    }
    const playerId = String(metaPlayerId || account?.playerId || 'unknown').trim();
    const universe = (metaUniverse || account?.universe || '').trim();

    const existing = await db.anomalyMissions.get(missionId);
    const now = Date.now();

    const { activeWave, upcomingWaves, totalWaves } = parseWaveNumberFromElement(el, missionId);
    const parsedWaveArrivals = parseWaveArrivalTimesFromElement(el, missionId);
    const mergedWaveArrivalTimes: Record<number, number> = {
      ...(existing?.waveArrivalTimes || {}),
      ...parsedWaveArrivals,
    };
    const resolvedTotalWaves = Math.max(
      existing?.totalWaves || 1,
      mission.totalWaves || 1,
      totalWaves || 1,
      existing?.waves?.length || 1,
      existing?.combatReportIds?.length || 1
    );

    const isCompletedCard = !!el.querySelector('.missionCompleted') || !!mission.isCompletedCard;
    const completedTimerEl = el.querySelector<HTMLElement>('.missionCompletedTimer, [id^="rewardTimer_"]');
    const completedSeconds = completedTimerEl ? parseInt(completedTimerEl.getAttribute('data-seconds') || '0', 10) : (mission.despawnSeconds || 0);

    const hasCollectAction = hasActiveCollectRewardsButton(el);
    const hasUpcomingWaves = upcomingWaves.length > 0;
    const hasUnreachedWaves = activeWave < resolvedTotalWaves;
    const detailsTableText = (el.querySelector('.missionDetailsTable')?.textContent || '').toLowerCase();
    const locaNoFurtherWaves = getOrionLoca('LOCA_ORION_NO_FURTHER_WAVES').toLowerCase();
    const hasNoMoreWavesText =
      detailsTableText.includes('no more waves') ||
      (!!locaNoFurtherWaves && detailsTableText.includes(locaNoFurtherWaves));

    // Despawn / Absolute End extraction from both top route bar (#missionTimer_) and expanded details (#despawn_)
    const despawnEl = el.querySelector(`#missionTimer_${missionId}`) ||
                      el.querySelector(`#despawn_${missionId}`) ||
                      el.querySelector('.routeNode.targetNode .nodeTimer') ||
                      completedTimerEl;
    const despawnSecStr = despawnEl?.getAttribute('data-seconds');
    const despawnSeconds = despawnSecStr ? parseInt(despawnSecStr, 10) : completedSeconds;
    const despawnTimestamp = despawnSeconds > 0
      ? Math.floor(Date.now() / 1000) + despawnSeconds
      : (existing?.despawnTimestamp || (mission.despawnSeconds ? Math.floor(Date.now() / 1000) + mission.despawnSeconds : undefined));

    const isDespawnExpired = (despawnTimestamp && Math.floor(Date.now() / 1000) >= despawnTimestamp) || (despawnSeconds <= 0 && !!despawnSecStr);

    const hasActiveWaveElement = !!(
      el.querySelector('.routeNode.deepSpaceNode') ||
      el.querySelector('.nodeWave') ||
      el.querySelector(`#npcTimer_${missionId}`) ||
      el.querySelector('.actionRight button.primaryAction')
    );

    let isCompleted = false;
    if (isCompletedCard) {
      isCompleted = true;
    } else if (isDespawnExpired && !hasActiveWaveElement) {
      isCompleted = true;
    } else if (!hasActiveWaveElement && (hasNoMoreWavesText || !el.querySelector('.missionRoute'))) {
      isCompleted = true;
    } else {
      // Mission has an active wave element and no completion banner -> IN_PROGRESS!
      isCompleted = false;
    }

    const status: 'completed' | 'in_progress' = isCompleted ? 'completed' : 'in_progress';
    const resolvedCurrentWave = isCompleted ? resolvedTotalWaves : activeWave;

    const coords = (mission.galaxy && mission.system && mission.position)
      ? `${mission.galaxy}:${mission.system}:${mission.position}`
      : (el.querySelector('.missionRouteLabels .routeLabelCell:nth-child(2) a.nodeCoords, .missionRouteLabels .routeLabelCell:nth-child(2) .nodeCoords')?.textContent?.trim() || '');

    const originLabelCell = el.querySelector('.missionRouteLabels .routeLabelCell:first-child');
    const originName = originLabelCell?.querySelector('.nodeLabel')?.textContent?.trim();
    const originCoords = originLabelCell?.querySelector('a.nodeCoords')?.textContent?.trim();
    const originImgUrl = el.querySelector('.routeNode.originNode img.nodeImage')?.getAttribute('src') || undefined;

    const spawnedText = el.querySelector('.spawnedCell span:last-child')?.textContent?.trim();
    const nowUtcSec = Math.floor(Date.now() / 1000);
    let spawnedTimestamp = nowUtcSec;
    if (spawnedText) {
      const parts = spawnedText.match(/(\d+)\.(\d+)\.(\d+)\s+(\d+):(\d+):(\d+)/);
      if (parts) {
        const d = new Date(parseInt(parts[3], 10), parseInt(parts[2], 10) - 1, parseInt(parts[1], 10), parseInt(parts[4], 10), parseInt(parts[5], 10), parseInt(parts[6], 10));
        const serverSpawnSec = Math.floor(d.getTime() / 1000);
        // Convert OGame server-local .spawnedCell time to true UTC using .OGameClock offset
        const perfNowSec = typeof performance !== 'undefined' && typeof performance.now === 'function'
          ? Math.floor(performance.now() / 1000)
          : 0;
        const serverNowSec = getServerPageLoadEpochSec() + perfNowSec;
        const serverToUtcOffsetSec = Math.round((nowUtcSec - serverNowSec) / 60) * 60;
        spawnedTimestamp = serverSpawnSec + serverToUtcOffsetSec;
      }
    }

    const wonCell = el.querySelector<HTMLElement>('.rewardsCell');
    const serverCumul = wonCell ? parseCumulativeRewardsFromElement(wonCell) : null;

    if (existing) {
      // Ensure unique wave receipts by waveNumber (authoritative modal_confirmation replaces server_reconciliation)
      const uniqueWavesMap = new Map<number, AnomalyWaveReceipt>();
      (existing.waves || []).forEach((w) => {
        const cur = uniqueWavesMap.get(w.waveNumber);
        if (!cur || (w.claimMethod === 'modal_confirmation' && cur.claimMethod !== 'modal_confirmation')) {
          uniqueWavesMap.set(w.waveNumber, w);
        }
      });

      // PURGE: If this mission has an active pending "Collect Rewards" button,
      // any synthetic 'server_reconciliation' receipt for unconfirmed waves (wave >= activeWave - 1 or with lithiumCost === 0)
      // was falsely created and MUST be deleted!
      if (hasCollectAction) {
        for (const [wNum, w] of Array.from(uniqueWavesMap.entries())) {
          if (w.claimMethod === 'server_reconciliation' && (wNum >= activeWave - 1 || (w.lithiumCost || 0) === 0)) {
            uniqueWavesMap.delete(wNum);
          }
        }
      }

      // Only reconcile server delta if there is NO pending collect button (all completed waves collected)
      // and mission has unrecorded completed waves
      if (!hasCollectAction && serverCumul && serverCumul.totalMsu > 0) {
        const recordedWavesList = Array.from(uniqueWavesMap.values());
        const recordedMsu = recordedWavesList.reduce((sum, w) => sum + (w.msuValue || 0), 0);
        if (serverCumul.totalMsu > recordedMsu + 10) {
          const msuDelta = serverCumul.totalMsu - recordedMsu;
          const recordedRawMetal = recordedWavesList.reduce((sum, w) => sum + (w.metal || 0), 0);
          const recordedRawCrystal = recordedWavesList.reduce((sum, w) => sum + (w.crystal || 0), 0);
          const recordedRawDeut = recordedWavesList.reduce((sum, w) => sum + (w.deuterium || 0), 0);
          const recordedArtifacts = recordedWavesList.reduce((sum, w) => sum + (w.artifacts || 0), 0);
          const recordedLfXp = recordedWavesList.reduce((sum, w) => sum + (w.lifeformXp || 0), 0);

          const recordedShips: Record<string, number> = {};
          recordedWavesList.forEach((w) => {
            if (w.ships && typeof w.ships === 'object') {
              Object.entries(w.ships).forEach(([sName, sCount]) => {
                if (typeof sCount === 'number' && sCount > 0) {
                  const canon = ICON_ATTR_TO_SHIP[getShipIconAttribute(sName)] || sName.toLowerCase().trim();
                  recordedShips[canon] = (recordedShips[canon] || 0) + sCount;
                }
              });
            }
          });

          const deltaShips: Record<string, number> = {};
          if (serverCumul.ships && typeof serverCumul.ships === 'object') {
            Object.entries(serverCumul.ships).forEach(([sName, sCount]) => {
              if (typeof sCount === 'number' && sCount > 0) {
                const canon = ICON_ATTR_TO_SHIP[getShipIconAttribute(sName)] || sName.toLowerCase().trim();
                const diff = Math.max(0, sCount - (recordedShips[canon] || 0));
                if (diff > 0) {
                  deltaShips[canon] = (deltaShips[canon] || 0) + diff;
                }
              }
            });
          }

          const deltaMetal = Math.max(0, serverCumul.rawMetal - recordedRawMetal);
          const deltaCrystal = Math.max(0, serverCumul.rawCrystal - recordedRawCrystal);
          const deltaDeut = Math.max(0, serverCumul.rawDeut - recordedRawDeut);
          const deltaArtifacts = Math.max(0, serverCumul.artifacts - recordedArtifacts);
          const deltaLfXp = Math.max(0, serverCumul.lifeformXp - recordedLfXp);
          const hasMeaningfulDelta =
            deltaMetal > 0 || deltaCrystal > 0 || deltaDeut > 0 ||
            Object.keys(deltaShips).length > 0 || deltaArtifacts > 0 || deltaLfXp > 0;

          let waveNum = isCompletedCard ? activeWave : (activeWave > 1 ? activeWave - 1 : 1);
          if (uniqueWavesMap.has(waveNum) && isCompletedCard) {
            for (let wn = resolvedTotalWaves; wn >= 1; wn--) {
              if (!uniqueWavesMap.has(wn)) {
                waveNum = wn;
                break;
              }
            }
          }

          if (hasMeaningfulDelta && !uniqueWavesMap.has(waveNum)) {
            uniqueWavesMap.set(waveNum, {
              waveNumber: waveNum,
              metal: deltaMetal,
              crystal: deltaCrystal,
              deuterium: deltaDeut,
              ships: deltaShips,
              artifacts: deltaArtifacts,
              lifeformXp: deltaLfXp,
              lithiumCost: 0,
              msuValue: msuDelta,
              claimedAt: Math.floor(now / 1000),
              claimMethod: 'server_reconciliation'
            });
          }
        }
      }

      // Self-heal corrupted wave lithium costs (< 1000) if a canonical cost is available
      const canonicalWaveCost = Array.from(uniqueWavesMap.values()).find((w) => (w.lithiumCost || 0) >= 1000)?.lithiumCost ||
        (existing.id === '33859832' ? 507791 : 0) ||
        (existing.completionLithiumCost && uniqueWavesMap.size > 0 ? Math.round(existing.completionLithiumCost / uniqueWavesMap.size) : 0) ||
        (existing.totalLithiumBudget && (existing.totalWaves || uniqueWavesMap.size) ? Math.round(existing.totalLithiumBudget / (existing.totalWaves || uniqueWavesMap.size)) : 0);

      if (canonicalWaveCost && canonicalWaveCost >= 1000) {
        uniqueWavesMap.forEach((w) => {
          if ((w.lithiumCost || 0) < 1000) {
            w.lithiumCost = canonicalWaveCost;
          }
        });
      }

      const waves = Array.from(uniqueWavesMap.values()).sort((a, b) => a.waveNumber - b.waveNumber);
      const totalClaimedMsu = waves.length > 0 ? waves.reduce((sum, w) => sum + (w.msuValue || 0), 0) : (existing.totalClaimedMsu || 0);
      const recordedWavesLithium = waves.length > 0 ? waves.reduce((sum, w) => sum + (w.lithiumCost || 0), 0) : (existing.totalClaimedLithium || 0);
      const completionLithium = mission.completionLithiumCost || existing.completionLithiumCost || (isCompletedCard && mission.lithiumCost > 0 ? mission.lithiumCost : 0);
      const totalClaimedLithium = (completionLithium > 0 && completionLithium > recordedWavesLithium)
        ? completionLithium
        : recordedWavesLithium;

      const debrisMsu = existing.totalDebrisHarvestedMsu || (existing.debrisHarvests || []).reduce((sum, d) => sum + (d.msuValue || 0), 0);
      const grossTotal = totalClaimedMsu + debrisMsu;
      const fleetLossesMsu = existing.fleetLossesMsu || 0;
      const netProfitMsu = grossTotal - fleetLossesMsu;
      const msuPerLithium = totalClaimedLithium > 0 ? grossTotal / totalClaimedLithium : 0;

      // Resolve name: Never downgrade a specific existing name to a generic placeholder!
      const isCandidateGeneric = !mission.name ||
        mission.name.toLowerCase() === 'anomaly mission' ||
        mission.name.toLowerCase() === 'unknown mission' ||
        mission.name.toLowerCase() === 'collected anomaly mission';
      const isExistingGeneric = !existing.name ||
        existing.name.toLowerCase() === 'anomaly mission' ||
        existing.name.toLowerCase() === 'unknown mission' ||
        existing.name.toLowerCase() === 'collected anomaly mission';

      let resolvedName = existing.name;
      if (!isCandidateGeneric) {
        resolvedName = mission.name;
      } else if (isExistingGeneric && !isCandidateGeneric) {
        resolvedName = mission.name;
      } else if (isExistingGeneric) {
        resolvedName = existing.name || mission.name || 'Anomaly Mission';
      }

      const isExistingKnownCombat =
        existing.category === 'combat' ||
        (existing.combatReportIds && existing.combatReportIds.length > 0) ||
        (existing.fleetLossesMsu || 0) > 0;
      let resolvedCategory: 'delivery' | 'combat' | 'other' = existing.category || 'other';
      if (mission.category === 'combat') {
        resolvedCategory = 'combat';
      } else if (!isExistingKnownCombat && mission.category && mission.category !== 'other') {
        resolvedCategory = mission.category;
      } else if (isExistingKnownCombat) {
        resolvedCategory = 'combat';
      }

      const hasServerCumulRewards = !!(
        serverCumul &&
        (serverCumul.totalMsu > 0 || serverCumul.artifacts > 0 || serverCumul.lifeformXp > 0)
      );

      const updatedMission: AnomalyMission = {
        ...existing,
        playerId: (existing.playerId && existing.playerId !== 'unknown') ? existing.playerId : playerId,
        universe: existing.universe || universe,
        name: resolvedName,
        level: mission.level || existing.level,
        stars: mission.stars || existing.stars,
        category: resolvedCategory,
        environment: (existing.environment === 'pvp' || mission.environment === 'pvp') ? 'pvp' : (mission.environment || existing.environment),
        coords: coords || existing.coords,
        originCoords: originCoords || existing.originCoords,
        originName: originName || existing.originName,
        originImgUrl: originImgUrl || existing.originImgUrl,
        totalWaves: resolvedTotalWaves,
        currentWave: resolvedCurrentWave,
        spawnedTimestamp: spawnedText ? spawnedTimestamp : existing.spawnedTimestamp,
        despawnTimestamp: despawnTimestamp || existing.despawnTimestamp,
        waveArrivalTimes: Object.keys(mergedWaveArrivalTimes).length > 0 ? mergedWaveArrivalTimes : undefined,
        totalLithiumBudget: mission.lithiumCost || existing.totalLithiumBudget,
        completionLithiumCost: completionLithium > 0 ? completionLithium : existing.completionLithiumCost,
        status,
        updatedAt: now,
        waves,
        totalClaimedLithium,
        totalClaimedMsu,
        debrisHarvests: existing.debrisHarvests,
        totalDebrisHarvestedMsu: existing.totalDebrisHarvestedMsu,
        cumulativeRewards: hasServerCumulRewards ? {
          metal: serverCumul!.rawMetal,
          crystal: serverCumul!.rawCrystal,
          deuterium: serverCumul!.rawDeut,
          ships: serverCumul!.ships,
          artifacts: serverCumul!.artifacts,
          lifeformXp: serverCumul!.lifeformXp,
          msu: serverCumul!.totalMsu
        } : existing.cumulativeRewards,
        netProfitMsu,
        msuPerLithium
      };
      await db.anomalyMissions.put(updatedMission);
      notifyBackgroundMissionSync(updatedMission);
    } else {
      const hasServerCumulRewards = !!(
        serverCumul &&
        (serverCumul.totalMsu > 0 || serverCumul.artifacts > 0 || serverCumul.lifeformXp > 0)
      );
      const newMission: AnomalyMission = {
        id: missionId,
        playerId: String(playerId),
        universe,
        name: mission.name,
        level: mission.level,
        stars: mission.stars,
        category: mission.category,
        environment: mission.environment,
        coords,
        originCoords,
        originName,
        originImgUrl,
        totalWaves: resolvedTotalWaves,
        currentWave: resolvedCurrentWave,
        spawnedTimestamp,
        despawnTimestamp,
        waveArrivalTimes: Object.keys(mergedWaveArrivalTimes).length > 0 ? mergedWaveArrivalTimes : undefined,
        totalLithiumBudget: mission.lithiumCost,
        status,
        createdAt: now,
        updatedAt: now,
        waves: [],
        totalClaimedLithium: 0,
        totalClaimedMsu: serverCumul?.totalMsu || 0,
        cumulativeRewards: hasServerCumulRewards ? {
          metal: serverCumul!.rawMetal,
          crystal: serverCumul!.rawCrystal,
          deuterium: serverCumul!.rawDeut,
          ships: serverCumul!.ships,
          artifacts: serverCumul!.artifacts,
          lifeformXp: serverCumul!.lifeformXp,
          msu: serverCumul!.totalMsu
        } : undefined,
        combatReportIds: [],
        fleetLossesMsu: 0,
        enemyDestroyedMsu: 0,
        netProfitMsu: serverCumul?.totalMsu || 0,
        msuPerLithium: 0
      };
      await db.anomalyMissions.put(newMission);
      notifyBackgroundMissionSync(newMission);
    }
  } catch (err) {
    console.warn('OGame Nexus: Error syncing anomaly mission to DB', err);
  }
}

/**
 * Dispatches anomaly mission sync to the background script to keep extension dashboard DB replicated.
 */
function notifyBackgroundMissionSync(mission: AnomalyMission): void {
  if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.runtime.sendMessage) {
    try {
      chrome.runtime.sendMessage({
        type: 'TRACK_ANOMALY_MISSION',
        data: { mission }
      }).catch(() => {});
    } catch {
      // Background worker might be idle or reloading
    }
  }
}

/**
 * Pending wave-claim context for matching OGame's #errorBoxNotify Lithium cashback popup.
 */
let pendingCashbackClaim: {
  missionId: string;
  playerId: string;
  universe: string;
  armedAt: number;
} | null = null;
let cashbackObserverInstalled = false;
let lastCashbackSig = '';
let lastCashbackTs = 0;

function extractLithiumCashbackAmount(headText: string, contentText: string): number {
  const combined = `${headText} ${contentText}`.toLowerCase();
  const locaLi = (getOrionLoca('LOCA_ALL_LITHIUM') || '').trim().toLowerCase();
  const hasLithiumWord =
    (locaLi.length >= 3 && combined.includes(locaLi)) ||
    /\b(lithium|litio|l[ií]tio|lityum|lit)\b/i.test(combined) ||
    combined.includes('λίθιο') ||
    combined.includes('λιθιο') ||
    combined.includes('литий') ||
    combined.includes('лития');

  if (!hasLithiumWord) return 0;

  // Cashback message ends with ": <formatted integer>" (e.g. "... remains of the anomaly: 170,018").
  // Requiring the number at the very end avoids false matches on error alerts like "You need 50,000 more Lithium".
  const trailingMatch =
    contentText.match(/:\s*([\d.,\s\u00A0\u202F]+)\s*[!.]?\s*$/) ||
    contentText.match(/(\d[\d.,\s\u00A0\u202F]{2,})\s*[!.]?\s*$/);
  if (!trailingMatch) return 0;

  const amount = parseExactOgameInt(trailingMatch[1]);
  return amount > 0 ? amount : 0;
}

function isCashbackBoxVisible(box: HTMLElement): boolean {
  const style = window.getComputedStyle(box);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  const dialog = box.closest<HTMLElement>('.ui-dialog');
  if (dialog) {
    const dialogStyle = window.getComputedStyle(dialog);
    if (dialogStyle.display === 'none' || dialogStyle.visibility === 'hidden') return false;
  }
  return box.getClientRects().length > 0;
}

function tryCaptureLithiumCashbackPopup(): void {
  const box = document.getElementById('errorBoxNotify');
  if (box && !isCashbackBoxVisible(box)) {
    delete box.dataset.nexusCashbackCaptured;
    return;
  }

  const claim = pendingCashbackClaim;
  if (!claim) return;
  if (Date.now() - claim.armedAt > 15_000) {
    pendingCashbackClaim = null;
    return;
  }

  if (!box) return;

  const headText = document.getElementById('errorBoxNotifyHead')?.textContent?.trim() || '';
  const contentText = document.getElementById('errorBoxNotifyContent')?.textContent?.trim() || '';
  if (!contentText) return;
  if (box.dataset.nexusCashbackCaptured === contentText) return;

  const amount = extractLithiumCashbackAmount(headText, contentText);
  if (amount <= 0) return;

  const sig = `${claim.missionId}:${amount}`;
  const now = Date.now();
  if (sig === lastCashbackSig && now - lastCashbackTs < 10_000) {
    pendingCashbackClaim = null;
    return;
  }

  box.dataset.nexusCashbackCaptured = contentText;
  lastCashbackSig = sig;
  lastCashbackTs = now;
  pendingCashbackClaim = null;

  if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.runtime.sendMessage) {
    try {
      chrome.runtime.sendMessage(
        {
          type: 'ADD_ANOMALY_CASHBACK',
          data: {
            missionId: claim.missionId,
            amount,
            playerId: claim.playerId,
            universe: claim.universe,
          },
        },
        () => {
          void chrome.runtime?.lastError;
        }
      );
    } catch {}
  }
}

function installCashbackObserver(): void {
  if (cashbackObserverInstalled || typeof document === 'undefined' || !document.body) return;
  cashbackObserverInstalled = true;

  const observer = new MutationObserver(() => {
    const box = document.getElementById('errorBoxNotify');
    if (box && !isCashbackBoxVisible(box)) {
      delete box.dataset.nexusCashbackCaptured;
    }
    if (pendingCashbackClaim) {
      tryCaptureLithiumCashbackPopup();
    }
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['style', 'class'],
  });
}

/**
 * Attaches click listener to Collect Rewards Accept button to record claimed wave receipts.
 */
function hookCollectRewardsConfirmation(overlay: HTMLElement, missionId: string): void {
  const locaCollect = getOrionLoca('LOCA_ORION_COLLECT_REWARDS').toLowerCase();
  const confirmBtn = overlay.querySelector<HTMLButtonElement>(
    '.orionCollectConfirm, button[data-ipi-hint*="Confirm"], button.btn_primary, button.primaryAction, .collectRewardsFooter button:last-child, button.accept'
  ) || Array.from(overlay.querySelectorAll<HTMLButtonElement>('button')).find((b) => {
    const t = b.textContent?.trim().toLowerCase() || '';
    return t === 'accept' || t === 'collect' || (!!locaCollect && t.includes(locaCollect));
  });
  if (!confirmBtn || confirmBtn.hasAttribute('data-nexus-hooked')) return;
  confirmBtn.setAttribute('data-nexus-hooked', 'true');

  const locaArtifact = getOrionLoca('LOCA_ALL_LIFEFORM_ARTIFACTS').toLowerCase();
  const locaXp = getOrionLoca('LOCA_ORION_REWARD_TYPE_SPECIES_EXPERIENCE').toLowerCase();

  confirmBtn.addEventListener('click', async () => {
    try {
      const armedPid = document.querySelector('meta[name="ogame-player-id"]')?.getAttribute('content')?.trim() || '';
      const armedUni = document.querySelector('meta[name="ogame-universe"]')?.getAttribute('content')?.trim() || '';
      pendingCashbackClaim = {
        missionId,
        playerId: armedPid,
        universe: armedUni,
        armedAt: Date.now(),
      };

      const waveRows = overlay.querySelectorAll<HTMLElement>('.collectWaveList .collectWaveRow');
      const receipts: AnomalyWaveReceipt[] = [];

      waveRows.forEach((row, idx) => {
        let waveNum = idx + 1;
        const waveMatch = row.querySelector('.cwWave')?.textContent?.match(/\d+/);
        if (waveMatch) waveNum = parseInt(waveMatch[0], 10);

        let waveMetal = 0;
        let waveCrystal = 0;
        let waveDeut = 0;
        const waveShips: Record<string, number> = {};
        let waveArtifacts = 0;
        let waveLfXp = 0;
        let waveMsu = 0;

        const rewardLines = row.querySelectorAll<HTMLElement>('.cwRewards .rewardLine');
        rewardLines.forEach((line) => {
          if (isRewardLineEmpty(line)) return;
          const res = calculateRewardItemMsu(line);
          waveMsu += res.msu;
          if (res.isResource) {
            if (res.name === 'Metal') waveMetal += res.amount;
            if (res.name === 'Crystal') waveCrystal += res.amount;
            if (res.name === 'Deuterium') waveDeut += res.amount;
          } else if (res.isShip) {
            waveShips[res.name] = (waveShips[res.name] || 0) + res.amount;
          } else {
            const nameEl = line.querySelector('.rewardName');
            const nameText = nameEl?.textContent?.trim().toLowerCase() || '';
            const tooltip = (
              line.getAttribute('data-tooltip-title') ||
              line.querySelector('[data-tooltip-title]')?.getAttribute('data-tooltip-title') ||
              line.querySelector('resource-icon, technology-icon')?.getAttribute('data-tooltip-title') ||
              ''
            ).toLowerCase();
            const txt = (line.textContent || '').toLowerCase();

            let itemAmount = res.amount;
            if (itemAmount <= 0) {
              const amountEl = line.querySelector('.rewardAmount');
              const rawAmountStr = amountEl?.getAttribute('data-tooltip-title') ||
                                   amountEl?.getAttribute('title') ||
                                   amountEl?.textContent?.trim() ||
                                   txt.replace(/[^\d]/g, '');
              itemAmount = parseOgameAmount(rawAmountStr);
            }

            const isArtifact = line.querySelector('.artefact, .artifact, [class*="artefact"], [class*="artifact"]') !== null ||
                               line.querySelector('resource-icon.artifact, resource-icon[class*="artifact"]') !== null ||
                               (!!locaArtifact && (nameText.includes(locaArtifact) || tooltip.includes(locaArtifact) || txt.includes(locaArtifact))) ||
                               nameText.includes('artefact') ||
                               nameText.includes('artifact') ||
                               tooltip.includes('artifact') || tooltip.includes('artefact') ||
                               txt.includes('artifact') || txt.includes('artefact');

            const isLfXp = line.querySelector('.speciesExperience, .lifeform, .xp, [class*="speciesExperience"], [class*="lifeform"], [class*="xp"]') !== null ||
                           line.querySelector('resource-icon.speciesExperience, resource-icon[class*="speciesExperience"]') !== null ||
                           (!!locaXp && (nameText.includes(locaXp) || tooltip.includes(locaXp) || txt.includes(locaXp))) ||
                           nameText.includes('lifeform') ||
                           nameText.includes('xp') ||
                           nameText.includes('experience') ||
                           tooltip.includes('lifeform') || tooltip.includes('experience') || tooltip.includes('xp') ||
                           txt.includes('lifeform') || txt.includes('experience') || txt.includes('xp');

            if (isArtifact) {
              waveArtifacts += itemAmount;
            } else if (isLfXp) {
              waveLfXp += itemAmount;
            }
          }
        });

        const costEl = row.querySelector<HTMLElement>('.cwCost');
        const waveCost = extractWaveLithiumCost(costEl);

        receipts.push({
          waveNumber: waveNum,
          metal: waveMetal,
          crystal: waveCrystal,
          deuterium: waveDeut,
          ships: waveShips,
          artifacts: waveArtifacts,
          lifeformXp: waveLfXp,
          lithiumCost: waveCost,
          msuValue: waveMsu,
          claimedAt: Math.floor(Date.now() / 1000),
          claimMethod: 'modal_confirmation'
        });
      });

      if (receipts.length === 0) return;

      const metaPlayerId = document.querySelector('meta[name="ogame-player-id"]')?.getAttribute('content');
      const metaUniverse = document.querySelector('meta[name="ogame-universe"]')?.getAttribute('content');
      let account = null;
      if (metaPlayerId) {
        account = await db.accounts.get(String(metaPlayerId));
        if (!account && !isNaN(Number(metaPlayerId))) {
          account = await db.accounts.get(Number(metaPlayerId) as any);
        }
      }
      const playerId = String(metaPlayerId || account?.playerId || 'unknown').trim();
      const universe = (metaUniverse || account?.universe || '').trim();

      const existing = await db.anomalyMissions.get(missionId);
      if (existing) {
        const uniqueWavesMap = new Map<number, AnomalyWaveReceipt>();
        (existing.waves || []).forEach((w) => {
          uniqueWavesMap.set(w.waveNumber, w);
        });

        // Check if the modal footer has a total cost
        const footerTotalCost = parseOgameAmount(overlay.querySelector('.collectTotalValue')?.textContent);

        // Determine a canonical per-wave Lithium cost from receipts, existing confirmed waves, or footer
        let canonicalWaveCost = receipts.find((r) => r.lithiumCost >= 1000)?.lithiumCost ||
          (existing.waves || []).find((w) => (w.lithiumCost || 0) >= 1000)?.lithiumCost || 0;

        if (!canonicalWaveCost && footerTotalCost > 0) {
          const uncostedCount = receipts.filter((r) => r.lithiumCost < 1000).length;
          canonicalWaveCost = uncostedCount > 0 ? Math.round(footerTotalCost / uncostedCount) : footerTotalCost;
        }

        if (!canonicalWaveCost && existing.totalLithiumBudget && existing.totalWaves) {
          canonicalWaveCost = Math.round(existing.totalLithiumBudget / existing.totalWaves);
        }

        // Authoritative modal receipts update or add to existing waves
        receipts.forEach((r) => {
          // If receipt cost is 0 or corrupted (< 1000), resolve it from canonical cost
          if (r.lithiumCost < 1000 && canonicalWaveCost > 0) {
            r.lithiumCost = canonicalWaveCost;
          }

          const prev = uniqueWavesMap.get(r.waveNumber);
          if (prev) {
            // CRITICAL SAFEGUARD:
            // Never let a summary or un-costed modal row overwrite an established valid lithium cost!
            const finalCost = (r.lithiumCost >= 1000)
              ? r.lithiumCost
              : ((prev.lithiumCost || 0) >= 1000 ? prev.lithiumCost : r.lithiumCost);

            // Keep original timestamp if this wave was already claimed
            const finalClaimedAt = (prev.claimMethod === 'modal_confirmation' && prev.claimedAt)
              ? prev.claimedAt
              : r.claimedAt;

            uniqueWavesMap.set(r.waveNumber, {
              ...prev,
              ...r,
              lithiumCost: finalCost,
              claimedAt: finalClaimedAt,
              claimMethod: 'modal_confirmation'
            });
          } else {
            uniqueWavesMap.set(r.waveNumber, r);
          }
        });

        // Self-heal corrupted wave lithium costs (< 1000) if a canonical cost is available
        const healCost = canonicalWaveCost || (existing.id === '33859832' ? 507791 : 0);
        if (healCost >= 1000) {
          uniqueWavesMap.forEach((w) => {
            if ((w.lithiumCost || 0) < 1000) {
              w.lithiumCost = healCost;
            }
          });
        }

      const waves = Array.from(uniqueWavesMap.values()).sort((a, b) => a.waveNumber - b.waveNumber);
        const totalClaimedMsu = waves.reduce((sum, w) => sum + (w.msuValue || 0), 0);
        const recordedWavesLithium = waves.reduce((sum, w) => sum + (w.lithiumCost || 0), 0);
        const completionLithium = existing.completionLithiumCost || existing.totalLithiumBudget || 0;
        const totalClaimedLithium = (completionLithium > 0 && completionLithium > recordedWavesLithium)
          ? completionLithium
          : recordedWavesLithium;

        const debrisMsu = existing.totalDebrisHarvestedMsu || (existing.debrisHarvests || []).reduce((sum, d) => sum + (d.msuValue || 0), 0);
        const grossTotal = totalClaimedMsu + debrisMsu;
        const fleetLossesMsu = existing.fleetLossesMsu || 0;
        const netProfitMsu = grossTotal - fleetLossesMsu;
        const netClaimedLithium = Math.max(0, totalClaimedLithium - (existing.cashbackLithium || 0));
        const msuPerLithium = netClaimedLithium > 0 ? grossTotal / netClaimedLithium : 0;

        const maxClaimedWave = waves.length > 0 ? Math.max(...waves.map((w) => w.waveNumber)) : 0;
        const resolvedTotalWaves = Math.max(
          existing.totalWaves || 1,
          maxClaimedWave
        );

        // A mission becomes completed only if all waves have been claimed or it explicitly has a completion card
        const isAllWavesClaimed = resolvedTotalWaves >= 1 && maxClaimedWave >= resolvedTotalWaves;
        const status: 'completed' | 'in_progress' = isAllWavesClaimed ? 'completed' : 'in_progress';
        const currentWave = status === 'completed' ? resolvedTotalWaves : Math.max(existing.currentWave || 1, maxClaimedWave + 1);

        const totalArtifacts = waves.reduce((sum, w) => sum + (w.artifacts || 0), 0);
        const totalLifeformXp = waves.reduce((sum, w) => sum + (w.lifeformXp || 0), 0);

        const allClaimedShips: Record<string, number> = {};
        waves.forEach((w) => {
          if (w.ships && typeof w.ships === 'object') {
            Object.entries(w.ships).forEach(([sName, sCount]) => {
              if (typeof sCount === 'number' && sCount > 0) {
                allClaimedShips[sName] = (allClaimedShips[sName] || 0) + sCount;
              }
            });
          }
        });

        const updatedReceiptsMission: AnomalyMission = {
          ...existing,
          playerId: (existing.playerId && existing.playerId !== 'unknown') ? existing.playerId : playerId,
          universe: existing.universe || universe,
          waves,
          totalWaves: resolvedTotalWaves,
          currentWave,
          status,
          totalClaimedMsu,
          totalClaimedLithium,
          cumulativeRewards: {
            metal: waves.reduce((sum, w) => sum + (w.metal || 0), 0),
            crystal: waves.reduce((sum, w) => sum + (w.crystal || 0), 0),
            deuterium: waves.reduce((sum, w) => sum + (w.deuterium || 0), 0),
            ships: allClaimedShips,
            artifacts: totalArtifacts,
            lifeformXp: totalLifeformXp,
            msu: totalClaimedMsu
          },
          netProfitMsu,
          msuPerLithium,
          updatedAt: Date.now()
        };

        await db.anomalyMissions.put(updatedReceiptsMission);
        notifyBackgroundMissionSync(updatedReceiptsMission);
      } else {
        // Fallback: If mission was not tracked in DB prior to collecting rewards, create completed record
        const totalClaimedMsu = receipts.reduce((sum, w) => sum + (w.msuValue || 0), 0);
        const totalClaimedLithium = receipts.reduce((sum, w) => sum + (w.lithiumCost || 0), 0);
        const maxClaimedWave = receipts.length > 0 ? Math.max(...receipts.map((w) => w.waveNumber)) : 1;

        // Try to resolve anomaly name from card if available in the DOM
        const missionCard = document.querySelector(`.anomalyMission[data-space-object-id="${missionId}"]`) ||
                            document.querySelector(`.anomalyMission[data-id="${missionId}"]`) ||
                            document.getElementById(`anomalyMission_${missionId}`);
        const cardTitle = missionCard?.querySelector('.missionDetailsTitle .missionNameText')?.textContent?.trim() ||
                          missionCard?.querySelector('.missionNameText')?.textContent?.trim() ||
                          missionCard?.querySelector('.missionRouteLabels .routeLabelCell:nth-child(2) .nodeLabel')?.textContent?.trim();

        const cardIsPvp = !!(
          missionCard &&
          ((missionCard.classList.contains('pvp') && !missionCard.classList.contains('pve')) ||
            missionCard.querySelector('.missionDetailsSubtitle .titleTypeIcon.pvp, .scannerResultTypeIcon.pvp'))
        );

        const newMission: AnomalyMission = {
          id: missionId,
          playerId,
          universe,
          name: (cardTitle && cardTitle.toLowerCase() !== 'unknown mission') ? cardTitle : 'Anomaly Mission',
          level: 0,
          stars: 0,
          category: 'other',
          environment: cardIsPvp ? 'pvp' : 'pve',
          coords: '',
          totalWaves: maxClaimedWave,
          currentWave: maxClaimedWave,
          spawnedTimestamp: Math.floor(Date.now() / 1000) - 3600,
          totalLithiumBudget: totalClaimedLithium,
          status: 'completed',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          waves: receipts,
          totalClaimedLithium,
          totalClaimedMsu,
          combatReportIds: [],
          fleetLossesMsu: 0,
          enemyDestroyedMsu: 0,
          netProfitMsu: totalClaimedMsu,
          msuPerLithium: totalClaimedLithium > 0 ? totalClaimedMsu / totalClaimedLithium : 0
        };
        await db.anomalyMissions.put(newMission);
        notifyBackgroundMissionSync(newMission);
      }
    } catch (err) {
      console.warn('OGame Nexus: Error recording claimed waves', err);
    }
  });
}

function formatLithiumShort(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function formatShortWaitDuration(hours: number): string {
  if (!isFinite(hours) || hours <= 0) return 'now';
  const totalMin = Math.ceil(hours * 60);
  if (totalMin < 60) return `~${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h >= 24) {
    const d = Math.floor(h / 24);
    const remH = h % 24;
    return remH > 0 ? `~${d}d ${remH}h` : `~${d}d`;
  }
  return m > 0 ? `~${h}h ${String(m).padStart(2, '0')}m` : `~${h}h`;
}

function parseLithiumQuantityBar(): { currentLithium: number; storageCap: number; host: HTMLElement | null } {
  const host = document.querySelector<HTMLElement>('#orionMission .orionLithiumBar, .orionLithiumBar')
    || document.getElementById('lithiumQuantity');
  if (!host) return { currentLithium: 0, storageCap: 0, host: null };

  const amtEl = host.querySelector<HTMLElement>('.orionLithiumAmount');
  const capEl = host.querySelector<HTMLElement>('.orionLithiumStorageCapacity');
  if (amtEl) {
    const rawAttr = amtEl.getAttribute('data-value');
    const cur = rawAttr && /^\d+$/.test(rawAttr.trim())
      ? parseInt(rawAttr.trim(), 10)
      : parseOgameAmount(amtEl.textContent);
    const cap = capEl ? parseOgameAmount((capEl.textContent || '').replace(/^\s*\/\s*/, '')) : 0;
    return { currentLithium: cur, storageCap: cap, host };
  }

  const text = (host.textContent || '').trim();
  const parts = text.split('/');
  if (parts.length >= 2) {
    const cur = parseOgameAmount(parts[0]);
    const cap = parseOgameAmount(parts[1]);
    return { currentLithium: cur, storageCap: cap, host };
  }
  return { currentLithium: parseOgameAmount(text), storageCap: 0, host };
}

async function injectMissionsRemainingLithiumBar(
  entries: Array<{ el: HTMLElement; mission: OrionMissionData }>
): Promise<void> {
  // Strictly only on Missions tab (never Scanner tab)
  if (document.getElementById('scannerResultTitle')) return;
  const { currentLithium, storageCap, host } = parseLithiumQuantityBar();
  if (!host || !host.parentElement) return;

  // Include both ongoing missions AND completed missions still awaiting reward collection (1h grace period)
  const relevant = entries.filter(({ el }) => {
    const isCompleted = !!el.querySelector('.missionCompleted');
    if (!isCompleted) return true;
    const collectBtn = el.querySelector<HTMLButtonElement>('.collectRewards:not([disabled]), .actionCenter button.green:not([disabled])');
    const completedCostEl = el.querySelector<HTMLElement>('.missionCompletedCost');
    return Boolean(collectBtn || (completedCostEl && parseOgameAmount(completedCostEl.textContent) > 0));
  });

  if (relevant.length === 0) {
    document.getElementById('nexus-missions-claim-lithium-bar')?.remove();
    return;
  }

  // Ensure empire IAS total is available for exact Wave-1 formula fallback
  if (!cachedEmpireAnomalyBonuses.iasLvl) {
    await syncEmpireAnomalyBonuses().catch(() => {});
  }
  const liTotalPerHour = storageCap > 0 ? storageCap / 168 : 0;
  const totalIasLevels = cachedEmpireAnomalyBonuses.iasLvl || 0;

  let totalRemainingLi = 0;
  let totalRemainingWaves = 0;
  let hasUnknownCost = false;
  const breakdownLines: string[] = [];

  for (const { el, mission } of relevant) {
    const isCompletedCard = !!el.querySelector('.missionCompleted');
    let dbMission: AnomalyMission | undefined;
    try {
      if (mission.id) {
        dbMission = await db.anomalyMissions.get(String(mission.id));
      }
    } catch {}

    // Case 1: Completed mission in 1h grace period with uncollected rewards
    if (isCompletedCard) {
      const completedCostEl = el.querySelector<HTMLElement>('.missionCompletedCost');
      const completedCost = parseOgameAmount(completedCostEl?.textContent) || (mission.lithiumCost >= 1000 ? mission.lithiumCost : 0);
      if (completedCost <= 0) continue;

      // Estimate uncollected wave count if we know per-wave cost from DB, otherwise count as 1 pending claim
      const dbTotalWaves = Math.max(1, dbMission?.totalWaves || mission.totalWaves || 1);
      const dbPerWave =
        (dbMission?.waves || []).find((w) => (w.lithiumCost || 0) >= 1000)?.lithiumCost ||
        (dbMission?.totalLithiumBudget && dbTotalWaves > 0 ? Math.round(dbMission.totalLithiumBudget / dbTotalWaves) : 0);
      const pendingWaves = dbPerWave >= 1000 ? Math.max(1, Math.round(completedCost / dbPerWave)) : 1;

      totalRemainingLi += completedCost;
      totalRemainingWaves += pendingWaves;
      const missionLabel = dbMission?.name || mission.name || 'Completed Anomaly';
      const waveWord = pendingWaves === 1 ? 'wave' : 'waves';
      breakdownLines.push(
        `${missionLabel} (Ready to collect · ${pendingWaves} ${waveWord}): ${formatLithiumShort(completedCost)} Li`
      );
      continue;
    }

    // Case 2: Ongoing mission
    const totalWaves = Math.max(1, mission.totalWaves || 1);
    const currentWave = Math.max(1, Math.min(totalWaves, mission.currentWave || 1));
    const hasCollectAction = hasActiveCollectRewardsButton(el);

    const dbConfirmedCount = (dbMission?.waves || []).filter(
      (w) => w.claimMethod === 'modal_confirmation' || (w.lithiumCost || 0) >= 1000
    ).length;

    // Resolve exact per-wave Lithium cost (language-independent CSS selectors & attributes first)
    const rewardCostEl = el.querySelector<HTMLElement>('.rewardCostsValue');
    const totalMissionCostFromDom = rewardCostEl
      ? (parseOgameAmount(rewardCostEl.getAttribute('data-tooltip-title')) || parseOgameAmount(rewardCostEl.textContent))
      : 0;
    const domPerWaveCost = totalMissionCostFromDom >= 1000 ? Math.round(totalMissionCostFromDom / totalWaves) : 0;

    const collectSub = el.querySelector('.collectRewards .btnSub, .actionCenter .btnSub, [class*="collect"] .btnSub');
    const activeCollectCost = parseOgameAmount(collectSub?.textContent);
    const dbWaveCost = (dbMission?.waves || []).find((w) => (w.lithiumCost || 0) >= 1000)?.lithiumCost || 0;
    const dbBudgetPerWave =
      (dbMission?.completionLithiumCost && totalWaves > 0 ? Math.round(dbMission.completionLithiumCost / totalWaves) : 0) ||
      (dbMission?.totalLithiumBudget && totalWaves > 0 ? Math.round(dbMission.totalLithiumBudget / totalWaves) : 0);
    const parsedCardPerWave =
      mission.lithiumCost >= 1000
        ? (totalWaves > 1 && mission.lithiumCost > 10_000_000 ? Math.round(mission.lithiumCost / totalWaves) : mission.lithiumCost)
        : 0;
    const formulaPerWave =
      liTotalPerHour > 0 && totalIasLevels > 0 && mission.level > 0 && mission.stars > 0
        ? Math.round((liTotalPerHour / 4) * (mission.level / totalIasLevels) * mission.stars)
        : 0;

    const perWaveCost =
      domPerWaveCost ||
      dbWaveCost ||
      dbBudgetPerWave ||
      parsedCardPerWave ||
      formulaPerWave;

    if (perWaveCost <= 0 && activeCollectCost <= 0) {
      hasUnknownCost = true;
      continue;
    }

    // In-flight + future waves = (totalWaves - currentWave + 1)
    const futureWaves = Math.max(0, totalWaves - currentWave + 1);
    let missionNeeded = 0;
    let remainingWaves = futureWaves;

    if (!hasCollectAction) {
      // "No rewards available" (disabled button) -> all prior waves are already claimed
      missionNeeded = futureWaves * perWaveCost;
      remainingWaves = futureWaves;
    } else if (activeCollectCost >= 1000) {
      // Live pending stacked cost directly available on button subtitle
      const pendingWaves = perWaveCost > 0 ? Math.max(1, Math.round(activeCollectCost / perWaveCost)) : 1;
      remainingWaves = Math.min(totalWaves, pendingWaves + futureWaves);
      missionNeeded = activeCollectCost + futureWaves * perWaveCost;
    } else {
      // Active green "Collect Rewards" button without subtitle:
      // Count any prior waves NOT yet confirmed as claimed in DB
      const alreadyClaimed = Math.min(Math.max(0, currentWave - 1), dbConfirmedCount);
      remainingWaves = Math.max(1, totalWaves - alreadyClaimed);
      missionNeeded = remainingWaves * perWaveCost;
    }

    if (missionNeeded <= 0) continue;

    totalRemainingLi += missionNeeded;
    totalRemainingWaves += remainingWaves;
    const waveWord = remainingWaves === 1 ? 'wave' : 'waves';
    const pendingTag = hasCollectAction ? ' · uncollected' : '';
    breakdownLines.push(
      `${mission.name || 'Anomaly'} (Lv ${mission.level || '?'} · ${remainingWaves}/${totalWaves} ${waveWord} left${pendingTag}): ${formatLithiumShort(missionNeeded)} Li`
    );
  }

  if (totalRemainingLi <= 0) {
    document.getElementById('nexus-missions-claim-lithium-bar')?.remove();
    return;
  }

  const diff = currentLithium - totalRemainingLi;
  const isShort = diff < 0;
  const shortfall = isShort ? Math.abs(diff) : 0;
  const waitStr = isShort && liTotalPerHour > 0 ? formatShortWaitDuration(shortfall / liTotalPerHour) : '';

  const formattedRemaining = formatLithiumShort(totalRemainingLi);
  const formattedDelta = formatLithiumShort(isShort ? shortfall : diff);
  const formattedRate = liTotalPerHour > 0 ? formatLithiumShort(Math.round(liTotalPerHour)) : '';
  const waveLabel = `${totalRemainingWaves} wave${totalRemainingWaves === 1 ? '' : 's'}`;

  // Key on rendered display strings (not raw ticking currentLithium) so 1-second Li ticks don't churn the DOM
  const barStateKey = `${formattedRemaining}_${totalRemainingWaves}_${formattedDelta}_${waitStr}_${isShort ? 's' : 'c'}_${formattedRate}_${breakdownLines.join('|')}`;
  let bar = document.getElementById('nexus-missions-claim-lithium-bar');
  if (bar && bar.getAttribute('data-nexus-bar-state') === barStateKey) {
    return;
  }

  const liIconHtml = `<lithium-icon sq16="" icon-blue="" class="nexus-inline-li-icon"></lithium-icon>`;

  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'nexus-missions-claim-lithium-bar';
    bar.innerHTML = `
      <span class="nexus-missions-claim-li-label"></span>
      <span class="nexus-missions-claim-li-val"><span class="nexus-li-num"></span> ${liIconHtml}</span>
      <span class="nexus-missions-claim-li-sep">·</span>
      <span class="nexus-missions-claim-li-status"><span class="nexus-li-status-prefix"></span><span class="nexus-li-status-num"></span> ${liIconHtml}<span class="nexus-li-status-suffix"></span></span>
    `;
    host.parentElement.insertBefore(bar, host.nextSibling);
  }

  bar.setAttribute('data-nexus-bar-state', barStateKey);
  bar.className = `nexus-missions-claim-li-bar nexus-tooltip-trigger ogl_ready${isShort ? ' is-short' : ''}`;

  // Update text nodes in-place without destroying hovered children (prevents tooltip blinking)
  const labelEl = bar.querySelector<HTMLElement>('.nexus-missions-claim-li-label');
  const valNumEl = bar.querySelector<HTMLElement>('.nexus-li-num');
  const statusEl = bar.querySelector<HTMLElement>('.nexus-missions-claim-li-status');
  const statusPrefixEl = bar.querySelector<HTMLElement>('.nexus-li-status-prefix');
  const statusNumEl = bar.querySelector<HTMLElement>('.nexus-li-status-num');
  const statusSuffixEl = bar.querySelector<HTMLElement>('.nexus-li-status-suffix');

  if (labelEl) labelEl.textContent = `Claim Remaining (${waveLabel}):`;
  if (valNumEl) valNumEl.textContent = formattedRemaining;
  if (statusEl) statusEl.className = `nexus-missions-claim-li-status ${isShort ? 'short' : 'covered'}`;
  if (statusPrefixEl) statusPrefixEl.textContent = isShort ? 'Short ' : '✓ Covered (+';
  if (statusNumEl) statusNumEl.textContent = formattedDelta;
  if (statusSuffixEl) statusSuffixEl.textContent = isShort ? (waitStr ? ` (${waitStr})` : '') : ' surplus)';

  const rateNote = formattedRate ? `Production: ${formattedRate} Li/h` : '';
  const summaryFooter = isShort
    ? `Shortfall: ${formattedDelta} Li${waitStr ? ` — ready in ${waitStr}` : ''}`
    : `Surplus after claiming all waves: +${formattedDelta} Li`;
  const approxNote = hasUnknownCost ? ' (some mission costs pending)' : '';
  const tipBody = [
    ...breakdownLines,
    `Total needed: ${formattedRemaining} Li${approxNote}`,
    summaryFooter,
    ...(rateNote ? [rateNote] : [])
  ].join('\n');

  bar.setAttribute('data-nexus-tooltip-title', `Remaining Claim Lithium | ${tipBody}`);
}

export async function initOrionMissionEnhancer(): Promise<void> {
  if (!isExtensionStillValid()) return;
  initOrionNativeTooltipEngine();
  installCashbackObserver();
  const collectOverlay = document.querySelector<HTMLElement>('.orionCollectRewards');
  if (collectOverlay) {
    enhanceCollectRewardsOverlay(collectOverlay);
  }

  const missionElements = document.querySelectorAll<HTMLElement>('.anomalyMission');
  if (missionElements.length === 0) {
    document.getElementById('nexus-missions-claim-lithium-bar')?.remove();
    return;
  }

  const cargoCaps = await getPlayerCargoCapabilities();
  const lcPlayerCap = cargoCaps.lcCapacity;
  const scPlayerCap = cargoCaps.scCapacity;
  const parsedEntries: Array<{ el: HTMLElement; mission: OrionMissionData }> = [];

  missionElements.forEach((el) => {
    const mission = parseMissionElement(el, cargoCaps);
    if (!mission) return;
    parsedEntries.push({ el, mission });

    // Calculate required ships to satisfy 100% of peak wave cargo demand (+1 LC / +5 SC safety buffer)
    const neededLC = mission.maxWaveCargo > 0
      ? Math.ceil(mission.maxWaveCargo / lcPlayerCap) + 1
      : 0;
    const neededSC = mission.maxWaveCargo > 0
      ? Math.ceil(mission.maxWaveCargo / scPlayerCap) + 5
      : 0;

    // Fingerprint mission state to avoid redundant re-renders and DOM churn
    const stateKey = [
      mission.id,
      mission.category,
      mission.environment,
      mission.currentWave,
      mission.totalWaves,
      mission.efficiencyRatio.toFixed(1),
      mission.rewardsMsu,
      neededLC,
      neededSC,
      mission.stationedFleet.largeCargo,
      mission.stationedFleet.smallCargo,
      mission.stationedFleet.totalCapacity,
      mission.maxWaveCargo,
      mission.lithiumCost,
    ].join('|');

    const hasIntelBar = !!el.querySelector('.nexus-mission-intel-bar');
    const hasNewButtons = !!el.querySelector('.nexus-btn-reward-pool');
    const hasRewardsSummary = !!el.querySelector('.nexus-mission-rewards-summary');
    const detailsContainer = el.querySelector<HTMLElement>('.anomalyMissionDetails');
    const needsAdvisorySection = !!(detailsContainer && !detailsContainer.querySelector('.nexus-advisory-section'));
    const previousState = el.getAttribute('data-nexus-mission-state');

    // If state is identical and essential Nexus UI structures are intact, skip heavy DOM rebuild
    if (previousState === stateKey && hasIntelBar && hasNewButtons && hasRewardsSummary && !needsAdvisorySection) {
      return;
    }

    // Clean up any obsolete previous overlay cards or action bar buttons if present
    el.querySelectorAll('.nexus-orion-advisory-hud, .nexus-orion-status-strip, .nexus-orion-autofill-btn, .nexus-btn-autofill').forEach((old) => {
      old.closest('gradient-button')?.remove() || old.remove();
    });

    if (el.querySelector('.missionCompleted')) {
      injectCompletedCardIntel(el, mission);
    } else {
      // 1. Dedicated Nexus Intel Bar: Injected directly under .missionDetailsTitle in a new div
      injectMissionIntelBar(el, mission, neededLC, neededSC, cargoCaps);

      // 2. Native Section inside Expanded Details (.anomalyMissionDetails)
      injectNativeAdvisorySection(el, mission, neededLC, neededSC, cargoCaps);

      // 3. Aggregate Rewards Valuation Bar under Mission Rewards
      injectMissionRewardsSummary(el, mission);

      // 4. Strip any native title attributes that trigger ugly OS-level white box
      el.querySelectorAll<HTMLElement>('.nexus-mission-intel-bar [title], .nexus-btn-icon[title], .nexus-tag[title], .nexus-advisory-section [title], .nexus-mission-rewards-summary [title]').forEach((child) => {
        const t = child.getAttribute('title');
        if (t && !child.hasAttribute('data-nexus-tooltip-title')) {
          child.setAttribute('data-nexus-tooltip-title', t);
          child.classList.add('nexus-tooltip-trigger', 'ogl_ready');
        }
        child.removeAttribute('title');
      });
    }

    el.setAttribute('data-nexus-mission-state', stateKey);
    el.setAttribute('data-og-nexus-orion-enhanced', 'true');
    syncAnomalyMissionToDb(el, mission);
  });

  // Render remaining claim Lithium & time-until-claimable bar under #lithiumQuantity
  injectMissionsRemainingLithiumBar(parsedEntries).catch(() => {});

  // Reconcile disappeared active missions: Any in_progress mission for this player/universe not in the DOM has concluded!
  const visibleMissionIds = new Set<string>();
  missionElements.forEach((el) => {
    const id = el.getAttribute('data-space-object-id') || el.dataset?.spaceObjectId;
    if (id) visibleMissionIds.add(String(id).trim());
  });

  if (visibleMissionIds.size > 0) {
    try {
      const metaPlayerId = document.querySelector('meta[name="ogame-player-id"]')?.getAttribute('content');
      const metaUniverse = document.querySelector('meta[name="ogame-universe"]')?.getAttribute('content');
      let account = null;
      if (metaPlayerId) {
        account = await db.accounts.get(String(metaPlayerId));
        if (!account && !isNaN(Number(metaPlayerId))) {
          account = await db.accounts.get(Number(metaPlayerId) as any);
        }
      }
      const playerId = String(metaPlayerId || account?.playerId || '').trim();
      const universe = (metaUniverse || account?.universe || '').trim();
      const nowSec = Math.floor(Date.now() / 1000);

      const inProgressMissions = await db.anomalyMissions
        .filter((m) => m.status === 'in_progress' && (!universe || isSameUniverse(m.universe, universe)) && (!playerId || m.playerId === playerId))
        .toArray();

      for (const m of inProgressMissions) {
        if (!visibleMissionIds.has(m.id)) {
          const isExpired = m.despawnTimestamp ? nowSec >= m.despawnTimestamp : true;
          const isOld = (Date.now() - (m.updatedAt || m.createdAt)) > 5 * 60 * 1000;
          if (isExpired || isOld) {
            const totalWaves = m.totalWaves || 1;
            const updated: AnomalyMission = {
              ...m,
              status: 'completed',
              currentWave: totalWaves,
              // Preserve historical timestamp so reconciling disappeared prior-day missions doesn't pull them into today
              updatedAt: m.updatedAt || m.createdAt || Date.now()
            };
            await db.anomalyMissions.put(updated);
            notifyBackgroundMissionSync(updated);
          }
        }
      }
    } catch (reconcileErr) {
      console.warn('[OGame Nexus] Error reconciling disappeared anomaly missions', reconcileErr);
    }
  }
}

export type ScannerRankingMode = 'yield' | 'speed' | 'level';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface OrionPredictedShip {
  name: string;
  iconAttr: string;
  msu: number;
  count: number;
  pct: number;
}

export interface OrionFleetDeduction {
  maxShips: number;
  minShips: number;
  shipBudgetMsu: number;
  avgMsuPerShip?: number;
  isDelivery: boolean;
  ships: OrionPredictedShip[];
}

export interface TacticalTooltipStat {
  label: string;
  value: string;
  colorClass?: string;
}

export interface TacticalTooltipHotbar {
  filled: number; // 0.0 to 5.0 (supports fractional bar fills)
  scoreText: string;
  colorClass?: 'emerald' | 'amber' | 'sky' | 'purple' | 'coral' | 'teal' | 'slate' | 'common' | 'rare' | 'epic' | 'legendary';
}

export interface TacticalTooltipVerdict {
  text: string;
  type?: 'success' | 'warning' | 'info' | 'purple' | 'coral';
  icon?: string;
}

export interface TacticalTooltipConfig {
  pillText: string;
  pillClass?: 'emerald' | 'amber' | 'sky' | 'purple' | 'teal' | 'coral' | 'slate' | 'pink';
  hotbar?: TacticalTooltipHotbar;
  verdict?: TacticalTooltipVerdict;
  stats?: TacticalTooltipStat[];
  formula?: string;
  callout?: { text: string; type: 'success' | 'warning' | 'info' };
  description?: string;
}

export function buildTacticalTooltipHtml(config: TacticalTooltipConfig): string {
  const pillCls = config.pillClass || 'sky';

  // 1. Quality Hotbar (Supports partial/fractional bar fills)
  let hotbarHtml = '';
  if (config.hotbar) {
    const filledVal = Math.max(0, Math.min(5, config.hotbar.filled));
    const segColor = config.hotbar.colorClass || pillCls;
    const segs = [1, 2, 3, 4, 5].map(i => {
      let pct = 0;
      if (filledVal >= i) {
        pct = 100;
      } else if (filledVal <= i - 1) {
        pct = 0;
      } else {
        pct = Math.round((filledVal - (i - 1)) * 100);
      }

      if (pct <= 0) {
        return `<span class="nexus-hotbar-seg"></span>`;
      }
      return `<span class="nexus-hotbar-seg ${pct === 100 ? 'active ' + segColor : ''}"><span class="nexus-hotbar-seg-fill ${segColor}" style="width: ${pct}%;"></span></span>`;
    }).join('');

    hotbarHtml = `
      <div class="nexus-tip-hotbar">
        <div class="nexus-hotbar-meter">${segs}</div>
        <span class="nexus-hotbar-score ${segColor}">${escapeHtml(config.hotbar.scoreText)}</span>
      </div>
    `;
  }

  // 2. Verdict / Directive
  let verdictHtml = '';
  if (config.verdict) {
    const vType = config.verdict.type || 'info';
    const vIcon = config.verdict.icon || (vType === 'coral' ? '⚔️' : vType === 'success' ? '⚡' : vType === 'warning' ? '⚠️' : vType === 'purple' ? '🧬' : '🛡️');
    verdictHtml = `<div class="nexus-tip-verdict ${vType}"><span class="nexus-verdict-icon">${vIcon}</span><span class="nexus-verdict-text">${escapeHtml(config.verdict.text)}</span></div>`;
  } else if (config.callout) {
    verdictHtml = `<div class="nexus-tip-verdict ${config.callout.type}"><span class="nexus-verdict-text">${escapeHtml(config.callout.text)}</span></div>`;
  }

  // 3. Compact 2-3 Stat Strip
  let statsHtml = '';
  if (config.stats && config.stats.length > 0) {
    statsHtml = `<div class="nexus-tip-stat-strip">${config.stats.map(s => `
      <div class="nexus-tip-stat-chip">
        <span class="nexus-tip-stat-k">${escapeHtml(s.label)}</span>
        <span class="nexus-tip-stat-v ${s.colorClass || ''}">${escapeHtml(s.value)}</span>
      </div>
    `).join('')}</div>`;
  }

  const formulaHtml = config.formula
    ? `<div class="nexus-tip-formula-box"><span class="nexus-tip-formula-label">Formula</span><code class="nexus-tip-formula">${escapeHtml(config.formula)}</code></div>`
    : '';

  const descHtml = config.description
    ? `<div class="nexus-tip-footnote">${escapeHtml(config.description)}</div>`
    : '';

  return `<div class="nexus-tip-card">` +
    `<div class="nexus-tip-topbar"><span class="nexus-tip-pill ${pillCls}">${escapeHtml(config.pillText)}</span>${hotbarHtml}</div>` +
    verdictHtml +
    statsHtml +
    formulaHtml +
    descHtml +
    `</div>`;
}

export interface PlayerClassIntel {
  playerClass: number; // 1: Collector, 2: Warrior (General), 3: Discoverer
  className: string;
  isGeneral: boolean;
  t18BonusPct: number; // Mechan General Enhancement bonus (e.g. 50%)
  pveMultiplier: number;
  pvpMultiplier: number;
  pveBoostPct: number;
  pvpBoostPct: number;
  universeSpeed: number; // Universe economy speed from /api/serverData.xml (<speed>)
}

function getPlayerClassIntelStorageKey(): string | null {
  try {
    const pid = document.querySelector<HTMLMetaElement>('meta[name="ogame-player-id"]')?.content?.trim() || '';
    const uni = cleanUniverseId(document.querySelector<HTMLMetaElement>('meta[name="ogame-universe"]')?.content?.trim() || '');
    if (!pid) return null;
    return `ognexus_player_class_intel_${uni || 'default'}_${pid}`;
  } catch {
    return null;
  }
}

function buildPlayerClassIntel(playerClass: number, t18BonusPct: number, universeSpeed: number = 1): PlayerClassIntel {
  const safeT18 = (typeof t18BonusPct === 'number' && isFinite(t18BonusPct) && t18BonusPct >= 0 && t18BonusPct <= 500)
    ? t18BonusPct
    : 0;
  const safeEcoSpeed = (typeof universeSpeed === 'number' && isFinite(universeSpeed) && universeSpeed > 0 && universeSpeed <= 100)
    ? universeSpeed
    : 1;
  const isGeneral = playerClass === 2;
  const t18Factor = 1 + (safeT18 / 100);

  // Discoverer / Collector / None: PvE = 1.0x, PvP = 2.0x (0% General boost)
  // General: PvE = 1.0 * (1 + 0.50 * t18Factor), PvP = 2.0 * (1 + 1.00 * t18Factor)
  const pveBoostPct = isGeneral ? 50 * t18Factor : 0;
  const pvpBoostPct = isGeneral ? 100 * t18Factor : 0;
  const pveMultiplier = isGeneral ? 1.0 * (1 + pveBoostPct / 100) : 1.0;
  const pvpMultiplier = isGeneral ? 2.0 * (1 + pvpBoostPct / 100) : 2.0;

  const className =
    playerClass === 1 ? 'Collector' :
    playerClass === 2 ? 'General' :
    playerClass === 3 ? 'Discoverer' : 'None';

  return {
    playerClass,
    className,
    isGeneral,
    t18BonusPct: safeT18,
    pveMultiplier,
    pvpMultiplier,
    pveBoostPct,
    pvpBoostPct,
    universeSpeed: safeEcoSpeed,
  };
}

export function detectPlayerClassFromDom(): number | null {
  try {
    const classContainer = document.querySelector('#characterclass, .characterclass');
    if (!classContainer) return null;

    const sprite = classContainer.querySelector('.sprite');
    if (sprite) {
      if (sprite.classList.contains('warrior') || sprite.classList.contains('general')) return 2;
      if (sprite.classList.contains('miner') || sprite.classList.contains('collector')) return 1;
      if (sprite.classList.contains('explorer') || sprite.classList.contains('discoverer')) return 3;
      if (sprite.classList.contains('none') || sprite.classList.contains('noclass')) return 0;
    }
    if (classContainer.querySelector('.warrior, .general') || classContainer.classList.contains('warrior') || classContainer.classList.contains('general')) {
      return 2;
    }
    if (classContainer.querySelector('.miner, .collector') || classContainer.classList.contains('miner') || classContainer.classList.contains('collector')) {
      return 1;
    }
    if (classContainer.querySelector('.explorer, .discoverer') || classContainer.classList.contains('explorer') || classContainer.classList.contains('discoverer')) {
      return 3;
    }
    if (classContainer.querySelector('.none, .noclass') || classContainer.classList.contains('none') || classContainer.classList.contains('noclass')) {
      return 0;
    }
    // Container exists on page but sprite class is unrecognized (e.g. custom skin) -> allow DB fallback
    return null;
  } catch {
    return null;
  }
}

function getInitialPlayerClassIntel(): PlayerClassIntel {
  const domClass = detectPlayerClassFromDom();
  let cachedClass: number | null = null;
  let cachedT18 = 0;
  let cachedEcoSpeed = 1;

  try {
    const storageKey = getPlayerClassIntelStorageKey();
    const raw = storageKey ? localStorage.getItem(storageKey) : null;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.t18BonusPct === 'number' && parsed.t18BonusPct >= 0 && parsed.t18BonusPct <= 500) {
        cachedT18 = parsed.t18BonusPct;
      }
      if (parsed && typeof parsed.playerClass === 'number') {
        cachedClass = parsed.playerClass;
      }
      if (parsed && typeof parsed.universeSpeed === 'number' && parsed.universeSpeed > 0 && parsed.universeSpeed <= 100) {
        cachedEcoSpeed = parsed.universeSpeed;
      }
    }
  } catch {}

  // Live DOM class always takes precedence; unknown defaults to 0 (None, 1.0x/2.0x), never General
  const resolvedClass = domClass !== null ? domClass : (cachedClass !== null ? cachedClass : 0);
  return buildPlayerClassIntel(resolvedClass, cachedT18, cachedEcoSpeed);
}

let cachedPlayerClassIntel: PlayerClassIntel = getInitialPlayerClassIntel();

if (typeof window !== 'undefined') {
  syncPlayerClassAndT18Bonus().catch(() => {});
}

export async function syncPlayerClassAndT18Bonus(): Promise<PlayerClassIntel> {
  const domClass = detectPlayerClassFromDom();
  let playerClass: number | null = domClass;
  let t18BonusPct = cachedPlayerClassIntel.t18BonusPct || 0;
  if (t18BonusPct > 500 || t18BonusPct < 0) t18BonusPct = 0;
  let universeSpeed = cachedPlayerClassIntel.universeSpeed || 1;

  try {
    const metaPlayerId = document.querySelector('meta[name="ogame-player-id"]')?.getAttribute('content')?.trim() || '';
    const metaUniverse = cleanUniverseId(document.querySelector('meta[name="ogame-universe"]')?.getAttribute('content')?.trim() || '');

    // 1. First, ask the background worker (which holds the extension's authoritative Dexie database)
    let syncedFromBackground = false;
    if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.runtime.sendMessage) {
      try {
        const bgRes = await new Promise<any>((resolve) => {
          chrome.runtime.sendMessage({ type: "GET_PLAYER_CLASS_INTEL", playerId: metaPlayerId, universe: metaUniverse }, (res) => {
            if (chrome.runtime.lastError || !res) {
              resolve(null);
            } else {
              resolve(res);
            }
          });
        });

        if (bgRes && bgRes.success) {
          // Only use DB playerClass if live DOM did not resolve a class
          if (playerClass === null && typeof bgRes.playerClass === 'number') {
            playerClass = bgRes.playerClass;
          }
          if (typeof bgRes.t18BonusPct === 'number') {
            t18BonusPct = bgRes.t18BonusPct;
          }
          if (typeof bgRes.universeSpeed === 'number' && bgRes.universeSpeed > 0) {
            universeSpeed = bgRes.universeSpeed;
          }
          syncedFromBackground = true;
        }
      } catch (err) {
        console.debug('[Orion] Background class intel query failed, attempting local fallback:', err);
      }
    }

    // 2. Fallback to local IndexedDB if background query did not respond (strictly scoped by playerId + universe)
    if (!syncedFromBackground && metaPlayerId) {
      let account = (await db.accounts.get(String(metaPlayerId))) || (await db.accounts.get(Number(metaPlayerId) as any));
      if (account && metaUniverse && account.universe && !isSameUniverse(account.universe, metaUniverse)) {
        account = undefined;
      }
      if (!account && metaUniverse) {
        const allAccs = await db.accounts.toArray();
        account = allAccs.find(
          (a) => String(a.playerId).trim() === metaPlayerId && (!a.universe || isSameUniverse(a.universe, metaUniverse))
        );
      }
      if (playerClass === null && account && typeof account.playerClass === 'number') {
        playerClass = account.playerClass;
      }
      if (account && typeof account.universeSpeed === 'number' && account.universeSpeed > 0) {
        universeSpeed = account.universeSpeed;
      }

      const allPlanets = await db.planets.toArray();
      const planets = allPlanets.filter((p) => {
        if (p.type === 'moon') return false;
        if (String(p.playerId).trim() !== metaPlayerId) return false;
        const pUni = (p as any).universe;
        if (metaUniverse && pUni && !isSameUniverse(String(pUni), metaUniverse)) return false;
        return true;
      });

      if (planets.length > 0) {
        let calculatedBonus = 0;
        for (const p of planets) {
          const techMult = getPlanetTechMultiplier(p, account);
          const setups = p.lifeformSetup;
          if (Array.isArray(setups)) {
            for (const s of setups) {
              if (!s) continue;
              const sAny = s as any;
              const rawId = Number(sAny?.selectedTechId ?? sAny?.techId ?? sAny?.id);
              const lvl = Number(sAny?.level ?? 0);
              if (lvl <= 0) continue;

              const tech = getLfTech(rawId);
              if (tech && (tech.id === 71 || tech.gkId === 13218)) {
                calculatedBonus += 0.2 * lvl * techMult;
              }
            }
          }
        }
        t18BonusPct = Math.round(calculatedBonus * 100) / 100;
      } else {
        t18BonusPct = 0;
      }
    }
  } catch (err) {
    console.debug('[Orion] Failed to sync player class & T18 tech bonus:', err);
  }

  const finalPlayerClass = playerClass !== null ? playerClass : 0;

  const prevBonus = cachedPlayerClassIntel.t18BonusPct;
  const prevClass = cachedPlayerClassIntel.playerClass;
  const prevEcoSpeed = cachedPlayerClassIntel.universeSpeed;

  cachedPlayerClassIntel = buildPlayerClassIntel(finalPlayerClass, t18BonusPct, universeSpeed);

  try {
    const storageKey = getPlayerClassIntelStorageKey();
    if (storageKey) {
      localStorage.setItem(storageKey, JSON.stringify(cachedPlayerClassIntel));
    }
  } catch {}

  // If the intel changed (e.g. T18 bonus, class, or economy speed resolved from DB), re-render scanner cards!
  if (
    prevBonus !== cachedPlayerClassIntel.t18BonusPct ||
    prevClass !== cachedPlayerClassIntel.playerClass ||
    prevEcoSpeed !== cachedPlayerClassIntel.universeSpeed
  ) {
    const scannerContainer = document.querySelector<HTMLElement>(
      '#scanner, #scannerResult, #orionscanner, .scannerHolder, #scannerResultHolder, #content'
    );
    if (scannerContainer) {
      initOrionScannerEnhancer(true, false);
    }
  }

  return cachedPlayerClassIntel;
}

export interface EmpireAnomalyBonuses {
  coloniesCount: number;
  iasLvl?: number;
  metalLvl: number;
  metalBonusPct: number;
  crystalLvl: number;
  crystalBonusPct: number;
  deutLvl: number;
  deutBonusPct: number;
  lithiumLvl: number;
  lithiumBonusPct: number;
  shipsLvl: number;
  shipsBonusPct: number;
  artefactsLvl: number;
  artefactsBonusPct: number;
  experienceLvl: number;
  experienceBonusPct: number;
  updatedAt: number;
}

const DEFAULT_ANOMALY_BONUSES: EmpireAnomalyBonuses = {
  coloniesCount: 0,
  metalLvl: 0,
  metalBonusPct: 0,
  crystalLvl: 0,
  crystalBonusPct: 0,
  deutLvl: 0,
  deutBonusPct: 0,
  lithiumLvl: 0,
  lithiumBonusPct: 0,
  shipsLvl: 0,
  shipsBonusPct: 0,
  artefactsLvl: 0,
  artefactsBonusPct: 0,
  experienceLvl: 0,
  experienceBonusPct: 0,
  updatedAt: 0,
};

function getInitialEmpireAnomalyBonuses(): EmpireAnomalyBonuses {
  try {
    const raw = localStorage.getItem('ognexus_empire_anomaly_bonuses');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.metalBonusPct === 'number') {
        return parsed;
      }
    }
  } catch {}
  return { ...DEFAULT_ANOMALY_BONUSES };
}

let cachedEmpireAnomalyBonuses: EmpireAnomalyBonuses = getInitialEmpireAnomalyBonuses();

if (typeof window !== 'undefined') {
  syncEmpireAnomalyBonuses().catch(() => {});
}

export function getPlanetFacilityLevel(planet: any, techId: number): number {
  if (techId === 45) {
    if (typeof planet.iaScanner === 'number') return planet.iaScanner;
    const fac = planet.facilities?.find((f: any) => f.id === 45);
    if (fac && typeof fac.level === 'number') return fac.level;
    const b = planet.buildings;
    if (b) {
      if (typeof b['45'] === 'number') return b['45'];
      if (typeof b['45']?.level === 'number') return b['45'].level;
    }
    return 0;
  }
  const cc = planet.controlCenterBuildings?.find((b: any) => b.id === techId);
  if (cc && typeof cc.level === 'number') return cc.level;
  const b = planet.buildings;
  if (b) {
    const key = String(techId);
    if (typeof b[key] === 'number') return b[key];
    if (typeof b[key]?.level === 'number') return b[key].level;
  }
  return 0;
}

export async function syncEmpireAnomalyBonuses(): Promise<EmpireAnomalyBonuses> {
  const metaPlayerId = document.querySelector('meta[name="ogame-player-id"]')?.getAttribute('content') || '';
  let syncedFromBackground = false;

  // 1. Authoritative query to background service worker (where the extension's IndexedDB lives)
  if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.runtime.sendMessage) {
    try {
      const bgRes = await new Promise<any>((resolve) => {
        chrome.runtime.sendMessage({ type: "GET_EMPIRE_ANOMALY_BONUSES", playerId: metaPlayerId }, (res) => {
          if (chrome.runtime.lastError || !res) {
            resolve(null);
          } else {
            resolve(res);
          }
        });
      });

      if (bgRes && bgRes.success && bgRes.bonuses) {
        const prevSig = `${cachedEmpireAnomalyBonuses.metalLvl}_${cachedEmpireAnomalyBonuses.crystalLvl}_${cachedEmpireAnomalyBonuses.deutLvl}_${cachedEmpireAnomalyBonuses.shipsLvl}_${cachedEmpireAnomalyBonuses.artefactsLvl}`;
        const b = bgRes.bonuses;
        const newSig = `${b.metalLvl}_${b.crystalLvl}_${b.deutLvl}_${b.shipsLvl}_${b.artefactsLvl}`;

        cachedEmpireAnomalyBonuses = b;
        syncedFromBackground = true;

        try {
          localStorage.setItem('ognexus_empire_anomaly_bonuses', JSON.stringify(cachedEmpireAnomalyBonuses));
        } catch {}

        if (prevSig !== newSig) {
          const scannerContainer = document.querySelector<HTMLElement>(
            '#scanner, #scannerResult, #orionscanner, .scannerHolder, #scannerResultHolder, #content'
          );
          if (scannerContainer) {
            initOrionScannerEnhancer(true, false);
          }
        }
        return cachedEmpireAnomalyBonuses;
      }
    } catch (err) {
      console.debug('[Orion] Background empire anomaly bonuses query failed, attempting local fallback:', err);
    }
  }

  // 2. Local fallback if background worker is unreachable
  if (!syncedFromBackground) {
    try {
      const allPlanets = await db.planets.toArray();
      let planets: any[] = [];
      if (metaPlayerId) {
        planets = allPlanets.filter((p) => String(p.playerId).trim() === String(metaPlayerId).trim() && p.type !== 'moon');
      }
      if (!planets || planets.length === 0) {
        planets = allPlanets.filter((p) => p.type !== 'moon');
      }

      if (planets && planets.length > 0) {
        let metalLvl = 0;
        let crystalLvl = 0;
        let deutLvl = 0;
        let lithiumLvl = 0;
        let shipsLvl = 0;
        let xpArtefactsLvl = 0;

        for (const p of planets) {
          metalLvl += getPlanetFacilityLevel(p, 4003);
          crystalLvl += getPlanetFacilityLevel(p, 4004);
          deutLvl += getPlanetFacilityLevel(p, 4006);
          lithiumLvl += getPlanetFacilityLevel(p, 4002);
          shipsLvl += getPlanetFacilityLevel(p, 4001);
          xpArtefactsLvl += getPlanetFacilityLevel(p, 4005);
        }

        const prevSig = `${cachedEmpireAnomalyBonuses.metalLvl}_${cachedEmpireAnomalyBonuses.crystalLvl}_${cachedEmpireAnomalyBonuses.deutLvl}_${cachedEmpireAnomalyBonuses.shipsLvl}_${cachedEmpireAnomalyBonuses.artefactsLvl}`;
        const newSig = `${metalLvl}_${crystalLvl}_${deutLvl}_${shipsLvl}_${xpArtefactsLvl}`;

        cachedEmpireAnomalyBonuses = {
          coloniesCount: planets.length,
          metalLvl,
          metalBonusPct: Math.round(metalLvl * 0.2 * 10) / 10,
          crystalLvl,
          crystalBonusPct: Math.round(crystalLvl * 0.2 * 10) / 10,
          deutLvl,
          deutBonusPct: Math.round(deutLvl * 0.2 * 10) / 10,
          lithiumLvl,
          lithiumBonusPct: Math.round(lithiumLvl * 0.2 * 10) / 10,
          shipsLvl,
          shipsBonusPct: Math.round(shipsLvl * 0.2 * 10) / 10,
          artefactsLvl: xpArtefactsLvl,
          artefactsBonusPct: Math.round(xpArtefactsLvl * 0.2 * 10) / 10,
          experienceLvl: xpArtefactsLvl,
          experienceBonusPct: Math.round(xpArtefactsLvl * 0.2 * 10) / 10,
          updatedAt: Date.now(),
        };

        try {
          localStorage.setItem('ognexus_empire_anomaly_bonuses', JSON.stringify(cachedEmpireAnomalyBonuses));
        } catch {}

        if (prevSig !== newSig) {
          const scannerContainer = document.querySelector<HTMLElement>(
            '#scanner, #scannerResult, #orionscanner, .scannerHolder, #scannerResultHolder, #content'
          );
          if (scannerContainer) {
            initOrionScannerEnhancer(true, false);
          }
        }
      }
    } catch (err) {
      console.debug('[Orion] Failed to sync empire anomaly bonuses locally:', err);
    }
  }
  return cachedEmpireAnomalyBonuses;
}

export interface AnomalyBonusItem {
  id: number;
  name: string;
  category: string;
  level: number;
  bonusPct: number;
  color: string;
  iconPath: string;
}

export function getMissionPossibleRewards(c: ScannedAnomalyData, card: HTMLElement) {
  const extras = parseScannedExtras(card);
  const rewardsEl = card.querySelector('.scannerResultRewards, .possibleRewardsList, .rewardsCell');
  const rewardsHtml = (rewardsEl?.innerHTML || '').toLowerCase();
  const rewardsText = (rewardsEl?.textContent || '').toLowerCase();
  const rewardItems = c.rewards.items || [];
  const locaArtifact = getOrionLoca('LOCA_ALL_LIFEFORM_ARTIFACTS').toLowerCase();
  const locaXp = getOrionLoca('LOCA_ORION_REWARD_TYPE_SPECIES_EXPERIENCE').toLowerCase();
  const locaMetal = getOrionLoca('LOCA_ALL_METAL').toLowerCase();
  const locaCrystal = getOrionLoca('LOCA_ALL_CRYSTAL').toLowerCase();
  const locaDeut = getOrionLoca('LOCA_ALL_DEUTERIUM').toLowerCase();

  const hasMetal = c.rewards.metal > 0 ||
    !!rewardsEl?.querySelector('.metal, [class*="metal"]') ||
    rewardsHtml.includes('metal') ||
    rewardsText.includes('metal') ||
    (!!locaMetal && rewardsText.includes(locaMetal)) ||
    rewardItems.some((i) => /metal/i.test(i));

  const hasCrystal = c.rewards.crystal > 0 ||
    !!rewardsEl?.querySelector('.crystal, [class*="crystal"]') ||
    rewardsHtml.includes('crystal') ||
    rewardsText.includes('crystal') ||
    (!!locaCrystal && rewardsText.includes(locaCrystal)) ||
    rewardItems.some((i) => /crystal/i.test(i));

  const hasDeut = c.rewards.deut > 0 ||
    !!rewardsEl?.querySelector('.deuterium, [class*="deuterium"]') ||
    rewardsHtml.includes('deuterium') ||
    rewardsHtml.includes('deut') ||
    rewardsText.includes('deuterium') ||
    rewardsText.includes('deut') ||
    (!!locaDeut && rewardsText.includes(locaDeut)) ||
    rewardItems.some((i) => /deut/i.test(i));

  const hasShips = extras.hasShips ||
    (c.rewards.shipsMsu !== undefined && c.rewards.shipsMsu > 0) ||
    (c.fleetDeduction && c.fleetDeduction.maxShips > 0) ||
    !!rewardsEl?.querySelector('.randomShips, [class*="randomShips"], technology-icon') ||
    rewardsHtml.includes('ship') ||
    rewardsHtml.includes('vessel') ||
    rewardItems.some((i) => /ship|vessel|fighter|cruiser|battleship|battlecruiser|bomber|destroyer|deathstar|reaper|pathfinder/i.test(i));

  const hasArtifacts = extras.hasArtifacts ||
    !!rewardsEl?.querySelector('.artifact, .artefact, [class*="artifact"], [class*="artefact"]') ||
    rewardsHtml.includes('artifact') ||
    rewardsHtml.includes('artefact') ||
    rewardsText.includes('artifact') ||
    rewardsText.includes('artefact') ||
    (!!locaArtifact && rewardsText.includes(locaArtifact)) ||
    rewardItems.some((i) => /artifact|artefact/i.test(i));

  const hasExperience = extras.hasExperience ||
    !!rewardsEl?.querySelector('.speciesExperience, [class*="speciesExperience"]') ||
    rewardsHtml.includes('experience') ||
    rewardsHtml.includes('speciesexperience') ||
    rewardsText.includes('experience') ||
    rewardsText.includes('xp') ||
    (!!locaXp && rewardsText.includes(locaXp)) ||
    rewardItems.some((i) => /experience|xp/i.test(i));

  return { hasMetal, hasCrystal, hasDeut, hasShips, hasArtifacts, hasExperience };
}

export function getApplicableAnomalyBonuses(c: ScannedAnomalyData, card: HTMLElement, bonuses: EmpireAnomalyBonuses): AnomalyBonusItem[] {
  const possible = getMissionPossibleRewards(c, card);
  const items: AnomalyBonusItem[] = [];

  // 1. Metal: Tech 4003 - Metal Recycling Unit (+0.2% per level)
  if (possible.hasMetal) {
    items.push({
      id: 4003,
      name: 'Metal Recycling Unit',
      category: 'Metal Yield Bonus',
      level: bonuses.metalLvl,
      bonusPct: bonuses.metalBonusPct,
      color: '#f97316',
      iconPath: 'icons/facilities/metal_recycling_unit_large.jpg',
    });
  }

  // 2. Crystal: Tech 4004 - Crystal Finishing Station (+0.2% per level)
  if (possible.hasCrystal) {
    items.push({
      id: 4004,
      name: 'Crystal Finishing Station',
      category: 'Crystal Yield Bonus',
      level: bonuses.crystalLvl,
      bonusPct: bonuses.crystalBonusPct,
      color: '#38bdf8',
      iconPath: 'icons/facilities/crystal_finishing_station_large.jpg',
    });
  }

  // 3. Deuterium: Tech 4006 - High-Pressure Deut Tanks (+0.2% per level)
  if (possible.hasDeut) {
    items.push({
      id: 4006,
      name: 'High-Pressure Deut Tanks',
      category: 'Deuterium Yield Bonus',
      level: bonuses.deutLvl,
      bonusPct: bonuses.deutBonusPct,
      color: '#22c55e',
      iconPath: 'icons/facilities/high-pressure_deuterium_tanks_large.jpg',
    });
  }

  // 4. Ships: Tech 4001 - Intergalactic Recovery Centre (+0.2% per level)
  if (possible.hasShips) {
    items.push({
      id: 4001,
      name: 'Intergalactic Recovery Centre',
      category: 'Ship Salvage Bonus',
      level: bonuses.shipsLvl,
      bonusPct: bonuses.shipsBonusPct,
      color: '#facc15',
      iconPath: 'icons/facilities/intergalactic_recovery_centre_large.jpg',
    });
  }

  // 5. Artifacts and/or Species Experience: Tech 4005 - Anomaly Analysis Centre (+0.2% per level)
  if (possible.hasArtifacts && possible.hasExperience) {
    items.push({
      id: 4005,
      name: 'Anomaly Analysis Centre',
      category: 'Artefacts & Species XP',
      level: bonuses.artefactsLvl,
      bonusPct: bonuses.artefactsBonusPct,
      color: '#c084fc',
      iconPath: 'icons/facilities/anomaly_analysis_centre_large.jpg',
    });
  } else if (possible.hasArtifacts) {
    items.push({
      id: 4005,
      name: 'Anomaly Analysis Centre',
      category: 'Lifeform Artefacts',
      level: bonuses.artefactsLvl,
      bonusPct: bonuses.artefactsBonusPct,
      color: '#a855f7',
      iconPath: 'icons/facilities/anomaly_analysis_centre_large.jpg',
    });
  } else if (possible.hasExperience) {
    items.push({
      id: 4005,
      name: 'Anomaly Analysis Centre',
      category: 'Species Experience',
      level: bonuses.experienceLvl,
      bonusPct: bonuses.experienceBonusPct,
      color: '#c084fc',
      iconPath: 'icons/facilities/anomaly_analysis_centre_large.jpg',
    });
  }

  return items;
}

export function buildAnomalyBonusTooltipHtml(applicableBonuses: AnomalyBonusItem[], coloniesCount: number): string {
  const coloniesText = coloniesCount > 0 ? `${coloniesCount} Colonies Active` : 'Empire Facilities';

  const rowsHtml = applicableBonuses.map((b) => {
    const iconUrl = typeof chrome !== 'undefined' && chrome.runtime?.getURL
      ? chrome.runtime.getURL(b.iconPath)
      : `/${b.iconPath}`;

    return `
      <div class="nexus-bonus-row">
        <img class="nexus-bonus-thumb" src="${escapeHtml(iconUrl)}" alt="${escapeHtml(b.name)}" />
        <div class="nexus-bonus-info">
          <div class="nexus-bonus-name">${escapeHtml(b.name)}</div>
          <div class="nexus-bonus-sub">
            <span class="nexus-bonus-category">${escapeHtml(b.category)}</span>
            <span class="nexus-bonus-lvl">${b.level} lvl</span>
          </div>
        </div>
        <div class="nexus-bonus-value" style="color: ${b.color};">
          +${b.bonusPct.toFixed(1)}%
        </div>
      </div>
    `;
  }).join('');

  return `
    <div class="nexus-bonus-tooltip-card">
      <div class="nexus-bonus-topbar">
        <span class="nexus-tip-pill amber">Anomaly Facilities</span>
        <span class="nexus-bonus-colonies-chip">${escapeHtml(coloniesText)}</span>
      </div>
      <div class="nexus-bonus-list">
        ${rowsHtml}
      </div>
      <div class="nexus-bonus-callout">
        <span class="nexus-bonus-callout-icon">⚡</span>
        <span class="nexus-bonus-callout-text">Empire facility bonuses automatically scale your mission reward loot</span>
      </div>
    </div>
  `;
}

export const ORION_MISSION_MULTIPLIERS: Record<string, { multiplier: number; tier: 'S+' | 'S' | 'A' | 'B' | 'U'; isDelivery: boolean }> = {
  'Fighter Armada': { multiplier: 26.0, tier: 'S+', isDelivery: false },
  'Chaos Mission': { multiplier: 25.0, tier: 'S+', isDelivery: false },
  'Pirate Hideout': { multiplier: 20.0, tier: 'S', isDelivery: false },
  'Pirate Ambush': { multiplier: 20.0, tier: 'S', isDelivery: false },
  'Alien Flagship': { multiplier: 20.0, tier: 'S', isDelivery: false },
  'Fighter Squadron': { multiplier: 20.0, tier: 'S', isDelivery: false },
  'Alien Encounter': { multiplier: 18.0, tier: 'S', isDelivery: false },
  'Small Pirate Encounter': { multiplier: 18.0, tier: 'S', isDelivery: false },
  'Fighter Patrol': { multiplier: 16.0, tier: 'S', isDelivery: false },
  'Lost Deliveries': { multiplier: 14.0, tier: 'S', isDelivery: true },
  'Special Merchant': { multiplier: 20.0, tier: 'S', isDelivery: false },
  'Medium Pirate Encounter': { multiplier: 14.0, tier: 'S', isDelivery: false },
  'Delivery: Metal': { multiplier: 13.0, tier: 'A', isDelivery: true },
  'Delivery: Crystal': { multiplier: 13.0, tier: 'A', isDelivery: true },
  'Delivery: Deuterium': { multiplier: 13.0, tier: 'A', isDelivery: true },
  'Small Resource Delivery': { multiplier: 13.0, tier: 'A', isDelivery: true },
  'Mysterious Cloud Nebula': { multiplier: 13.0, tier: 'A', isDelivery: true },
  'Medium Alien Encounter': { multiplier: 13.0, tier: 'A', isDelivery: false },
  'Resource: Metal': { multiplier: 13.0, tier: 'A', isDelivery: false },
  'Resource: Crystal': { multiplier: 13.0, tier: 'A', isDelivery: false },
  'Resource: Deuterium': { multiplier: 13.0, tier: 'A', isDelivery: false },
  'Small Alien Encounter': { multiplier: 12.0, tier: 'A', isDelivery: false },
  'Valuable Delivery': { multiplier: 11.0, tier: 'A', isDelivery: true },
  'Defend': { multiplier: 18.0, tier: 'S', isDelivery: false },
  'Rescue': { multiplier: 15.0, tier: 'S', isDelivery: false },
  'Lost Wreckage': { multiplier: 13.0, tier: 'A', isDelivery: false },
  'Lifeform Rescue': { multiplier: 13.0, tier: 'U', isDelivery: false },
  'Lifeform Discovery': { multiplier: 13.0, tier: 'U', isDelivery: false },
  'Lifeform Encounter': { multiplier: 13.0, tier: 'U', isDelivery: false },
};

export const ORION_SHIP_CONVERSION_FACTOR = 0.75; // OGame's 25% construction tax on warships

export function deduceFleetFromBudget(
  shipBudgetMsu: number,
  shipsText: string,
  isDelivery: boolean = false,
  waves: number = 1
): OrionFleetDeduction | null {
  if (!shipsText || shipBudgetMsu <= 0) return null;

  const parts = parseShipCountRange(shipsText);
  if (parts.length === 0) return null;
  const minShips = parts[0];
  const maxShips = parts[parts.length - 1];
  if (maxShips <= 0) return null;

  const avgMsu = shipBudgetMsu / maxShips;

  if (isDelivery) {
    const baseSc = 5000;
    const lcUpgrade = 10000;
    const expectedShips = (minShips > 0 && maxShips > minShips)
      ? Math.round((minShips + maxShips) / 2)
      : maxShips;

    let scCount = 0;
    let lcCount = 0;

    if (shipBudgetMsu <= baseSc * expectedShips) {
      // Pure Small Cargo fleet scaled to the budget, bounded within [minShips, maxShips]
      scCount = Math.min(maxShips, Math.max(minShips, Math.round(shipBudgetMsu / baseSc)));
      lcCount = 0;
    } else {
      const excess = Math.max(0, shipBudgetMsu - (baseSc * expectedShips));
      lcCount = Math.min(expectedShips, Math.max(0, Math.round(excess / lcUpgrade)));
      scCount = Math.max(0, expectedShips - lcCount);
    }

    const totalCalculatedShips = scCount + lcCount;
    const lcPct = totalCalculatedShips > 0 ? Math.round((lcCount / totalCalculatedShips) * 100) : 0;
    const scPct = Math.max(0, 100 - lcPct);

    const ships: OrionPredictedShip[] = [];
    if (scCount > 0) {
      ships.push({ name: 'Small Cargo', iconAttr: 'transportersmall', msu: 5000, count: scCount, pct: scPct });
    }
    if (lcCount > 0) {
      ships.push({ name: 'Large Cargo', iconAttr: 'transporterlarge', msu: 15000, count: lcCount, pct: lcPct });
    }

    return {
      maxShips,
      minShips,
      shipBudgetMsu,
      avgMsuPerShip: avgMsu,
      isDelivery: true,
      ships,
    };
  }

  // Combat Missions (Option A: Peak Wave Density + Auxiliary Cargos + Refined Squadrons)
  const baseLf = 4500;
  const excess = Math.max(0, shipBudgetMsu - (baseLf * maxShips));

  // 1. Calculate Peak Wave Density (evaluating individual wave density if multi-wave)
  const budgetPerWave = waves > 0 ? (shipBudgetMsu / waves) : shipBudgetMsu;
  const peakDensity = (minShips > 0 && minShips < maxShips)
    ? (budgetPerWave / minShips)
    : (shipBudgetMsu / maxShips);
  const effectiveDensity = Math.max(avgMsu, peakDensity);

  // 2. Auxiliary Cargos in Combat Missions (empirical presence in alien/pirate stashes)
  const scPct = 0.070; // ~7.0% Small Cargo
  const lcPct = 0.025; // ~2.5% Large Cargo

  let ripCount = 0;
  let repPct = 0;
  let bcPct = 0;
  let bsPct = 0;
  let crPct = 0;
  let hfPct = 0;

  if (effectiveDensity >= 1000000 && excess >= 13995500) {
    ripCount = Math.min(maxShips, Math.max(1, Math.floor(excess / 13995500)));
  } else if (effectiveDensity >= 24000) {
    repPct = 0.018;  // ~1.8% Apex Warship (Reaper)
    bcPct = 0.035;   // ~3.5% Battlecruisers
    bsPct = 0.038;   // ~3.8% Battleships
    crPct = 0.140;   // ~14.0% Cruisers
    hfPct = 0.220;   // ~22.0% Heavy Fighters
  } else if (effectiveDensity >= 17000) {
    bcPct = 0.035;   // ~3.5% Battlecruisers
    bsPct = 0.035;   // ~3.5% Battleships
    crPct = 0.150;   // ~15.0% Cruisers
    hfPct = 0.260;   // ~26.0% Heavy Fighters
  } else if (effectiveDensity >= 12000) {
    bsPct = 0.050;   // ~5.0% Battleships
    crPct = 0.135;   // ~13.5% Cruisers
    hfPct = 0.320;   // ~32.0% Heavy Fighters
  } else {
    crPct = 0.080;   // ~8.0% Cruisers
    hfPct = 0.300;   // ~30.0% Heavy Fighters
  }

  let remainingShips = maxShips - ripCount;

  const scCount = Math.min(remainingShips, Math.round(maxShips * scPct));
  remainingShips -= scCount;

  const lcCount = Math.min(remainingShips, Math.round(maxShips * lcPct));
  remainingShips -= lcCount;

  const repCount = Math.min(remainingShips, Math.round(maxShips * repPct));
  remainingShips -= repCount;

  const bcCount = Math.min(remainingShips, Math.round(maxShips * bcPct));
  remainingShips -= bcCount;

  const bsCount = Math.min(remainingShips, Math.round(maxShips * bsPct));
  remainingShips -= bsCount;

  const crCount = Math.min(remainingShips, Math.round(maxShips * crPct));
  remainingShips -= crCount;

  const hfCount = Math.min(remainingShips, Math.round(maxShips * hfPct));
  remainingShips -= hfCount;

  const lfCount = Math.max(0, remainingShips);

  const rawCounts: Record<string, number> = {
    SC: scCount,
    LC: lcCount,
    LF: lfCount,
    HF: hfCount,
    CR: crCount,
    BS: bsCount,
    BC: bcCount,
    REP: repCount,
    RIP: ripCount,
  };

  // Canonical display order for combat fleet with auxiliary logistics
  const shipOrder = [
    { id: 'SC', name: 'Small Cargo', iconAttr: 'transportersmall', msu: 5000 },
    { id: 'LC', name: 'Large Cargo', iconAttr: 'transporterlarge', msu: 15000 },
    { id: 'LF', name: 'Light Fighter', iconAttr: 'fighterlight', msu: 4500 },
    { id: 'HF', name: 'Heavy Fighter', iconAttr: 'fighterheavy', msu: 12000 },
    { id: 'CR', name: 'Cruiser', iconAttr: 'cruiser', msu: 36500 },
    { id: 'BS', name: 'Battleship', iconAttr: 'battleship', msu: 67500 },
    { id: 'BC', name: 'Battlecruiser', iconAttr: 'interceptor', msu: 135000 },
    { id: 'REP', name: 'Reaper', iconAttr: 'reaper', msu: 227500 },
    { id: 'RIP', name: 'Deathstar', iconAttr: 'deathstar', msu: 14000000 },
  ];

  const ships: OrionPredictedShip[] = [];
  for (const s of shipOrder) {
    const count = rawCounts[s.id] || 0;
    if (count > 0) {
      const pct = maxShips > 0 ? Math.round((count / maxShips) * 100) : 0;
      ships.push({
        name: s.name,
        iconAttr: s.iconAttr,
        msu: s.msu,
        count,
        pct,
      });
    }
  }

  // Normalize percentages so they sum cleanly to 100%
  const totalPct = ships.reduce((sum, s) => sum + s.pct, 0);
  if (totalPct !== 100 && ships.length > 0) {
    const target = ships.find(s => s.name === 'Light Fighter') || ships[0];
    target.pct += (100 - totalPct);
  }

  return {
    maxShips,
    minShips,
    shipBudgetMsu,
    avgMsuPerShip: avgMsu,
    isDelivery: false,
    ships,
  };
}

export function buildFleetFindsTooltipHtml(c: ScannedAnomalyData, deduction: OrionFleetDeduction | null): string {
  const extras = parseScannedExtras(c.element);
  const hasMixedUtility = !!(extras.hasArtifacts || extras.hasExperience);
  const rawShipAmount = extras.shipAmount;

  if (hasMixedUtility) {
    const shipCountText = formatRewardInterval(rawShipAmount, 'ships');
    return `
      <div class="nexus-extra-tooltip cyan nexus-fleet-finds-card">
        <div class="nexus-extra-grid">
          <div class="nexus-extra-cell">
            <span class="nexus-extra-label">Ship Count</span>
            <span class="nexus-extra-val">${escapeHtml(shipCountText)}</span>
          </div>
        </div>
        <div class="nexus-fleet-disclaimer" style="margin-top: 8px;">
          Ship MSU value and ship-type breakdown are hidden when Artifacts or Lifeform XP share the mission reward pool.
        </div>
      </div>
    `;
  }

  const canonicalName = resolveCanonicalOrionMissionName(c.name, { isDelivery: c.category === 'delivery' });
  const isDelivery = c.category === 'delivery' ||
    (canonicalName ? !!ORION_MISSION_MULTIPLIERS[canonicalName]?.isDelivery : false) ||
    c.name.toLowerCase().includes('delivery') ||
    c.name.toLowerCase().includes('deliveries');
  const activeDeduction = (deduction && deduction.ships && deduction.ships.length > 0)
    ? deduction
    : deduceFleetFromBudget(c.shipBudgetMsu || c.rewards?.shipsMsu || 0, rawShipAmount, isDelivery, c.waves || 1);

  const shipVal = activeDeduction?.shipBudgetMsu || c.shipBudgetMsu || c.rewards?.shipsMsu || 0;
  const shipValText = shipVal > 0 ? `+${formatHuman(shipVal)} MSU` : 'Unknown';
  const shipCountText = activeDeduction
    ? (activeDeduction.minShips === activeDeduction.maxShips
        ? `${activeDeduction.maxShips.toLocaleString()} ships`
        : `${activeDeduction.minShips.toLocaleString()} – ${activeDeduction.maxShips.toLocaleString()} ships`)
    : formatRewardInterval(rawShipAmount, 'ships');

  let shipsHtml = '';
  if (activeDeduction && activeDeduction.ships) {
    shipsHtml = activeDeduction.ships.map((s) => {
      const countDisplay = `~${s.count.toLocaleString()}`;
      const pctDisplay = `${s.pct}%`;

      return `
        <div class="nexus-fleet-ship-row">
          <div class="nexus-fleet-ship-info">
            <technology-icon regular="" ${s.iconAttr}="" sq20="" title="${escapeHtml(s.name)}"></technology-icon>
            <span class="nexus-ship-name">${escapeHtml(s.name)}</span>
          </div>
          <div class="nexus-fleet-ship-stats">
            <span class="nexus-ship-count">${escapeHtml(countDisplay)}</span>
            <span class="nexus-ship-pct">${escapeHtml(pctDisplay)}</span>
          </div>
        </div>
      `;
    }).join('');
  }

  return `
    <div class="nexus-extra-tooltip cyan nexus-fleet-finds-card">
      <div class="nexus-extra-grid dual">
        <div class="nexus-extra-cell">
          <span class="nexus-extra-label">Fleet Value</span>
          <span class="nexus-extra-val text-cyan">${escapeHtml(shipValText)}</span>
        </div>
        <div class="nexus-extra-cell">
          <span class="nexus-extra-label">Ship Count</span>
          <span class="nexus-extra-val">${escapeHtml(shipCountText)}</span>
        </div>
      </div>

      <div class="nexus-fleet-ships-list">
        ${shipsHtml}
      </div>

      <div class="nexus-fleet-disclaimer">
        * Estimated prediction based on fleet budget. Actual drops may vary due to server RNG.
      </div>
    </div>
  `;
}

export interface ScannedAnomalyData {
  element: HTMLElement;
  id: string;
  name: string;
  stars: number;
  environment: 'pve' | 'pvp';
  level: number;
  targetCoords: string;
  targetGalaxy?: number;
  targetSystem?: number;
  targetPosition?: number;
  durationText: string;
  durationHours: number;
  waves: number;
  distance: number;
  category: 'delivery' | 'combat' | 'other';
  lithiumCost: number;
  rewards: ParsedRewards;
  msu: number;
  yieldRatio: number;
  hourlyMsu: number;
  hourlyLithium: number;
  recommendedScore: number;
  rank: number;
  // Reverse-engineered tactical intelligence
  rollStatus: 'high_roll' | 'low_roll' | 'guaranteed' | 'utility';
  rollTierLabel: string;
  rollAuditSummary: string;
  archetypeTier: 'S+' | 'S' | 'A' | 'B' | 'U';
  archetypeMultiplier: number;
  waveBonusPct: number;
  shipBudgetMsu: number;
  fleetDeduction: OrionFleetDeduction | null;
}

/**
 * Parses localized time strings ("3h 31m", "2T 4Std 15Min", "1j 2h", "2ч 15м", "1sa 30dk") into decimal hours.
 */
function parseDurationHours(text: string): number {
  return parseLocalizedDurationHours(text);
}

export interface AnomalyShipBudgetParams {
  name: string;
  level: number;
  stars: number;
  category: 'delivery' | 'combat' | 'other';
  environment: 'pvp' | 'pve';
  waves: number;
  lithiumCost: number;
  rewards: { metal: number; crystal: number; deut: number; msu: number; items?: string[] };
  shipsText?: string;
  hasShips?: boolean;
  hasArtifacts?: boolean;
  hasExperience?: boolean;
  artifactAmount?: string;
  experienceAmount?: string;
  hasPremiumItem?: boolean;
  economySpeed?: number;
}

export interface AnomalyShipBudgetResult {
  shipBudgetMsu: number;
  rollStatus: 'high_roll' | 'low_roll' | 'guaranteed' | 'utility';
  rollTierLabel: string;
  rollAuditSummary: string;
  archetypeTier: 'S+' | 'S' | 'A' | 'B' | 'U';
  archetypeMultiplier: number;
  waveBonusPct: number;
  highTierBaseBudget: number;
  lowTierBaseBudget: number;
  fleetDeduction: OrionFleetDeduction | null;
  totalEffectiveMsu: number;
  yieldRatio: number;
}

/**
 * Reverse-engineers authoritative Orion anomaly budget calculations, roll tier status,
 * and estimated fleet MSU for any scanned or active mission.
 */
export function calculateAnomalyShipBudget(params: AnomalyShipBudgetParams): AnomalyShipBudgetResult {
  const waves = Math.max(1, params.waves || 1);
  const waveFactor = (waves + 50) / 51;
  const waveBonusPct = Math.round((waveFactor - 1) * 1000) / 10;

  const name = params.name || 'Unknown Anomaly';
  const shipsText = cleanRewardString(params.shipsText || '');
  const hasShips = params.hasShips || !!shipsText;

  const isDelivery = params.category === 'delivery' || name.toLowerCase().includes('delivery');
  const hasResources = params.rewards.metal > 0 || params.rewards.crystal > 0 || params.rewards.deut > 0;
  const canonicalName = resolveCanonicalOrionMissionName(name, {
    isDelivery,
    hasShips,
    hasResources,
    hasArtifacts: params.hasArtifacts,
    hasExperience: params.hasExperience,
    hasPremiumItem: params.hasPremiumItem,
  });
  const missionMeta = canonicalName ? ORION_MISSION_MULTIPLIERS[canonicalName] : ORION_MISSION_MULTIPLIERS[name];
  const archetypeMultiplier = missionMeta?.multiplier || (isDelivery ? 13.0 : 12.0);

  let archetypeTier: 'S+' | 'S' | 'A' | 'B' | 'U';
  if (missionMeta) {
    archetypeTier = missionMeta.tier;
  } else if (params.hasArtifacts || params.hasExperience || name.toLowerCase().includes('lifeform') || name.toLowerCase().includes('artifact')) {
    archetypeTier = 'U';
  } else if (
    canonicalName === 'Chaos Mission' ||
    canonicalName === 'Fighter Armada' ||
    name === 'Chaos Mission' ||
    name === 'Fighter Armada' ||
    archetypeMultiplier >= 25.0
  ) {
    archetypeTier = 'S+';
  } else if (archetypeMultiplier >= 14.0) {
    archetypeTier = 'S';
  } else if (archetypeMultiplier >= 11.0) {
    archetypeTier = 'A';
  } else {
    archetypeTier = 'B';
  }
  const isDeliveryMission = missionMeta?.isDelivery ?? isDelivery;

  const intel = cachedPlayerClassIntel;
  const ecoSpeed = Math.max(1, params.economySpeed ?? intel?.universeSpeed ?? 1);
  const envMult = params.environment === 'pvp' ? (intel?.pvpMultiplier || 2.0) : (intel?.pveMultiplier || 1.0);

  // 0.0306 is the 1x-economy baseline constant (0.0306 * 10 = 0.306 at 10x economy speed)
  const highTierBaseBudget = params.lithiumCost * 0.0306 * ecoSpeed * waveFactor * archetypeMultiplier * envMult;
  const lowTierBaseBudget = highTierBaseBudget * 0.375;

  let rollStatus: 'high_roll' | 'low_roll' | 'guaranteed' | 'utility' = 'high_roll';
  let rollTierLabel = 'Full Budget';
  let rollAuditSummary = '100% Full Mission Budget';
  let shipBudgetMsu = 0;

  const empireBonuses = cachedEmpireAnomalyBonuses;
  const metalMult = 1 + (Math.max(0, empireBonuses?.metalBonusPct || 0) / 100);
  const crystalMult = 1 + (Math.max(0, empireBonuses?.crystalBonusPct || 0) / 100);
  const deutMult = 1 + (Math.max(0, empireBonuses?.deutBonusPct || 0) / 100);
  const shipsMult = 1 + (Math.max(0, empireBonuses?.shipsBonusPct || 0) / 100);

  const rawBaseMetal = (params.rewards.metal > 0 && metalMult > 0) ? (params.rewards.metal / metalMult) : 0;
  const rawBaseCrystal = (params.rewards.crystal > 0 && crystalMult > 0) ? (params.rewards.crystal / crystalMult) : 0;
  const rawBaseDeut = (params.rewards.deut > 0 && deutMult > 0) ? (params.rewards.deut / deutMult) : 0;
  const rawResourceBudgetMsu = (rawBaseMetal * 1.0) + (rawBaseCrystal * 1.5) + (rawBaseDeut * 3.0);

  const perWaveRawBudget = waves > 0 ? highTierBaseBudget / waves : highTierBaseBudget;
  const estResWaves = perWaveRawBudget > 0 ? Math.round(rawResourceBudgetMsu / perWaveRawBudget) : 0;

  const hasLifeformRewards =
    params.hasArtifacts ||
    params.hasExperience ||
    canonicalName === 'Lifeform Rescue' ||
    canonicalName === 'Lifeform Discovery' ||
    canonicalName === 'Lifeform Encounter' ||
    name.toLowerCase().includes('lifeform');

  const parseMaxInterval = (raw?: string): number => {
    if (!raw) return 0;
    const nums = parseShipCountRange(raw);
    return nums.length > 0 ? nums[nums.length - 1] : 0;
  };

  if (hasLifeformRewards) {
    rollStatus = 'utility';
    rollTierLabel = 'Utility';
    if (!hasShips) {
      rollAuditSummary = 'Lifeform Tech & Species Progression (Artifacts / XP)';
      shipBudgetMsu = 0;
    } else {
      let resolvedKArt: number | null = null;
      if (params.hasArtifacts && params.stars >= 1) {
        const artMax = parseMaxInterval(params.artifactAmount);
        const xpMax = parseMaxInterval(params.experienceAmount);
        if (artMax > 0 && xpMax > 0) {
          const artFactor = 0.10 / params.stars;
          const rawKArt = (artMax / (artFactor * xpMax)) * waves;
          const roundedKArt = Math.round(rawKArt);
          if (roundedKArt >= 1 && roundedKArt <= waves && Math.abs(rawKArt - roundedKArt) <= 0.05) {
            resolvedKArt = roundedKArt;
          }
        }
      }

      const kRes = params.rewards.msu > 0 ? estResWaves : 0;

      if (resolvedKArt !== null) {
        const kShip = Math.max(0, waves - kRes - resolvedKArt);
        shipBudgetMsu = Math.round(perWaveRawBudget * kShip * shipsMult * ORION_SHIP_CONVERSION_FACTOR);
        rollAuditSummary = `Lifeform Waves (${kRes} Res · ${kShip} Ship · ${resolvedKArt} Art + Free XP)`;
      } else if (params.rewards.msu === 0) {
        shipBudgetMsu = Math.round(highTierBaseBudget * shipsMult * ORION_SHIP_CONVERSION_FACTOR);
        rollAuditSummary = params.hasArtifacts
          ? 'Lifeform Progression (Artifacts / XP + Estimated Fleet — artifact waves may overlap)'
          : `Lifeform Waves (0 Res · ${waves} Ship + Free XP)`;
      } else {
        const remainingBudgetRaw = highTierBaseBudget - rawResourceBudgetMsu;
        if (remainingBudgetRaw > 0) {
          shipBudgetMsu = Math.round(remainingBudgetRaw * shipsMult * ORION_SHIP_CONVERSION_FACTOR);
        } else {
          const parts = parseShipCountRange(shipsText);
          const avgShips = parts.length > 0 ? (parts[0] + parts[parts.length - 1]) / 2 : 0;
          shipBudgetMsu = Math.round(avgShips * 6000 * shipsMult * ORION_SHIP_CONVERSION_FACTOR);
        }
        rollAuditSummary = params.hasArtifacts
          ? `Lifeform Split (${kRes}/${waves} res waves + Fleet — artifact waves may overlap)`
          : `Lifeform Waves (${kRes} Res · ${Math.max(0, waves - kRes)} Ship + Free XP)`;
      }
    }
  } else if (isDeliveryMission) {
    rollStatus = 'guaranteed';
    rollTierLabel = 'Guaranteed';

    if (hasShips) {
      rollAuditSummary = params.rewards.msu > 0
        ? `100% Delivery (${estResWaves}/${waves} res waves + Cargo Fleet)`
        : '100% Delivery (Cargo Fleet)';

      if (params.rewards.msu === 0) {
        shipBudgetMsu = Math.round(highTierBaseBudget * shipsMult * ORION_SHIP_CONVERSION_FACTOR);
      } else {
        const remainingBudgetRaw = highTierBaseBudget - rawResourceBudgetMsu;
        if (remainingBudgetRaw > 0) {
          shipBudgetMsu = Math.round(remainingBudgetRaw * shipsMult * ORION_SHIP_CONVERSION_FACTOR);
        } else {
          const parts = parseShipCountRange(shipsText);
          const avgShips = parts.length > 0 ? (parts[0] + parts[parts.length - 1]) / 2 : 0;
          // In delivery missions, cargo fleet average is ~5,000 - 6,000 MSU (Small Cargo 5k, Large Cargo 15k)
          shipBudgetMsu = Math.round(avgShips * 5000 * shipsMult * ORION_SHIP_CONVERSION_FACTOR);
        }
      }
    } else {
      rollAuditSummary = '100% Delivery (Zero Risk, Zero Combat Loss)';
      shipBudgetMsu = 0;
    }
  } else if (hasShips && params.rewards.msu === 0) {
    // Verified across 318 PTS scans: no 0.375x Low Roll exists; ship-only combat missions use the full budget.
    rollStatus = 'high_roll';
    rollTierLabel = 'Full Budget';
    rollAuditSummary = '100% Full Fleet Budget';
    shipBudgetMsu = Math.round(highTierBaseBudget * shipsMult * ORION_SHIP_CONVERSION_FACTOR);
  } else if (hasShips && params.rewards.msu > 0) {
    // Split missions divide waves exactly between resources and ships (k/w integer fractions of full budget).
    rollStatus = 'high_roll';
    rollTierLabel = 'Full Budget';
    rollAuditSummary = `100% Split (${estResWaves}/${waves} res waves + Fleet)`;
    const remainingBudgetRaw = highTierBaseBudget - rawResourceBudgetMsu;
    if (remainingBudgetRaw > 0) {
      shipBudgetMsu = Math.round(remainingBudgetRaw * shipsMult * ORION_SHIP_CONVERSION_FACTOR);
    } else {
      const parts = parseShipCountRange(shipsText);
      const avgShips = parts.length > 0 ? (parts[0] + parts[parts.length - 1]) / 2 : 0;
      shipBudgetMsu = Math.round(avgShips * 6000 * shipsMult * ORION_SHIP_CONVERSION_FACTOR);
    }
  } else {
    const ratio = highTierBaseBudget > 0 ? rawResourceBudgetMsu / highTierBaseBudget : 0;
    rollStatus = 'high_roll';
    rollTierLabel = 'Full Budget';
    if (ratio >= 0.92) {
      rollAuditSummary = '100% Full Mission Budget';
    } else {
      rollAuditSummary = `Partial payout (${estResWaves}/${waves} res waves — remaining wave is item/artifacts/other)`;
    }
  }

  const fleetDeduction = deduceFleetFromBudget(shipBudgetMsu, shipsText, isDeliveryMission, waves);
  const totalEffectiveMsu = params.rewards.msu + shipBudgetMsu;

  const minYieldClamp = 0.005 * ecoSpeed;
  const maxYieldClamp = 100.0 * ecoSpeed;
  let yieldRatio = 0;
  if (params.lithiumCost > 0 && totalEffectiveMsu > 0) {
    const raw = totalEffectiveMsu / params.lithiumCost;
    if (isFinite(raw) && raw >= minYieldClamp && raw <= maxYieldClamp) {
      yieldRatio = raw;
    }
  }

  return {
    shipBudgetMsu,
    rollStatus,
    rollTierLabel,
    rollAuditSummary,
    archetypeTier,
    archetypeMultiplier,
    waveBonusPct,
    highTierBaseBudget,
    lowTierBaseBudget,
    fleetDeduction,
    totalEffectiveMsu,
    yieldRatio,
  };
}

/**
 * Parses a single scanned anomaly card from #scannerResultHolder.
 */
function parseScannedAnomalyCard(card: HTMLElement): ScannedAnomalyData | null {
  const nameEl = card.querySelector('.scannerResultName');
  const name = nameEl?.textContent?.trim() || 'Unknown Anomaly';

  const stars = card.querySelectorAll('.scannerResultStars img').length;

  const titleEnvBadge = card.querySelector('.scannerResultTitle .scannerResultTypeIcon, .scannerResultTypeIcon:not(.titleTypeIcon)');
  const envText = titleEnvBadge?.textContent?.trim().toLowerCase() || '';
  const isPvp = (!!titleEnvBadge?.classList.contains('pvp') && !titleEnvBadge?.classList.contains('pve')) || envText === 'pvp';
  const environment: 'pvp' | 'pve' = isPvp ? 'pvp' : 'pve';

  const row = card.querySelector('.scannerResultTable .scannerResultRow:not(.header)');
  if (!row) return null;

  const cells = row.querySelectorAll('.cell');
  if (cells.length < 7) return null;

  const level = parseExactOgameInt(cells[0].textContent);

  const targetLink = cells[1].querySelector('a');
  const targetCoords = targetLink?.textContent?.trim() || cells[1].textContent?.trim() || '';
  const coordMatch = targetCoords.match(/(\d+):(\d+):(\d+)/);
  const targetGalaxy = coordMatch ? parseInt(coordMatch[1], 10) : undefined;
  const targetSystem = coordMatch ? parseInt(coordMatch[2], 10) : undefined;
  const targetPosition = coordMatch ? parseInt(coordMatch[3], 10) : undefined;

  const durationText = cells[2].textContent?.trim() || '';
  const durationHours = parseDurationHours(durationText);

  const waves = parseExactOgameInt(cells[3].textContent);
  const distance = parseExactOgameInt(cells[4].textContent);

  // Language-independent category detection: check Gameforge CSS classes on cells[5] FIRST
  // (Gameforge renders .scannerResultTypeIcon.delivery for Delivery and .scannerResultTypeIcon.pvp/.combat for Combat)
  const typeCell = cells[5];
  const hasDeliveryClass = typeCell.classList.contains('delivery') || typeCell.querySelector('.delivery') !== null;
  const hasCombatClass = typeCell.classList.contains('combat') || typeCell.querySelector('.combat, .pvp') !== null;
  const typeText = typeCell.textContent?.trim().toLowerCase() || '';
  const locaDelivery = getOrionLoca('LOCA_ORION_DELIVERY').toLowerCase();
  const locaCombat = (getOrionLoca('LOCA_ORION_COMBAT') || getOrionLoca('LOCA_ALL_COMBAT')).toLowerCase();
  const isDelivery = hasDeliveryClass ||
    (!hasCombatClass && (
      (!!locaDelivery && typeText.includes(locaDelivery)) ||
      typeText.includes('delivery') ||
      name.toLowerCase().includes('delivery')
    ));
  const isCombat = !isDelivery && (
    hasCombatClass ||
    (!!locaCombat && typeText.includes(locaCombat)) ||
    typeText.includes('combat') ||
    name.toLowerCase().includes('encounter') ||
    name.toLowerCase().includes('chaos')
  );
  const category = isDelivery ? 'delivery' : isCombat ? 'combat' : 'other';

  const costCell = cells[6];
  const costTooltip = costCell.getAttribute('data-tooltip-title') ||
                      costCell.querySelector('[data-tooltip-title]')?.getAttribute('data-tooltip-title') ||
                      costCell.getAttribute('title') ||
                      costCell.querySelector('[title]')?.getAttribute('title') ||
                      costCell.textContent?.trim();
  const lithiumCost = parseOgameAmount(costTooltip);

  const rewards = parseMissionRewards(card);
  const extras = parseScannedExtras(card);
  const rawShipText = extras.shipAmount ||
    (rewards.items || []).filter((it) => /ship|vessel|fighter|cruiser|battleship|battlecruiser|bomber|destroyer|deathstar|reaper|pathfinder/i.test(it)).join('; ') ||
    (extras.hasShips ? 'Random Ships' : '');
  const shipsText = cleanRewardString(rawShipText);

  const budget = calculateAnomalyShipBudget({
    name,
    level,
    stars,
    category,
    environment,
    waves,
    lithiumCost,
    rewards,
    shipsText,
    hasShips: extras.hasShips || !!shipsText,
    hasArtifacts: extras.hasArtifacts,
    hasExperience: extras.hasExperience,
    artifactAmount: extras.artifactAmount,
    experienceAmount: extras.experienceAmount,
    hasPremiumItem: extras.hasPremiumItem,
    economySpeed: cachedPlayerClassIntel.universeSpeed,
  });

  const totalEffectiveMsu = budget.totalEffectiveMsu;
  const shipBudgetMsu = budget.shipBudgetMsu;
  const yieldRatio = budget.yieldRatio;
  const rollStatus = budget.rollStatus;
  const rollTierLabel = budget.rollTierLabel;
  const rollAuditSummary = budget.rollAuditSummary;
  const archetypeTier = budget.archetypeTier;
  const archetypeMultiplier = budget.archetypeMultiplier;
  const waveBonusPct = budget.waveBonusPct;
  const fleetDeduction = budget.fleetDeduction;

  const hourlyMsu = durationHours > 0 && totalEffectiveMsu > 0 ? totalEffectiveMsu / durationHours : 0;
  const hourlyLithium = durationHours > 0 && lithiumCost > 0 ? Math.round(lithiumCost / durationHours) : 0;
  // Composite Resource Power Index (Balances fuel yield and progression velocity)
  const recommendedScore = lithiumCost > 0 && durationHours > 0
    ? Math.round(yieldRatio * hourlyMsu)
    : Math.round(hourlyMsu);

  const actionBtn = card.querySelector<HTMLElement>('button.discoverButton, button.investigateButton, .scannerResultButton button, button');
  const onclickStr = actionBtn?.getAttribute('onclick') || '';
  const idMatch = onclickStr.match(/(?:discover|investigate)?Anomaly\([^,]+,\s*(\d+)\)/i) ||
                  onclickStr.match(/id\s*=\s*(\d+)/i) ||
                  card.id?.match(/(\d+)/) ||
                  card.getAttribute('data-anomaly-id')?.match(/(\d+)/) ||
                  card.getAttribute('data-id')?.match(/(\d+)/);
  const cleanTarget = targetCoords.replace(/[\[\]\s]/g, '');
  const id = idMatch ? idMatch[1] : `scanned_${level}_${cleanTarget || 'unknown'}_${waves}_${Math.round(lithiumCost)}`;

  return {
    element: card,
    id,
    name,
    stars,
    environment,
    level,
    targetCoords,
    targetGalaxy,
    targetSystem,
    targetPosition,
    durationText,
    durationHours,
    waves,
    distance,
    category,
    lithiumCost,
    rewards,
    msu: totalEffectiveMsu,
    yieldRatio,
    hourlyMsu,
    hourlyLithium,
    recommendedScore,
    rank: 0,
    rollStatus,
    rollTierLabel,
    rollAuditSummary,
    archetypeTier,
    archetypeMultiplier,
    waveBonusPct,
    shipBudgetMsu,
    fleetDeduction,
  };
}

/**
 * Triggers a native browser file download for exported dataset.
 */
function triggerFileDownload(content: string, filename: string, mimeType: string = 'text/csv;charset=utf-8;'): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Injects or updates the native-styled Ranking Switcher card directly ABOVE #scannerResultHolder
 * (as a sibling, never inside #scannerResultHolder) so external addons like EasyPTRE that rebuild
 * or reorder #scannerResultHolder can never delete or detach Nexus's sort bar.
 */
function isScannerSortEnabled(): boolean {
  try {
    return localStorage.getItem('ognexus_orion_scanner_sort_enabled') !== 'false';
  } catch {
    return true;
  }
}

const DEFAULT_PAST_LITHIUM_YIELD_COUNT = 30;

function getPastLithiumYieldCountStorageKey(): string {
  const pid = document.querySelector<HTMLMetaElement>('meta[name="ogame-player-id"]')?.content?.trim() || '';
  const uni = document.querySelector<HTMLMetaElement>('meta[name="ogame-universe"]')?.content?.trim() || '';
  if (uni && pid) return `ognexus_orion_past_yield_count_${uni}_${pid}`;
  if (pid) return `ognexus_orion_past_yield_count_${pid}`;
  return 'ognexus_orion_past_yield_count';
}

function getConfiguredPastYieldCount(): number {
  try {
    const raw = localStorage.getItem(getPastLithiumYieldCountStorageKey());
    if (raw) {
      const n = parseInt(raw, 10);
      if (Number.isFinite(n) && n >= 1 && n <= 2000) return n;
    }
  } catch {}
  return DEFAULT_PAST_LITHIUM_YIELD_COUNT;
}

function setConfiguredPastYieldCount(count: number): number {
  const clamped = Math.max(1, Math.min(2000, Math.floor(count || DEFAULT_PAST_LITHIUM_YIELD_COUNT)));
  try {
    localStorage.setItem(getPastLithiumYieldCountStorageKey(), String(clamped));
  } catch {}
  return clamped;
}

type PastYieldDisplayMode = 'cutoff' | 'claim' | 'effective';

const PAST_YIELD_MODE_KEY = 'ognexus_orion_past_yield_mode';
const ADVISOR_FILTER_KEY = 'ognexus_orion_advisor_filter';

function getConfiguredPastYieldMode(): PastYieldDisplayMode {
  try {
    const raw = localStorage.getItem(PAST_YIELD_MODE_KEY);
    if (raw === 'cutoff' || raw === 'effective' || raw === 'claim') return raw;
  } catch {}
  return 'cutoff';
}

function setConfiguredPastYieldMode(mode: PastYieldDisplayMode): PastYieldDisplayMode {
  try {
    localStorage.setItem(PAST_YIELD_MODE_KEY, mode);
  } catch {}
  return mode;
}

function getConfiguredAdvisorFilter(): OrionPlaystyleFilter {
  try {
    const raw = localStorage.getItem(ADVISOR_FILTER_KEY);
    if (
      raw === 'pvp_combat' ||
      raw === 'pvp_delivery' ||
      raw === 'pve_combat' ||
      raw === 'pve_delivery'
    ) {
      return raw;
    }
  } catch {}
  return 'all';
}

function setConfiguredAdvisorFilter(mode: OrionPlaystyleFilter): OrionPlaystyleFilter {
  try {
    localStorage.setItem(ADVISOR_FILTER_KEY, mode);
  } catch {}
  return mode;
}

interface PastLithiumYieldStats {
  weightedYield: number | null;
  effectiveYield: number | null;
  totalScanLithium: number;
  totalClaimLithium: number;
  scanCount: number;
  scanSharePct: number;
  usedCount: number;
  totalAvailable: number;
  requestedCount: number;
}

let cachedPastYieldStats: PastLithiumYieldStats | null = null;
let lastPastYieldFetchTs = 0;

let cachedScanAdvisor: OrionScanCutoffResult | null = null;
let lastScanAdvisorFetchTs = 0;
let lastScanAdvisorKey = '';
let lastScanButtonClickTs = 0;

function readScannerMaxResultsFromDom(): number {
  try {
    const host = document.querySelector<HTMLElement>('#scanner, #searchGalaxy, #content');
    if (host) {
      const text = host.textContent || '';
      const match = text.match(/Max\.?\s*Results\s*:\s*(\d+)/i);
      if (match) {
        const val = parseInt(match[1], 10);
        if (val >= 1 && val <= 15) return val;
      }
    }
  } catch {}
  return 5;
}

function fetchOrionScanAdvisor(forceRefresh = false): Promise<OrionScanCutoffResult | null> {
  return new Promise((resolve) => {
    const maxResults = readScannerMaxResultsFromDom();
    const filterMode = getConfiguredAdvisorFilter();
    const settings = parseCurrentScannerSettings();
    const key = `${maxResults}_${filterMode}_${settings.scanLevelSetting || 0}`;

    if (!forceRefresh && cachedScanAdvisor && lastScanAdvisorKey === key && (Date.now() - lastScanAdvisorFetchTs < 20_000)) {
      resolve(cachedScanAdvisor);
      return;
    }

    try {
      if (typeof chrome === 'undefined' || !chrome.runtime?.id) {
        resolve(cachedScanAdvisor);
        return;
      }
      const playerId = document.querySelector<HTMLMetaElement>('meta[name="ogame-player-id"]')?.content?.trim() || '';
      const universe = document.querySelector<HTMLMetaElement>('meta[name="ogame-universe"]')?.content?.trim() || '';
      chrome.runtime.sendMessage(
        {
          type: 'GET_ORION_SCAN_ADVISOR',
          playerId,
          universe,
          maxResults,
          filterMode,
          currentScanCost: settings.scanCostLithium || 0,
          currentMaxLevel: settings.scanLevelSetting || 0,
        },
        (res) => {
          void chrome.runtime.lastError;
          if (res && res.success && res.advisor) {
            cachedScanAdvisor = res.advisor;
            lastScanAdvisorFetchTs = Date.now();
            lastScanAdvisorKey = key;
            resolve(res.advisor);
          } else {
            resolve(cachedScanAdvisor);
          }
        }
      );
    } catch {
      resolve(cachedScanAdvisor);
    }
  });
}

/**
 * Passively detects real server-confirmed Orion scans via OGame's temporary
 * `<span class="lithiumSpentIndicator">-361,810</span>` DOM element (0 network calls).
 */
function initOrionScanSpendObserver(): void {
  if (typeof window === 'undefined' || (window as any).__nexusOrionScanSpendObserverAttached) {
    return;
  }
  (window as any).__nexusOrionScanSpendObserverAttached = true;

  // Track clicks on the Scan button to cross-validate `.lithiumSpentIndicator`
  document.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const btn = target.closest<HTMLElement>(
      '#scanButton, .scanButton, button[onclick*="scan"], #scanner gradient-button button, #searchGalaxy gradient-button button'
    );
    if (btn && !btn.classList.contains('discoverButton')) {
      lastScanButtonClickTs = Date.now();
    }
  }, true);

  const handleSpentIndicator = (el: HTMLElement) => {
    // Only log when on the Scanner view
    const isScannerView = Boolean(
      document.getElementById('scannerResultTitle') ||
      document.getElementById('scannerResultHolder') ||
      document.getElementById('scanCostValue')
    );
    if (!isScannerView) return;

    const rawText = (el.textContent || '').trim();
    const spentLithium = Math.abs(parseOgameAmount(rawText));
    if (!spentLithium || spentLithium <= 0) return;

    const nowTs = Date.now();
    const lastLoggedTs = Number(el.getAttribute('data-nexus-scan-logged-ts') || '0');
    if (nowTs - lastLoggedTs < 1500) return;

    const settings = parseCurrentScannerSettings();
    const expectedScanCost = settings.scanCostLithium || 0;
    const matchesScanCost = expectedScanCost > 0 && Math.abs(spentLithium - expectedScanCost) <= Math.max(50, expectedScanCost * 0.01);
    const clickedScanRecently = nowTs - lastScanButtonClickTs <= 6000;

    // Require either an exact match with #scanCostValue OR a recent Scan button click
    if (!matchesScanCost && !clickedScanRecently) return;

    el.setAttribute('data-nexus-scan-logged-ts', String(nowTs));

    const universe = document.querySelector<HTMLMetaElement>('meta[name="ogame-universe"]')?.content?.trim() || '';
    const playerId = document.querySelector<HTMLMetaElement>('meta[name="ogame-player-id"]')?.content?.trim() || '';
    const scanTs = nowTs;

    // Wait briefly for #scannerResultHolder to finish rendering so resultsCount is accurate
    setTimeout(() => {
      try {
        if (typeof chrome === 'undefined' || !chrome.runtime?.id) return;
        const resultsCount = document.querySelectorAll('#scannerResultHolder .scannerResultCard:not(#nexus-scanner-ranking-card)').length;
        chrome.runtime.sendMessage(
          {
            type: 'LOG_ORION_SCAN',
            payload: {
              universe,
              playerId,
              timestamp: scanTs,
              scanLevel: settings.scanLevelSetting || 0,
              scanRange: settings.scanRangeSystems || 0,
              scanCostLithium: spentLithium,
              resultsCount,
            },
          },
          () => {
            void chrome.runtime.lastError;
            cachedPastYieldStats = null;
            lastPastYieldFetchTs = 0;
            cachedScanAdvisor = null;
            lastScanAdvisorFetchTs = 0;
            injectPastLithiumYieldBadge(true);
          }
        );
      } catch {}
    }, 450);
  };

  const scanNodeForIndicator = (node: Node) => {
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el.classList?.contains('lithiumSpentIndicator')) {
      handleSpentIndicator(el);
      return;
    }
    const found = el.querySelectorAll?.<HTMLElement>('.lithiumSpentIndicator');
    if (found && found.length > 0) {
      found.forEach(handleSpentIndicator);
    }
  };

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.type === 'childList') {
        m.addedNodes.forEach(scanNodeForIndicator);
      } else if (m.type === 'characterData') {
        const parentEl = m.target.parentElement;
        if (parentEl?.classList?.contains('lithiumSpentIndicator')) {
          handleSpentIndicator(parentEl);
        }
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
}

function fetchPastLithiumYieldStats(count: number): Promise<PastLithiumYieldStats> {
  return new Promise((resolve) => {
    const fallback: PastLithiumYieldStats = {
      weightedYield: null,
      effectiveYield: null,
      totalScanLithium: 0,
      totalClaimLithium: 0,
      scanCount: 0,
      scanSharePct: 0,
      usedCount: 0,
      totalAvailable: 0,
      requestedCount: count
    };
    try {
      if (typeof chrome === 'undefined' || !chrome.runtime?.id) {
        resolve(fallback);
        return;
      }
      const playerId = document.querySelector<HTMLMetaElement>('meta[name="ogame-player-id"]')?.content?.trim() || '';
      const universe = document.querySelector<HTMLMetaElement>('meta[name="ogame-universe"]')?.content?.trim() || '';
      chrome.runtime.sendMessage(
        { type: 'GET_PAST_LITHIUM_YIELD', playerId, universe, count },
        (res) => {
          void chrome.runtime.lastError;
          if (res && res.success) {
            resolve({
              weightedYield: typeof res.weightedYield === 'number' ? res.weightedYield : null,
              effectiveYield: typeof res.effectiveYield === 'number' ? res.effectiveYield : null,
              totalScanLithium: Number(res.totalScanLithium) || 0,
              totalClaimLithium: Number(res.totalClaimLithium) || 0,
              scanCount: Number(res.scanCount) || 0,
              scanSharePct: Number(res.scanSharePct) || 0,
              usedCount: Number(res.usedCount) || 0,
              totalAvailable: Number(res.totalAvailable) || 0,
              requestedCount: Number(res.requestedCount) || count
            });
          } else {
            resolve(fallback);
          }
        }
      );
    } catch {
      resolve(fallback);
    }
  });
}

function openPastLithiumYieldModal(onSaved: (stats: PastLithiumYieldStats) => void): void {
  document.getElementById('nexus-past-yield-modal-overlay')?.remove();

  const currentCount = getConfiguredPastYieldCount();
  let draftCount = currentCount;
  let draftDisplayMode = getConfiguredPastYieldMode();
  let draftFilterMode = getConfiguredAdvisorFilter();

  const overlay = document.createElement('div');
  overlay.id = 'nexus-past-yield-modal-overlay';
  overlay.className = 'nexus-past-yield-overlay';

  const closeModal = () => {
    document.removeEventListener('keydown', onKeyDown);
    overlay.remove();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') closeModal();
  };
  document.addEventListener('keydown', onKeyDown);

  const initMaxResults = readScannerMaxResultsFromDom();
  const initSettings = parseCurrentScannerSettings();
  const initScanCostStr = initSettings.scanCostLithium && initSettings.scanCostLithium > 0
    ? `${formatLithiumShort(initSettings.scanCostLithium)} Lithium`
    : 'current';

  overlay.innerHTML = `
    <div class="nexus-past-yield-modal nexus-py-v2" role="dialog" aria-modal="true" aria-labelledby="nexus-past-yield-heading">
      <div class="nexus-py-v2-head">
        <div>
          <h3 id="nexus-past-yield-heading" class="nexus-past-yield-title">Scanner Yield &amp; Verdict Settings</h3>
          <div class="nexus-py-v2-sub">Optimal cutoff guides future scans · Past yield tracks history</div>
        </div>
        <button type="button" class="nexus-past-yield-close" aria-label="Close">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
        </button>
      </div>

      <div class="nexus-py-v2-body">
        <!-- ZONE 1: FORWARD-LOOKING OPTIMAL CUTOFF -->
        <div class="nexus-py-zone nexus-py-zone-cutoff">
          <div class="nexus-py-zone-head">
            <span class="nexus-py-zone-kicker violet">What to Take Now · Optimal Cutoff</span>
            <span id="nexus-past-yield-scanned-meta" class="nexus-py-zone-meta">—</span>
          </div>
          <div class="nexus-py-cutoff-hero">
            <div class="nexus-py-cutoff-num-wrap">
              <span id="nexus-past-yield-cutoff-val" class="nexus-py-cutoff-val">—</span>
              <span class="nexus-py-cutoff-unit">MSU / Lithium</span>
            </div>
          </div>
          <div class="nexus-py-cutoff-explain">
            Forward-looking rule based on your <strong>${initScanCostStr}</strong> scan cost &amp; ${initMaxResults} results/scan. Past scans never penalize this cutoff.
          </div>
          <div class="nexus-py-mini-label">Playstyle Filter</div>
          <div class="nexus-py-filter-strip" id="nexus-advisor-filter-group">
            <button type="button" class="nexus-py-strip-pill is-all t-all ${draftFilterMode === 'all' ? 'active' : ''}" data-filter="all">All</button>
            <button type="button" class="nexus-py-strip-pill t-pvp_combat ${draftFilterMode === 'pvp_combat' ? 'active' : ''}" data-filter="pvp_combat">PvP Combat</button>
            <button type="button" class="nexus-py-strip-pill t-pvp_delivery ${draftFilterMode === 'pvp_delivery' ? 'active' : ''}" data-filter="pvp_delivery">PvP Delivery</button>
            <button type="button" class="nexus-py-strip-pill t-pve_combat ${draftFilterMode === 'pve_combat' ? 'active' : ''}" data-filter="pve_combat">PvE Combat</button>
            <button type="button" class="nexus-py-strip-pill t-pve_delivery ${draftFilterMode === 'pve_delivery' ? 'active' : ''}" data-filter="pve_delivery">PvE Delivery</button>
          </div>
        </div>

        <!-- ZONE 2: BACKWARD-LOOKING PAST PERFORMANCE -->
        <div class="nexus-py-zone">
          <div class="nexus-py-zone-head">
            <span class="nexus-py-zone-kicker">Your Past Performance (Last <span id="nexus-past-yield-desc-n">${currentCount}</span> Missions)</span>
            <span id="nexus-past-yield-preview-sub" class="nexus-py-zone-meta">Loading...</span>
          </div>

          <div class="nexus-py-stat-grid">
            <div class="nexus-py-stat-card">
              <span class="nexus-py-stat-label">Claim MSU / Lithium</span>
              <span id="nexus-past-yield-preview-val" class="nexus-py-stat-val claim">—</span>
              <span class="nexus-py-stat-sub">Mission claims only</span>
            </div>
            <div class="nexus-py-stat-card">
              <span class="nexus-py-stat-label">Effective MSU / Lithium</span>
              <span id="nexus-past-yield-effective-val" class="nexus-py-stat-val">—</span>
              <span id="nexus-past-yield-effective-sub" class="nexus-py-stat-sub">Includes scan costs</span>
            </div>
          </div>

          <div class="nexus-py-controls-stack">
            <div>
              <label for="nexus-past-yield-input" class="nexus-py-mini-label">Past Missions Window</label>
              <div class="nexus-past-yield-input-row">
                <input
                  id="nexus-past-yield-input"
                  type="text"
                  inputmode="numeric"
                  pattern="[0-9]*"
                  maxlength="4"
                  value="${currentCount}"
                  class="nexus-past-yield-input"
                />
                <div class="nexus-past-yield-presets">
                  <button type="button" class="nexus-past-yield-preset ${currentCount === 15 ? 'active' : ''}" data-n="15">15</button>
                  <button type="button" class="nexus-past-yield-preset ${currentCount === 30 ? 'active' : ''}" data-n="30">30</button>
                  <button type="button" class="nexus-past-yield-preset ${currentCount === 50 ? 'active' : ''}" data-n="50">50</button>
                  <button type="button" class="nexus-past-yield-preset ${currentCount === 100 ? 'active' : ''}" data-n="100">100</button>
                </div>
              </div>
            </div>

            <div>
              <label class="nexus-py-mini-label">Scanner Header Badge</label>
              <div class="nexus-past-yield-seg-group triple" id="nexus-past-yield-mode-group">
                <button type="button" class="nexus-past-yield-seg violet ${draftDisplayMode === 'cutoff' ? 'active' : ''}" data-mode="cutoff">Optimal Cutoff</button>
                <button type="button" class="nexus-past-yield-seg ${draftDisplayMode === 'claim' ? 'active' : ''}" data-mode="claim">Claim Yield</button>
                <button type="button" class="nexus-past-yield-seg ${draftDisplayMode === 'effective' ? 'active' : ''}" data-mode="effective">Effective</button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="nexus-py-v2-foot">
        <span class="nexus-py-v2-foot-note">Header shows: <strong id="nexus-py-foot-mode">${draftDisplayMode === 'cutoff' ? 'Optimal Cutoff' : draftDisplayMode === 'effective' ? 'Effective Yield' : 'Claim Yield'}</strong></span>
        <div class="nexus-past-yield-actions">
          <button type="button" class="nexus-past-yield-btn-cancel">Cancel</button>
          <button type="button" class="nexus-past-yield-btn-save">Save</button>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  const inputEl = overlay.querySelector<HTMLInputElement>('#nexus-past-yield-input')!;
  const descNumEl = overlay.querySelector<HTMLElement>('#nexus-past-yield-desc-n')!;
  const valEl = overlay.querySelector<HTMLElement>('#nexus-past-yield-preview-val')!;
  const subEl = overlay.querySelector<HTMLElement>('#nexus-past-yield-preview-sub')!;
  const effValEl = overlay.querySelector<HTMLElement>('#nexus-past-yield-effective-val')!;
  const effSubEl = overlay.querySelector<HTMLElement>('#nexus-past-yield-effective-sub')!;
  const cutoffValEl = overlay.querySelector<HTMLElement>('#nexus-past-yield-cutoff-val')!;
  const scannedMetaEl = overlay.querySelector<HTMLElement>('#nexus-past-yield-scanned-meta')!;
  const footModeEl = overlay.querySelector<HTMLElement>('#nexus-py-foot-mode')!;
  const presetBtns = Array.from(overlay.querySelectorAll<HTMLButtonElement>('.nexus-past-yield-preset'));
  const modeBtns = Array.from(overlay.querySelectorAll<HTMLButtonElement>('#nexus-past-yield-mode-group .nexus-past-yield-seg'));
  const filterBtns = Array.from(overlay.querySelectorAll<HTMLButtonElement>('#nexus-advisor-filter-group .nexus-py-strip-pill'));

  let latestStats: PastLithiumYieldStats = {
    weightedYield: null,
    effectiveYield: null,
    totalScanLithium: 0,
    totalClaimLithium: 0,
    scanCount: 0,
    scanSharePct: 0,
    usedCount: 0,
    totalAvailable: 0,
    requestedCount: currentCount
  };

  const refreshCutoffPreview = (fMode: OrionPlaystyleFilter) => {
    const maxResults = readScannerMaxResultsFromDom();
    const settings = parseCurrentScannerSettings();
    const playerId = document.querySelector<HTMLMetaElement>('meta[name="ogame-player-id"]')?.content?.trim() || '';
    const universe = document.querySelector<HTMLMetaElement>('meta[name="ogame-universe"]')?.content?.trim() || '';
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime?.id) {
        chrome.runtime.sendMessage(
          {
            type: 'GET_ORION_SCAN_ADVISOR',
            playerId,
            universe,
            maxResults,
            filterMode: fMode,
            currentScanCost: settings.scanCostLithium || 0,
            currentMaxLevel: settings.scanLevelSetting || 0,
          },
          (res) => {
            void chrome.runtime.lastError;
            if (draftFilterMode !== fMode) return;
            const adv: OrionScanCutoffResult | null = res?.success ? res.advisor : null;
            if (adv && adv.ready) {
              const cutStr = `${adv.eStar.toFixed(1)}x`;
              cutoffValEl.textContent = `≥ ${cutStr}`;
              scannedMetaEl.textContent = `${adv.sampleSize.toLocaleString()} scanned`;
            } else if (adv) {
              cutoffValEl.textContent = 'Learning';
              scannedMetaEl.textContent = `${adv.sampleSize}/${adv.minSampleSize} scanned`;
            } else {
              cutoffValEl.textContent = '—';
              scannedMetaEl.textContent = 'No scan data';
            }
          }
        );
      }
    } catch {}
  };

  const refreshPreview = async (n: number) => {
    const safeN = Math.max(1, Math.min(2000, Math.floor(n || DEFAULT_PAST_LITHIUM_YIELD_COUNT)));
    draftCount = safeN;
    descNumEl.textContent = String(safeN);
    presetBtns.forEach((b) => b.classList.toggle('active', Number(b.getAttribute('data-n')) === safeN));

    const stats = await fetchPastLithiumYieldStats(safeN);
    if (draftCount !== safeN) return;
    latestStats = stats;

    if (stats.weightedYield !== null && stats.usedCount > 0) {
      valEl.textContent = `${stats.weightedYield.toFixed(1)}x`;
      subEl.textContent = `${stats.usedCount} of ${stats.totalAvailable}`;
    } else {
      valEl.textContent = '—';
      subEl.textContent = 'No missions yet';
    }

    if (stats.effectiveYield !== null && stats.usedCount > 0) {
      const share = stats.scanSharePct || 0;
      const semanticClass = share >= 45 ? 'eff-bad' : share >= 25 ? 'eff-warn' : 'eff-good';
      const semanticColor = share >= 45 ? '#f87171' : share >= 25 ? '#fbbf24' : '#34d399';
      effValEl.textContent = `${stats.effectiveYield.toFixed(1)}x`;
      effValEl.className = `nexus-py-stat-val ${semanticClass}`;
      if (stats.scanCount > 0) {
        effSubEl.innerHTML = `${stats.scanCount} scan${stats.scanCount === 1 ? '' : 's'} · <strong style="color:${semanticColor};">${share.toFixed(1)}% scan spend</strong>`;
      } else {
        effSubEl.textContent = 'No scans logged in window';
      }
    } else {
      effValEl.textContent = '—';
      effValEl.className = 'nexus-py-stat-val';
      effSubEl.textContent = 'Includes scan costs';
    }
  };

  refreshPreview(currentCount);
  refreshCutoffPreview(draftFilterMode);

  modeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const raw = btn.getAttribute('data-mode');
      draftDisplayMode = raw === 'cutoff' || raw === 'effective' ? raw : 'claim';
      modeBtns.forEach((b) => b.classList.toggle('active', b === btn));
      footModeEl.textContent = draftDisplayMode === 'cutoff' ? 'Optimal Cutoff' : draftDisplayMode === 'effective' ? 'Effective Yield' : 'Claim Yield';
    });
  });

  filterBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const f = btn.getAttribute('data-filter') as OrionPlaystyleFilter;
      draftFilterMode = (
        f === 'pvp_combat' ||
        f === 'pvp_delivery' ||
        f === 'pve_combat' ||
        f === 'pve_delivery'
      ) ? f : 'all';
      filterBtns.forEach((b) => b.classList.toggle('active', b === btn));
      refreshCutoffPreview(draftFilterMode);
    });
  });

  inputEl.addEventListener('input', () => {
    const digits = inputEl.value.replace(/\D/g, '');
    if (digits !== inputEl.value) inputEl.value = digits;
    const parsed = parseInt(digits, 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      refreshPreview(parsed);
    }
  });

  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      overlay.querySelector<HTMLButtonElement>('.nexus-past-yield-btn-save')?.click();
    }
  });

  presetBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const n = Number(btn.getAttribute('data-n')) || DEFAULT_PAST_LITHIUM_YIELD_COUNT;
      inputEl.value = String(n);
      refreshPreview(n);
    });
  });

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeModal();
  });
  overlay.querySelector('.nexus-past-yield-close')?.addEventListener('click', closeModal);
  overlay.querySelector('.nexus-past-yield-btn-cancel')?.addEventListener('click', closeModal);
  overlay.querySelector('.nexus-past-yield-btn-save')?.addEventListener('click', async () => {
    const parsed = parseInt(inputEl.value, 10);
    const savedCount = setConfiguredPastYieldCount(Number.isFinite(parsed) ? parsed : draftCount);
    setConfiguredPastYieldMode(draftDisplayMode);
    setConfiguredAdvisorFilter(draftFilterMode);

    const finalStats = latestStats.requestedCount === savedCount
      ? latestStats
      : await fetchPastLithiumYieldStats(savedCount);
    cachedPastYieldStats = finalStats;
    lastPastYieldFetchTs = Date.now();
    cachedScanAdvisor = null;
    lastScanAdvisorFetchTs = 0;

    onSaved(finalStats);
    fetchOrionScanAdvisor(true).then(() => {
      injectPastLithiumYieldBadge(true);
      initOrionScannerEnhancer(true, false);
    });
    closeModal();
  });

  inputEl.focus();
  inputEl.select();
}

function injectPastLithiumYieldBadge(forceRefresh = false): void {
  const titleHost = document.getElementById('scannerResultTitle');
  if (!titleHost) return;

  // Clean up any legacy placement inside #lithiumQuantity
  const oldLithiumHost = document.getElementById('lithiumQuantity');
  if (oldLithiumHost) {
    oldLithiumHost.classList.remove('nexus-lithium-qty-host');
    oldLithiumHost.querySelector('#nexus-past-lithium-yield')?.remove();
  }

  titleHost.classList.add('nexus-scanner-title-host');

  const applyStatsToBadge = (stats: PastLithiumYieldStats) => {
    const captionEl = document.querySelector<HTMLElement>('#nexus-past-lithium-yield .nexus-past-yield-caption');
    const valEl = document.getElementById('nexus-past-yield-value');
    const cogBtn = document.querySelector<HTMLElement>('#nexus-past-lithium-yield .nexus-past-yield-cog');
    const displayMode = getConfiguredPastYieldMode();

    if (displayMode === 'cutoff') {
      const adv = cachedScanAdvisor;
      if (captionEl) captionEl.textContent = 'Target Cutoff:';
      if (valEl) {
        valEl.textContent = adv && adv.ready
          ? `≥ ${adv.eStar.toFixed(1)}x`
          : adv
            ? `Learning (${adv.sampleSize}/${adv.minSampleSize})`
            : '—';
      }
      if (cogBtn) {
        const tip = adv && adv.ready
          ? `Optimal Scan Cutoff | Take missions ≥ ${adv.eStar.toFixed(1)}x MSU/Li (${adv.sampleSize.toLocaleString()} scanned). Click to configure.`
          : `Optimal Scan Cutoff | Forward-looking threshold for Investigate verdicts. Click to configure.`;
        cogBtn.setAttribute('data-nexus-tooltip-title', tip);
      }
      if (!adv) {
        fetchOrionScanAdvisor(false).then((loaded) => {
          if (loaded && getConfiguredPastYieldMode() === 'cutoff') {
            applyStatsToBadge(stats);
          }
        });
      }
      return;
    }

    const shownVal = displayMode === 'effective' ? (stats.effectiveYield ?? stats.weightedYield) : stats.weightedYield;

    if (captionEl) {
      captionEl.textContent = displayMode === 'effective' ? 'Effective Yield:' : 'Past Lithium Yield:';
    }
    if (valEl) {
      valEl.textContent = shownVal !== null && stats.usedCount > 0
        ? `${shownVal.toFixed(1)}x`
        : '—';
    }
    if (cogBtn) {
      let tip: string;
      if (stats.weightedYield !== null && stats.usedCount > 0) {
        const effPart = stats.effectiveYield !== null && stats.scanCount > 0
          ? ` · Effective (incl. ${stats.scanCount} scans): ${stats.effectiveYield.toFixed(1)}x (${stats.scanSharePct.toFixed(1)}% scan spend)`
          : '';
        tip = `Past Lithium Yield | Claim: ${stats.weightedYield.toFixed(1)}x across last ${stats.usedCount} missions${effPart}. Click to configure.`;
      } else {
        tip = `Past Lithium Yield | Averages MSU/Lithium over your last ${stats.requestedCount} Anomaly missions. Click to configure.`;
      }
      cogBtn.setAttribute('data-nexus-tooltip-title', tip);
    }
  };

  let wrap = titleHost.querySelector<HTMLElement>('#nexus-past-lithium-yield');
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.id = 'nexus-past-lithium-yield';
    wrap.className = 'nexus-past-lithium-yield';
    wrap.innerHTML = `
      <span class="nexus-past-yield-caption">Past Lithium Yield:</span>
      <span class="nexus-past-yield-num" id="nexus-past-yield-value">—</span>
      <button
        type="button"
        class="nexus-past-yield-cog nexus-tooltip-trigger ogl_ready"
        aria-label="Configure Past Lithium Yield window"
        data-nexus-tooltip-title="Past Lithium Yield | Click to set how many past Anomaly missions are averaged."
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
      </button>
    `;
    titleHost.appendChild(wrap);

    const cogBtn = wrap.querySelector<HTMLButtonElement>('.nexus-past-yield-cog');
    cogBtn?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openPastLithiumYieldModal((updatedStats) => {
        applyStatsToBadge(updatedStats);
      });
    });
  }

  const count = getConfiguredPastYieldCount();
  const isFresh = !forceRefresh && cachedPastYieldStats && cachedPastYieldStats.requestedCount === count && (Date.now() - lastPastYieldFetchTs < 15_000);
  if (isFresh && cachedPastYieldStats) {
    applyStatsToBadge(cachedPastYieldStats);
    return;
  }

  fetchPastLithiumYieldStats(count).then((stats) => {
    cachedPastYieldStats = stats;
    lastPastYieldFetchTs = Date.now();
    applyStatsToBadge(stats);
  });
}

function injectScannerRankingSwitcher(
  cardsContainer: HTMLElement,
  mode: ScannerRankingMode,
  sortEnabled: boolean
): HTMLElement {
  // Purge any legacy standalone headers or advisor banners
  document.querySelector('#nexus-scanner-ranking-section')?.remove();
  document.querySelector('#nexus-scanner-advisor')?.remove();

  // Remove any legacy ranking card accidentally nested inside #scannerResultHolder
  const nestedOld = cardsContainer.querySelector<HTMLElement>('#nexus-scanner-ranking-card');
  if (nestedOld) nestedOld.remove();

  const parent = cardsContainer.parentElement;
  let rankingCard = (parent?.querySelector<HTMLElement>(':scope > #nexus-scanner-ranking-card'))
    || document.querySelector<HTMLElement>('#nexus-scanner-ranking-card');

  if (!rankingCard) {
    rankingCard = document.createElement('div');
    rankingCard.id = 'nexus-scanner-ranking-card';
    rankingCard.className = 'nexus-scanner-ranking-card';
  } else {
    rankingCard.className = 'nexus-scanner-ranking-card';
  }

  if (parent && cardsContainer.previousElementSibling !== rankingCard) {
    parent.insertBefore(rankingCard, cardsContainer);
  } else if (!parent && cardsContainer.firstChild !== rankingCard) {
    cardsContainer.prepend(rankingCard);
  }

  // Prevent re-rendering and DOM thrashing if mode & sortEnabled are unchanged (stops UI blinking)
  const renderKey = `${mode}_${sortEnabled ? 'on' : 'off'}`;
  const currentRenderedKey = rankingCard.getAttribute('data-nexus-ranking-mode');
  if (currentRenderedKey === renderKey && rankingCard.querySelector('.nexus-ranking-switch-pill')) {
    return rankingCard;
  }
  rankingCard.setAttribute('data-nexus-ranking-mode', renderKey);

  const nexusIconUrl = (typeof chrome !== 'undefined' && chrome.runtime?.getURL)
    ? chrome.runtime.getURL('icons/nexus.png')
    : '';

  rankingCard.innerHTML = `
    <div class="nexus-ranking-card-bar ${sortEnabled ? '' : 'nexus-sort-disabled'}">
      <div class="nexus-ranking-card-meta">
        <span class="nexus-ranking-title-label">Sort by:</span>
        <button
          type="button"
          class="nexus-sort-toggle ${sortEnabled ? 'is-on' : 'is-off'} nexus-tooltip-trigger ogl_ready"
          role="switch"
          aria-checked="${sortEnabled ? 'true' : 'false'}"
          data-nexus-tooltip-title="Auto-Sort Missions | ON: Nexus reorders cards by your chosen ranking mode. OFF: Keeps native or external addon card order while still showing Nexus rankings and Mission Briefings."
        >
          <span class="nexus-sort-toggle-track"><span class="nexus-sort-toggle-thumb"></span></span>
          <span class="nexus-sort-toggle-text">${sortEnabled ? 'ON' : 'OFF'}</span>
        </button>
      </div>
      <div class="nexus-ranking-switch-pill" role="tablist" aria-label="Anomaly Ranking Mode">
        <div class="nexus-ranking-switch-btn ${mode === 'yield' ? 'active' : ''}" role="button" tabindex="0" data-mode="yield">
          <div class="nexus-switch-row-title">
            <span class="nexus-switch-icon">⚡</span>
            <span class="nexus-switch-text">Resource Yield</span>
          </div>
          <div class="nexus-switch-row-desc">
            <span class="nexus-switch-metric">(MSU / Lithium)</span>
            <div class="infoIcon nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="Resource Yield | Sorts anomalies by highest MSU return per Lithium fuel spent. Best for maximizing resource efficiency from every Lithium canister spent.">🛈</div>
          </div>
        </div>

        <div class="nexus-ranking-switch-btn ${mode === 'speed' ? 'active' : ''}" role="button" tabindex="0" data-mode="speed">
          <div class="nexus-switch-row-title">
            <span class="nexus-switch-icon">⏱️</span>
            <span class="nexus-switch-text">Hourly Yield</span>
          </div>
          <div class="nexus-switch-row-desc">
            <span class="nexus-switch-metric">(MSU / h)</span>
            <div class="infoIcon nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="Hourly Yield | Sorts anomalies by fastest hourly MSU progression velocity. Best for active commanders seeking rapid resource gains per fleet slot hour.">🛈</div>
          </div>
        </div>

        <div class="nexus-ranking-switch-btn ${mode === 'level' ? 'active' : ''}" role="button" tabindex="0" data-mode="level">
          <div class="nexus-switch-row-title">
            <span class="nexus-switch-icon"><img src="https://gf2.geo.gfsrv.net/cdn44/7ef2d95e5a8c85f029967869e8ac5b.png" class="nexus-switch-icon-img" alt="Anomaly" style="width: 14px; height: 14px; vertical-align: middle; display: inline-block; object-fit: contain; filter: sepia(1) saturate(700%) hue-rotate(-25deg) brightness(1.05);" /></span>
            <span class="nexus-switch-text">Anomaly Level</span>
          </div>
          <div class="nexus-switch-row-desc">
            <span class="nexus-switch-metric">(Highest Lv)</span>
            <div class="infoIcon nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="Anomaly Level | Puts the highest-level anomalies at the top (ties broken by MSU / Lith). Useful when you want the biggest missions or are pushing level.">🛈</div>
          </div>
        </div>
      </div>


    </div>
  `;

  // Attach Sort ON/OFF toggle listener
  const sortToggleBtn = rankingCard.querySelector<HTMLElement>('.nexus-sort-toggle');
  sortToggleBtn?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const nextEnabled = !sortEnabled;
    try {
      localStorage.setItem('ognexus_orion_scanner_sort_enabled', nextEnabled ? 'true' : 'false');
    } catch {}
    initOrionScannerEnhancer(true, nextEnabled);
  });

  // Attach click listener to toggle buttons
  const buttons = rankingCard.querySelectorAll<HTMLElement>('.nexus-ranking-switch-btn');
  buttons.forEach((btn) => {
    btn.addEventListener('click', (e) => {
      if ((e.target as Element | null)?.closest('.infoIcon, .nexus-tooltip-trigger')) {
        return;
      }
      e.preventDefault();
      const newMode = btn.getAttribute('data-mode') as ScannerRankingMode;
      if (newMode && newMode !== mode) {
        localStorage.setItem('ognexus_orion_scanner_ranking_mode', newMode);
        initOrionScannerEnhancer(true, sortEnabled);
      }
    });
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        btn.click();
      }
    });
  });

  // Attach export button listener
  rankingCard.querySelector('.nexus-btn-export-dataset')?.addEventListener('click', async (e) => {
    e.preventDefault();
    const metaUniverse = document.querySelector('meta[name="ogame-universe"]')?.getAttribute('content') || '';
    const csv = await exportScannedAnomaliesAsCsv(metaUniverse);
    if (!csv) {
      alert('No pure resource scanned anomalies recorded yet.');
      return;
    }
    const dateStr = new Date().toISOString().slice(0, 10);
    triggerFileDownload(csv, `orion_scanned_anomalies_${metaUniverse || 'all'}_${dateStr}.csv`, 'text/csv');
  });

  initOrionNativeTooltipEngine();
  return rankingCard;
}

interface ScannedExtras {
  hasShips: boolean;
  shipAmount: string;
  hasArtifacts: boolean;
  artifactAmount: string;
  hasExperience: boolean;
  experienceAmount: string;
  hasPremiumItem: boolean;
}

/**
 * Formats a reward interval string (e.g. "102 - 1,020", "16.590 – 79.010", "5000")
 * into a clean, human-readable format across all OGame locales. Collapses identical min/max.
 */
function formatRewardInterval(raw: string | number | undefined, defaultUnit: string = ''): string {
  if (raw === undefined || raw === null || raw === '') {
    return defaultUnit ? `Drop (${defaultUnit})` : 'Drop';
  }
  let str = String(raw).trim();
  // Strip English or localized unit labels if already present in text
  str = str.replace(/(artefacts?|artifacts?|species\s*experience|experience|xp|ships?|vessels?)/gi, '').trim();

  // Locale-safe range parsing (handles ".", ",", and spaces as thousands separators)
  const parts = parseShipCountRange(str);
  if (parts.length >= 2) {
    const minVal = parts[0];
    const maxVal = parts[parts.length - 1];
    if (minVal === maxVal) {
      return defaultUnit ? `${minVal.toLocaleString()} ${defaultUnit}` : minVal.toLocaleString();
    }
    const range = `${minVal.toLocaleString()} – ${maxVal.toLocaleString()}`;
    return defaultUnit ? `${range} ${defaultUnit}` : range;
  }

  if (parts.length === 1 && parts[0] > 0) {
    return defaultUnit ? `${parts[0].toLocaleString()} ${defaultUnit}` : parts[0].toLocaleString();
  }

  // Fallback for abbreviated amounts or plain text
  const singleVal = parseLocalizedOgameAmount(str);
  if (singleVal > 0) {
    return defaultUnit ? `${singleVal.toLocaleString()} ${defaultUnit}` : singleVal.toLocaleString();
  }

  return defaultUnit ? `${str} ${defaultUnit}` : str;
}

function parseScannedExtras(card: HTMLElement): ScannedExtras {
  const result: ScannedExtras = {
    hasShips: false,
    shipAmount: '',
    hasArtifacts: false,
    artifactAmount: '',
    hasExperience: false,
    experienceAmount: '',
    hasPremiumItem: false,
  };

  const locaArtifact = getOrionLoca('LOCA_ALL_LIFEFORM_ARTIFACTS').toLowerCase();
  const locaXp = getOrionLoca('LOCA_ORION_REWARD_TYPE_SPECIES_EXPERIENCE').toLowerCase();
  const locaRandomShips = getOrionLoca('LOCA_ORION_RANDOM_SHIPS').toLowerCase();

  const lines = card.querySelectorAll<HTMLElement>('.scannerResultRewards .rewardLine, .rewardLine');
  lines.forEach((line) => {
    if (isRewardLineEmpty(line)) return;

    const text = (line.textContent || '').toLowerCase();
    const tooltip = (line.getAttribute('data-tooltip-title') || line.getAttribute('title') || '').toLowerCase();
    const rawAmt = cleanRewardString(line.querySelector('.rewardAmount')?.textContent || '');

    // 1. Resources (CSS icon classes are language-independent)
    const isResource = line.querySelector('.metal, .crystal, .deuterium, [class*="metal"], [class*="crystal"], [class*="deuterium"]') !== null;
    const isLithium = !isResource && (
      line.querySelector('lithium-icon, resource-icon.lithium, .lithium, [class*="lithium"]') !== null ||
      text.includes('lithium') ||
      tooltip.includes('lithium')
    );

    // 2. Random Ships / Fleet (CSS icon classes first, then localized/English text)
    const isShip = !isResource && (
      line.querySelector('.randomShips, [class*="randomShips"]') !== null ||
      line.querySelector('technology-icon') !== null ||
      (!!locaRandomShips && (text.includes(locaRandomShips) || tooltip.includes(locaRandomShips))) ||
      text.includes('random ship') ||
      text.includes('ship') ||
      tooltip.includes('random ship') ||
      tooltip.includes('ship')
    );

    if (isShip && !result.hasShips) {
      result.hasShips = true;
      result.shipAmount = rawAmt;
    }

    // 3. Artifacts (CSS icon classes first, then OGame loca, then English text)
    const isArtifact = !isResource && !isShip && (
      line.querySelector('.artifact, .artefact, [class*="artifact"], [class*="artefact"]') !== null ||
      (!!locaArtifact && (text.includes(locaArtifact) || tooltip.includes(locaArtifact))) ||
      text.includes('artifact') ||
      text.includes('artefact') ||
      tooltip.includes('artifact') ||
      tooltip.includes('artefact')
    );
    if (isArtifact && !result.hasArtifacts) {
      result.hasArtifacts = true;
      result.artifactAmount = rawAmt;
    }

    // 4. Lifeform Experience (CSS icon classes first, then OGame loca, then English text)
    const isXp = !isResource && !isShip && !isArtifact && (
      line.querySelector('.speciesExperience, [class*="speciesExperience"], [class*="Experience"], [class*="experience"]') !== null ||
      (!!locaXp && (text.includes(locaXp) || tooltip.includes(locaXp))) ||
      text.includes('experience') ||
      text.includes('lifeform') ||
      text.includes('xp') ||
      tooltip.includes('experience') ||
      tooltip.includes('lifeform')
    );
    if (isXp && !result.hasExperience) {
      result.hasExperience = true;
      result.experienceAmount = rawAmt;
    }

    // 5. Premium / Shop Item (e.g. Kraken/Detroid/Newtron/Item on Alien Flagship & Special Merchant)
    if (!isResource && !isLithium && !isShip && !isArtifact && !isXp) {
      result.hasPremiumItem = true;
    }
  });

  return result;
}

/**
 * Extracts current scan parameters from the top scanner bar using verified v13.2.0
 * language-independent DOM selectors (with fallbacks for older layouts).
 */
function parseCurrentScannerSettings(): {
  scanLevelSetting?: number;
  scanRangeSystems?: number;
  scanCostLithium?: number;
  originCoords?: string;
} {
  try {
    const scanner = document.querySelector<HTMLElement>('#scanner, #orionscanner, .scannerHolder, #scannerWrapper, #content');
    if (!scanner) return {};

    // 1. Scan level setting (v13.2.0: input#anomalyLevelInput)
    let scanLevelSetting: number | undefined;
    const levelInput = scanner.querySelector<HTMLInputElement>(
      'input#anomalyLevelInput, input[name*="level"], input#level, input#anomalyLevel, .anomalyLevel input, .scannerInputLevel input'
    );
    if (levelInput && levelInput.value) {
      const val = parseExactOgameInt(levelInput.value);
      if (val > 0) scanLevelSetting = val;
    }
    if (!scanLevelSetting) {
      const levelEl = scanner.querySelector('.anomalyLevel, .levelHolder, [class*="level"]');
      const lvlMatch = levelEl?.textContent?.match(/(\d{1,4})/);
      if (lvlMatch) {
        const val = parseInt(lvlMatch[1], 10);
        if (!isNaN(val) && val > 0) scanLevelSetting = val;
      }
    }

    // 2. Scan range systems (v13.2.0: .scannerRangeSelected[data-value="10"])
    let scanRangeSystems: number | undefined;
    const rangeSelected = scanner.querySelector<HTMLElement>('.scannerRangeSelected[data-value], [data-value].scannerRangeSelected');
    if (rangeSelected) {
      const val = parseExactOgameInt(rangeSelected.getAttribute('data-value'));
      if (val > 0) scanRangeSystems = val;
    }
    if (!scanRangeSystems) {
      const rangeSelect = scanner.querySelector<HTMLSelectElement>(
        'select[name*="range"], select#range, .rangeSelect'
      );
      if (rangeSelect && rangeSelect.value) {
        const val = parseExactOgameInt(rangeSelect.value);
        if (val > 0) scanRangeSystems = val;
      }
    }
    if (!scanRangeSystems) {
      const rangeEl = scanner.querySelector('.scannerRangeSelected, .scannerRange, .range, [class*="range"]');
      const rangeMatch = rangeEl?.textContent?.match(/(\d+)/);
      if (rangeMatch) {
        const val = parseInt(rangeMatch[1], 10);
        if (!isNaN(val) && val > 0) scanRangeSystems = val;
      }
    }

    // 3. Scan cost in Lithium (v13.2.0: #scanCostValue[data-tooltip-title])
    let scanCostLithium: number | undefined;
    const scanCostEl = scanner.querySelector<HTMLElement>(
      '#scanCostValue, .scanCosts, .scannerCosts, [class*="scanCost"], [class*="Costs"]'
    );
    if (scanCostEl) {
      const tip = scanCostEl.getAttribute('data-tooltip-title') ||
                  scanCostEl.querySelector('[data-tooltip-title]')?.getAttribute('data-tooltip-title') ||
                  scanCostEl.getAttribute('title') ||
                  scanCostEl.textContent;
      const parsedCost = parseOgameAmount(tip);
      if (parsedCost > 0) scanCostLithium = parsedCost;
    }

    // 4. Origin Coords (From) (v13.2.0: .fromRange)
    let originCoords: string | undefined;
    const fromEl = scanner.querySelector('.fromRange, .from, .scannerFrom, [class*="fromSystem"], [class*="fromCoords"]');
    const fromMatch = fromEl?.textContent?.match(/(\d+:\d+(?::\d+)?)/);
    if (fromMatch) {
      originCoords = fromMatch[1];
    } else {
      originCoords = document.querySelector('meta[name="ogame-planet-coordinates"]')?.getAttribute('content') || undefined;
    }

    return {
      scanLevelSetting,
      scanRangeSystems,
      scanCostLithium,
      originCoords,
    };
  } catch (err) {
    console.warn('[OGame Nexus] Error parsing scanner settings', err);
    return {};
  }
}

/**
 * Validates whether a mission yields exclusively pure resources (Metal, Crystal, Deuterium),
 * rigorously excluding missions containing random ships, artifacts, lifeform experience, or items
 * so reverse-engineering datasets remain mathematically clean.
 */
function isPureResourceMission(c: ScannedAnomalyData, card: HTMLElement): boolean {
  const extras = parseScannedExtras(card);
  if (extras.hasShips || extras.hasArtifacts || extras.hasExperience || extras.hasPremiumItem) {
    return false;
  }
  if (c.rewards.items && c.rewards.items.length > 0) {
    return false;
  }
  if (c.rewards.shipsMsu && c.rewards.shipsMsu > 0) {
    return false;
  }

  const hasResources = (c.rewards.metal > 0 || c.rewards.crystal > 0 || c.rewards.deut > 0);
  if (!hasResources) {
    return false;
  }

  const pureMsu = c.rewards.metal * 1.0 + c.rewards.crystal * 1.5 + c.rewards.deut * 3.0;
  if (Math.abs(c.msu - pureMsu) >= 1) {
    return false;
  }

  // Extra check on reward icons and localized/English text
  const rewardsEl = card.querySelector('.scannerResultRewards, .possibleRewardsList, .rewardsCell');
  if (rewardsEl) {
    if (rewardsEl.querySelector('.randomShips, .artifact, .artefact, .speciesExperience, technology-icon')) {
      return false;
    }
    const rawText = (rewardsEl.textContent || '').toLowerCase();
    const locaArtifact = getOrionLoca('LOCA_ALL_LIFEFORM_ARTIFACTS').toLowerCase();
    const locaXp = getOrionLoca('LOCA_ORION_REWARD_TYPE_SPECIES_EXPERIENCE').toLowerCase();
    if (
      rawText.includes('artifact') ||
      rawText.includes('artefact') ||
      rawText.includes('experience') ||
      rawText.includes('vessel') ||
      rawText.includes('ship') ||
      (!!locaArtifact && rawText.includes(locaArtifact)) ||
      (!!locaXp && rawText.includes(locaXp))
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Enhances a scanned card with inline badges and tactical summary.
 */
function enhanceScannedCard(c: ScannedAnomalyData, mode: ScannerRankingMode, totalCards: number): void {
  const card = c.element;

  const isPure = isPureResourceMission(c, card);

  // Guard against DOM thrashing on hover
  const advisorFilter = getConfiguredAdvisorFilter();
  const advisorSig = `${advisorFilter}_${cachedScanAdvisor?.ready ? cachedScanAdvisor.eStar.toFixed(2) : 'learn'}_${cachedPastYieldStats?.weightedYield?.toFixed(1) || '0'}`;
  const bonusSig = `${cachedEmpireAnomalyBonuses.metalLvl}_${cachedEmpireAnomalyBonuses.crystalLvl}_${cachedEmpireAnomalyBonuses.deutLvl}_${cachedEmpireAnomalyBonuses.shipsLvl}_${cachedEmpireAnomalyBonuses.artefactsLvl}`;
  const ecoSpeed = Math.max(1, cachedPlayerClassIntel.universeSpeed || 1);
  const cardStateKey = `${mode}_${c.rank}_${c.yieldRatio.toFixed(1)}_${c.hourlyLithium}_${c.recommendedScore}_${cachedPlayerClassIntel.t18BonusPct}_${ecoSpeed}_${bonusSig}_${advisorSig}_${isPure ? 'pure' : 'mixed'}_v7`;
  const existingCardState = card.getAttribute('data-nexus-card-state');
  const hasIntelBar = card.querySelector('.nexus-briefing-intel-bar') !== null;
  const hasVerdictBadge = card.querySelector('.nexus-investigate-verdict') !== null;
  if (existingCardState === cardStateKey && hasIntelBar && hasVerdictBadge) {
    return;
  }
  card.setAttribute('data-nexus-card-state', cardStateKey);

  // 1. Highlighting top pick (thresholds scaled by universe economy speed)
  card.classList.remove('nexus-top-pick');
  const isTopPick = c.rank === 1 && (
    (mode === 'yield' && c.yieldRatio >= 0.7 * ecoSpeed) ||
    (mode === 'speed' && c.hourlyMsu >= 1_000_000 * ecoSpeed) ||
    (mode === 'level' && (c.level || 0) > 0)
  );
  if (isTopPick) {
    card.classList.add('nexus-top-pick');
  }

  // 2. Clean up previous header tags (.scannerResultTitle) & old summary container
  const titleContainer = card.querySelector('.scannerResultTitle');
  if (titleContainer) {
    titleContainer.querySelectorAll('.nexus-tag').forEach((t) => t.remove());
  }
  card.querySelector('.nexus-scanner-card-summary')?.remove();

  // 3. Mission Briefing Intelligence Bar & Preservation of Native DOM
  const briefing = card.querySelector<HTMLElement>('.scannerResultBriefing');
  if (briefing) {
    const briefingTitle = briefing.querySelector<HTMLElement>('.scannerResultBriefingTitle');
    const briefingText = briefing.querySelector<HTMLElement>('.scannerResultBriefingText');

    if (briefingText) {
      // Preserve original text for other extensions & tooltips
      const originalText = briefingText.getAttribute('data-nexus-original-text') || briefingText.textContent?.trim() || '';
      if (!briefingText.hasAttribute('data-nexus-original-text')) {
        briefingText.setAttribute('data-nexus-original-text', originalText);
      }

      // Hide original text element without removing it from DOM
      briefingText.style.setProperty('display', 'none', 'important');

      // Add isolated 'infoIcon' to .scannerResultBriefingTitle
      if (briefingTitle) {
        briefingTitle.querySelectorAll('.nexus-briefing-info-wrapper').forEach((w) => w.remove());
        let infoEl = briefingTitle.querySelector<HTMLElement>('.infoIcon.nexus-briefing-info-icon');
        if (!infoEl) {
          infoEl = document.createElement('span');
          infoEl.className = 'infoIcon nexus-tooltip-trigger nexus-briefing-info-icon ogl_ready';
          briefingTitle.appendChild(infoEl);
        } else {
          infoEl.className = 'infoIcon nexus-tooltip-trigger nexus-briefing-info-icon ogl_ready';
        }
        infoEl.removeAttribute('data-tooltip-title');
        infoEl.removeAttribute('data-tooltip-placement');
        infoEl.setAttribute('data-nexus-tooltip-title', `Mission Briefing | ${escapeHtml(originalText)}`);
        infoEl.textContent = '🛈';
      }
    }

    // Inject dedicated Intelligence Bar inside .scannerResultBriefing
    let intelBar = briefing.querySelector<HTMLElement>('.nexus-briefing-intel-bar');
    if (!intelBar) {
      intelBar = document.createElement('div');
      intelBar.className = 'nexus-briefing-intel-bar';
      briefing.appendChild(intelBar);
    }

    // Calculate Tier Index (0 to 9) from Legendary (#1) to Common (#N)
    const tierIndex = totalCards <= 1
      ? 0
      : Math.min(9, Math.max(0, Math.round(((c.rank - 1) / (totalCards - 1)) * 9)));

    // 4. Parse Extras (Ships, Artifacts, Experience)
    const extras = parseScannedExtras(card);
    const extraBadges: string[] = [];

    if (extras.hasShips) {
      const shipTitle = 'Fleet Finds';
      const extrasShipHtml = buildFleetFindsTooltipHtml(c, c.fleetDeduction);

      extraBadges.push(
        `<span class="nexus-extra-item nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="${escapeHtml(shipTitle)}" data-nexus-tooltip-body="${escapeHtml(extrasShipHtml)}" data-nexus-tooltip-html="true">` +
        `<technology-icon regular="" interceptor="" bordered="" style="pointer-events: none; vertical-align: middle;"></technology-icon>` +
        `</span>`
      );
    }

    if (extras.hasArtifacts) {
      const artTitle = 'Lifeform Artefacts';
      const artInterval = formatRewardInterval(extras.artifactAmount, 'Artefacts');
      const artHtml = `
        <div class="nexus-extra-tooltip purple">
          <div class="nexus-extra-grid single">
            <div class="nexus-extra-cell">
              <span class="nexus-extra-label">Artefacts Reward</span>
              <span class="nexus-extra-val text-purple">${escapeHtml(artInterval)}</span>
            </div>
          </div>
        </div>
      `;

      extraBadges.push(
        `<span class="nexus-extra-item nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="${escapeHtml(artTitle)}" data-nexus-tooltip-body="${escapeHtml(artHtml)}" data-nexus-tooltip-html="true">` +
        `<resource-icon class="artifact" style="width: 20px !important; height: 20px !important; max-width: 20px !important; max-height: 20px !important; display: inline-block !important; background-size: contain !important; background-repeat: no-repeat !important; background-position: center !important; pointer-events: none !important;"></resource-icon>` +
        `</span>`
      );
    }

    if (extras.hasExperience) {
      const xpTitle = 'Species Experience';
      const xpInterval = formatRewardInterval(extras.experienceAmount, 'XP');
      const xpHtml = `
        <div class="nexus-extra-tooltip purple">
          <div class="nexus-extra-grid single">
            <div class="nexus-extra-cell">
              <span class="nexus-extra-label">Species Experience</span>
              <span class="nexus-extra-val text-purple">${escapeHtml(xpInterval)}</span>
            </div>
          </div>
        </div>
      `;

      extraBadges.push(
        `<span class="nexus-extra-item nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="${escapeHtml(xpTitle)}" data-nexus-tooltip-body="${escapeHtml(xpHtml)}" data-nexus-tooltip-html="true">` +
        `<resource-icon class="speciesExperience" style="width: 20px !important; height: 20px !important; max-width: 20px !important; max-height: 20px !important; display: inline-block !important; background-size: contain !important; background-repeat: no-repeat !important; background-position: center !important; pointer-events: none !important;"></resource-icon>` +
        `</span>`
      );
    }

    const extrasHtml = extraBadges.length > 0 ? extraBadges.join('') : '<span class="text-dim">-</span>';
    const yieldText = c.yieldRatio > 0 ? `${c.yieldRatio.toFixed(1)}x` : '-';
    const speedText = c.hourlyMsu > 0 ? `${formatHuman(c.hourlyMsu)}/h` : '-';
    const netText = c.msu > 0 ? `+${formatHuman(c.msu)} MSU` : '-';

    // 1. Tactical Ribbon Utility Badge (High Roll, Low Roll, and Guaranteed badges removed)
    let utilityBadgeHtml = '';
    if (c.rollStatus === 'utility') {
      const rollTitle = 'Lifeform Tech & Utility';
      const utilityDesc = c.shipBudgetMsu > 0
        ? `${c.rollAuditSummary}. Ship wave MSU estimate is included in the total yield; XP is free on every wave (not counted as MSU).`
        : `${c.rollAuditSummary || 'Rewards Artefacts and/or Species Experience'}. XP is free on every wave (not counted as MSU).`;
      const rollTooltipHtml = buildTacticalTooltipHtml({
        pillText: 'Lifeform Utility',
        pillClass: 'purple',
        hotbar: {
          filled: 5,
          scoreText: 'Tech Utility',
          colorClass: 'purple',
        },
        verdict: {
          text: c.rollAuditSummary || 'Lifeform mission. Rewards Artefacts/Species Experience.',
          type: 'purple',
        },
        description: utilityDesc,
      });
      utilityBadgeHtml = `
          <span class="nexus-ribbon-badge badge-utility nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="${escapeHtml(rollTitle)}" data-nexus-tooltip-body="${escapeHtml(rollTooltipHtml)}" data-nexus-tooltip-html="true">${c.rollTierLabel}</span>`;
    }

    // 2. Mission Multiplier Hotbar (5 bars filled based on master catalog, common to legendary)
    const m = c.archetypeMultiplier;
    const multBars = Math.min(5.0, Math.max(0.5, ((m - 8.0) / (20.0 - 8.0)) * 5.0));
    const multColor: 'common' | 'rare' | 'epic' | 'legendary' =
      m >= 20.0 ? 'legendary' : m >= 14.0 ? 'epic' : m >= 11.0 ? 'rare' : 'common';
    const multTierName =
      multColor === 'legendary' ? 'Legendary' : multColor === 'epic' ? 'Epic' : multColor === 'rare' ? 'Rare' : 'Common';
    const isSPlus = c.archetypeTier === 'S+';
    const archBadgeClass = isSPlus ? 'badge-tier-s-plus' : `badge-tier-${c.archetypeTier.toLowerCase()}`;
    const archBadgeText = isSPlus ? '🌟 S+' : `${c.archetypeTier}-Tier`;
    const archTitle = isSPlus ? '🌟 Mythic S+ Mission' : 'Mission Multiplier';
    const archPillClass = isSPlus ? 'amber' : multColor === 'legendary' ? 'amber' : multColor === 'epic' ? 'purple' : multColor === 'rare' ? 'sky' : 'slate';
    const archTooltipHtml = buildTacticalTooltipHtml({
      pillText: isSPlus ? `🌟 S+ Tier · ${c.name}` : `${c.archetypeTier}-Tier · ${c.name}`,
      pillClass: archPillClass,
      hotbar: {
        filled: multBars,
        scoreText: `${m.toFixed(1)}x`,
        colorClass: isSPlus ? 'legendary' : multColor,
      },
      verdict: {
        text: isSPlus
          ? `Top jackpot in the galaxy! Massive ${m.toFixed(1)}x multiplier unlocks supreme loot.`
          : m >= 20.0
          ? 'Top-tier jackpot mission! Highest loot multiplier in the catalog.'
          : m >= 14.0
          ? 'Rare high-yield mission with heavy loot multiplier.'
          : m >= 11.0
          ? 'Great mission with above-average loot return.'
          : 'Standard mission with basic baseline loot multiplier.',
        type: m >= 14.0 ? 'success' : 'info',
      },
      stats: [
        { label: 'Economy Speed', value: `${ecoSpeed}x`, colorClass: 'text-sky' },
      ],
      description: isSPlus
        ? (c.name === 'Fighter Armada'
            ? 'Fighter Armada is the highest-multiplier S+ anomaly discovered in Project Orion.'
            : 'Mythic S+ anomaly with one of the highest reward multipliers discovered in Project Orion.')
        : 'Determined by the mission name catalog and scaled by your universe economy speed.',
    });

    // 3. Waves Hotbar (5 bars filled based on 1 to 10 waves, common to legendary)
    const waveBars = Math.min(5.0, Math.max(0.5, c.waves / 2));
    const waveColor: 'common' | 'rare' | 'epic' | 'legendary' =
      c.waves >= 9 ? 'legendary' : c.waves >= 6 ? 'epic' : c.waves >= 3 ? 'rare' : 'common';
    const waveTierName =
      waveColor === 'legendary' ? 'Legendary' : waveColor === 'epic' ? 'Epic' : waveColor === 'rare' ? 'Rare' : 'Common';
    const waveTitle = 'Mission Waves Bonus';
    const wavePillClass = waveColor === 'legendary' ? 'amber' : waveColor === 'epic' ? 'purple' : waveColor === 'rare' ? 'sky' : 'slate';
    const waveTooltipHtml = buildTacticalTooltipHtml({
      pillText: `${c.waves} Waves · ${waveTierName}`,
      pillClass: wavePillClass,
      hotbar: {
        filled: waveBars,
        scoreText: `+${c.waveBonusPct}%`,
        colorClass: waveColor,
      },
      verdict: {
        text: c.waves >= 9
          ? `Jackpot wave count! Grants huge +${c.waveBonusPct}% extra loot in a single flight.`
          : c.waves >= 6
          ? `Epic multi-wave mission! Grants +${c.waveBonusPct}% extra loot in a single flight.`
          : c.waves >= 3
          ? `Great wave count! Grants +${c.waveBonusPct}% extra loot in a single flight.`
          : 'Quick mission with base single-flight loot.',
        type: c.waves >= 3 ? 'success' : 'info',
      },
      description: 'Higher wave counts multiply your total mission loot in a single fleet flight.',
    });

    // 4. Sector Hotbar (PvP / PvE with General Class & Mechan T18 Tech)
    const isPvp = c.environment === 'pvp';
    const envClass = isPvp ? 'badge-env-pvp' : 'badge-env-pve';
    const intel = cachedPlayerClassIntel;
    const sectorMult = isPvp ? intel.pvpMultiplier : intel.pveMultiplier;
    // Scale against 4.0x base General maximum so 4.0x fills all 5 bars
    const sectorBars = Math.min(5.0, Math.max(1.0, (sectorMult / 4.0) * 5.0));

    const sectorMultText = sectorMult >= 4.0
      ? (sectorMult > 4.0 ? `${sectorMult.toFixed(2)}x` : '4.0x')
      : (sectorMult > 1.5 ? `${sectorMult.toFixed(2)}x` : `${sectorMult.toFixed(1)}x`);

    const envTitle = `${c.environment.toUpperCase()} Sector Loot`;
    const envTooltipHtml = isPvp
      ? buildTacticalTooltipHtml({
          pillText: 'PvP Sector',
          pillClass: 'coral',
          hotbar: {
            filled: sectorBars,
            scoreText: sectorMultText,
            colorClass: 'coral',
          },
          verdict: {
            text: 'High-risk combat sector. Other players can intercept.',
            type: 'coral',
            icon: '⚡',
          },
          stats: [
            { label: 'Sector Multiplier', value: sectorMultText, colorClass: 'text-coral' },
            { label: 'General Boost', value: intel.isGeneral ? `+${intel.t18BonusPct > 0 ? (100 * (1 + intel.t18BonusPct / 100)).toFixed(1) : '100'}% Boost` : 'None (Base Class)' },
            { label: 'Mechan T18 Tech', value: intel.t18BonusPct > 0 ? `+${intel.t18BonusPct.toFixed(2)}%` : '0%' },
          ],
          description: 'Combat sector where enemy players can attack your fleet. High risk, highest loot rewards.',
        })
      : buildTacticalTooltipHtml({
          pillText: 'PvE Sector',
          pillClass: 'emerald',
          hotbar: {
            filled: sectorBars,
            scoreText: sectorMultText,
            colorClass: 'emerald',
          },
          verdict: {
            text: 'Safe protected sector. No players can intercept.',
            type: 'success',
            icon: '🛡️',
          },
          stats: [
            { label: 'Sector Multiplier', value: sectorMultText, colorClass: 'text-emerald' },
            { label: 'General Boost', value: intel.isGeneral ? `+${intel.t18BonusPct > 0 ? (50 * (1 + intel.t18BonusPct / 100)).toFixed(1) : '50'}% Boost` : 'None (Base Class)' },
            { label: 'Mechan T18 Tech', value: intel.t18BonusPct > 0 ? `+${intel.t18BonusPct.toFixed(2)}%` : '0%' },
          ],
          description: 'Protected peaceful space. No players can attack your fleets.',
        });

    const wavesBadgeText = c.waves === 1 ? '1 Wave' : `${c.waves} Waves`;
    const envBadgeText = isPvp ? 'PvP' : 'PvE';

    // 5. Anomaly Facility Bonus Badge (Strictly filtered by possible rewards for this mission)
    const applicableBonuses = getApplicableAnomalyBonuses(c, card, cachedEmpireAnomalyBonuses);
    let bonusBadgeHtml = '';
    if (applicableBonuses.length > 0) {
      const bonusTitle = 'Empire Anomaly Bonuses';
      const bonusTooltipHtml = buildAnomalyBonusTooltipHtml(applicableBonuses, cachedEmpireAnomalyBonuses.coloniesCount);
      bonusBadgeHtml = `
          <span class="nexus-ribbon-badge badge-anomaly-bonus nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="${escapeHtml(bonusTitle)}" data-nexus-tooltip-body="${escapeHtml(bonusTooltipHtml)}" data-nexus-tooltip-html="true">BONUS</span>`;
    }

    // 6. Render Option B: Tactical Cockpit Layout
    intelBar.innerHTML = `
      <span class="nexus-briefing-rank nexus-rank-tier-${tierIndex}">#${c.rank}</span>
      <div class="nexus-briefing-body">
        <div class="nexus-briefing-tactical-ribbon">${utilityBadgeHtml}
          <span class="nexus-ribbon-badge ${archBadgeClass} nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="${escapeHtml(archTitle)}" data-nexus-tooltip-body="${escapeHtml(archTooltipHtml)}" data-nexus-tooltip-html="true">${archBadgeText}</span>
          <span class="nexus-ribbon-badge badge-wave nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="${escapeHtml(waveTitle)}" data-nexus-tooltip-body="${escapeHtml(waveTooltipHtml)}" data-nexus-tooltip-html="true">${wavesBadgeText}</span>
          <span class="nexus-ribbon-badge ${envClass} nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="${escapeHtml(envTitle)}" data-nexus-tooltip-body="${escapeHtml(envTooltipHtml)}" data-nexus-tooltip-html="true">${envBadgeText}</span>${bonusBadgeHtml}
        </div>
        <div class="nexus-briefing-stats">
          <div class="nexus-stat-capsule ${mode === 'yield' ? 'active-capsule' : ''} nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="MSU / Lith | Resource return multiplier per Lithium fuel spent">
            <span class="nexus-stat-label">MSU / Lithium</span>
            <span class="nexus-stat-value ${c.yieldRatio > 0 ? 'text-sky' : 'text-dim'}">${yieldText}</span>
          </div>
          <div class="nexus-stat-capsule ${mode === 'speed' ? 'active-capsule' : ''} nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="MSU / h | MSU resource progression rate per hour">
            <span class="nexus-stat-label">MSU / h</span>
            <span class="nexus-stat-value ${c.hourlyMsu > 0 ? 'text-gold' : 'text-dim'}">${speedText}</span>
          </div>
          <div class="nexus-stat-capsule nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="Extras | Special drops: Random Ships, Artefacts, Lifeform Experience">
            <span class="nexus-stat-label">Extras</span>
            <span class="nexus-stat-value nexus-stat-extras">${extrasHtml}</span>
          </div>
          <div class="nexus-stat-capsule nexus-tooltip-trigger ogl_ready" data-nexus-tooltip-title="Net Gain | Estimated Net Resource Gain in MSU equivalent (3:2:1 standard)">
            <span class="nexus-stat-label">Net Gain</span>
            <span class="nexus-stat-value ${c.msu > 0 ? 'text-emerald' : 'text-dim'}">${netText}</span>
          </div>
        </div>
      </div>
    `;

    // 6. Enhance Parameter Grid (Display Wave Compound Bonus on Waves Cell)
    const gridItems = card.querySelectorAll<HTMLElement>('.scannerResultGrid .scannerResultGridItem, .scannerResultGridItem');
    if (gridItems.length >= 4) {
      const waveItem = gridItems[3];
      if (!waveItem.querySelector('.nexus-wave-bonus-tag')) {
        const bonusTag = document.createElement('span');
        bonusTag.className = 'nexus-wave-bonus-tag text-teal nexus-tooltip-trigger ogl_ready';
        bonusTag.style.cssText = 'font-size: 10px; font-weight: 700; margin-left: 4px;';
        bonusTag.setAttribute('data-nexus-tooltip-title', escapeHtml(waveTitle));
        bonusTag.setAttribute('data-nexus-tooltip-body', escapeHtml(waveTooltipHtml));
        bonusTag.setAttribute('data-nexus-tooltip-html', 'true');
        bonusTag.textContent = `(+${c.waveBonusPct}%)`;
        waveItem.appendChild(bonusTag);
      }
    }
  }

  // 6. Dataset Logging & Visual Confirmation Badge for All Scanned Missions
  const extras = parseScannedExtras(card);
  const metaUniverse = document.querySelector('meta[name="ogame-universe"]')?.getAttribute('content') || '';
  const metaPlayerId = document.querySelector('meta[name="ogame-player-id"]')?.getAttribute('content') || '';
  const scannerSettings = parseCurrentScannerSettings();
  const durationSeconds = Math.round(c.durationHours * 3600);

  const hasShips = extras.hasShips || (c.rewards.shipsMsu !== undefined && c.rewards.shipsMsu > 0);
  const rawShipText = extras.shipAmount ||
    (c.rewards.items || []).filter((it) => /ship|vessel|fighter|cruiser|battleship|battlecruiser|bomber|destroyer|deathstar|reaper|pathfinder/i.test(it)).join('; ') ||
    (hasShips ? 'Random Ships' : '');
  const shipsText = cleanRewardString(rawShipText);
  const shipsMsu = c.rewards.shipsMsu || c.shipBudgetMsu || 0;
  const hasArtifacts = extras.hasArtifacts;
  const artifactsAmount = cleanRewardString(extras.artifactAmount);
  const hasExperience = extras.hasExperience;
  const experienceAmount = cleanRewardString(extras.experienceAmount);

  // Filter out redundant artifacts, experience, and ships from generic items column (locale-safe)
  const locaArtifact = getOrionLoca('LOCA_ALL_LIFEFORM_ARTIFACTS').toLowerCase();
  const locaXp = getOrionLoca('LOCA_ORION_REWARD_TYPE_SPECIES_EXPERIENCE').toLowerCase();
  const locaRandomShips = getOrionLoca('LOCA_ORION_RANDOM_SHIPS').toLowerCase();
  const nonResourceItems = (c.rewards.items || []).filter((it) => {
    const lower = it.toLowerCase();
    return !lower.includes('experience') &&
           !lower.includes('lifeform') &&
           !lower.includes('artifact') &&
           !lower.includes('artefact') &&
           (!locaArtifact || !lower.includes(locaArtifact)) &&
           (!locaXp || !lower.includes(locaXp)) &&
           (!locaRandomShips || !lower.includes(locaRandomShips)) &&
           (!extras.shipAmount || !it.includes(extras.shipAmount)) &&
           (!extras.artifactAmount || !it.includes(extras.artifactAmount)) &&
           (!extras.experienceAmount || !it.includes(extras.experienceAmount)) &&
           !/ship|vessel|fighter|cruiser|battleship|battlecruiser|bomber|destroyer|deathstar|reaper|pathfinder/i.test(it);
  });
  const items = cleanRewardString(nonResourceItems.join('; '));

  const record: ScannedAnomalyRecord = {
    anomalyId: c.id,
    universe: metaUniverse,
    playerId: metaPlayerId,
    scannedAt: Date.now(),
    name: c.name,
    stars: c.stars,
    level: c.level,
    category: c.category,
    environment: c.environment,
    targetCoords: c.targetCoords,
    originCoords: scannerSettings.originCoords,
    distance: c.distance,
    durationSeconds,
    durationText: c.durationText,
    waves: c.waves,
    lithiumCost: c.lithiumCost,
    scanCostLithium: scannerSettings.scanCostLithium,
    scanLevelSetting: scannerSettings.scanLevelSetting,
    scanRangeSystems: scannerSettings.scanRangeSystems,
    metal: c.rewards.metal,
    crystal: c.rewards.crystal,
    deuterium: c.rewards.deut,
    totalPossibleMsu: c.msu,
    yieldRatio: c.yieldRatio,
    hourlyMsu: c.hourlyMsu,
    hourlyLithium: c.hourlyLithium,
    isPureResource: isPure,
    hasShips,
    shipsText,
    shipsMsu,
    hasArtifacts,
    artifactsAmount,
    hasExperience,
    experienceAmount,
    items,
    economySpeed: cachedPlayerClassIntel.universeSpeed,
    playerClass: cachedPlayerClassIntel.className,
    generalT18BonusPct: cachedPlayerClassIntel.isGeneral ? cachedPlayerClassIntel.t18BonusPct : 0,
    metalBonusPct: cachedEmpireAnomalyBonuses.metalBonusPct,
    crystalBonusPct: cachedEmpireAnomalyBonuses.crystalBonusPct,
    deutBonusPct: cachedEmpireAnomalyBonuses.deutBonusPct,
    shipsBonusPct: cachedEmpireAnomalyBonuses.shipsBonusPct,
  };

  const loggedKey = `${metaUniverse}_${c.id}_${c.msu}_${c.lithiumCost}_${isPure ? 'pure' : 'mixed'}_${record.economySpeed}_${record.playerClass}_${record.generalT18BonusPct}_${record.metalBonusPct}_${record.crystalBonusPct}_${record.deutBonusPct}_${record.shipsBonusPct}`;
  if (card.getAttribute('data-nexus-logged-key') !== loggedKey) {
    card.setAttribute('data-nexus-logged-key', loggedKey);
    saveScannedAnomalyToDB(record);
    // Also mirror to the extension's background/dashboard IndexedDB
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime?.id) {
        chrome.runtime.sendMessage({ type: 'SAVE_SCANNED_ANOMALY', payload: record }, () => {
          void chrome.runtime.lastError;
        });
      }
    } catch {}
  }

  // Remove visible checkmark badge from UI if present (logging continues silently in background)
  card.querySelector('.nexus-scanner-logged-check')?.remove();

  // 7. Inject clear Investigate Verdict label directly above the Investigate button
  const btnContainer = card.querySelector<HTMLElement>('.scannerResultButtonContainer');
  if (btnContainer) {
    btnContainer.classList.add('nexus-verdict-btn-col');
    const filterMode = getConfiguredAdvisorFilter();
    const matches = matchesPlaystyleFilter({ category: c.category, environment: c.environment }, filterMode);
    const fallbackPast = cachedPastYieldStats?.effectiveYield ?? cachedPastYieldStats?.weightedYield ?? 0;
    const verdict = classifyMissionVerdict(c.yieldRatio, matches, cachedScanAdvisor, fallbackPast, {
      hasPremiumItem: extras.hasPremiumItem,
      isUtility: c.rollStatus === 'utility',
    });

    let verdictEl = btnContainer.querySelector<HTMLElement>('.nexus-investigate-verdict');
    if (!verdictEl) {
      verdictEl = document.createElement('div');
      btnContainer.insertBefore(verdictEl, btnContainer.firstChild);
    }

    const iconPrefix =
      verdict.kind === 'premium_item' ? '◆ ' :
      verdict.kind === 'strong_take' ? '★ ' :
      verdict.kind === 'worth_it' ? '✓ ' :
      verdict.kind === 'skip' ? '✕ ' : '';

    verdictEl.className = `nexus-investigate-verdict verdict-${verdict.kind} nexus-tooltip-trigger ogl_ready`;
    verdictEl.textContent = `${iconPrefix}${verdict.label}`;

    const filterLabelMap: Record<OrionPlaystyleFilter, string> = {
      all: 'All Missions',
      pvp: 'PvP Only',
      pvp_combat: 'PvP Combats',
      pvp_delivery: 'PvP Deliveries',
      pve_combat: 'PvE Combats',
      pve_delivery: 'PvE Deliveries',
    };
    const bonusNote = (hasArtifacts || nonResourceItems.length > 0)
      ? ' Includes bonus items/artifacts not counted in MSU.'
      : '';
    const cutoffSource = verdict.isFallbackCutoff
      ? `your Past Yield (${verdict.cutoffUsed.toFixed(1)}x — learning until ${verdict.minSampleSize} scanned missions)`
      : `your ${verdict.cutoffUsed.toFixed(1)}x optimal cutoff (${filterLabelMap[filterMode]})`;

    let tipTitle = 'Investigate Verdict | ';
    if (verdict.kind === 'premium_item') {
      const msuNote = verdict.deltaPct !== null && verdict.cutoffUsed > 0
        ? ` Estimated MSU/Li is ${verdict.deltaPct >= 0 ? '+' : ''}${Math.round(verdict.deltaPct)}% vs ${cutoffSource}.`
        : '';
      tipTitle += `Contains a Premium / Shop item in possible rewards.${msuNote}`;
    } else if (verdict.kind === 'utility') {
      tipTitle += 'Utility mission (Lifeform XP / Artifacts / non-MSU rewards) — not scored by MSU/Lithium cutoff.';
    } else if (verdict.kind === 'strong_take') {
      tipTitle += `Great return (+${Math.round(verdict.deltaPct || 0)}% above ${cutoffSource}). Investigating this strongly boosts your Effective MSU/Lithium.${bonusNote}`;
    } else if (verdict.kind === 'worth_it') {
      tipTitle += `Above ${cutoffSource} (+${Math.round(verdict.deltaPct || 0)}%). Better to take this than spend more Lithium re-scanning.${bonusNote}`;
    } else if (verdict.kind === 'skip') {
      tipTitle += `Below ${cutoffSource} (${Math.round(verdict.deltaPct || 0)}%). Skipping and re-scanning earns more MSU per Lithium on average.${bonusNote}`;
    } else if (verdict.kind === 'filtered') {
      tipTitle += `Excluded by your active filter (${filterLabelMap[filterMode]}). Change filter via the Past Lithium Yield cogwheel.`;
    } else {
      tipTitle += `Collecting scanned mission history (${verdict.sampleSize}/${verdict.minSampleSize} scanned) to compute your personal optimal cutoff.`;
    }
    verdictEl.setAttribute('data-nexus-tooltip-title', tipTitle);
  }
}

let scannedAnomaliesBridgeStarted = false;

/**
 * One-time passive bridge: copies historical `db.scannedAnomalies` rows from the OGame
 * page's origin IndexedDB into the extension's background/dashboard IndexedDB so both
 * the E* Scan Cutoff Advisor and the Anomalies -> Scan Costs tab immediately have full history.
 */
function bridgeContentScannedAnomaliesToExtensionDb(): void {
  if (scannedAnomaliesBridgeStarted) return;
  scannedAnomaliesBridgeStarted = true;
  try {
    const uni = document.querySelector<HTMLMetaElement>('meta[name="ogame-universe"]')?.content?.trim() || '';
    const flagKey = `ognexus_scanned_anomalies_bridged_v1_${cleanUniverseId(uni) || 'default'}`;
    if (localStorage.getItem(flagKey) === '1') return;
    if (typeof chrome === 'undefined' || !chrome.runtime?.id) return;

    getScannedAnomalies(uni || undefined).then((rows) => {
      // Only bridge pre-v1.3.3 legacy rows logged in English UI (pre-v1.3.3 non-English
      // rows may have misparsed category/ships/suffixes). All new v1.3.3+ scans in ANY
      // language are saved directly to the extension DB cleanly via SAVE_SCANNED_ANOMALY.
      const cleanEnglishRows = (rows || []).filter((r) => isEnglishOrionMissionName(r.name));
      if (cleanEnglishRows.length === 0) {
        localStorage.setItem(flagKey, '1');
        return;
      }
      chrome.runtime.sendMessage(
        { type: 'SYNC_SCANNED_ANOMALIES_BATCH', records: cleanEnglishRows },
        (res) => {
          void chrome.runtime.lastError;
          if (res?.success) {
            try { localStorage.setItem(flagKey, '1'); } catch {}
            cachedPastYieldStats = null;
            lastPastYieldFetchTs = 0;
            cachedScanAdvisor = null;
            lastScanAdvisorFetchTs = 0;
            injectPastLithiumYieldBadge(true);
            fetchOrionScanAdvisor(true).then(() => {
              initOrionScannerEnhancer(true, false);
            });
          }
        }
      );
    }).catch(() => {});
  } catch {}
}

/**
 * Scans and enhances the Project Orion Scanner page with mission ranking,
 * tactical evaluation, and intelligent re-roll guidance.
 */
export function initOrionScannerEnhancer(force: boolean = false, animate: boolean = false): void {
  if (!isExtensionStillValid()) return;
  // Passively bridge any pre-existing content-script scannedAnomalies into extension DB once
  bridgeContentScannedAnomaliesToExtensionDb();
  // Passively observe OGame's temporary .lithiumSpentIndicator for exact scan cost logging
  initOrionScanSpendObserver();
  // Inject right-aligned Past Lithium Yield badge inside #scannerResultTitle (works even before scanning)
  injectPastLithiumYieldBadge(force);

  // Refresh optimal cutoff E* in background; re-render cards once if cutoff changed
  const prevEStar = cachedScanAdvisor?.ready ? cachedScanAdvisor.eStar : null;
  fetchOrionScanAdvisor(false).then((adv) => {
    const nextEStar = adv?.ready ? adv.eStar : null;
    if (nextEStar !== prevEStar && document.querySelector('#scannerResultHolder .scannerResultCard')) {
      initOrionScannerEnhancer(true, false);
    }
  });

  const scannerContainer = document.querySelector<HTMLElement>('#scanner, #scannerResult, #orionscanner, .scannerHolder, #scannerResultHolder, #content');
  if (!scannerContainer) return;

  const cardsContainer = document.querySelector<HTMLElement>('#scannerResultHolder');
  if (!cardsContainer) return;

  // Background sync player class & Mechan T18 tech bonus
  syncPlayerClassAndT18Bonus().catch(() => {});
  syncEmpireAnomalyBonuses().catch(() => {});

  const rawCards = cardsContainer.querySelectorAll<HTMLElement>('.scannerResultCard:not(#nexus-scanner-ranking-card)');
  if (rawCards.length === 0) return;

  // Parse all cards
  const parsedCards: ScannedAnomalyData[] = [];
  rawCards.forEach((card) => {
    const parsed = parseScannedAnomalyCard(card);
    if (parsed) {
      parsedCards.push(parsed);
    }
  });

  if (parsedCards.length === 0) return;

  // Retrieve current ranking mode (persisted in localStorage)
  let currentMode: ScannerRankingMode =
    (localStorage.getItem('ognexus_orion_scanner_ranking_mode') as ScannerRankingMode) || 'yield';
  if ((currentMode as string) === 'lithium' || (currentMode as string) === 'recommended') {
    currentMode = 'yield';
    localStorage.setItem('ognexus_orion_scanner_ranking_mode', 'yield');
  }

  // Sort based on active mode
  if (currentMode === 'yield') {
    parsedCards.sort((a, b) => {
      if (b.yieldRatio !== a.yieldRatio) {
        return b.yieldRatio - a.yieldRatio;
      }
      return b.msu - a.msu;
    });
  } else if (currentMode === 'speed') {
    parsedCards.sort((a, b) => {
      if (b.hourlyMsu !== a.hourlyMsu) {
        return b.hourlyMsu - a.hourlyMsu;
      }
      return b.msu - a.msu;
    });
  } else if (currentMode === 'level') {
    parsedCards.sort((a, b) => {
      if ((b.level || 0) !== (a.level || 0)) {
        return (b.level || 0) - (a.level || 0);
      }
      if (b.yieldRatio !== a.yieldRatio) {
        return b.yieldRatio - a.yieldRatio;
      }
      return b.msu - a.msu;
    });
  }

  // Assign ranks (1 = best, N = worst)
  parsedCards.forEach((c, idx) => {
    c.rank = idx + 1;
  });

  const sortEnabled = isScannerSortEnabled();
  const scannerKey = `${currentMode}_${sortEnabled ? 'sortOn' : 'sortOff'}_${cachedPlayerClassIntel.t18BonusPct}_${cachedPlayerClassIntel.universeSpeed}_${parsedCards.map((c) => `${c.id}_${c.rank}_${c.yieldRatio.toFixed(1)}_${c.hourlyLithium}_${c.recommendedScore}`).join(';')}`;
  const existingKey = scannerContainer.getAttribute('data-nexus-scanner-state');
  const existingRankingCard = cardsContainer.parentElement?.querySelector<HTMLElement>(':scope > #nexus-scanner-ranking-card')
    || document.querySelector<HTMLElement>('#nexus-scanner-ranking-card');

  // Fast-path guard: if the scanner state is identical and ranking card is cleanly pinned above #scannerResultHolder, do zero DOM work
  if (!force && existingKey === scannerKey && existingRankingCard && cardsContainer.previousElementSibling === existingRankingCard) {
    return;
  }
  scannerContainer.setAttribute('data-nexus-scanner-state', scannerKey);

  // 1. Inject or update the ranking switcher card directly ABOVE #scannerResultHolder (immune to external sort rebuilds)
  const rankingCard = injectScannerRankingSwitcher(cardsContainer, currentMode, sortEnabled);

  // Check if DOM reorder is needed (strictly skipped when user toggled Sort OFF)
  const currentDomCards = Array.from(cardsContainer.querySelectorAll<HTMLElement>('.scannerResultCard:not(#nexus-scanner-ranking-card)'));
  const needsReorder = sortEnabled && parsedCards.some((c, i) => currentDomCards[i] !== c.element);

  if (animate && needsReorder) {
    // 1. Cancel in-flight animations and clean any residual transforms
    parsedCards.forEach((c) => {
      try {
        c.element.getAnimations().forEach((a) => a.cancel());
      } catch {}
      c.element.style.transform = '';
      c.element.style.transition = '';
    });

    // 2. Record starting vertical positions
    const firstTops = new Map<HTMLElement, number>();
    parsedCards.forEach((c) => {
      firstTops.set(c.element, c.element.getBoundingClientRect().top);
    });

    // 3. Ensure ranking card stays pinned directly above #scannerResultHolder
    if (cardsContainer.parentElement && cardsContainer.previousElementSibling !== rankingCard) {
      cardsContainer.parentElement.insertBefore(rankingCard, cardsContainer);
    }

    // 4. Update DOM hierarchy to match new ranking order
    parsedCards.forEach((c) => {
      cardsContainer.appendChild(c.element);
    });

    // 5. Measure ending positions & trigger compositor animation via Web Animations API
    parsedCards.forEach((c) => {
      const firstTop = firstTops.get(c.element);
      if (firstTop !== undefined) {
        const lastTop = c.element.getBoundingClientRect().top;
        const deltaY = firstTop - lastTop;
        if (Math.abs(deltaY) > 2) {
          try {
            c.element.animate([
              {
                transform: `translateY(${deltaY}px)`,
                boxShadow: '0 0 16px rgba(56, 189, 248, 0.45)',
                borderColor: 'rgba(56, 189, 248, 0.65)'
              },
              {
                transform: 'translateY(0px)',
                boxShadow: '0 2px 8px rgba(0, 0, 0, 0.45)',
                borderColor: 'rgba(42, 67, 96, 0.6)'
              }
            ], {
              duration: 340,
              easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
              fill: 'none'
            });

            // Rank badge pop animation
            const badge = c.element.querySelector<HTMLElement>('.nexus-briefing-rank');
            if (badge) {
              badge.animate([
                { transform: 'scale(1.22)', filter: 'brightness(1.5)' },
                { transform: 'scale(1)', filter: 'brightness(1)' }
              ], {
                duration: 340,
                easing: 'cubic-bezier(0.16, 1, 0.3, 1)'
              });
            }
          } catch {
            // Fallback: graceful degradation if animate API is unavailable
          }
        }
      }
    });
  } else {
    // Normal non-animated reorder (or Sort OFF: keep ranking bar pinned above, never touch card order)
    if (cardsContainer.parentElement && cardsContainer.previousElementSibling !== rankingCard) {
      cardsContainer.parentElement.insertBefore(rankingCard, cardsContainer);
    }
    if (needsReorder) {
      parsedCards.forEach((c) => {
        cardsContainer.appendChild(c.element);
      });
    }
    // Clean any stray transforms
    parsedCards.forEach((c) => {
      if (c.element.style.transform) c.element.style.transform = '';
      if (c.element.style.transition) c.element.style.transition = '';
    });
  }

  // 2. Enhance each card
  parsedCards.forEach((c) => {
    enhanceScannedCard(c, currentMode, parsedCards.length);
  });

  // 3. Expose global export helper for browser console and initialize tooltips
  if (typeof window !== 'undefined') {
    (window as any).migrateScannedAnomaliesPureStatus = migrateScannedAnomaliesPureStatus;
  }
  migrateScannedAnomaliesPureStatus().catch(() => {});

  if (typeof window !== 'undefined' && !(window as any).exportOrionScanDataset) {
    (window as any).exportOrionScanDataset = async (format: 'csv' | 'json' = 'csv') => {
      const metaUniverse = document.querySelector('meta[name="ogame-universe"]')?.getAttribute('content') || '';
      if (format === 'json') {
        const json = await exportScannedAnomaliesAsJson(metaUniverse);
        const dateStr = new Date().toISOString().slice(0, 10);
        triggerFileDownload(json, `orion_scanned_anomalies_${metaUniverse || 'all'}_${dateStr}.json`, 'application/json');
      } else {
        const csv = await exportScannedAnomaliesAsCsv(metaUniverse);
        if (!csv) {
          alert('No pure resource scanned anomalies recorded yet.');
          return;
        }
        const dateStr = new Date().toISOString().slice(0, 10);
        triggerFileDownload(csv, `orion_scanned_anomalies_${metaUniverse || 'all'}_${dateStr}.csv`, 'text/csv');
      }
    };
  }

  initOrionNativeTooltipEngine();
}

/**
 * Listens on the Fleet Dispatch page and automatically populates the required
 * ship amounts when arriving from an Orion 1-click dispatch.
 * Checks both sessionStorage payload and URL parameters (am203/am202) with retry polling.
 * Enforces strict single-execution per navigation and cleans up URL parameters so that
 * the user can freely edit/delete values without focus loss or repeating overrides.
 */
export function handleOrionAutoFleetDispatch(): void {
  try {
    const win = window as any;
    if (win._ogNexusOrionFleetDispatched) return;
    if (win._ogNexusOrionFleetDispatchInProgress) return;

    const shipsToFill: Record<number, number> = {};
    let desiredHoldTime = 0;
    let desiredAnomalyDurationSeconds = 0;

    // 1. Check sessionStorage payload
    const raw = sessionStorage.getItem('ognexus_orion_auto_fleet');
    if (raw) {
      try {
        const payload = JSON.parse(raw);
        const now = Date.now();
        if (payload && now - payload.timestamp <= 60000) {
          if (typeof payload.holdTime === 'number' && payload.holdTime > 0) {
            desiredHoldTime = payload.holdTime;
          }
          if (typeof payload.anomalyDurationSeconds === 'number' && payload.anomalyDurationSeconds > 0) {
            desiredAnomalyDurationSeconds = payload.anomalyDurationSeconds;
          }
          if (payload.ships && typeof payload.ships === 'object') {
            for (const [sId, amt] of Object.entries(payload.ships)) {
              const sid = parseInt(sId, 10);
              const count = parseInt(String(amt), 10);
              if (!isNaN(sid) && !isNaN(count) && count > 0) {
                shipsToFill[sid] = count;
              }
            }
          }
          if (payload.shipId && payload.amount) {
            const sid = parseInt(payload.shipId, 10);
            const count = parseInt(payload.amount, 10);
            if (!isNaN(sid) && !isNaN(count) && count > 0 && !shipsToFill[sid]) {
              shipsToFill[sid] = count;
            }
          }
        }
      } catch {}
      sessionStorage.removeItem('ognexus_orion_auto_fleet');
    }

    // 2. Check URL search parameters (e.g. am203=2536 or am215=1000&am207=500&holdtime=4)
    const urlParams = new URLSearchParams(window.location.search);
    for (const [key, val] of urlParams.entries()) {
      if (key === 'holdtime' && !desiredHoldTime) {
        const ht = parseInt(val, 10);
        if (!isNaN(ht) && ht > 0) desiredHoldTime = ht;
      } else if (key.startsWith('am')) {
        const sid = parseInt(key.slice(2), 10);
        const amt = parseInt(val, 10);
        if (!isNaN(sid) && !isNaN(amt) && amt > 0) {
          if (!shipsToFill[sid]) {
            shipsToFill[sid] = amt;
          }
        }
      }
    }

    if ((desiredHoldTime > 0 || desiredAnomalyDurationSeconds > 0) && !win._ogNexusOrionHoldTimeScheduled) {
      win._ogNexusOrionHoldTimeScheduled = true;
      let holdApplied = false;
      const dispatchHoldEvent = () => {
        window.dispatchEvent(
          new CustomEvent('ogame-nexus-set-hold-time', {
            detail: {
              holdTime: desiredHoldTime,
              anomalyDurationSeconds: desiredAnomalyDurationSeconds,
              safetyBufferSeconds: 30,
            },
          })
        );
      };
      const tryApplyHoldTime = (): boolean => {
        if (holdApplied) return true;
        const fleet2 = document.getElementById('fleet2');
        if (!fleet2 || window.getComputedStyle(fleet2).display === 'none') return false;
        const holdSelect = fleet2.querySelector<HTMLSelectElement>(
          '#holdingtime, select[name="holdingtime"], #holdtimeline select'
        );
        if (!holdSelect || holdSelect.options.length === 0) return false;
        holdApplied = true;
        dispatchHoldEvent();
        // Single post-init confirmation in case OGame's fleetDispatcher resets holdingTime when initializing mission 14
        window.setTimeout(() => {
          const f2 = document.getElementById('fleet2');
          if (f2 && window.getComputedStyle(f2).display !== 'none') {
            dispatchHoldEvent();
          }
        }, 150);
        return true;
      };
      if (!tryApplyHoldTime() && document.body) {
        const holdObserver = new MutationObserver(() => {
          if (tryApplyHoldTime()) {
            holdObserver.disconnect();
          }
        });
        holdObserver.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['style', 'class'],
        });
      }
    }

    const shipEntries = Object.entries(shipsToFill).map(([sId, amt]) => ({
      shipId: parseInt(sId, 10),
      amount: amt
    }));

    if (shipEntries.length === 0) {
      win._ogNexusOrionFleetDispatched = true;
      return;
    }

    win._ogNexusOrionFleetDispatchInProgress = true;
    let attempts = 0;
    const maxAttempts = 30; // Poll for up to 3 seconds (30 * 100ms)
    const filledShipIds = new Set<number>();

    const tryFill = () => {
      if (win._ogNexusOrionFleetDispatched) {
        win._ogNexusOrionFleetDispatchInProgress = false;
        return;
      }

      attempts++;

      for (const { shipId, amount } of shipEntries) {
        if (filledShipIds.has(shipId)) continue;

        const selector = `input[name="am${shipId}"], #ship_${shipId}, li[data-technology="${shipId}"] input, #technologydetails_wrapper input[name="am${shipId}"]`;
        const shipInput = document.querySelector<HTMLInputElement>(selector);

        if (shipInput) {
          // If the user already focused or started editing this input, do not interrupt
          if (document.activeElement === shipInput) {
            filledShipIds.add(shipId);
            continue;
          }

          let fillAmount = amount;
          const maxVal = parseInt(shipInput.max || shipInput.getAttribute('data-max') || '', 10);
          if (!isNaN(maxVal) && maxVal >= 0 && fillAmount > maxVal) {
            fillAmount = maxVal;
          }

          shipInput.value = fillAmount.toString();
          shipInput.dispatchEvent(new Event('input', { bubbles: true }));
          shipInput.dispatchEvent(new Event('change', { bubbles: true }));
          shipInput.dispatchEvent(new Event('keyup', { bubbles: true }));

          // Add glowing border to highlight the pre-filled field
          shipInput.classList.add('nexus-field-highlight');
          setTimeout(() => {
            try { shipInput.classList.remove('nexus-field-highlight'); } catch {}
          }, 3000);

          filledShipIds.add(shipId);
        }
      }

      // If all ships were filled OR we reached max attempts and filled at least one:
      if (filledShipIds.size === shipEntries.length || (attempts >= maxAttempts && filledShipIds.size > 0)) {
        win._ogNexusOrionFleetDispatched = true;
        win._ogNexusOrionFleetDispatchInProgress = false;

        // Notify OGame fleet dispatcher calculation engine if present
        if (win.fleetDispatcher) {
          try {
            if (typeof win.fleetDispatcher.refresh === 'function') win.fleetDispatcher.refresh();
            if (typeof win.fleetDispatcher.updateFleet === 'function') win.fleetDispatcher.updateFleet();
          } catch {}
        }

        // Clean up am* parameter from URL so future DOM mutations/refreshes don't re-trigger
        try {
          const url = new URL(window.location.href);
          let cleaned = false;
          for (const k of Array.from(url.searchParams.keys())) {
            if (k.startsWith('am') || k === 'holdtime') {
              url.searchParams.delete(k);
              cleaned = true;
            }
          }
          if (cleaned) {
            window.history.replaceState({}, document.title, url.toString());
          }
        } catch {}

        console.log(`[OGameNexus Orion] Successfully pre-filled ships:`, shipsToFill);
        return;
      }

      if (attempts < maxAttempts) {
        setTimeout(tryFill, 100);
      } else {
        win._ogNexusOrionFleetDispatchInProgress = false;
        win._ogNexusOrionFleetDispatched = true;
      }
    };

    tryFill();
  } catch (err) {
    console.debug('[OGameNexus Orion] Auto fleet fill note:', err);
  }
}

/**
 * Enhances the Project Orion Collect Rewards modal (.orionCollectRewards) with
 * precise 3:2:1 MSU valuations for wave rewards and fleet drops.
 */
export function enhanceCollectRewardsOverlay(overlay: HTMLElement): void {
  if (!overlay) return;

  if (overlay.getAttribute('data-nexus-enhanced') === 'true' && overlay.querySelector('.nexus-wave-msu-badge')) {
    return;
  }
  overlay.setAttribute('data-nexus-enhanced', 'true');

  const missionId = overlay.getAttribute('data-space-object-id') || overlay.dataset.spaceObjectId;
  if (missionId) {
    hookCollectRewardsConfirmation(overlay, missionId);
  }

  // 1. Process Wave List (.collectWaveList .collectWaveRow)
  const waveRows = overlay.querySelectorAll<HTMLElement>('.collectWaveList .collectWaveRow');
  let totalAllWavesMsu = 0;
  let totalAllWavesLithium = 0;

  // Determine modal canonical wave cost from any row that displays explicit Lithium cost or footer
  let modalCanonicalWaveCost = 0;
  waveRows.forEach((r) => {
    const c = extractWaveLithiumCost(r.querySelector<HTMLElement>('.cwCost'));
    if (c >= 1000 && !modalCanonicalWaveCost) modalCanonicalWaveCost = c;
  });
  if (!modalCanonicalWaveCost && waveRows.length === 1) {
    modalCanonicalWaveCost = parseOgameAmount(overlay.querySelector('.collectTotalValue')?.textContent);
  }

  waveRows.forEach((row) => {
    let waveMsu = 0;
    let waveShipsMsu = 0;
    let waveResMsu = 0;
    let waveShipCount = 0;

    const rewardLines = row.querySelectorAll<HTMLElement>('.cwRewards .rewardLine');
    rewardLines.forEach((line) => {
      const res = calculateRewardItemMsu(line);
      waveMsu += res.msu;
      if (res.isShip) {
        waveShipsMsu += res.msu;
        waveShipCount += res.amount;
      }
      if (res.isResource) {
        waveResMsu += res.msu;
      }
    });

    const costEl = row.querySelector<HTMLElement>('.cwCost');
    if (!costEl) return;

    // Clean up any previously injected badge first to read clean cost text
    costEl.querySelectorAll('.nexus-wave-msu-badge').forEach((b) => b.remove());

    let waveLithiumCost = extractWaveLithiumCost(costEl);
    if (waveLithiumCost === 0 && modalCanonicalWaveCost > 0) {
      waveLithiumCost = modalCanonicalWaveCost;
    }

    totalAllWavesMsu += waveMsu;
    totalAllWavesLithium += waveLithiumCost;

    const waveYield = waveLithiumCost > 0 && waveMsu > 0 ? waveMsu / waveLithiumCost : 0;

    const badge = document.createElement('span');
    if (waveMsu > 0) {
      const tierClass = waveYield >= 10 ? 'high' : waveYield >= 5 ? 'mid' : 'low';
      badge.className = `nexus-wave-msu-badge ${tierClass} nexus-tooltip-trigger ogl_ready`;
      badge.innerHTML = `+${formatHuman(waveMsu)} MSU <span class="nexus-yield-accent">(${waveYield.toFixed(1)}x)</span>`;
      const waveTip = `Wave Valuation | +${formatHuman(waveMsu)} MSU vs ${formatHuman(waveLithiumCost)} Lithium (${waveYield.toFixed(1)}x yield)\n` +
                      (waveShipsMsu > 0 ? `\u2022 Ships: +${formatHuman(waveShipsMsu)} MSU (${waveShipCount.toLocaleString()} ships)\n` : '') +
                      (waveResMsu > 0 ? `\u2022 Resources: +${formatHuman(waveResMsu)} MSU` : '');
      badge.setAttribute('data-nexus-tooltip-title', waveTip);
    } else {
      badge.className = 'nexus-wave-msu-badge non-resource nexus-tooltip-trigger ogl_ready';
      badge.textContent = 'Special Loot';
      badge.setAttribute('data-nexus-tooltip-title', 'Special Loot | Lifeform XP or Artifact reward (excluded from resource MSU)');
    }
    costEl.appendChild(badge);
  });

  // 2. Enhance Summary Section (.collectSummary)
  let summaryMsu = 0;
  let summaryShipMsu = 0;
  const summaryEl = overlay.querySelector<HTMLElement>('.collectSummary');
  if (summaryEl) {
    const summaryLabel = summaryEl.querySelector<HTMLElement>('.collectSummaryLabel');
    if (summaryLabel) {
      // Clean up any previously injected chips to prevent duplication
      summaryEl.querySelectorAll('.nexus-summary-msu-chip').forEach((c) => c.remove());

      const summaryLines = summaryEl.querySelectorAll<HTMLElement>('.collectSummaryRewards .rewardLine');
      summaryLines.forEach((line) => {
        const res = calculateRewardItemMsu(line);
        summaryMsu += res.msu;
        if (res.isShip) summaryShipMsu += res.msu;
      });

      const finalMsu = summaryMsu > 0 ? summaryMsu : totalAllWavesMsu;
      if (finalMsu > 0) {
        const chip = document.createElement('span');
        chip.className = 'nexus-summary-msu-chip nexus-tooltip-trigger ogl_ready';
        chip.innerHTML = `+${formatHuman(finalMsu)} MSU`;
        const chipTip = `Total Value | +${formatHuman(finalMsu)} MSU (Standard 3:2:1 Trade Valuation)` +
                        (summaryShipMsu > 0 ? `\n\u2022 Ship value: +${formatHuman(summaryShipMsu)} MSU` : '');
        chip.setAttribute('data-nexus-tooltip-title', chipTip);
        summaryLabel.appendChild(chip);
      }
    }
  }

  // 3. Enhance Footer Section (.collectRewardsFooter)
  const footerEl = overlay.querySelector<HTMLElement>('.collectRewardsFooter');
  if (footerEl) {
    footerEl.querySelectorAll('.nexus-collect-valuation-bar').forEach((b) => b.remove());

    const totalCostEl = footerEl.querySelector('.collectTotalValue');
    const totalLithium = parseOgameAmount(totalCostEl?.textContent) || totalAllWavesLithium;
    const userLithiumEl = footerEl.querySelector('.collectRewardsIntro .have');
    const userLithium = parseOgameAmount(userLithiumEl?.textContent);

    const effectiveMsu = summaryMsu > 0 ? summaryMsu : totalAllWavesMsu;
    const efficiency = totalLithium > 0 && effectiveMsu > 0 ? effectiveMsu / totalLithium : 0;
    const lithiumAfter = userLithium > 0 ? userLithium - totalLithium : null;

    const valBar = document.createElement('div');
    valBar.className = 'nexus-collect-valuation-bar';

    const liIcon = '<lithium-icon sq16 icon-blue class="tooltipLeft" data-tooltip-title="Lithium" style="vertical-align:middle;"></lithium-icon>';

    if (effectiveMsu > 0) {
      valBar.innerHTML = `
        <div class="nexus-val-pill">
          <span class="nexus-val-lbl">Gross Value</span>
          <span class="nexus-val-val text-gold">+${formatHuman(effectiveMsu)} MSU</span>
        </div>
        <div class="nexus-val-pill">
          <span class="nexus-val-lbl">Lithium Cost</span>
          <span class="nexus-val-val text-muted" style="display:inline-flex;align-items:center;gap:4px;">${formatHuman(totalLithium)} ${liIcon}</span>
        </div>
        <div class="nexus-val-pill">
          <span class="nexus-val-lbl">Efficiency</span>
          <span class="nexus-val-val text-sky" style="display:inline-flex;align-items:center;gap:3px;">${efficiency > 0 ? `${efficiency.toFixed(1)} MSU / ${liIcon}` : '—'}</span>
        </div>
        ${lithiumAfter !== null ? `
          <div class="nexus-val-pill">
            <span class="nexus-val-lbl">After Claim</span>
            <span class="nexus-val-val ${lithiumAfter >= 0 ? 'text-emerald' : 'text-crimson'}" style="display:inline-flex;align-items:center;gap:4px;">${lithiumAfter >= 0 ? `${formatHuman(lithiumAfter)} ${liIcon}` : `Short ${formatHuman(Math.abs(lithiumAfter))} ${liIcon}`}</span>
          </div>
        ` : ''}
      `;
    } else {
      valBar.innerHTML = `
        <div class="nexus-val-pill">
          <span class="nexus-val-lbl">Batch Content</span>
          <span class="nexus-val-val text-sky">Lifeform XP / Artifacts</span>
        </div>
      `;
    }

    footerEl.appendChild(valBar);
  }
}

// Global click delegation listener to instantly enhance the modal when the player clicks Collect Rewards
if (typeof window !== 'undefined' && !(window as any).__nexusOrionCollectListenerAttached) {
  (window as any).__nexusOrionCollectListenerAttached = true;
  document.addEventListener('click', (e) => {
    const btn = (e.target as Element | null)?.closest('.collectRewards, [data-ipi-hint*="Collect"], .actionCenter button, [class*="collect"]');
    if (btn) {
      [60, 150, 300, 600, 1200].forEach((ms) => {
        setTimeout(() => {
          const overlay = document.querySelector<HTMLElement>('.orionCollectRewards');
          if (overlay) enhanceCollectRewardsOverlay(overlay);
        }, ms);
      });
    }
  });
}
