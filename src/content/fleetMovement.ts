import { cleanUniverseId, isSameUniverse } from '../utils/universe';
import { db, Planet } from '../db';
import { getOrionLoca } from '../i18n/orionMissions';
import {
  FLYABLE_SHIP_IDS,
  extractShipNameMapFromDom,
  getShipNameMapStorageKey,
  normalizeShipLabel,
  resolveShipId
} from '../utils/shipNameResolver';

export interface FleetCoordinates {
  coords: string;
  isMoon: boolean;
  isOwn: boolean;
  name?: string;
}

export interface FlyingFleet {
  id: number;
  missionType: number; // 1=Attack, 2=ACS, 3=Transport, 4=Deploy, 5=Hold, 6=Spy, 7=Colonize, 8=Harvest, 9=Destroy, 15=Expedition, 18=LF Discovery
  missionName: string;
  isReturn: boolean;
  flight?: 'Outbound' | 'Holding' | 'Return';
  arrivalTime: number; // millisecond timestamp of next milestone
  returnTime?: number; // millisecond timestamp of final return landing
  origin: FleetCoordinates;
  destination: FleetCoordinates;
  ships: Record<string, number>; // ship name -> count
  shipsById?: Record<number, number>; // canonical OGame ship tech ID (202-219) -> count
  totalShips: number;
  resources: {
    metal: number;
    crystal: number;
    deuterium: number;
    food: number;
  };
  isHostile: boolean;
}

export interface DispatchSlotsInfo {
  lastUpdated: number;
  usedFleetSlots: number;
  totalFleetSlots: number;
  usedExpeditionSlots: number;
  totalExpeditionSlots: number;
  idleExpeditionSlots: number;
  idleFleetSlots: number;
}

export interface FleetMovementsData {
  lastUpdated: number;
  playerId?: string;
  universe?: string;
  fleets: FlyingFleet[];
  byCoordinate: Record<string, {
    incoming: number[]; // fleet ids
    outgoing: number[]; // fleet ids
    returning: number[]; // fleet ids
  }>;
  summary: {
    totalFleets: number;
    totalOwnShips: number;
    hostileCount: number;
    expeditionCount: number;
    discoveryCount: number;
    recyclingCoords: string[];
    flyingResources: {
      metal: number;
      crystal: number;
      deuterium: number;
      food: number;
    };
  };
  dispatchSlots?: DispatchSlotsInfo;
}

export const STORAGE_KEY_FLEET_MOVEMENTS = 'nexus_fleet_movements';
export const STORAGE_KEY_FLYING_FLEETS = 'nexus_flying_fleets';

export interface FormattedFlyingFleet {
  id: number;
  mission: string;
  flight: 'Return' | 'Outbound' | 'Holding';
  isOwn: boolean;
  origin: string;
  originCoords?: string;
  destination: string;
  destCoords?: string;
  arrival: string;
  returnTime?: string;
  arrivalTimeMs?: number;
  returnTimeMs?: number;
  isReturn?: boolean;
  countdown: string;
  totalShips: number;
  shipsJSON: string;
  cargoJSON: string;
  ships: Record<string, number>;
  shipsById?: Record<number, number>;
  cargo: {
    metal: number;
    crystal: number;
    deut: number;
    food: number;
  };
  playerId?: string;
  universe?: string;
}

export function getCurrentPlayerAndUniverse(explicitPlayerId?: string, explicitUniverse?: string): { playerId: string; universe: string } {
  let pId = explicitPlayerId;
  let uni = explicitUniverse;

  if (!pId && typeof document !== 'undefined') {
    pId = document.querySelector('meta[name="ogame-player-id"]')?.getAttribute('content') || '';
  }
  if (!uni && typeof document !== 'undefined') {
    const raw = document.querySelector('meta[name="ogame-universe"]')?.getAttribute('content') || '';
    uni = cleanUniverseId(raw);
  }

  return {
    playerId: pId || '',
    universe: uni ? cleanUniverseId(uni) : ''
  };
}

export function formatFlyingFleets(fleets: FlyingFleet[], playerId?: string, universe?: string): FormattedFlyingFleet[] {
  const now = Date.now();
  return fleets.map(f => {
    let countdown = '-';
    if (f.arrivalTime > now) {
      const diffSec = Math.round((f.arrivalTime - now) / 1000);
      const m = Math.floor(diffSec / 60);
      const s = diffSec % 60;
      countdown = `${m}m ${s}s`;
    }

    const cargo = {
      metal: f.resources.metal,
      crystal: f.resources.crystal,
      deut: f.resources.deuterium,
      food: f.resources.food
    };

    const flightStatus: 'Return' | 'Outbound' | 'Holding' =
      f.flight || (f.isReturn ? 'Return' : 'Outbound');

    return {
      id: f.id,
      mission: f.missionName,
      flight: flightStatus,
      isOwn: f.origin.isOwn,
      origin: `${f.origin.coords} (${f.origin.isMoon ? 'Moon' : 'Planet'})`,
      originCoords: f.origin?.coords,
      destination: `${f.destination.coords} (${f.destination.isMoon ? 'Moon' : 'Planet'})`,
      destCoords: f.destination?.coords,
      arrival: f.arrivalTime ? new Date(f.arrivalTime).toLocaleTimeString() : '?',
      returnTime: f.returnTime ? new Date(f.returnTime).toLocaleTimeString() : undefined,
      arrivalTimeMs: f.arrivalTime || undefined,
      returnTimeMs: f.returnTime || undefined,
      isReturn: f.isReturn,
      countdown,
      totalShips: f.totalShips,
      shipsJSON: JSON.stringify(f.ships),
      cargoJSON: JSON.stringify(cargo),
      ships: f.ships,
      shipsById: f.shipsById,
      cargo,
      playerId: playerId || undefined,
      universe: universe || undefined
    };
  });
}

let memoryCache: FleetMovementsData | null = null;
let learnedShipNameMap: Record<string, number> = {};
let learnedShipNameLoadedUni = '';

async function ensureLearnedShipNameMapLoaded(explicitUniverse?: string): Promise<Record<string, number>> {
  const { universe } = getCurrentPlayerAndUniverse(undefined, explicitUniverse);
  const uniKey = universe || '__default__';
  if (learnedShipNameLoadedUni === uniKey && Object.keys(learnedShipNameMap).length > 0) {
    return learnedShipNameMap;
  }
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.storage?.local) {
      const storageKey = getShipNameMapStorageKey(universe);
      const res = await chrome.storage.local.get([storageKey, 'nexus_ship_name_map']);
      const stored = res?.[storageKey] || res?.nexus_ship_name_map;
      if (stored && typeof stored === 'object') {
        learnedShipNameMap = { ...stored, ...learnedShipNameMap };
      }
      learnedShipNameLoadedUni = uniKey;
    }
  } catch {
    // ignore storage errors
  }
  return learnedShipNameMap;
}

/**
 * Passively learns localized ship names from OGame's own DOM (`data-technology="202..219"`)
 * on Fleet Dispatch or Shipyard pages and caches them per universe. Zero network requests.
 */
export async function learnShipNamesFromDom(
  doc: Document | Element = document,
  explicitUniverse?: string
): Promise<Record<string, number>> {
  const discovered = extractShipNameMapFromDom(doc);
  const discoveredEntries = Object.entries(discovered);
  if (discoveredEntries.length === 0) return learnedShipNameMap;

  const { universe } = getCurrentPlayerAndUniverse(undefined, explicitUniverse);
  await ensureLearnedShipNameMapLoaded(universe);

  let changed = false;
  const merged: Record<string, number> = { ...learnedShipNameMap };
  for (const [normName, shipId] of discoveredEntries) {
    if (merged[normName] !== shipId) {
      merged[normName] = shipId;
      changed = true;
    }
  }

  learnedShipNameMap = merged;
  learnedShipNameLoadedUni = universe || '__default__';

  if (changed) {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.storage?.local) {
        const storageKey = getShipNameMapStorageKey(universe);
        await chrome.storage.local.set({ [storageKey]: merged });
      }
    } catch {
      // ignore storage errors
    }
  }

  return merged;
}

const MISSION_NAMES: Record<number, string> = {
  1: 'Attack',
  2: 'ACS Attack',
  3: 'Transport',
  4: 'Deploy',
  5: 'Hold',
  6: 'Espionage',
  7: 'Colonize',
  8: 'Harvest',
  9: 'Destroy',
  15: 'Expedition',
  16: 'Discovery',
  17: 'Lifeform Food',
  18: 'Discovery'
};

/**
 * Get list of coordinates belonging to the active player from DOM
 */
export function getPlayerOwnCoordinates(): string[] {
  const coordsList: string[] = [];
  try {
    const planetCoordsEls = document.querySelectorAll(
      '#planetList .planet-koords, .smallplanet .planet-koords, #myPlanets .planet-koords, #myWorlds .planet-koords'
    );
    planetCoordsEls.forEach(el => {
      const text = el.textContent?.trim().replace(/[\[\]]/g, '');
      if (text && /^\d+:\d+:\d+$/.test(text) && !coordsList.includes(text)) {
        coordsList.push(text);
      }
    });
  } catch (e) {
    console.warn('OGame Nexus: Error reading own coordinates list', e);
  }
  return coordsList;
}

interface RawEventLeg {
  id: number;
  missionType: number;
  missionName: string;
  isReturn: boolean;
  arrivalTime: number;
  origin: FleetCoordinates;
  destination: FleetCoordinates;
  ships: Record<string, number>;
  shipsById: Record<number, number>;
  totalShips: number;
  resources: {
    metal: number;
    crystal: number;
    deuterium: number;
    food: number;
  };
  isHostile: boolean;
  hasRecallButton: boolean;
}

function mergeFleetLegGroup(legs: RawEventLeg[], id?: number): FlyingFleet {
  legs.sort((a, b) => a.arrivalTime - b.arrivalTime);
  const returns = legs.filter(l => l.isReturn);
  const outbounds = legs.filter(l => !l.isReturn);

  let flight: 'Outbound' | 'Holding' | 'Return' = 'Outbound';
  let arrivalTime = legs[0].arrivalTime;
  let returnTime: number | undefined = undefined;
  let isReturn = false;

  if (returns.length > 0 && outbounds.length > 0) {
    const nextLeg = outbounds[0];
    const retLeg = returns[returns.length - 1];
    const isHolding = legs[0].missionType === 15 && outbounds.length === 1 && !outbounds[0].hasRecallButton;
    flight = isHolding ? 'Holding' : 'Outbound';
    isReturn = false;
    arrivalTime = nextLeg.arrivalTime;
    returnTime = retLeg.arrivalTime;
  } else if (returns.length > 0) {
    flight = 'Return';
    isReturn = true;
    arrivalTime = returns[0].arrivalTime;
    returnTime = returns[returns.length - 1].arrivalTime;
  } else {
    flight = 'Outbound';
    isReturn = false;
    arrivalTime = outbounds[0].arrivalTime;
    returnTime = undefined;
  }

  const mergedShips: Record<string, number> = {};
  const mergedShipsById: Record<number, number> = {};
  legs.forEach(l => {
    Object.entries(l.ships).forEach(([k, v]) => {
      if (v > (mergedShips[k] || 0)) mergedShips[k] = v;
    });
    if (l.shipsById) {
      Object.entries(l.shipsById).forEach(([idStr, v]) => {
        const id = Number(idStr);
        if (!isNaN(id) && v > (mergedShipsById[id] || 0)) mergedShipsById[id] = v;
      });
    }
  });
  const totalShips = Math.max(...legs.map(l => l.totalShips), Object.values(mergedShips).reduce((a, b) => a + b, 0));

  const mergedResources = {
    metal: Math.max(...legs.map(l => l.resources.metal)),
    crystal: Math.max(...legs.map(l => l.resources.crystal)),
    deuterium: Math.max(...legs.map(l => l.resources.deuterium)),
    food: Math.max(...legs.map(l => l.resources.food))
  };

  const first = legs[0];
  return {
    id: id || first.id || Date.now(),
    missionType: first.missionType,
    missionName: first.missionName,
    isReturn,
    flight,
    arrivalTime,
    returnTime,
    origin: first.origin,
    destination: first.destination,
    ships: mergedShips,
    shipsById: Object.keys(mergedShipsById).length > 0 ? mergedShipsById : undefined,
    totalShips,
    resources: mergedResources,
    isHostile: first.isHostile
  };
}

function pairRouteLegs(legs: RawEventLeg[]): FlyingFleet[] {
  legs.sort((a, b) => a.arrivalTime - b.arrivalTime);
  const returns = legs.filter(l => l.isReturn);
  const outbounds = legs.filter(l => !l.isReturn);
  const missionType = legs[0].missionType;
  const result: FlyingFleet[] = [];

  if (missionType === 15 || missionType === 5) {
    // Expeditions / Hold
    if (returns.length > 0 && outbounds.length >= returns.length * 2) {
      // 2 outbounds per return: Outbound flight + Holding period
      for (let i = 0; i < returns.length; i++) {
        const outLeg = outbounds[i];
        const holdLeg = outbounds[i + returns.length];
        const retLeg = returns[i];
        result.push(mergeFleetLegGroup([outLeg, holdLeg, retLeg], outLeg.id || retLeg.id));
      }
      // Any remaining outbounds
      for (let i = returns.length * 2; i < outbounds.length; i++) {
        result.push(mergeFleetLegGroup([outbounds[i]], outbounds[i].id));
      }
    } else if (returns.length > 0 && outbounds.length === returns.length) {
      // 1 non-return per return: fleet is either outbound or in holding
      for (let i = 0; i < returns.length; i++) {
        const nonRetLeg = outbounds[i];
        const retLeg = returns[i];
        result.push(mergeFleetLegGroup([nonRetLeg, retLeg], nonRetLeg.id || retLeg.id));
      }
    } else if (outbounds.length === 0) {
      // Returning only
      returns.forEach(r => result.push(mergeFleetLegGroup([r], r.id)));
    } else {
      // General pair
      const pairs = Math.min(outbounds.length, returns.length);
      for (let i = 0; i < pairs; i++) {
        result.push(mergeFleetLegGroup([outbounds[i], returns[i]], outbounds[i].id || returns[i].id));
      }
      for (let i = pairs; i < outbounds.length; i++) {
        result.push(mergeFleetLegGroup([outbounds[i]], outbounds[i].id));
      }
      for (let i = pairs; i < returns.length; i++) {
        result.push(mergeFleetLegGroup([returns[i]], returns[i].id));
      }
    }
  } else {
    // Standard 2-leg or 1-leg missions (Attack, Transport, Deploy, Spy, Recycle, etc.)
    const pairs = Math.min(outbounds.length, returns.length);
    for (let i = 0; i < pairs; i++) {
      result.push(mergeFleetLegGroup([outbounds[i], returns[i]], outbounds[i].id || returns[i].id));
    }
    for (let i = pairs; i < outbounds.length; i++) {
      result.push(mergeFleetLegGroup([outbounds[i]], outbounds[i].id));
    }
    for (let i = pairs; i < returns.length; i++) {
      result.push(mergeFleetLegGroup([returns[i]], returns[i].id));
    }
  }

  return result;
}

function groupByRoute(legs: RawEventLeg[]): Map<string, RawEventLeg[]> {
  const groups = new Map<string, RawEventLeg[]>();
  legs.forEach(leg => {
    const key = `${leg.missionType}_${leg.origin.coords}_${leg.origin.isMoon ? 'M' : 'P'}_${leg.destination.coords}_${leg.destination.isMoon ? 'M' : 'P'}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(leg);
  });
  return groups;
}

export function consolidateFleetLegs(rawLegs: RawEventLeg[]): FlyingFleet[] {
  const result: FlyingFleet[] = [];
  const hostileLegs = rawLegs.filter(l => l.isHostile);
  const friendlyLegs = rawLegs.filter(l => !l.isHostile);

  hostileLegs.forEach(leg => {
    result.push({
      id: leg.id || Date.now(),
      missionType: leg.missionType,
      missionName: leg.missionName,
      isReturn: false,
      flight: 'Outbound',
      arrivalTime: leg.arrivalTime,
      returnTime: undefined,
      origin: leg.origin,
      destination: leg.destination,
      ships: leg.ships,
      shipsById: Object.keys(leg.shipsById).length > 0 ? leg.shipsById : undefined,
      totalShips: leg.totalShips,
      resources: leg.resources,
      isHostile: true
    });
  });

  // Check if legs share a non-zero fleetId
  const byIdGroups = new Map<number, RawEventLeg[]>();
  const unkeyedFriendlyLegs: RawEventLeg[] = [];

  friendlyLegs.forEach(leg => {
    if (leg.id > 0) {
      if (!byIdGroups.has(leg.id)) byIdGroups.set(leg.id, []);
      byIdGroups.get(leg.id)!.push(leg);
    } else {
      unkeyedFriendlyLegs.push(leg);
    }
  });

  const hasSharedIds = Array.from(byIdGroups.values()).some(g => g.length > 1);

  if (hasSharedIds) {
    byIdGroups.forEach((legs, fleetId) => {
      result.push(mergeFleetLegGroup(legs, fleetId));
    });
    if (unkeyedFriendlyLegs.length > 0) {
      const remainingGroups = groupByRoute(unkeyedFriendlyLegs);
      remainingGroups.forEach(legs => {
        result.push(...pairRouteLegs(legs));
      });
    }
  } else {
    const routeGroups = groupByRoute(friendlyLegs);
    routeGroups.forEach(legs => {
      result.push(...pairRouteLegs(legs));
    });
  }

  return result.sort((a, b) => a.arrivalTime - b.arrivalTime);
}

/**
 * Parse an event table container (either DOM #eventContent or parsed DOM from AJAX response)
 */
export function parseEventListDom(root: Element | Document): FleetMovementsData {
  const ownCoords = getPlayerOwnCoordinates();
  const allRows = root.querySelectorAll('#eventContent tbody tr, tr.eventFleet, tr[id^="eventRow-"], .eventFleet');
  const rows = Array.from(allRows).filter(r => 
    r.hasAttribute('data-mission-type') || 
    r.id?.startsWith('eventRow-') || 
    r.classList.contains('eventFleet')
  );

  const rawLegs: RawEventLeg[] = [];

  rows.forEach(row => {
    try {
      const rowIdAttr = row.getAttribute('id') || '';
      const fleetId = parseInt(rowIdAttr.replace(/\D/g, ''), 10) || 0;
      const missionType = parseInt(row.getAttribute('data-mission-type') || '0', 10);
      const isReturn = row.getAttribute('data-return-flight') === 'true' 
                    || row.classList.contains('reverse') 
                    || Boolean(row.querySelector('.icon_movement_reserve'));
      const arrivalTimeSec = parseInt(row.getAttribute('data-arrival-time') || '0', 10);
      const arrivalTime = arrivalTimeSec > 0 ? arrivalTimeSec * 1000 : Date.now();

      // Helper for OGame v12+ markup: <td class="originFleet"><figure ...></figure>PlanetName</td>
      const extractCellPlanetName = (cell: Element | null): string => {
        if (!cell) return '';
        const clone = cell.cloneNode(true) as HTMLElement;
        clone.querySelectorAll('figure, span.icon, img').forEach((n) => n.remove());
        return clone.textContent?.replace(/\s+/g, ' ').trim() || '';
      };

      // Origin
      const originCoordsEl = row.querySelector('.coordsOrigin, .originCoords');
      const originCoords = originCoordsEl?.textContent?.trim().replace(/[\[\]]/g, '') || '';
      const originIsMoon = Boolean(row.querySelector('.originFleet figure.moon, .originFleet .moon, .originMoon, figure.moon'));
      const originName = row.querySelector('.originFleet .originPlanet, .originPlanet')?.textContent?.trim()
        || extractCellPlanetName(row.querySelector('.originFleet'));
      const originIsOwn = ownCoords.includes(originCoords);

      // Destination
      const destCoordsEl = row.querySelector('.destCoords, .destinationCoords');
      const destCoords = destCoordsEl?.textContent?.trim().replace(/[\[\]]/g, '') || '';
      const destIsMoon = Boolean(row.querySelector('.destFleet figure.moon, .destFleet .moon, .destMoon'));
      const destName = row.querySelector('.destFleet .destPlanet, .destinationPlanet')?.textContent?.trim()
        || extractCellPlanetName(row.querySelector('.destFleet'));
      const destIsOwn = ownCoords.includes(destCoords);

      // Hostile detection: Attack/Espionage/Destruction incoming from another player to our planet
      const isHostile = (missionType === 1 || missionType === 6 || missionType === 9) && !originIsOwn && destIsOwn && !isReturn;

      // Recall button detection
      const hasRecallButton = Boolean(row.querySelector('a.icon_reverse, a.reversal, .icon_movement .reversal, td.sendMail a, a[href*="sendShipsWithRecursion"]'));

      // Parse Ship and Cargo Tooltip
      const ships: Record<string, number> = {};
      const shipsById: Record<number, number> = {};
      let totalShipsInFleet = 0;
      let fleetMetal = 0;
      let fleetCrystal = 0;
      let fleetDeut = 0;
      let fleetFood = 0;

      const detailsTd = row.querySelector('td.detailsFleet, .detailsFleet');
      if (detailsTd) {
        const text = detailsTd.textContent?.replace(/[,.]/g, '').trim() || '0';
        totalShipsInFleet = parseInt(text, 10) || 0;
      }

      // Search all candidate elements inside row that could hold the tooltip HTML
      let tooltipHtml = '';
      const candidates = row.querySelectorAll(
        '.icon_movement *[title], .icon_movement_reserve *[title], *[title*="fleetinfo"], *[data-tooltip-title*="fleetinfo"], .tooltip, [title]'
      );
      const w = typeof window !== 'undefined' ? (window as any) : {};
      for (const el of Array.from(candidates)) {
        const t = el.getAttribute('title') 
               || el.getAttribute('data-tooltip-title') 
               || el.getAttribute('data-title') 
               || (el as HTMLElement).dataset?.tooltipTitle 
               || (typeof w.$ !== 'undefined' ? w.$(el).data('tooltip-title') : '') 
               || ((el as any)._tippy?.props?.content ? (typeof (el as any)._tippy.props.content === 'string' ? (el as any)._tippy.props.content : (el as any)._tippy.props.content.innerHTML) : '')
               || '';

        if (t && (t.includes('fleetinfo') || t.includes('<table') || t.includes('tr'))) {
          tooltipHtml = t;
          break;
        }
      }

      if (!tooltipHtml) {
        for (const el of Array.from(candidates)) {
          const t = el.getAttribute('title') || el.getAttribute('data-tooltip-title') || '';
          if (t && t.length > 5) {
            tooltipHtml = t;
            break;
          }
        }
      }

      if (tooltipHtml) {
        try {
          const parser = new DOMParser();
          const doc = parser.parseFromString(tooltipHtml, 'text/html');
          const infoRows = doc.querySelectorAll('table.fleetinfo tr, table tr');

          // Live OGame locale labels for cargo resources (works in every OGame language)
          const locaMetal = normalizeShipLabel(getOrionLoca('LOCA_ALL_METAL'));
          const locaCrystal = normalizeShipLabel(getOrionLoca('LOCA_ALL_CRYSTAL'));
          const locaDeut = normalizeShipLabel(getOrionLoca('LOCA_ALL_DEUTERIUM'));
          const locaFood = normalizeShipLabel(getOrionLoca('LOCA_ALL_FOOD'));

          const classifyResource = (normLabel: string): 'metal' | 'crystal' | 'deuterium' | 'food' | null => {
            if (!normLabel) return null;
            if (locaMetal && normLabel === locaMetal) return 'metal';
            if (locaCrystal && normLabel === locaCrystal) return 'crystal';
            if (locaDeut && normLabel === locaDeut) return 'deuterium';
            if (locaFood && normLabel === locaFood) return 'food';

            if (normLabel.includes('metal') || normLabel.includes('металл') || normLabel.includes('μεταλλ') || normLabel === 'fem' || normLabel === 'kov') return 'metal';
            if (normLabel.includes('cryst') || normLabel.includes('crist') || normLabel.includes('krist') || normLabel.includes('кристалл') || normLabel.includes('krysz') || normLabel.includes('κρυσταλλ')) return 'crystal';
            if (normLabel.includes('deut') || normLabel.includes('дейтерий') || normLabel.includes('δευτερι')) return 'deuterium';
            if (normLabel.includes('food') || normLabel.includes('nahr') || normLabel.includes('nourr') || normLabel.includes('comid') || normLabel.includes('пища') || normLabel.includes('zyw') || normLabel.includes('hran') || normLabel.includes('yiyecek') || normLabel.includes('cibo') || normLabel.includes('voedsel') || normLabel.includes('elelem') || normLabel.includes('jidlo') || normLabel.includes('τροφ')) return 'food';
            return null;
          };

          // table.fleetinfo has two <th> sections: 1 = Ships, >= 2 = Shipment/Cargo
          let thSectionCount = 0;
          let cargoRowIndex = 0;

          infoRows.forEach(tr => {
            if (tr.querySelector('th')) {
              thSectionCount++;
              if (thSectionCount >= 2) cargoRowIndex = 0;
              return;
            }

            const labelTd = tr.querySelector('td:not(.value)') || tr.querySelector('td:first-child');
            const valTd = tr.querySelector('.value, td:last-child');
            if (!labelTd || !valTd || labelTd === valTd) return;

            const name = labelTd.textContent?.trim().replace(/[:\uFF1A]\s*$/, '').trim() || '';
            const val = parseInt(valTd.textContent?.replace(/[,.\s\u00A0]/g, '').trim() || '0', 10);
            if (!name || isNaN(val)) return;

            const normName = normalizeShipLabel(name);

            if (thSectionCount >= 2) {
              // Structurally inside Shipment/Cargo section (language-independent)
              const resKind = classifyResource(normName) || (['metal', 'crystal', 'deuterium', 'food'][cargoRowIndex] as 'metal' | 'crystal' | 'deuterium' | 'food' | undefined) || null;
              cargoRowIndex++;
              if (val > 0 && resKind) {
                if (resKind === 'metal') fleetMetal += val;
                else if (resKind === 'crystal') fleetCrystal += val;
                else if (resKind === 'deuterium') fleetDeut += val;
                else if (resKind === 'food') fleetFood += val;
              }
              return;
            }

            if (val <= 0) return;

            // If tooltip had no <th> headers at all, guard against resource lines
            if (thSectionCount === 0) {
              const resKind = classifyResource(normName);
              if (resKind) {
                if (resKind === 'metal') fleetMetal += val;
                else if (resKind === 'crystal') fleetCrystal += val;
                else if (resKind === 'deuterium') fleetDeut += val;
                else if (resKind === 'food') fleetFood += val;
                return;
              }
            }

            // Ship row (Section 1 or non-resource row)
            ships[name] = (ships[name] || 0) + val;
            const resolvedId = resolveShipId(name, learnedShipNameMap);
            if (resolvedId !== null) {
              shipsById[resolvedId] = (shipsById[resolvedId] || 0) + val;
            }
          });
        } catch (e) {
          // fallback if tooltip parse fails
        }
      }

      const calculatedTotal = Object.values(ships).reduce((a, b) => a + b, 0);
      if (totalShipsInFleet === 0 && calculatedTotal > 0) {
        totalShipsInFleet = calculatedTotal;
      }

      rawLegs.push({
        id: fleetId,
        missionType,
        missionName: MISSION_NAMES[missionType] || `Mission ${missionType}`,
        isReturn,
        arrivalTime,
        origin: {
          coords: originCoords,
          isMoon: originIsMoon,
          isOwn: originIsOwn,
          name: originName || undefined
        },
        destination: {
          coords: destCoords,
          isMoon: destIsMoon,
          isOwn: destIsOwn,
          name: destName || undefined
        },
        ships,
        shipsById,
        totalShips: totalShipsInFleet,
        resources: {
          metal: fleetMetal,
          crystal: fleetCrystal,
          deuterium: fleetDeut,
          food: fleetFood
        },
        isHostile,
        hasRecallButton
      });
    } catch (err) {
      console.warn('OGame Nexus: Error parsing single event fleet row', err);
    }
  });

  // Consolidate raw multi-leg events into unique flying fleet missions
  const fleets = consolidateFleetLegs(rawLegs);

  // Compute summary and indexing strictly on deduplicated unique fleets
  const byCoordinate: Record<string, { incoming: number[]; outgoing: number[]; returning: number[] }> = {};
  const recyclingCoordsSet = new Set<string>();

  let totalOwnShips = 0;
  let hostileCount = 0;
  let expeditionCount = 0;
  let discoveryCount = 0;
  let totalMetal = 0;
  let totalCrystal = 0;
  let totalDeuterium = 0;
  let totalFood = 0;

  fleets.forEach(fleet => {
    if (fleet.isHostile) hostileCount++;
    if (fleet.missionType === 15) expeditionCount++;
    if (fleet.missionType === 18) discoveryCount++;
    if (fleet.missionType === 8 && fleet.destination.coords) recyclingCoordsSet.add(fleet.destination.coords);

    if (fleet.origin.isOwn) {
      totalOwnShips += fleet.totalShips;
      totalMetal += fleet.resources.metal;
      totalCrystal += fleet.resources.crystal;
      totalDeuterium += fleet.resources.deuterium;
      totalFood += fleet.resources.food;
    }

    const originCoords = fleet.origin.coords;
    const destCoords = fleet.destination.coords;

    if (originCoords) {
      if (!byCoordinate[originCoords]) {
        byCoordinate[originCoords] = { incoming: [], outgoing: [], returning: [] };
      }
      if (fleet.flight === 'Return' || fleet.isReturn) {
        byCoordinate[originCoords].returning.push(fleet.id);
      } else {
        byCoordinate[originCoords].outgoing.push(fleet.id);
      }
    }

    if (destCoords && destCoords !== originCoords) {
      if (!byCoordinate[destCoords]) {
        byCoordinate[destCoords] = { incoming: [], outgoing: [], returning: [] };
      }
      if (fleet.flight !== 'Return' && !fleet.isReturn) {
        byCoordinate[destCoords].incoming.push(fleet.id);
      }
    }
  });

  return {
    lastUpdated: Date.now(),
    fleets,
    byCoordinate,
    summary: {
      totalFleets: fleets.length,
      totalOwnShips,
      hostileCount,
      expeditionCount,
      discoveryCount,
      recyclingCoords: Array.from(recyclingCoordsSet),
      flyingResources: {
        metal: totalMetal,
        crystal: totalCrystal,
        deuterium: totalDeuterium,
        food: totalFood
      }
    }
  };
}

/**
 * Counts unique active ongoing missions in flight.
 */
export function countActiveMissions(fleets: FlyingFleet[], missionType: number): number {
  return fleets.filter(f => f.missionType === missionType).length;
}

let lastSavedFingerprint = '';

/**
 * Save fleet movements to chrome.storage.local and update memory cache.
 * Note: Window globals are NOT exposed to preserve isolation and security.
 */
export async function saveFleetMovements(
  data: FleetMovementsData,
  explicitPlayerId?: string,
  explicitUniverse?: string
): Promise<void> {
  const { playerId: pId, universe: uni } = getCurrentPlayerAndUniverse(explicitPlayerId, explicitUniverse);

  if (pId) data.playerId = pId;
  if (uni) data.universe = uni;

  // Preserve existing dispatchSlots if incoming data does not contain it
  if (!data.dispatchSlots && memoryCache?.dispatchSlots) {
    data.dispatchSlots = memoryCache.dispatchSlots;
  }

  const dispatchKey = data.dispatchSlots ? `${data.dispatchSlots.usedExpeditionSlots}/${data.dispatchSlots.totalExpeditionSlots}_${data.dispatchSlots.usedFleetSlots}/${data.dispatchSlots.totalFleetSlots}` : 'none';
  // Include flight phase, arrivalTime, returnTime, and ship counts so fleet recalls
  // and expedition ship finds ALWAYS invalidate the fingerprint and persist immediately.
  const fleetsSignature = data.fleets
    .map(f => `${f.id}:${f.flight || (f.isReturn ? 'R' : 'O')}:${f.arrivalTime}:${f.returnTime || 0}:${f.totalShips}`)
    .join(',');
  const fingerprint = `${pId}_${uni}_${data.fleets.length}_${data.summary.totalOwnShips}_${data.summary.expeditionCount}_${dispatchKey}_${fleetsSignature}`;
  
  if (fingerprint === lastSavedFingerprint && memoryCache && (!pId || memoryCache.playerId === pId)) {
    // No changes, avoid spamming storage and event listeners
    return;
  }
  
  lastSavedFingerprint = fingerprint;
  memoryCache = data;

  const formattedFleets = formatFlyingFleets(data.fleets, pId, uni);

  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.storage && chrome.storage.local) {
      // Strictly scope writes to universe + playerId when available so concurrent accounts/universes
      // never overwrite or trigger storage listeners on each other.
      const updates: Record<string, any> = {};
      if (pId && uni) {
        updates[`${STORAGE_KEY_FLEET_MOVEMENTS}_${uni}_${pId}`] = data;
        updates[`${STORAGE_KEY_FLYING_FLEETS}_${uni}_${pId}`] = formattedFleets;
      } else if (pId) {
        updates[`${STORAGE_KEY_FLEET_MOVEMENTS}_${pId}`] = data;
        updates[`${STORAGE_KEY_FLYING_FLEETS}_${pId}`] = formattedFleets;
      } else {
        updates[STORAGE_KEY_FLEET_MOVEMENTS] = data;
        updates[STORAGE_KEY_FLYING_FLEETS] = formattedFleets;
      }

      await chrome.storage.local.set(updates);
    }
  } catch (e: any) {
    if (!e?.message?.includes('Extension context invalidated')) {
      console.warn('OGame Nexus: Error saving fleet movements to storage', e);
    }
  }

  // Ensure window globals are NOT exposed in page context
  try {
    const w = typeof window !== 'undefined' ? (window as any) : null;
    if (w) {
      if ('nexusFleetMovements' in w) delete w.nexusFleetMovements;
      if ('nexusFlyingFleets' in w) delete w.nexusFlyingFleets;
    }
  } catch (e) {}

  // Dispatch window event for live in-page components
  window.dispatchEvent(new CustomEvent('ogame-nexus-fleet-movements-updated', {
    detail: data
  }));
}

/**
 * Rebuilds FleetMovementsData summary and coordinate indices from a list of fleets
 */
function buildFleetMovementsData(
  fleets: FlyingFleet[],
  base?: Partial<FleetMovementsData>
): FleetMovementsData {
  const byCoordinate: Record<string, { incoming: number[]; outgoing: number[]; returning: number[] }> = {};
  const recyclingCoordsSet = new Set<string>();

  let totalOwnShips = 0;
  let hostileCount = 0;
  let expeditionCount = 0;
  let discoveryCount = 0;
  let totalMetal = 0;
  let totalCrystal = 0;
  let totalDeuterium = 0;
  let totalFood = 0;

  fleets.forEach(fleet => {
    if (fleet.isHostile) hostileCount++;
    if (fleet.missionType === 15) expeditionCount++;
    if (fleet.missionType === 18) discoveryCount++;
    if (fleet.missionType === 8 && fleet.destination.coords) recyclingCoordsSet.add(fleet.destination.coords);

    if (fleet.origin.isOwn) {
      totalOwnShips += fleet.totalShips;
      totalMetal += fleet.resources.metal;
      totalCrystal += fleet.resources.crystal;
      totalDeuterium += fleet.resources.deuterium;
      totalFood += fleet.resources.food;
    }

    const originCoords = fleet.origin.coords;
    const destCoords = fleet.destination.coords;

    if (originCoords) {
      if (!byCoordinate[originCoords]) {
        byCoordinate[originCoords] = { incoming: [], outgoing: [], returning: [] };
      }
      if (fleet.flight === 'Return' || fleet.isReturn) {
        byCoordinate[originCoords].returning.push(fleet.id);
      } else {
        byCoordinate[originCoords].outgoing.push(fleet.id);
      }
    }

    if (destCoords && destCoords !== originCoords) {
      if (!byCoordinate[destCoords]) {
        byCoordinate[destCoords] = { incoming: [], outgoing: [], returning: [] };
      }
      if (fleet.flight !== 'Return' && !fleet.isReturn) {
        byCoordinate[destCoords].incoming.push(fleet.id);
      }
    }
  });

  return {
    lastUpdated: base?.lastUpdated ?? Date.now(),
    playerId: base?.playerId,
    universe: base?.universe,
    dispatchSlots: base?.dispatchSlots,
    fleets,
    byCoordinate,
    summary: {
      totalFleets: fleets.length,
      totalOwnShips,
      hostileCount,
      expeditionCount,
      discoveryCount,
      recyclingCoords: Array.from(recyclingCoordsSet),
      flyingResources: {
        metal: totalMetal,
        crystal: totalCrystal,
        deuterium: totalDeuterium,
        food: totalFood
      }
    }
  };
}

/**
 * Client-side expiry filter: prunes fleets whose final arrival/return timestamp has passed
 * (with a 3s grace buffer to align with OGame's native fetchEvents refresh).
 */
function pruneExpiredFleetMovements(data: FleetMovementsData): FleetMovementsData {
  if (!data || !Array.isArray(data.fleets) || data.fleets.length === 0) {
    return data;
  }
  const cutoff = Date.now() - 3000;
  const activeFleets = data.fleets.filter((fleet) => {
    const finalEndTime = (!fleet.isReturn && fleet.returnTime && fleet.returnTime > fleet.arrivalTime)
      ? fleet.returnTime
      : fleet.arrivalTime;
    return !finalEndTime || finalEndTime > cutoff;
  });

  if (activeFleets.length === data.fleets.length) {
    return data;
  }

  return buildFleetMovementsData(activeFleets, data);
}

/**
 * Retrieve current stored fleet movements (checks memory cache first, then chrome.storage.local)
 * Automatically prunes arrived fleets client-side without making any network requests.
 */
export async function getStoredFleetMovements(explicitPlayerId?: string, explicitUniverse?: string): Promise<FleetMovementsData | null> {
  const { playerId: pId, universe: uni } = getCurrentPlayerAndUniverse(explicitPlayerId, explicitUniverse);

  if (memoryCache && Date.now() - memoryCache.lastUpdated < 60000) {
    if (!pId || memoryCache.playerId === pId) {
      const prevLen = memoryCache.fleets.length;
      const pruned = pruneExpiredFleetMovements(memoryCache);
      memoryCache = pruned;
      if (pruned.fleets.length !== prevLen) {
        saveFleetMovements(pruned, pId, uni).catch(() => {});
      }
      return memoryCache;
    }
  }
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.storage && chrome.storage.local) {
      const keysToTry: string[] = [];
      if (pId) {
        if (uni) keysToTry.push(`${STORAGE_KEY_FLEET_MOVEMENTS}_${uni}_${pId}`);
        keysToTry.push(`${STORAGE_KEY_FLEET_MOVEMENTS}_${pId}`);
      }
      keysToTry.push(STORAGE_KEY_FLEET_MOVEMENTS);

      const res = await chrome.storage.local.get(keysToTry);
      for (const k of keysToTry) {
        if (res && res[k]) {
          const cached = res[k] as FleetMovementsData;
          const matchesPlayer = !pId || !cached.playerId || String(cached.playerId) === String(pId);
          const matchesUni = !uni || !cached.universe || isSameUniverse(cached.universe, uni);
          if (matchesPlayer && matchesUni) {
            const prevLen = Array.isArray(cached.fleets) ? cached.fleets.length : 0;
            const pruned = pruneExpiredFleetMovements(cached);
            memoryCache = pruned;
            if (pruned.fleets.length !== prevLen) {
              saveFleetMovements(pruned, pId, uni).catch(() => {});
            }
            return memoryCache;
          }
        }
      }
    }
  } catch (e: any) {
    if (!e?.message?.includes('Extension context invalidated')) {
      console.warn('OGame Nexus: Error loading fleet movements from storage', e);
    }
  }
  return null;
}

/**
 * Parse and update fleet movements from raw HTML or V13+ JSON content
 */
export async function updateFleetMovementsFromHtml(
  rawHtmlOrJson: string,
  explicitPlayerId?: string,
  explicitUniverse?: string
): Promise<FleetMovementsData | null> {
  if (!rawHtmlOrJson) return null;

  let html = rawHtmlOrJson.trim();
  if (html.startsWith('{') || html.startsWith('[')) {
    try {
      const json = JSON.parse(html);
      html = json?.content?.eventlist || json?.eventlist || '';
    } catch (e) {
      // keep raw string
    }
  }

  if (!html) return null;

  // Guard against non-eventlist responses (e.g. error fragments or non-eventList HTML)
  if (!html.includes('eventContent') && !html.includes('eventListWrap') && !html.includes('eventFleet') && !html.includes('eventRow-')) {
    return null;
  }

  try {
    const { playerId: pId, universe: uni } = getCurrentPlayerAndUniverse(explicitPlayerId, explicitUniverse);
    await ensureLearnedShipNameMapLoaded(uni);
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const data = parseEventListDom(doc);
    await saveFleetMovements(data, pId, uni);
    return data;
  } catch (e) {
    console.warn('OGame Nexus: Failed to parse event list HTML', e);
    return null;
  }
}

/**
 * Handles OGame's lightweight `action=fetchEventBox&asJson=1` response (~170 bytes).
 * When friendly + neutral + hostile === 0, OGame often skips calling `fetchEvents` —
 * detecting 0/0/0 lets Nexus immediately clear cached fleets with 0 extra requests.
 */
async function handleEventBoxSummaryJson(
  rawJson: string,
  explicitPlayerId?: string,
  explicitUniverse?: string
): Promise<void> {
  if (!rawJson) return;
  try {
    const parsed = JSON.parse(rawJson.trim());
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.friendly !== undefined &&
      parsed.neutral !== undefined &&
      parsed.hostile !== undefined
    ) {
      const total = Number(parsed.friendly || 0) + Number(parsed.neutral || 0) + Number(parsed.hostile || 0);
      if (total === 0) {
        const emptyData = buildFleetMovementsData([], { lastUpdated: Date.now() });
        const { playerId: pId, universe: uni } = getCurrentPlayerAndUniverse(explicitPlayerId, explicitUniverse);
        await saveFleetMovements(emptyData, pId, uni);
      }
    }
  } catch {
    // ignore malformed JSON
  }
}

/**
 * Pure DOM fleet movement reader (0 network requests ever).
 * Reads OGame's `#eventContent` / `#eventListWrap` / `#eventboxContent` (populated even when collapsed)
 * and detects `#eventboxBlank` when 0 fleets are flying.
 */
export async function syncFleetMovementsFromDom(
  explicitPlayerId?: string,
  explicitUniverse?: string
): Promise<FleetMovementsData | null> {
  const { playerId: pId, universe: uni } = getCurrentPlayerAndUniverse(explicitPlayerId, explicitUniverse);
  await ensureLearnedShipNameMapLoaded(uni);

  const eventContainer =
    document.getElementById('eventContent') ||
    document.getElementById('eventListWrap') ||
    document.getElementById('eventboxContent');

  if (eventContainer && eventContainer.querySelectorAll('tr.eventFleet, .eventFleet').length > 0) {
    const data = parseEventListDom(eventContainer);
    await saveFleetMovements(data, pId, uni);
    return data;
  }

  // Detect explicit 0-fleet state when OGame shows #eventboxBlank and hides #eventboxFilled
  const blankBox = document.getElementById('eventboxBlank');
  const filledBox = document.getElementById('eventboxFilled');
  if (blankBox) {
    const blankVisible = window.getComputedStyle(blankBox).display !== 'none';
    const filledHidden = !filledBox || window.getComputedStyle(filledBox).display === 'none';
    if (blankVisible && filledHidden) {
      const emptyData = buildFleetMovementsData([], { lastUpdated: Date.now() });
      await saveFleetMovements(emptyData, pId, uni);
      return emptyData;
    }
  }

  // Event box is collapsed or not yet rendered: load cached flights and persist expiry pruning
  return await getStoredFleetMovements(pId, uni);
}

let eventBoxObserver: MutationObserver | null = null;
let eventBoxObserveDebounce: number | null = null;

/**
 * Initialize passive DOM + AJAX event listeners to maintain fleet movements with 0 network requests.
 */
export function initFleetMovementListener(): void {
  // 1. Listen for full `action=fetchEvents` HTML passively intercepted from OGame's own AJAX
  window.addEventListener('ogame-nexus-ajax-eventlist-loaded', (e: any) => {
    const html = e?.detail?.html;
    if (html) {
      const { playerId: pId, universe: uni } = getCurrentPlayerAndUniverse();
      updateFleetMovementsFromHtml(html, pId, uni);
    }
  });

  // 2. Listen for lightweight `action=fetchEventBox` JSON summary (handles 0-fleet clearing cleanly)
  window.addEventListener('ogame-nexus-ajax-eventbox-loaded', (e: any) => {
    const json = e?.detail?.json;
    if (json) {
      const { playerId: pId, universe: uni } = getCurrentPlayerAndUniverse();
      handleEventBoxSummaryJson(json, pId, uni);
    }
  });

  // 3. Passive DOM read on current page (even when #eventboxContent is collapsed via display:none)
  syncFleetMovementsFromDom();

  // 4. Lightweight MutationObserver on OGame's event box so native DOM updates are captured immediately
  if (!eventBoxObserver) {
    const target =
      document.getElementById('eventboxContent') ||
      document.getElementById('eventlistcomponent') ||
      document.getElementById('bar');
    if (target) {
      eventBoxObserver = new MutationObserver(() => {
        if (eventBoxObserveDebounce !== null) {
          window.clearTimeout(eventBoxObserveDebounce);
        }
        eventBoxObserveDebounce = window.setTimeout(() => {
          eventBoxObserveDebounce = null;
          syncFleetMovementsFromDom();
        }, 150);
      });
      eventBoxObserver.observe(target, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
    }
  }
}

/**
 * Language-agnostic, rock-solid parser for #slots on component=fleetdispatch
 */
export function parseDispatchSlotsDom(doc: Document | HTMLElement = document): DispatchSlotsInfo | null {
  const slotsContainer = doc.querySelector('#slots');
  if (!slotsContainer) return null;

  try {
    let usedFleets: number | undefined;
    let totalFleets: number | undefined;
    let usedExpeditions: number | undefined;
    let totalExpeditions: number | undefined;

    // Strategy 1: Iterate over advice / tooltip spans inside #slots
    const adviceElements = Array.from(slotsContainer.querySelectorAll('.advice, .tooltip.advice, div.fleft > span'));

    adviceElements.forEach((el, index) => {
      const text = el.textContent || '';
      const tooltip = el.getAttribute('data-tooltip-title') || el.getAttribute('title') || '';
      const match = text.match(/(\d+)\s*\/\s*(\d+)/) || tooltip.match(/(\d+)\s*\/\s*(\d+)/);
      if (!match) return;

      const used = parseInt(match[1], 10);
      const total = parseInt(match[2], 10);
      if (isNaN(used) || isNaN(total)) return;

      const combinedLower = (text + ' ' + tooltip).toLowerCase();
      const isExpedition = combinedLower.includes('expedition') ||
                           combinedLower.includes('ekspedycj') ||
                           combinedLower.includes('expédit') ||
                           combinedLower.includes('exped') ||
                           index === 1;

      if (isExpedition && usedExpeditions === undefined) {
        usedExpeditions = used;
        totalExpeditions = total;
      } else if (usedFleets === undefined) {
        usedFleets = used;
        totalFleets = total;
      }
    });

    // Strategy 2: Direct positional extraction on .fleft containers
    if (usedExpeditions === undefined || usedFleets === undefined) {
      const fleftDivs = Array.from(slotsContainer.querySelectorAll(':scope > div.fleft, div.fleft'));
      if (fleftDivs.length >= 2) {
        if (usedFleets === undefined) {
          const match1 = fleftDivs[0].textContent?.match(/(\d+)\s*\/\s*(\d+)/);
          if (match1) {
            usedFleets = parseInt(match1[1], 10);
            totalFleets = parseInt(match1[2], 10);
          }
        }
        if (usedExpeditions === undefined) {
          const match2 = fleftDivs[1].textContent?.match(/(\d+)\s*\/\s*(\d+)/);
          if (match2) {
            usedExpeditions = parseInt(match2[1], 10);
            totalExpeditions = parseInt(match2[2], 10);
          }
        }
      }
    }

    if (usedExpeditions === undefined && usedFleets === undefined) {
      return null;
    }

    const uExp = usedExpeditions ?? 0;
    const tExp = totalExpeditions ?? 0;
    const uFlt = usedFleets ?? 0;
    const tFlt = totalFleets ?? 0;

    return {
      lastUpdated: Date.now(),
      usedFleetSlots: uFlt,
      totalFleetSlots: tFlt,
      usedExpeditionSlots: uExp,
      totalExpeditionSlots: tExp,
      idleExpeditionSlots: Math.max(0, tExp - uExp),
      idleFleetSlots: Math.max(0, tFlt - uFlt)
    };
  } catch (err) {
    console.warn('OGame Nexus: Error parsing fleetdispatch #slots', err);
    return null;
  }
}

/**
 * Update dispatch slots from live DOM into nexus_fleet_movements storage
 */
export async function updateDispatchSlotsFromDom(doc: Document | HTMLElement = document): Promise<DispatchSlotsInfo | null> {
  const info = parseDispatchSlotsDom(doc);
  if (!info) return null;

  const currentData = await getStoredFleetMovements() || {
    lastUpdated: 0,
    fleets: [],
    byCoordinate: {},
    summary: {
      totalFleets: 0,
      totalOwnShips: 0,
      hostileCount: 0,
      expeditionCount: info.usedExpeditionSlots,
      discoveryCount: 0,
      recyclingCoords: [],
      flyingResources: { metal: 0, crystal: 0, deuterium: 0, food: 0 }
    }
  };

  currentData.dispatchSlots = info;
  // If dispatchSlots is newer than latest background sync, update summary.expeditionCount
  if (info.lastUpdated >= (currentData.lastUpdated || 0)) {
    currentData.summary.expeditionCount = info.usedExpeditionSlots;
  }

  await saveFleetMovements(currentData);
  return info;
}

/**
 * Scrapes live stationed ship counts from the active planet/moon on fleetdispatch page
 * and updates in-memory cache (_ognexus_cached_fleet), chrome.storage.local (ognexus_fleet_${playerId}), and Dexie db.planets.
 *
 * STRICT SAFETY:
 * 1. ZERO network calls (100% passive DOM scraping).
 * 2. Only updates the active celestial body (coordinates + planet/moon type); all other locations remain intact.
 * 3. Sets explicit 0 for ships reduced to 0 or absent from the current fleet.
 */
export async function scrapeAndSyncFleetDispatch(doc: Document = document): Promise<boolean> {
  const militaryEl = doc.querySelector('#military');
  const civilEl = doc.querySelector('#civil');
  if (!militaryEl && !civilEl) return false;

  const metaPlayerId = doc.querySelector<HTMLMetaElement>('meta[name="ogame-player-id"]')?.content?.trim();
  const profileLink = doc.querySelector<HTMLAnchorElement>('#playerName a[href*="profileId="]');
  const profileMatch = profileLink?.href?.match(/profileId=(\d+)/);
  const playerId = metaPlayerId || (profileMatch ? profileMatch[1] : '');
  if (!playerId) return false;

  // 1. Determine active celestial body (Moon vs Planet)
  const metaPlanetType = doc.querySelector<HTMLMetaElement>('meta[name="ogame-planet-type"]')?.content?.trim();
  const activeMoonEl = doc.querySelector<HTMLElement>('#planetList .smallplanet .moonlink.active, #planetList .moonlink.active');
  let isMoon = metaPlanetType === '3' || metaPlanetType === 'moon' || !!activeMoonEl;
  let celestialType: 'planet' | 'moon' = isMoon ? 'moon' : 'planet';

  // 2. Active coordinates
  let currentCoords = '';
  if (activeMoonEl) {
    const parentNode = activeMoonEl.closest('.smallplanet');
    const coordsText = parentNode?.querySelector('.planet-koords')?.textContent?.trim() || '';
    currentCoords = coordsText.replace(/[\[\]]/g, '').trim();
  }
  if (!currentCoords) {
    const activePlanetNode = doc.querySelector<HTMLElement>('#planetList .smallplanet.active, #planetList .smallplanet.active_home');
    const coordsText = activePlanetNode?.querySelector('.planet-koords')?.textContent?.trim() || '';
    currentCoords = coordsText.replace(/[\[\]]/g, '').trim();
  }
  if (!currentCoords) {
    const metaCoords = doc.querySelector<HTMLMetaElement>('meta[name="ogame-planet-coordinates"]')?.content || '';
    currentCoords = metaCoords.replace(/[\[\]]/g, '').trim();
  }

  // Authoritative fallback: Check inline script "var currentPlanet = {"galaxy":3,"system":38,"position":6,"type":3,"name":"Blanco"};"
  let scriptPlanetName = '';
  const scriptNodes = doc.querySelectorAll('script');
  for (let i = 0; i < scriptNodes.length; i++) {
    const txt = scriptNodes[i].textContent || '';
    if (txt.includes('currentPlanet')) {
      const match = txt.match(/var\s+currentPlanet\s*=\s*({[^}]+});/);
      if (match) {
        try {
          const parsed = JSON.parse(match[1]);
          if (parsed && parsed.galaxy && parsed.system && parsed.position) {
            if (!currentCoords) currentCoords = `${parsed.galaxy}:${parsed.system}:${parsed.position}`;
            if (parsed.name) scriptPlanetName = parsed.name;
            if (parsed.type === 3) {
              isMoon = true;
              celestialType = 'moon';
            } else if (parsed.type === 1 && !activeMoonEl && metaPlanetType !== '3') {
              isMoon = false;
              celestialType = 'planet';
            }
          }
        } catch {}
      }
      break;
    }
  }

  if (!currentCoords) return false;

  // 3. Planet / Moon ID & Name
  let targetId = '';
  if (celestialType === 'moon' && activeMoonEl) {
    const href = activeMoonEl.getAttribute('href') || activeMoonEl.getAttribute('data-link') || '';
    const m = href.match(/cp=(\d+)/);
    if (m) targetId = m[1];
  }
  if (!targetId && celestialType !== 'moon') {
    const activePlanetNode = doc.querySelector<HTMLElement>('#planetList .smallplanet.active, #planetList .smallplanet.active_home');
    if (activePlanetNode && activePlanetNode.id) {
      targetId = activePlanetNode.id.replace('planet-', '');
    }
  }
  if (!targetId) {
    const urlCpMatch = window.location.href.match(/[?&]cp=(\d+)/);
    if (urlCpMatch) targetId = urlCpMatch[1];
  }
  if (!targetId) {
    targetId = doc.querySelector<HTMLMetaElement>('meta[name="ogame-planet-id"]')?.content?.trim() || '';
  }

  let name = scriptPlanetName;
  if (!name) {
    if (celestialType === 'moon' && activeMoonEl) {
      const tip = activeMoonEl.getAttribute('data-tooltip-title') || '';
      const nameMatch = tip.match(/<b>(.*?)[\\[]/);
      if (nameMatch) name = nameMatch[1].trim();
      if (!name) name = 'Moon';
    } else {
      const activePlanetNode = doc.querySelector<HTMLElement>('#planetList .smallplanet.active, #planetList .smallplanet.active_home');
      name = activePlanetNode?.querySelector('.planet-name')?.textContent?.trim() || doc.querySelector<HTMLMetaElement>('meta[name="ogame-planet-name"]')?.content?.trim() || 'Planet';
    }
  }

  // 4. Passively learn localized ship names for this universe & scrape stationed flyable ships
  learnShipNamesFromDom(doc).catch(() => {});

  const ships: Record<number, number> = {};
  const shipNodes = doc.querySelectorAll('#military li.technology[data-technology], #civil li.technology[data-technology]');
  shipNodes.forEach((node) => {
    const techIdStr = node.getAttribute('data-technology');
    if (!techIdStr) return;
    const techId = parseInt(techIdStr, 10);
    if (isNaN(techId)) return;

    const amountEl = node.querySelector('.amount');
    let count = 0;
    const dataVal = amountEl?.getAttribute('data-value');
    if (dataVal !== null && dataVal !== undefined && dataVal !== '') {
      count = parseInt(dataVal, 10) || 0;
    } else {
      const stockEl = node.querySelector('.stockAmount') || amountEl;
      const txt = stockEl?.textContent?.trim() || '0';
      count = parseInt(txt.replace(/[^\d]/g, ''), 10) || 0;
    }
    ships[techId] = Math.max(0, count);
  });

  // Only default flyable ship IDs to 0 (NEVER zero out 212 Solar Satellites or 217 Crawlers,
  // which cannot fly and are omitted from OGame's fleetdispatch page).
  FLYABLE_SHIP_IDS.forEach((id) => {
    if (ships[id] === undefined) ships[id] = 0;
  });

  // 5. Update browser cache (window._ognexus_cached_fleet and chrome.storage.local)
  const storageKey = `ognexus_fleet_${playerId}`;
  let cached: any = (window as any)._ognexus_cached_fleet;
  if (!cached || !cached.byCoordsType || Object.keys(cached.byCoordsType).length === 0) {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      try {
        const stored = await chrome.storage.local.get([storageKey]);
        if (stored && stored[storageKey]) {
          cached = stored[storageKey];
        }
      } catch {}
    }
  }

  if (!cached || typeof cached !== 'object') {
    cached = {
      timestamp: Date.now(),
      byPlanetId: {},
      byCoordsType: {},
      realIds: {},
      entities: []
    };
  }

  if (!cached.byCoordsType) cached.byCoordsType = {};
  if (!cached.byPlanetId) cached.byPlanetId = {};
  if (!cached.realIds) cached.realIds = {};
  if (!Array.isArray(cached.entities)) cached.entities = [];

  const key = `${currentCoords}_${celestialType}`;
  cached.timestamp = Date.now();

  // Preserve non-flyable ships (212 Solar Satellites, 217 Crawlers) already in cached entry
  const prevCachedShips = cached.byCoordsType[key] || (targetId ? cached.byPlanetId[targetId] : null) || {};
  const mergedCachedShips: Record<number, number> = { ...ships };
  if (prevCachedShips[212] !== undefined) mergedCachedShips[212] = prevCachedShips[212];
  if (prevCachedShips[217] !== undefined) mergedCachedShips[217] = prevCachedShips[217];

  // STRICT: ONLY update the active celestial body
  cached.byCoordsType[key] = { ...mergedCachedShips };
  if (targetId) {
    cached.byPlanetId[targetId] = { ...mergedCachedShips };
    cached.realIds[key] = targetId;
  }

  // Update or insert entity
  const entIndex = cached.entities.findIndex((e: any) => e.coords === currentCoords && e.type === celestialType);
  if (entIndex >= 0) {
    cached.entities[entIndex].ships = { ...mergedCachedShips };
    if (targetId) cached.entities[entIndex].id = targetId;
    if (name) cached.entities[entIndex].name = name;
  } else {
    cached.entities.push({
      id: targetId || key,
      name: name || (celestialType === 'moon' ? 'Moon' : 'Planet'),
      coords: currentCoords,
      type: celestialType,
      ships: { ...mergedCachedShips }
    });
  }

  (window as any)._ognexus_cached_fleet = cached;

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    try {
      await chrome.storage.local.set({ [storageKey]: cached });
    } catch {}
  }

  // 6. Forward live stationed flyable ships to extension background so extension-origin db.planets
  // (read by ScrapOptimizer & Dashboard views) updates immediately with 0 network requests.
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.id) {
      chrome.runtime.sendMessage({
        type: 'UPDATE_PLANET_SHIPS',
        data: {
          playerId,
          planetId: targetId || undefined,
          coords: currentCoords,
          celestialType,
          ships
        }
      }, () => {
        void chrome.runtime.lastError;
      });
    }
  } catch {}

  // Also keep page-origin db.planets in sync (preserving 212/217)
  try {
    const dbPlanets = await db.planets.where('playerId').equals(playerId).toArray();
    const match = dbPlanets.find((p: Planet) => (targetId && String(p.id) === String(targetId)) || (p.coords === currentCoords && p.type === celestialType));
    if (match) {
      await db.planets.update(match.id, {
        ships: { ...(match.ships || {}), ...mergedCachedShips },
        lastUpdated: Date.now()
      });
    }
  } catch (dbErr) {
    console.warn('[OGame Nexus] Error updating db.planets from fleetdispatch:', dbErr);
  }

  return true;
}
