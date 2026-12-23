/**
 * Nexus Battlesim: Orion Anomaly Wave Simulator Modal
 * Provides an interactive, multi-wave sequential attrition combat simulator
 * directly inside OGame's Anomaly Missions tab.
 *
 * Impeccable Tactical Command Bridge Layout:
 * - Dedicated Combat Tech Comparison Strip (Player vs Hostiles with <technology-icon>)
 * - Top: War Fleet 2x4 Warship Configuration Grid
 * - Bottom Split:
 *     - Left Half: Stacked Hostile Waves Cards with radar hover inspection
 *     - Right Half: Own Fleet Casualties per each wave with progressive attrition
 */

import {
  extractAnomalyCombatWaves,
  extractAnomalyDespawnSeconds,
  extractStationedWarships,
  getPlayerCombatProfile,
  loadPlayerPlanetsList,
  calculatePlayerLifeformShipBonuses,
  AnomalyCombatWave,
  CANONICAL_WARSHIP_IDS,
  CanonicalWarshipId,
  WARSHIP_METADATA,
  PlayerCombatProfile,
  StationedPlanetFleet,
  PlayerLifeformShipBonuses,
  ShipLifeformBonusDetails
} from './orionWaveParser';
import { NexuSimEngine } from '../utils/combatSim/engine';
import { FleetParty, ServerSettings } from '../utils/combatSim/types';
import { UNITS } from '../utils/combatSim/constants';
import { dispatchMultiFleetToAnomaly } from './orion';
import { parseLocalizedDurationHours } from '../i18n/orionMissions';
const STORAGE_KEY_SERVER_DEBRIS = 'nexus_server_debris_settings';

async function loadServerDebrisSettings(): Promise<{ debrisFactor: number; deuteriumInDebris: boolean; globalDeuteriumSaveFactor: number }> {
  const host = typeof location !== 'undefined' ? location.hostname : '';
  const cleanUni = host.replace(/\.ogame\.gameforge\.com$/i, '');
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local && cleanUni) {
      const storageKey = `ognexus_server_debris_${cleanUni}`;
      const res = await chrome.storage.local.get([storageKey]);
      const cached = res?.[storageKey];
      if (cached && typeof cached.debrisFactor === 'number') {
        return {
          debrisFactor: cached.debrisFactor,
          deuteriumInDebris: !!cached.debrisInDeuterium,
          globalDeuteriumSaveFactor: typeof cached.globalDeuteriumSaveFactor === 'number' && cached.globalDeuteriumSaveFactor > 0 ? cached.globalDeuteriumSaveFactor : 1,
        };
      }
    }
  } catch {
    // Ignore
  }
  try {
    const raw = localStorage.getItem(`${STORAGE_KEY_SERVER_DEBRIS}_${host}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.debrisFactor === 'number') {
        return {
          debrisFactor: parsed.debrisFactor,
          deuteriumInDebris: !!parsed.deuteriumInDebris,
          globalDeuteriumSaveFactor: typeof parsed.globalDeuteriumSaveFactor === 'number' && parsed.globalDeuteriumSaveFactor > 0 ? parsed.globalDeuteriumSaveFactor : 1,
        };
      }
    }
  } catch {
    // Ignore
  }
  return { debrisFactor: 0.3, deuteriumInDebris: true, globalDeuteriumSaveFactor: 1 };
}

function computePlayerDebrisMsu(
  lostShips: Record<number, number>,
  debrisFactor: number,
  deuteriumInDebris: boolean
): number {
  let m = 0;
  let c = 0;
  let d = 0;
  for (const [idStr, count] of Object.entries(lostShips || {})) {
    const id = parseInt(idStr, 10);
    if (id >= 400 || !count || count <= 0) continue;
    const unit = UNITS[id];
    if (!unit) continue;
    m += unit.cost.metal * count * debrisFactor;
    c += unit.cost.crystal * count * debrisFactor;
    if (deuteriumInDebris) d += unit.cost.deuterium * count * debrisFactor;
  }
  return m * 1.0 + c * 1.5 + d * 3.0;
}

const HOLD_TIME_OPTIONS = [1, 2, 4, 8, 16, 32] as const;

function parseWaveDurationSeconds(wave: AnomalyCombatWave): number {
  if (typeof wave.arrivalSeconds === 'number' && wave.arrivalSeconds > 0) {
    return wave.arrivalSeconds;
  }
  const raw = (wave.arrivalFormatted || '').trim();
  if (!raw) return 0;
  // Strictly parse localized duration strings ("1h 17m", "33m 16s") without falling back to 1h
  return Math.round(parseLocalizedDurationHours(raw, 0) * 3600);
}

export const HOLD_TIME_SAFETY_BUFFER_SECONDS = 30; // 30-second safety buffer

/**
 * Selects the minimum hold time in [1, 2, 4, 8, 16, 32] hours such that:
 *   flightSeconds + holdHours * 3600 >= anomalyRemainingSeconds + safetyBufferSeconds
 * Always covers the entire remaining anomaly duration regardless of which waves are checked in the sim.
 */
export function computeRecommendedHoldTime(
  waves: AnomalyCombatWave[],
  _selectedWaveNumbers: Set<number>,
  flightHours = 0,
  anomalyRemainingSeconds = 0,
  safetyBufferSeconds = HOLD_TIME_SAFETY_BUFFER_SECONDS
): number {
  const maxAllWaveSeconds = waves.reduce(
    (maxS, w) => Math.max(maxS, parseWaveDurationSeconds(w)),
    0
  );
  const targetSeconds = Math.max(
    Math.max(0, anomalyRemainingSeconds),
    maxAllWaveSeconds
  );

  if (targetSeconds <= 0) return 1;

  const flightSeconds = Math.max(0, flightHours * 3600);
  const requiredTotalSeconds = targetSeconds + Math.max(0, safetyBufferSeconds);
  return HOLD_TIME_OPTIONS.find((h) => flightSeconds + h * 3600 >= requiredTotalSeconds) ?? 32;
}

/**
 * Computes one-way flight duration in seconds from origin coordinates to anomaly target
 * for any ship composition (warships, Large Cargo, Small Cargo, etc.).
 * Returns 0 when origin/target coords, drive techs, or fleet holding speed are unknown
 * so callers never subtract an inflated flight time when computing holding time.
 */
export function computeAnomalyFlightSeconds(
  originCoordsStr: string | null | undefined,
  targetCoords: { galaxy?: number; system?: number; position?: number },
  ships: Record<number, number>,
  profile: PlayerCombatProfile,
  lfBonuses: PlayerLifeformShipBonuses
): number {
  const originMatch = originCoordsStr?.match(/(\d+):(\d+):(\d+)/);
  if (
    !originMatch ||
    !originMatch[1] ||
    !originMatch[2] ||
    !originMatch[3] ||
    !targetCoords.galaxy ||
    !targetCoords.system ||
    !targetCoords.position
  ) {
    return 0;
  }

  const hasDriveTechs =
    (profile.combustion || 0) > 0 ||
    (profile.impulse || 0) > 0 ||
    (profile.hyperspaceDrive || 0) > 0;
  if (!hasDriveTechs || !profile.hasKnownFleetSpeed) return 0;

  const originCoords = {
    galaxy: parseInt(originMatch[1], 10),
    system: parseInt(originMatch[2], 10),
    position: parseInt(originMatch[3], 10),
  };
  const resolvedTarget = {
    galaxy: targetCoords.galaxy,
    system: targetCoords.system,
    position: targetCoords.position,
  };

  const perShipSpeed: Record<number, number> = {};
  for (const [sid, details] of Object.entries(lfBonuses.byShipId)) {
    if (details && details.speed > 0) {
      perShipSpeed[Number(sid)] = details.speed;
    }
  }

  const flightServerSettings: ServerSettings = {
    universeSpeedWar: 1,
    debrisFactor: 0.3,
    debrisFactorDef: 0,
    deuteriumInDebris: true,
    repairFactor: 0.7,
    lifeforms: true,
    rapidFire: true,
    galaxies: profile.galaxies || 9,
    systems: profile.systems || 499,
    donutGalaxy: profile.donutGalaxy,
    donutSystem: profile.donutSystem,
    combatDebrisFieldLimit: 0.25,
    speedFleetHolding: profile.speedFleetHolding || 1,
  };

  const flightParty: FleetParty = {
    id: 0,
    name: 'Player',
    coords: originCoords,
    units: { ...ships },
    playerClass: profile.playerClass,
    allianceClass: profile.allianceClass || 0,
    techs: {
      weapons: profile.weapons,
      shielding: profile.shielding,
      armour: profile.armour,
      combustion: profile.combustion,
      impulse: profile.impulse,
      hyperspace: profile.hyperspaceDrive,
      hyperspaceTech: profile.hyperspaceTech,
    },
    spaceDock: 0,
    nanoRepairBots: 0,
    engineer: false,
    lifeformBonuses: {
      globalWeapon: 0,
      globalShield: 0,
      globalArmour: 0,
      perShipWeapon: {},
      perShipShield: {},
      perShipArmour: {},
      perShipSpeed,
    },
  };

  const distance = NexuSimEngine.calculateDistance(originCoords, resolvedTarget, flightServerSettings);
  const slowestSpeed = NexuSimEngine.calculateSlowestSpeed(flightParty, flightServerSettings);
  if (!distance || slowestSpeed <= 0) return 0;

  return NexuSimEngine.calculateFlightDuration(
    distance,
    slowestSpeed,
    100,
    profile.speedFleetHolding || 1
  );
}

/**
 * Extended modal warship list: 10 canonical warships + Espionage Probe (210)
 * for the 3×4 War Fleet grid (11 ships + 12th Fleet Controls cell).
 */
const SIM_WARSHIP_IDS = [...CANONICAL_WARSHIP_IDS, 210] as const;
type SimWarshipId = (typeof SIM_WARSHIP_IDS)[number];

/**
 * Computes estimated Deuterium consumed for sending ships to an anomaly target
 * including flight fuel (via NexuSimEngine.calculateFleetConsumption) + holding fuel.
 */
function computeAnomalyDeuterium(
  originCoordsStr: string | null | undefined,
  targetCoords: { galaxy?: number; system?: number; position?: number },
  ships: Record<number, number>,
  profile: PlayerCombatProfile,
  lfBonuses: PlayerLifeformShipBonuses,
  holdHours: number,
  globalDeuteriumSaveFactor = 1
): number {
  const originMatch = originCoordsStr?.match(/(\d+):(\d+):(\d+)/);
  if (
    !originMatch ||
    !originMatch[1] ||
    !originMatch[2] ||
    !originMatch[3] ||
    !targetCoords.galaxy ||
    !targetCoords.system ||
    !targetCoords.position
  ) {
    return 0;
  }

  const totalShips = Object.values(ships).reduce((a, b) => a + b, 0);
  if (totalShips <= 0) return 0;

  const originCoords = {
    galaxy: parseInt(originMatch[1], 10),
    system: parseInt(originMatch[2], 10),
    position: parseInt(originMatch[3], 10),
  };
  const resolvedTarget = {
    galaxy: targetCoords.galaxy,
    system: targetCoords.system,
    position: targetCoords.position,
  };

  const perShipSpeed: Record<number, number> = {};
  for (const [sid, details] of Object.entries(lfBonuses.byShipId)) {
    if (details && details.speed > 0) perShipSpeed[Number(sid)] = details.speed;
  }

  const serverSettings: ServerSettings = {
    universeSpeedWar: 1,
    debrisFactor: 0.3,
    debrisFactorDef: 0,
    deuteriumInDebris: true,
    repairFactor: 0.7,
    lifeforms: true,
    rapidFire: true,
    galaxies: profile.galaxies || 9,
    systems: profile.systems || 499,
    donutGalaxy: profile.donutGalaxy,
    donutSystem: profile.donutSystem,
    combatDebrisFieldLimit: 0.25,
    speedFleetHolding: profile.speedFleetHolding || 1,
    globalDeuteriumSaveFactor,
  };

  const party: FleetParty = {
    id: 0,
    name: 'Player',
    coords: originCoords,
    units: { ...ships },
    playerClass: profile.playerClass,
    allianceClass: profile.allianceClass || 0,
    techs: {
      weapons: profile.weapons,
      shielding: profile.shielding,
      armour: profile.armour,
      combustion: profile.combustion,
      impulse: profile.impulse,
      hyperspace: profile.hyperspaceDrive,
      hyperspaceTech: profile.hyperspaceTech,
    },
    spaceDock: 0,
    nanoRepairBots: 0,
    engineer: false,
    lifeformBonuses: {
      globalWeapon: 0,
      globalShield: 0,
      globalArmour: 0,
      perShipWeapon: {},
      perShipShield: {},
      perShipArmour: {},
      perShipSpeed,
    },
  };

  const distance = NexuSimEngine.calculateDistance(originCoords, resolvedTarget, serverSettings);
  const slowestSpeed = NexuSimEngine.calculateSlowestSpeed(party, serverSettings);
  if (!distance || slowestSpeed <= 0) return 0;

  const classRedPct = profile.playerClass === 2
    ? 50 * (1 + (lfBonuses.generalClassBonusPct || 0) / 100)
    : 0;
  const lfRedPct = lfBonuses.fuelReductionPct || 0;
  const totalPostServerRedPct = Math.min(90, classRedPct + lfRedPct);
  const fuelFactor = 1 - totalPostServerRedPct / 100;

  const flightPartyNoClass: FleetParty = { ...party, playerClass: 0 };
  const rawFlightDeut = NexuSimEngine.calculateFleetConsumption(
    distance,
    100,
    slowestSpeed,
    profile.speedFleetHolding || 1,
    flightPartyNoClass,
    serverSettings
  );
  const flightDeut = Math.round(rawFlightDeut * fuelFactor);

  // OGame holding fuel: ~fuel/10 per hour per ship (post-server reduction capped at 90%)
  let holdPerHour = 0;
  for (const [idStr, count] of Object.entries(ships)) {
    const id = parseInt(idStr, 10);
    const unit = UNITS[id];
    if (unit && count > 0 && id < 400) {
      holdPerHour += unit.fuel * fuelFactor * count;
    }
  }
  const holdingDeut = Math.round((holdPerHour / 10) * Math.max(0, holdHours) * globalDeuteriumSaveFactor);
  return flightDeut + holdingDeut;
}

const SHIP_CARD_BG_FILE: Record<number, string> = {
  204: 'light-fighter-large.jpg',
  205: 'heavy-fighter-large.jpg',
  206: 'cruiser-large.jpg',
  207: 'battleship-large.jpg',
  215: 'battlecruiser-large.jpg',
  211: 'bomber-large.jpg',
  213: 'destroyer-large.jpg',
  214: 'deathstar-large.jpg',
  218: 'reaper-large.jpg',
  219: 'pathfinder-large.jpg',
  210: 'espionage-probe-large.jpg'
};

function getShipBgUrl(id: number): string {
  const file = SHIP_CARD_BG_FILE[id] || 'cruiser-large.jpg';
  return typeof chrome !== 'undefined' && chrome.runtime?.getURL
    ? chrome.runtime.getURL(`icons/ships/${file}`)
    : `/icons/ships/${file}`;
}

/**
 * Universal metadata map for all potential enemy wave units
 * ensuring accurate <technology-icon> rendering for non-canonical ships like Light/Heavy Fighters.
 */
const ALL_SHIP_METADATA: Record<number, { name: string; iconAttr: string; role: string }> = {
  202: { name: 'Small Cargo', iconAttr: 'transportersmall', role: 'Cargo' },
  203: { name: 'Large Cargo', iconAttr: 'transporterlarge', role: 'Heavy Cargo' },
  204: { name: 'Light Fighter', iconAttr: 'fighterlight', role: 'Swarm Fighter' },
  205: { name: 'Heavy Fighter', iconAttr: 'fighterheavy', role: 'Heavy Escort' },
  206: { name: 'Cruiser', iconAttr: 'cruiser', role: 'Anti-LF Swarm' },
  207: { name: 'Battleship', iconAttr: 'battleship', role: 'Heavy Gunner' },
  208: { name: 'Colony Ship', iconAttr: 'colonyship', role: 'Colonizer' },
  209: { name: 'Recycler', iconAttr: 'recycler', role: 'Debris Collector' },
  210: { name: 'Espionage Probe', iconAttr: 'espionageprobe', role: 'Recon' },
  211: { name: 'Bomber', iconAttr: 'bomber', role: 'Shield Crusher' },
  212: { name: 'Solar Satellite', iconAttr: 'solarsatellite', role: 'Energy' },
  213: { name: 'Destroyer', iconAttr: 'destroyer', role: 'Anti-BC & Armor' },
  214: { name: 'Deathstar', iconAttr: 'deathstar', role: 'Superheavy Base' },
  215: { name: 'Battlecruiser', iconAttr: 'interceptor', role: 'Capital Hunter' },
  217: { name: 'Crawler', iconAttr: 'crawler', role: 'Collector Drone' },
  218: { name: 'Reaper', iconAttr: 'reaper', role: 'Debris Harvester' },
  219: { name: 'Pathfinder', iconAttr: 'explorer', role: 'Scout Vanguard' },
  // Defenses (Hostile wave defense structures)
  401: { name: 'Rocket Launcher', iconAttr: 'rocketlauncher', role: 'Defense' },
  402: { name: 'Light Laser', iconAttr: 'lasercannonlight', role: 'Defense' },
  403: { name: 'Heavy Laser', iconAttr: 'lasercannonheavy', role: 'Defense' },
  404: { name: 'Gauss Cannon', iconAttr: 'gausscannon', role: 'Heavy Defense' },
  405: { name: 'Ion Cannon', iconAttr: 'ioncannon', role: 'Shield Defense' },
  406: { name: 'Plasma Turret', iconAttr: 'plasmacannon', role: 'Capital Defense' },
  407: { name: 'Small Shield Dome', iconAttr: 'shielddomesmall', role: 'Shield Dome' },
  408: { name: 'Large Shield Dome', iconAttr: 'shielddomelarge', role: 'Shield Dome' }
};

function getShipMetadata(id: number): { name: string; iconAttr: string; role: string } {
  return ALL_SHIP_METADATA[id] || {
    name: UNITS[id]?.name || `Unit ${id}`,
    iconAttr: 'cruiser',
    role: ''
  };
}

interface WaveSimResult {
  waveNumber: number;
  winRateAtk: number;
  winRateDef: number;
  winRateDraw: number;
  avgRounds: number;
  outcome: 'victory' | 'defeat' | 'draw' | 'unreached';
  initialAttackerShips: Record<number, number>;
  remainingAttackerShips: Record<number, number>;
  lostAttackerShips: Record<number, number>;
  lostDefenderShips: Record<number, number>;
  attackerLossMsu: number;
  defenderLossMsu: number;
  debrisMsu: number;
  reaperHarvestMsu: number;
  totalInitialShips: number;
  totalRemainingShips: number;
}

interface MultiWaveSimulationSummary {
  wavesCleared: number;
  totalWaves: number;
  allCleared: boolean;
  defeatedAtWave: number | null;
  totalAttackerLossMsu: number;
  totalDefenderLossMsu: number;
  totalDebrisMsu: number;
  totalReaperHarvestMsu: number;
  finalSurvivingShips: Record<number, number>;
  totalFinalSurvivingCount: number;
  waveResults: WaveSimResult[];
}

const STORAGE_KEY_FLEET = 'nexus_anomaly_sim_fleet';
const STORAGE_KEY_ITERATIONS = 'nexus_anomaly_sim_iterations';
const STORAGE_KEY_PLAYER_TECHS = 'nexus_anomaly_sim_player_techs';
const STORAGE_KEY_ENEMY_TECHS = 'nexus_anomaly_sim_enemy_techs';

let activeModalOverlay: HTMLElement | null = null;
let activeInspectTooltip: HTMLElement | null = null;
let activeChartTooltip: HTMLElement | null = null;

function hideChartTooltip(): void {
  if (activeChartTooltip) {
    activeChartTooltip.remove();
    activeChartTooltip = null;
  }
}

function positionFloatingTooltip(e: MouseEvent, tip: HTMLElement): void {
  const pad = 16;
  const tw = tip.offsetWidth || 318;
  const th = tip.offsetHeight || 160;
  const x = Math.min(window.innerWidth - tw - 12, Math.max(12, e.clientX + pad));
  const y = Math.min(window.innerHeight - th - 12, Math.max(12, e.clientY - 24));
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
}

function smoothSvgPath(pts: Array<{ x: number; y: number }>): string {
  if (pts.length < 2) return '';
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

function splitWaveUnits(ships: Record<number, number>): {
  enemyShips: Array<[number, number]>;
  enemyDefense: Array<[number, number]>;
} {
  const enemyShips: Array<[number, number]> = [];
  const enemyDefense: Array<[number, number]> = [];
  for (const [idStr, cnt] of Object.entries(ships || {})) {
    if (!cnt || cnt <= 0) continue;
    const id = parseInt(idStr, 10);
    if (id >= 400) enemyDefense.push([id, cnt]);
    else enemyShips.push([id, cnt]);
  }
  return { enemyShips, enemyDefense };
}

/**
 * Normalizes numbers extracted from input strings.
 */
function cleanNumber(str: string | null | undefined): number {
  if (!str) return 0;
  const cleaned = str.replace(/[^\d]/g, '');
  const parsed = parseInt(cleaned, 10);
  return isNaN(parsed) ? 0 : parsed;
}

/**
 * Format numbers cleanly for UI display (e.g. 1.2M, 450k, 12,500).
 */
function formatAmount(val: number): string {
  if (val >= 1_000_000_000) return (val / 1_000_000_000).toFixed(1).replace(/\.0$/, '') + 'B';
  if (val >= 1_000_000) return (val / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M';
  if (val >= 10_000) return (val / 1_000).toFixed(1).replace(/\.0$/, '') + 'k';
  return Math.round(val).toLocaleString();
}

function formatAmount1(val: number): string {
  if (val >= 1_000_000_000) return (val / 1_000_000_000).toFixed(1) + 'B';
  if (val >= 1_000_000) return (val / 1_000_000).toFixed(1) + 'M';
  if (val >= 10_000) return (val / 1_000).toFixed(1) + 'k';
  return val.toFixed(1);
}

function getNetProfitRgb(pct: number): string {
  const p = Math.max(0, Math.min(100, pct)) / 100;
  const [r1, g1, b1, r2, g2, b2, t] = p < 0.5
    ? [248, 113, 113, 251, 191, 36, p * 2]
    : [251, 191, 36, 52, 211, 153, (p - 0.5) * 2];
  return `${Math.round(r1 + (r2 - r1) * t)}, ${Math.round(g1 + (g2 - g1) * t)}, ${Math.round(b1 + (b2 - b1) * t)}`;
}

/**
 * Computes MSU valuation for a set of ships (Standard 3:2:1).
 */
function computeFleetMsu(ships: Record<number, number>): number {
  let msu = 0;
  for (const [idStr, count] of Object.entries(ships)) {
    const id = parseInt(idStr, 10);
    const unit = UNITS[id];
    if (unit && count > 0) {
      msu += (unit.cost.metal * 1.0 + unit.cost.crystal * 1.5 + unit.cost.deuterium * 3.0) * count;
    }
  }
  return msu;
}

let activeShipBonusTooltip: HTMLElement | null = null;

function hideShipBonusTooltip(): void {
  if (activeShipBonusTooltip) {
    activeShipBonusTooltip.remove();
    activeShipBonusTooltip = null;
  }
}

function positionShipBonusTooltip(e: MouseEvent, tip: HTMLElement): void {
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

/**
 * Renders a styled floating tooltip with one Lifeform bonus per line
 * matching the Reward Pool / Collected Rewards UI layout.
 */
function showShipBonusTooltip(
  e: MouseEvent,
  shipId: number,
  shipName: string,
  iconAttr: string,
  bonus: ShipLifeformBonusDetails | undefined
): void {
  hideShipBonusTooltip();

  const b = bonus || { weapons: 0, shield: 0, armour: 0, speed: 0, cargo: 0, totalBonusCount: 0 };

  const tip = document.createElement('div');
  tip.id = 'nexus-floating-ship-bonus-tooltip';
  tip.className = 'nexus-floating-rewards-tooltip nexus-ship-bonus-floating-tooltip oc-sim-lf-tooltip';

  const rows: Array<{ icon: string; name: string; val: number; iconColor: string }> = [
    { icon: '⚔', name: 'Weapons', val: b.weapons, iconColor: '#f87171' },
    { icon: '🛡', name: 'Shield', val: b.shield, iconColor: '#7dd3fc' },
    { icon: '🔰', name: 'Armour', val: b.armour, iconColor: '#34d399' },
    { icon: '⚡', name: 'Speed', val: b.speed, iconColor: '#fbbf24' },
    { icon: '📦', name: 'Cargo', val: b.cargo, iconColor: '#c084fc' },
  ];

  const rowsHtml = rows.map((r) => {
    const isBoosted = r.val > 0.001;
    const valColor = isBoosted ? '#34d399' : '#838b9b';
    const valText = `+${r.val.toFixed(2)}%`;
    return `
      <div class="oc-sim-lf-row">
        <div class="oc-sim-lf-left">
          <span class="oc-sim-lf-glyph" style="color:${r.iconColor};">${r.icon}</span>
          <span class="oc-sim-lf-name">${r.name}</span>
        </div>
        <span class="oc-sim-lf-val" style="color:${valColor};">${valText}</span>
      </div>
    `;
  }).join('');

  tip.innerHTML = `
    <div class="oc-sim-lf-head">
      <div class="oc-sim-lf-title">
        <technology-icon regular="" ${iconAttr}="" sq20="" class="oc-sim-lf-icon"></technology-icon>
        <span>${shipName}</span>
      </div>
    </div>
    <div class="oc-sim-lf-list">
      ${rowsHtml}
    </div>
    <div class="oc-sim-lf-foot">
      Cumulative empire-wide Lifeform research
    </div>
  `;

  document.body.appendChild(tip);
  activeShipBonusTooltip = tip;

  positionShipBonusTooltip(e, tip);
}

/**
 * Computes cargo capacity for a fleet given hyperspace tech and per-ship lifeform cargo bonuses.
 */
function computeFleetCargo(
  ships: Record<number, number>,
  hypTech: number,
  perShipCargo?: Record<number, number>
): number {
  let cargo = 0;
  for (const [idStr, count] of Object.entries(ships)) {
    const id = parseInt(idStr, 10);
    const unit = UNITS[id];
    if (unit && count > 0) {
      const lfCargo = ((perShipCargo && perShipCargo[id]) || 0) / 100;
      const factor = 1 + hypTech * 0.05 + lfCargo;
      cargo += Math.floor(unit.cargo * factor) * count;
    }
  }
  return cargo;
}

/**
 * Simulates a single wave encounter against the player's current surviving fleet.
 */
function simulateSingleWave(
  wave: AnomalyCombatWave,
  currentFleet: Record<number, number>,
  profile: PlayerCombatProfile,
  iterations: number,
  targetCoords: { galaxy: number; system: number; position: number },
  lfBonuses: PlayerLifeformShipBonuses,
  debrisFactor = 0.3,
  deuteriumInDebris = true
): WaveSimResult {
  const initialShipCount = Object.values(currentFleet).reduce((a, b) => a + b, 0);

  const serverSettings: ServerSettings = {
    universeSpeedWar: 1,
    debrisFactor,
    debrisFactorDef: 0,
    deuteriumInDebris,
    repairFactor: 0.7,
    lifeforms: true,
    rapidFire: true,
    galaxies: 9,
    systems: 499,
    donutGalaxy: true,
    donutSystem: true,
    combatDebrisFieldLimit: 0.25
  };

  const attackerParty: FleetParty = {
    id: 0,
    name: 'War Fleet',
    coords: targetCoords,
    // Note: profile.weapons/shielding/armour already include General class (+2) or custom overrides.
    // Setting playerClass: 0 prevents NexuSimEngine.calculateUnitStats from double-counting the +2 generalBonus.
    playerClass: 0,
    allianceClass: 0,
    techs: {
      weapons: profile.weapons,
      shielding: profile.shielding,
      armour: profile.armour,
      combustion: 0,
      impulse: 0,
      hyperspace: 0,
      hyperspaceTech: profile.hyperspaceTech
    },
    spaceDock: 0,
    nanoRepairBots: 0,
    engineer: false,
    lifeformBonuses: {
      globalWeapon: 0,
      globalShield: 0,
      globalArmour: 0,
      perShipWeapon: lfBonuses.perShipWeapon || {},
      perShipShield: lfBonuses.perShipShield || {},
      perShipArmour: lfBonuses.perShipArmour || {},
      perShipCargo: lfBonuses.perShipCargo || {},
      perShipSpeed: lfBonuses.perShipSpeed || {}
    },
    units: { ...currentFleet }
  };

  const defenderParty: FleetParty = {
    id: 1,
    name: `Wave ${wave.waveNumber} Hostiles`,
    coords: targetCoords,
    playerClass: 0,
    allianceClass: 0,
    techs: {
      weapons: wave.techs.weapons,
      shielding: wave.techs.shielding,
      armour: wave.techs.armour,
      combustion: 0,
      impulse: 0,
      hyperspace: 0,
      hyperspaceTech: 0
    },
    spaceDock: 0,
    nanoRepairBots: 0,
    engineer: false,
    lifeformBonuses: {
      globalWeapon: 0,
      globalShield: 0,
      globalArmour: 0,
      perShipWeapon: {},
      perShipShield: {},
      perShipArmour: {}
    },
    units: { ...wave.ships }
  };

  const runs = NexuSimEngine.runSimulations([attackerParty], [defenderParty], serverSettings, iterations);
  const agg = NexuSimEngine.processSimulationResults(
    runs,
    [attackerParty],
    [defenderParty],
    serverSettings,
    { metal: 0, crystal: 0, deuterium: 0 },
    50
  );

  const winAtk = agg.winRates.attackers;
  const winDef = agg.winRates.defenders;
  const winDraw = agg.winRates.draw;
  const avg = agg.scenarios.average;

  const lostAtk = avg.lostUnits.attackers || {};
  const lostDef = avg.lostUnits.defenders || {};
  const remainingAtk = avg.remainingUnits.attackers || {};

  const atkLossMsu = avg.losses.attackers.msu || 0;
  const defLossMsu = avg.losses.defenders.msu || 0;
  // Orion anomalies: ONLY player lost ships go into the debris field
  const debrisMsu = computePlayerDebrisMsu(lostAtk, debrisFactor, deuteriumInDebris);
  const reaperMsu = (avg.reaperHarvest.metal * 1.0 + avg.reaperHarvest.crystal * 1.5 + avg.reaperHarvest.deuterium * 3.0);
  const remainingCount = Object.values(remainingAtk).reduce((a, b) => a + b, 0);

  let outcome: 'victory' | 'defeat' | 'draw' = 'victory';
  if (winAtk >= 70) {
    outcome = 'victory';
  } else if (winDef >= 50 || remainingCount === 0) {
    outcome = 'defeat';
  } else {
    outcome = 'draw';
  }

  return {
    waveNumber: wave.waveNumber,
    winRateAtk: winAtk,
    winRateDef: winDef,
    winRateDraw: winDraw,
    avgRounds: Math.round(agg.averageRounds * 10) / 10,
    outcome,
    initialAttackerShips: { ...currentFleet },
    remainingAttackerShips: { ...remainingAtk },
    lostAttackerShips: lostAtk,
    lostDefenderShips: lostDef,
    attackerLossMsu: atkLossMsu,
    defenderLossMsu: defLossMsu,
    debrisMsu,
    reaperHarvestMsu: reaperMsu,
    totalInitialShips: initialShipCount,
    totalRemainingShips: remainingCount
  };
}

/**
 * Shows the mouse-following hover tooltip displaying all ships and stats of an enemy wave.
 */
function showWaveInspectTooltip(e: MouseEvent, wave: AnomalyCombatWave): void {
  hideWaveInspectTooltip();

  const tip = document.createElement('div');
  tip.id = 'nexus-wave-inspect-tooltip';
  tip.className = 'nexus-wave-inspect-tooltip';

  const waveMsu = computeFleetMsu(wave.ships);
  const totalShips = wave.totalShips;

  const shipEntries = Object.entries(wave.ships).filter(([_, count]) => count > 0);
  const shipRows = shipEntries.map(([sIdStr, count]) => {
    const sId = parseInt(sIdStr, 10);
    const meta = getShipMetadata(sId);
    return `
      <div class="nexus-tt-ship-item">
        <technology-icon regular="" ${meta.iconAttr}="" sq20=""></technology-icon>
        <div class="nexus-tt-ship-meta">
          <span class="nexus-tt-ship-name">${meta.name}</span>
          <span class="nexus-tt-ship-count">${count.toLocaleString()}</span>
        </div>
      </div>
    `;
  }).join('');

  tip.innerHTML = `
    <div class="nexus-tt-header">
      <div class="nexus-tt-title-wrap">
        <span class="nexus-tt-badge">Wave ${wave.waveNumber} Hostiles</span>
        <span class="nexus-tt-count">${totalShips.toLocaleString()} Hostile Units</span>
      </div>
      <span class="nexus-tt-msu">${formatAmount(waveMsu)} MSU</span>
    </div>
    <div class="nexus-tt-techs">
      <div class="nexus-tt-tech-pill" title="Weapons Technology">
        <technology-icon regular="" weaponstechnology="" sq20="" bordered="" class="tooltip" data-tooltip-title="Weapons Technology"></technology-icon>
        <span class="nexus-tt-tech-lvl">${wave.techs.weapons}</span>
      </div>
      <div class="nexus-tt-tech-pill" title="Shielding Technology">
        <technology-icon regular="" shieldingtechnology="" sq20="" bordered="" class="tooltip" data-tooltip-title="Shielding Technology"></technology-icon>
        <span class="nexus-tt-tech-lvl">${wave.techs.shielding}</span>
      </div>
      <div class="nexus-tt-tech-pill" title="Armour Technology">
        <technology-icon regular="" armortechnology="" sq20="" bordered="" class="tooltip" data-tooltip-title="Armour Technology"></technology-icon>
        <span class="nexus-tt-tech-lvl">${wave.techs.armour}</span>
      </div>
    </div>
    <div class="nexus-tt-grid">
      ${shipRows || '<span class="text-slate text-xs" style="grid-column: span 2; padding: 6px;">No ships detected</span>'}
    </div>
  `;

  document.body.appendChild(tip);
  activeInspectTooltip = tip;
  positionWaveInspectTooltip(e, tip);
}

function positionWaveInspectTooltip(e: MouseEvent, tip: HTMLElement): void {
  const pad = 14;
  const tipRect = tip.getBoundingClientRect();
  let x = e.clientX + pad;
  let y = e.clientY + pad;

  if (x + tipRect.width > window.innerWidth - 12) {
    x = e.clientX - tipRect.width - pad;
  }
  if (y + tipRect.height > window.innerHeight - 12) {
    y = e.clientY - tipRect.height - pad;
  }

  tip.style.left = `${Math.max(10, x)}px`;
  tip.style.top = `${Math.max(10, y)}px`;
}

function hideWaveInspectTooltip(): void {
  if (activeInspectTooltip) {
    activeInspectTooltip.remove();
    activeInspectTooltip = null;
  }
}

/**
 * Opens the Anomaly Wave Simulator modal for a mission element.
 */
export async function openAnomalyWaveSimModal(
  missionEl: HTMLElement,
  missionData: {
    id: string;
    name: string;
    level: number;
    stars: number;
    environment: 'pve' | 'pvp';
    galaxy?: number;
    system?: number;
    position?: number;
    rewardPoolMsu?: number;
    totalWaves?: number;
  }
): Promise<void> {
  // If modal already open, close it
  closeAnomalyWaveSimModal();

  const modalOpenedAtMs = Date.now();
  const coordsStr = `${missionData.galaxy || 1}:${missionData.system || 1}:${missionData.position || 1}`;
  const waves = extractAnomalyCombatWaves(missionEl, missionData.id, missionData.level, coordsStr);
  const missionDespawnSeconds = extractAnomalyDespawnSeconds(missionEl, missionData.id) || 0;
  const stationedWarships = extractStationedWarships(missionData.id);
  let planetsList: StationedPlanetFleet[] = [];
  const [profile, initialPlanets, lfBonuses, serverDebris] = await Promise.all([
    getPlayerCombatProfile(),
    loadPlayerPlanetsList(),
    calculatePlayerLifeformShipBonuses(),
    loadServerDebrisSettings()
  ]);
  planetsList = initialPlanets;
  let activePlanetId = planetsList.find((p) => p.isCurrent)?.id || planetsList[0]?.id || '';

  // Hostile combat techs (default to first wave's techs or saved in localStorage)
  const defaultEnemyTechs = {
    weapons: waves[0]?.techs.weapons || 15,
    shielding: waves[0]?.techs.shielding || 15,
    armour: waves[0]?.techs.armour || 15
  };
  const enemyTechs = { ...defaultEnemyTechs };
  const defaultPlayerTechs = {
    weapons: profile.weapons,
    shielding: profile.shielding,
    armour: profile.armour
  };
  try {
    const rawEnemy = localStorage.getItem(STORAGE_KEY_ENEMY_TECHS);
    if (rawEnemy) {
      const p = JSON.parse(rawEnemy);
      if (p.weapons) enemyTechs.weapons = p.weapons;
      if (p.shielding) enemyTechs.shielding = p.shielding;
      if (p.armour) enemyTechs.armour = p.armour;
      waves.forEach((w) => {
        w.techs = { ...enemyTechs };
      });
    }
  } catch {
    // Ignore
  }

  // Load saved warship configuration per mission (defaults to all 0 on first open for a mission)
  const missionFleetStorageKey = `${STORAGE_KEY_FLEET}_${missionData.id}`;
  let savedFleet: Record<number, number> = {};
  try {
    const raw = localStorage.getItem(missionFleetStorageKey);
    if (raw) savedFleet = JSON.parse(raw);
  } catch {
    savedFleet = {};
  }

  const activeWarships: Record<SimWarshipId, number> = {
    204: savedFleet[204] || 0,
    205: savedFleet[205] || 0,
    206: savedFleet[206] || 0,
    207: savedFleet[207] || 0,
    215: savedFleet[215] || 0,
    211: savedFleet[211] || 0,
    213: savedFleet[213] || 0,
    214: savedFleet[214] || 0,
    218: savedFleet[218] || 0,
    219: savedFleet[219] || 0,
    210: savedFleet[210] || 0
  };

  // Iterations per wave: 20, 50, or 100 (default 100)
  let activeIterations = 100;
  try {
    const savedIter = parseInt(localStorage.getItem(STORAGE_KEY_ITERATIONS) || '100', 10);
    if (!isNaN(savedIter) && savedIter >= 20 && savedIter <= 100) {
      activeIterations = savedIter >= 75 ? 100 : savedIter >= 35 ? 50 : 20;
    }
  } catch {
    activeIterations = 100;
  }

  let isSimulating = false;
  let activeSimWaveNumber = -1;
  let simDoneWaveNumbers = new Set<number>();
  let simJustFinishedWave = -1;
  let kpiAnimRaf: number | null = null;
  let prevKpiVals: { cleared: number; losses: number; survival: number; enemy: number; net: number } | null = null;
  let simulatedResults: WaveSimResult[] = [];
  let latestSummary: MultiWaveSimulationSummary | null = null;
  let expandedWaveNumber: number | null = waves[0]?.waveNumber ?? null;
  let techPopoverOpen = false;
  let techPopoverPinned = false;
  let chartHoverWaveNum: number | null = null;
  let activeChartTab: 'enemies' | 'you' = 'you';
  const computeActiveFlightSeconds = (): number => {
    const activeOrigin = planetsList.find((p) => p.id === activePlanetId) || planetsList[0];
    return computeAnomalyFlightSeconds(
      activeOrigin?.coords,
      missionData,
      activeWarships,
      profile,
      lfBonuses
    );
  };

  // All waves selected by default when opening the modal
  const selectedWaveNumbers = new Set<number>(waves.map((w) => w.waveNumber));

  // Build Modal Overlay Container
  const overlay = document.createElement('div');
  overlay.id = 'nexus-wave-sim-overlay';
  overlay.className = 'nexus-wave-sim-overlay';

  const modal = document.createElement('div');
  modal.className = 'nexus-wave-sim-dialog oc-sim-dialog';

  const getOriginTotalShips = (planet?: StationedPlanetFleet): number => {
    if (!planet) return 0;
    const shipMap = planet.ships as Record<number, number>;
    return SIM_WARSHIP_IDS.reduce((sum, id) => sum + (shipMap[id] || 0), 0);
  };

  const renderTechWidget = (): string => {
    const rows: Array<{ k: 'weapons' | 'shielding' | 'armour'; label: string; desc: string; iconAttr: string }> = [
      { k: 'weapons', label: 'Weapons', desc: 'Firepower', iconAttr: 'weaponstechnology' },
      { k: 'shielding', label: 'Shielding', desc: 'Shields', iconAttr: 'shieldingtechnology' },
      { k: 'armour', label: 'Armour', desc: 'Hull', iconAttr: 'armortechnology' }
    ];
    const pipsHtml = rows.map((r) => {
      const d = profile[r.k] - enemyTechs[r.k];
      const dotCol = d < 0 ? '#f87171' : d > 0 ? '#34d399' : '#838b9b';
      const label = d > 0 ? `+${d}` : `${d}`;
      return `
        <span class="oc-sim-t2-pip" data-t2-pip="${r.k}" title="${r.label}: ${label}">
          <technology-icon regular="" ${r.iconAttr}="" sq16="" class="oc-sim-t2-icon"></technology-icon>
          <span class="oc-sim-t2-dot" style="background:${dotCol};"></span>
          <span data-t2-pip-val="${r.k}">${label}</span>
        </span>
      `;
    }).join('');

    const popRowsHtml = rows.map((r) => {
      const pv = profile[r.k];
      const ev = enemyTechs[r.k];
      const d = pv - ev;
      const pMult = 1 + pv * 0.1;
      const eMult = 1 + ev * 0.1;
      const pct = Math.round((pMult / (pMult + eMult)) * 100);
      const dCol = d < 0 ? '#f87171' : d > 0 ? '#34d399' : '#a3aab8';
      return `
        <div class="oc-sim-tp-row">
          <div class="oc-sim-tp-row-top">
            <div class="oc-sim-tp-label">
              <technology-icon regular="" ${r.iconAttr}="" sq20="" class="oc-sim-tech-icon-sm"></technology-icon>
              <span>${r.label}</span>
            </div>
            <div class="oc-sim-tp-inputs">
              <span class="oc-sim-side-you">You</span>
              <input type="number" min="0" max="40" step="1" class="oc-sim-num-in oc-sim-tech-in" data-side="player" data-tech="${r.k}" value="${pv}" ${isSimulating ? 'disabled' : ''} />
              <span class="oc-sim-side-enemy">Enemy</span>
              <input type="number" min="0" max="40" step="1" class="oc-sim-num-in oc-sim-tech-in" data-side="enemy" data-tech="${r.k}" value="${ev}" ${isSimulating ? 'disabled' : ''} />
            </div>
          </div>
          <div class="oc-sim-tug-bar">
            <div class="oc-sim-tug-fill" data-tug-fill="${r.k}" style="width:${pct}%;"></div>
            <div class="oc-sim-tug-mid" title="Equal tech (50%)"></div>
          </div>
          <div class="oc-sim-tp-meta">
            <span data-tp-lbl="${r.k}">+${pv * 10}% ${r.desc}</span>
            <span data-td-lbl="${r.k}" style="color:${dCol};">${d > 0 ? '+' : ''}${d * 10}% delta</span>
            <span data-te-lbl="${r.k}">+${ev * 10}%</span>
          </div>
        </div>
      `;
    }).join('');

    return `
      <div class="oc-sim-tech-anchor" id="oc-sim-tech-anchor">
        <button type="button" class="oc-sim-tech-trigger ${techPopoverOpen ? 'open' : ''}" id="oc-sim-tech-trigger">
          <span class="oc-sim-tech-trigger-lbl">Combat Technologies</span>
          <span class="oc-sim-t2-pips">${pipsHtml}</span>
        </button>
        <div class="oc-sim-tech-popover ${techPopoverOpen ? 'open' : ''}" id="oc-sim-tech-popover">
          <div class="oc-sim-tp-head">
            <div>
              <strong>Combat Tech Matchup</strong>
              <span>Hover to inspect · Click to pin & edit</span>
            </div>
            <button type="button" class="oc-sim-btn oc-sim-btn-xs" id="oc-sim-tech-reset" ${isSimulating ? 'disabled' : ''}>Reset</button>
          </div>
          ${popRowsHtml}
        </div>
      </div>
    `;
  };

  const computeFooterDeut = (): { deut: number; holdHours: number } => {
    const totalInputShips = Object.values(activeWarships).reduce((a, b) => a + b, 0);
    if (totalInputShips <= 0) return { deut: 0, holdHours: 0 };
    const activeOrigin = planetsList.find((p) => p.id === activePlanetId) || planetsList[0];
    const elapsedSinceOpenSeconds = Math.max(0, Math.round((Date.now() - modalOpenedAtMs) / 1000));
    const liveWaves = elapsedSinceOpenSeconds > 0
      ? waves.map((w) => (
          typeof w.arrivalSeconds === 'number' && w.arrivalSeconds > 0
            ? { ...w, arrivalSeconds: Math.max(0, w.arrivalSeconds - elapsedSinceOpenSeconds) }
            : w
        ))
      : waves;
    const liveDespawnSeconds = missionDespawnSeconds > 0
      ? Math.max(0, missionDespawnSeconds - elapsedSinceOpenSeconds)
      : 0;
    const holdHours = computeRecommendedHoldTime(
      liveWaves,
      selectedWaveNumbers,
      computeActiveFlightSeconds() / 3600,
      liveDespawnSeconds
    );
    const deut = computeAnomalyDeuterium(
      activeOrigin?.coords,
      missionData,
      activeWarships,
      profile,
      lfBonuses,
      holdHours,
      serverDebris.globalDeuteriumSaveFactor
    );
    return { deut, holdHours };
  };

  const renderG1Telemetry = (): string => {
    const W = 520;
    const H = 156;
    const padL = 22;
    const padR = 22;
    const padT = 18;
    const padB = 10;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const n = waves.length;

    if (n === 0) {
      return `
        <div class="oc-sim-telemetry-panel">
          <div class="oc-sim-telemetry-head"><strong>Wave Analysis</strong></div>
          <div class="oc-sim-chart-empty">No hostile waves detected</div>
        </div>
      `;
    }

    const xAt = (i: number) => (n === 1 ? padL + plotW / 2 : padL + (i / (n - 1)) * plotW);
    const colW = n === 1 ? plotW * 0.6 : plotW / n;
    const hasResults = simulatedResults.length > 0;
    const waveMsus = waves.map((w) => computeFleetMsu(w.ships));
    const maxThreat = Math.max(1, ...waveMsus);

    const grid = `
      <line x1="0" y1="${padT}" x2="${W}" y2="${padT}" stroke="rgba(255,255,255,0.06)" stroke-dasharray="3 3" />
      <line x1="0" y1="${padT + plotH / 2}" x2="${W}" y2="${padT + plotH / 2}" stroke="rgba(255,255,255,0.05)" stroke-dasharray="3 3" />
      <line x1="0" y1="${padT + plotH}" x2="${W}" y2="${padT + plotH}" stroke="rgba(255,255,255,0.16)" />
    `;
    const hoverBands = waves.map((w, i) => {
      const cx = xAt(i);
      const isHov = chartHoverWaveNum === w.waveNumber;
      return `
        ${isHov ? `<line x1="${cx}" y1="${padT}" x2="${cx}" y2="${padT + plotH}" stroke="rgba(251,191,36,0.5)" stroke-width="1" stroke-dasharray="2 2" />` : ''}
        <rect x="${cx - colW / 2}" y="0" width="${colW}" height="${H}" fill="transparent" data-chart-hover-wave="${w.waveNumber}" style="cursor:crosshair;" />
      `;
    }).join('');

    const tabsHtml = `
      <div class="oc-sim-chart-tabs" role="tablist">
        <button type="button" class="oc-sim-chart-tab ${activeChartTab === 'you' ? 'active' : ''}" data-chart-tab="you">You</button>
        <button type="button" class="oc-sim-chart-tab ${activeChartTab === 'enemies' ? 'active' : ''}" data-chart-tab="enemies">Enemies</button>
      </div>
    `;

    let svgInner = '';
    let legendHtml = '';
    let leftLabels: [string, string, string] = ['0', '0', '0'];
    let leftColor = '#a3aab8';
    let rightLabels: [string, string, string] | null = null;

    if (activeChartTab === 'you') {
      // You tab: Shared Y-axis (maxLoss) so Debris Created bar sits cleanly beneath Own Losses curve!
      const maxDebris = Math.max(0, ...simulatedResults.map((r) => r.debrisMsu || 0));
      const maxLoss = Math.max(0, ...simulatedResults.map((r) => r.attackerLossMsu || 0));
      const maxShared = Math.max(1, maxLoss, maxDebris);
      const hasAnyVal = maxLoss > 0 || maxDebris > 0;
      leftLabels = [hasAnyVal ? formatAmount(maxShared) : '0', hasAnyVal ? formatAmount(maxShared / 2) : '', '0'];
      leftColor = '#f87171';
      rightLabels = null;
      const bw = Math.min(46, Math.max(18, colW * 0.44));

      const lPts = waves.map((w, i) => {
        const wr = simulatedResults.find((r) => r.waveNumber === w.waveNumber);
        const val = wr ? (wr.attackerLossMsu || 0) : 0;
        const y = hasAnyVal
          ? padT + (1 - val / maxShared) * (plotH * 0.84) + plotH * 0.08
          : padT + plotH - 4;
        return { x: xAt(i), y, val, w, wr };
      });
      const simPts = lPts.filter((p) => p.wr);
      const ld = simPts.length > 1 ? smoothSvgPath(simPts) : (simPts.length === 1 ? `M ${simPts[0].x - 16} ${simPts[0].y} L ${simPts[0].x + 16} ${simPts[0].y}` : '');

      svgInner = `
        <defs>
          <linearGradient id="ocSimDebrisGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#fbbf24" stop-opacity="0.68"/><stop offset="100%" stop-color="#fbbf24" stop-opacity="0.16"/></linearGradient>
        </defs>
        ${grid}
        ${waves.map((w, i) => {
          const wr = simulatedResults.find((r) => r.waveNumber === w.waveNumber);
          const debVal = wr ? (wr.debrisMsu || 0) : 0;
          const bh = hasAnyVal && debVal > 0 ? Math.max(4, (debVal / maxShared) * (plotH * 0.84)) : 0;
          const cx = xAt(i);
          const y = padT + plotH - bh;
          const animCls = simJustFinishedWave === w.waveNumber ? 'oc-sim-engulf-anim' : '';
          return bh > 0 ? `
            <g opacity="${chartHoverWaveNum === w.waveNumber ? 1 : 0.86}">
              <rect class="oc-sim-cleared-bar ${animCls}" x="${cx - bw / 2}" y="${y}" width="${bw}" height="${bh}" rx="3" fill="url(#ocSimDebrisGrad)" />
              ${bh >= 18 ? `<text class="oc-sim-pct-lbl ${animCls}" x="${cx}" y="${y + bh / 2 + 3.5}" text-anchor="middle" fill="#fef3c7" font-size="9" font-family="JetBrains Mono, monospace" font-weight="700">${formatAmount(debVal)}</text>` : ''}
            </g>
          ` : '';
        }).join('')}
        ${ld ? `<path d="${ld}" fill="none" stroke="#f87171" stroke-width="2.2" />` : ''}
        ${simPts.map((p) => `
          ${chartHoverWaveNum === p.w.waveNumber ? `<circle cx="${p.x}" cy="${p.y}" r="8" fill="#f87171" opacity="0.22" />` : ''}
          <circle cx="${p.x}" cy="${p.y}" r="${chartHoverWaveNum === p.w.waveNumber ? 4.8 : 3.4}" fill="#f87171" stroke="#111317" stroke-width="1.5" />
          ${p.val > 0 ? `<text x="${p.x}" y="${Math.max(11, p.y - 7)}" text-anchor="middle" fill="#fecaca" font-size="9" font-family="JetBrains Mono, monospace" font-weight="600">-${formatAmount(p.val)}</text>` : ''}
        `).join('')}
      `;
      legendHtml = hasResults
        ? `
          <span class="oc-sim-leg-item"><span class="oc-sim-leg-swatch" style="background:#fbbf24;"></span>Debris Created</span>
          <span class="oc-sim-leg-item"><span class="oc-sim-leg-swatch" style="background:#f87171;"></span>Own Losses</span>
        `
        : `<span class="oc-sim-telemetry-hint">Simulate to view Own Losses & Debris Created</span>`;
    } else {
      // Enemies tab: Red Enemy Ship MSU pillar engulfed by green Cleared MSU pillar
      leftLabels = [formatAmount(maxThreat), formatAmount(maxThreat / 2), '0'];
      leftColor = hasResults ? '#34d399' : '#fca5a5';
      const bw = Math.min(46, Math.max(18, colW * 0.44));

      svgInner = `
        <defs>
          <linearGradient id="ocSimEnemyRedGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#f87171" stop-opacity="0.54"/><stop offset="100%" stop-color="#f87171" stop-opacity="0.16"/></linearGradient>
          <linearGradient id="ocSimClearedGreenGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#34d399" stop-opacity="0.74"/><stop offset="100%" stop-color="#34d399" stop-opacity="0.24"/></linearGradient>
        </defs>
        ${grid}
        ${waves.map((w, i) => {
          const totalMsu = waveMsus[i];
          const bhTotal = Math.max(4, (totalMsu / maxThreat) * (plotH * 0.86));
          const cx = xAt(i);
          const yTotal = padT + plotH - bhTotal;
          const wr = simulatedResults.find((r) => r.waveNumber === w.waveNumber);
          const clearedRatio = wr ? Math.min(1, Math.max(0, (wr.defenderLossMsu || 0) / Math.max(1, totalMsu))) : 0;
          const isVictory = wr?.outcome === 'victory';
          const bhGreen = wr ? (isVictory ? bhTotal : Math.max(0, bhTotal * clearedRatio)) : 0;
          const yGreen = padT + plotH - bhGreen;
          const clearedPct = wr ? (isVictory ? 100 : Math.round(clearedRatio * 100)) : 0;
          const isHov = chartHoverWaveNum === w.waveNumber;
          const animCls = simJustFinishedWave === w.waveNumber ? 'oc-sim-engulf-anim' : '';
          return `
            <g opacity="${isHov ? 1 : 0.88}">
              <rect x="${cx - bw / 2}" y="${yTotal}" width="${bw}" height="${bhTotal}" rx="3" fill="url(#ocSimEnemyRedGrad)" />
              ${bhGreen > 0 ? `<rect class="oc-sim-cleared-bar ${animCls}" x="${cx - bw / 2}" y="${yGreen}" width="${bw}" height="${bhGreen}" rx="3" fill="url(#ocSimClearedGreenGrad)" />` : ''}
              ${bhGreen >= 16 ? `<text class="oc-sim-pct-lbl ${animCls}" x="${cx}" y="${yGreen + bhGreen / 2 + 3.5}" text-anchor="middle" fill="#ecfdf5" font-size="9.5" font-family="JetBrains Mono, monospace" font-weight="700">${clearedPct}%</text>` : ''}
              <text x="${cx}" y="${Math.max(11, yTotal - 5)}" text-anchor="middle" fill="${bhGreen >= bhTotal - 1 ? '#34d399' : '#fca5a5'}" font-size="9.5" font-family="JetBrains Mono, monospace" font-weight="600">${formatAmount(totalMsu)}</text>
            </g>
          `;
        }).join('')}
      `;
      legendHtml = `
        <span class="oc-sim-leg-item"><span class="oc-sim-leg-swatch" style="background:rgba(248,113,113,0.6);"></span>Enemy MSU</span>
        <span class="oc-sim-leg-item"><span class="oc-sim-leg-swatch" style="background:#34d399;"></span>Cleared MSU</span>
      `;
    }

    const xAxisHtml = `
      <div class="oc-sim-xaxis-row">
        ${waves.map((w) => `<span class="oc-sim-xaxis-lbl ${chartHoverWaveNum === w.waveNumber ? 'active' : ''}">W${w.waveNumber}</span>`).join('')}
      </div>
    `;

    return `
      <div class="oc-sim-telemetry-panel">
        <div class="oc-sim-telemetry-head">
          <strong>Wave Analysis</strong>
          ${tabsHtml}
        </div>
        <div class="oc-sim-telemetry-legend oc-sim-telemetry-legend-center">${legendHtml}</div>
        <div class="oc-sim-chart-shell">
          <div class="oc-sim-yaxis oc-sim-yaxis-left" style="color:${leftColor};">
            <span>${leftLabels[0]}</span>
            <span>${leftLabels[1]}</span>
            <span>${leftLabels[2]}</span>
          </div>
          <div class="oc-sim-chart-core">
            <div class="oc-sim-chart-frame">
              <svg class="oc-sim-chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
                ${svgInner}
                ${hoverBands}
              </svg>
            </div>
            ${xAxisHtml}
          </div>
          ${rightLabels ? `
            <div class="oc-sim-yaxis oc-sim-yaxis-right">
              <span>${rightLabels[0]}</span>
              <span>${rightLabels[1]}</span>
              <span>${rightLabels[2]}</span>
            </div>
          ` : ''}
        </div>
      </div>
    `;
  };

  const showChartTooltip = (waveNum: number, e: MouseEvent): void => {
    const wave = waves.find((w) => w.waveNumber === waveNum);
    if (!wave) return;
    hideChartTooltip();

    const wr = simulatedResults.find((r) => r.waveNumber === waveNum);
    const waveMsu = computeFleetMsu(wave.ships);
    const { enemyShips, enemyDefense } = splitWaveUnits(wave.ships);
    const totalEnemyUnits = [...enemyShips, ...enemyDefense].reduce((sum, [, c]) => sum + c, 0);

    const enemyChipsHtml = [...enemyShips, ...enemyDefense].map(([id, cnt]) => {
      const meta = getShipMetadata(id);
      return `<span class="oc-sim-wt-chip" title="${meta.name}: ${cnt.toLocaleString()}"><technology-icon regular="" ${meta.iconAttr}="" sq16="" class="oc-sim-wt-icon"></technology-icon>${formatAmount(cnt)}</span>`;
    }).join('');

    const tip = document.createElement('div');
    tip.id = 'oc-sim-chart-tooltip';
    tip.className = 'oc-sim-wave-tooltip';

    if (!wr) {
      tip.innerHTML = `
        <div class="oc-sim-wt-head">
          <div><strong>Wave ${wave.waveNumber} Enemies</strong>${wave.arrivalFormatted ? `<span class="oc-sim-wt-eta">ETA ${wave.arrivalFormatted}</span>` : ''}</div>
          <span class="oc-sim-status standby">${formatAmount(waveMsu)} MSU</span>
        </div>
        <div class="oc-sim-wt-sec-row">
          <span>Fought Enemies</span>
          <span class="oc-sim-wt-mono">${totalEnemyUnits.toLocaleString()} · ${formatAmount(waveMsu)} MSU</span>
        </div>
        <div class="oc-sim-wt-chips">${enemyChipsHtml || '<span class="oc-sim-wt-chip">None</span>'}</div>
      `;
    } else {
      const lostEntries = Object.entries(wr.lostAttackerShips || {}).filter(([, c]) => c > 0);
      const totalLostUnits = Math.round(lostEntries.reduce((sum, [, c]) => sum + c, 0));
      const lostChipsHtml = lostEntries.length > 0
        ? lostEntries.map(([idStr, cnt]) => {
            const meta = getShipMetadata(parseInt(idStr, 10));
            const rounded = Math.round(cnt);
            const label = rounded > 0 ? `-${rounded.toLocaleString()}` : '<1';
            return `<span class="oc-sim-wt-chip loss" title="${meta.name}: ${cnt < 1 ? cnt.toFixed(2) : rounded.toLocaleString()}"><technology-icon regular="" ${meta.iconAttr}="" sq16="" class="oc-sim-wt-icon"></technology-icon>${label}</span>`;
          }).join('')
        : '<span class="oc-sim-wt-chip flawless">0 losses (Flawless)</span>';

      const outcomeCls = wr.outcome === 'victory' ? 'victory' : wr.outcome === 'defeat' ? 'defeat' : wr.outcome === 'unreached' ? 'unreached' : 'standby';
      const outcomeText = wr.outcome === 'unreached'
        ? 'Unreached'
        : `${wr.winRateAtk >= 99 ? '100' : Math.round(wr.winRateAtk)}% Win · ${wr.avgRounds} ${wr.avgRounds === 1 ? 'round' : 'rounds'}`;

      tip.innerHTML = `
        <div class="oc-sim-wt-head">
          <div><strong>Wave ${wave.waveNumber}</strong>${wave.arrivalFormatted ? `<span class="oc-sim-wt-eta">ETA ${wave.arrivalFormatted}</span>` : ''}</div>
          <span class="oc-sim-status ${outcomeCls}">${outcomeText}</span>
        </div>
        <div class="oc-sim-wt-sec-row">
          <span>Your Lost Ships</span>
          <span class="oc-sim-wt-loss-msu" style="color:${wr.attackerLossMsu > 0 ? '#f87171' : '#34d399'};">${totalLostUnits.toLocaleString()} · ${wr.attackerLossMsu > 0 ? `-${formatAmount(wr.attackerLossMsu)} MSU` : '0 MSU'}</span>
        </div>
        <div class="oc-sim-wt-chips">${lostChipsHtml}</div>
        <div class="oc-sim-wt-divider"></div>
        <div class="oc-sim-wt-sec-row">
          <span>Fought Enemies</span>
          <span class="oc-sim-wt-mono">${totalEnemyUnits.toLocaleString()} · ${formatAmount(waveMsu)} MSU</span>
        </div>
        <div class="oc-sim-wt-chips">${enemyChipsHtml || '<span class="oc-sim-wt-chip">None</span>'}</div>
      `;
    }

    document.body.appendChild(tip);
    activeChartTooltip = tip;
    positionFloatingTooltip(e, tip);
  };

  const showTotalLossesTooltip = (e: MouseEvent): void => {
    hideChartTooltip();
    const tip = document.createElement('div');
    tip.id = 'oc-sim-chart-tooltip';
    tip.className = 'oc-sim-wave-tooltip';

    if (!latestSummary || simulatedResults.length === 0) {
      tip.innerHTML = `
        <div class="oc-sim-wt-head">
          <strong>Total Fleet Losses</strong>
          <span class="oc-sim-status standby">Standby</span>
        </div>
        <div class="oc-sim-wt-empty">Run a simulation to inspect cumulative ship losses across all waves.</div>
      `;
    } else {
      const totals: Record<number, number> = {};
      let totalLostCount = 0;
      for (const wr of simulatedResults) {
        for (const [idStr, c] of Object.entries(wr.lostAttackerShips || {})) {
          if (c > 0) {
            const id = parseInt(idStr, 10);
            totals[id] = (totals[id] || 0) + c;
            totalLostCount += c;
          }
        }
      }
      const entries = Object.entries(totals).sort((a, b) => b[1] - a[1]);
      const chips = entries.length > 0
        ? entries.map(([idStr, cnt]) => {
            const meta = getShipMetadata(parseInt(idStr, 10));
            const rounded = Math.round(cnt);
            const label = rounded > 0 ? `-${rounded.toLocaleString()}` : '<1';
            return `<span class="oc-sim-wt-chip loss" title="${meta.name}: ${cnt < 1 ? cnt.toFixed(2) : rounded.toLocaleString()}"><technology-icon regular="" ${meta.iconAttr}="" sq16="" class="oc-sim-wt-icon"></technology-icon>${label}</span>`;
          }).join('')
        : '<span class="oc-sim-wt-chip flawless">0 losses (Flawless)</span>';

      tip.innerHTML = `
        <div class="oc-sim-wt-head">
          <strong>Total Fleet Losses</strong>
          <span class="oc-sim-wt-loss-msu" style="color:${latestSummary.totalAttackerLossMsu > 0 ? '#f87171' : '#34d399'};">${Math.round(totalLostCount).toLocaleString()} · ${latestSummary.totalAttackerLossMsu > 0 ? `-${formatAmount(latestSummary.totalAttackerLossMsu)} MSU` : '0 MSU'}</span>
        </div>
        <div class="oc-sim-wt-chips">${chips}</div>
      `;
    }

    document.body.appendChild(tip);
    activeChartTooltip = tip;
    positionFloatingTooltip(e, tip);
  };

  const remainingWavesCount = waves.length;
  const allAnomalyWavesCount = Math.max(
    remainingWavesCount,
    missionData.totalWaves || 0,
    ...waves.map((w) => w.waveNumber || 0),
    1
  );
  const fullRewardPoolMsu = missionData.rewardPoolMsu || 0;
  const remainingPoolMsu = fullRewardPoolMsu * (remainingWavesCount / allAnomalyWavesCount);

  const showNetProfitTooltip = (e: MouseEvent): void => {
    hideChartTooltip();
    const tip = document.createElement('div');
    tip.id = 'oc-sim-chart-tooltip';
    tip.className = 'oc-sim-wave-tooltip';

    const deutInfo = computeFooterDeut();
    const deutMsu = deutInfo.deut * 3.0;

    if (!latestSummary || remainingPoolMsu <= 0) {
      tip.innerHTML = `
        <div class="oc-sim-wt-head">
          <strong>Estimated Net Profit Breakdown</strong>
          <span class="oc-sim-status standby">${remainingPoolMsu > 0 ? 'Standby' : 'No Pool'}</span>
        </div>
        <div class="oc-sim-wt-empty">${remainingPoolMsu > 0 ? 'Run a simulation to calculate estimated net profit (Rewards Won − Fleet Losses − Deuterium MSU).' : 'Mission reward pool MSU is unavailable.'}</div>
      `;
    } else {
      const earnedMsu = fullRewardPoolMsu * (latestSummary.wavesCleared / allAnomalyWavesCount);
      const lossesMsu = latestSummary.totalAttackerLossMsu;
      const netMsu = earnedMsu - lossesMsu - deutMsu;
      const keptPct = (netMsu / remainingPoolMsu) * 100;
      const netCol = netMsu > 0 ? '#34d399' : netMsu < 0 ? '#f87171' : '#9ca3af';
      const netSign = netMsu > 0 ? '+' : netMsu < 0 ? '-' : '';
      tip.innerHTML = `
        <div class="oc-sim-wt-head">
          <strong>Estimated Net Profit Breakdown</strong>
          <span class="oc-sim-wt-loss-msu" style="color:${netCol};white-space:nowrap;">${keptPct.toFixed(1)}% of pool</span>
        </div>
        <div class="oc-sim-np-rows">
          <div class="oc-sim-np-row"><span>Total Available Pool (${remainingWavesCount}/${allAnomalyWavesCount})</span><span style="color:#9ca3af;">${formatAmount1(remainingPoolMsu)} MSU</span></div>
          <div class="oc-sim-np-row"><span>Rewards (${latestSummary.wavesCleared}/${remainingWavesCount} won)</span><span style="color:#fbbf24;">+${formatAmount1(earnedMsu)} MSU</span></div>
          <div class="oc-sim-np-row"><span>Fleet Losses</span><span style="color:${lossesMsu > 0 ? '#f87171' : '#34d399'};">${lossesMsu > 0 ? `-${formatAmount1(lossesMsu)}` : '0.0'} MSU</span></div>
          <div class="oc-sim-np-row"><span>Deuterium (${deutInfo.holdHours}h hold)</span><span style="color:${deutMsu > 0 ? '#f87171' : '#9ca3af'};">${deutMsu > 0 ? `-${formatAmount1(deutMsu)}` : '0.0'} MSU</span></div>
          <div class="oc-sim-np-row total"><span>Estimated Net Profit</span><span style="color:${netCol};">${netSign}${formatAmount1(Math.abs(netMsu))} MSU</span></div>
        </div>
      `;
    }

    document.body.appendChild(tip);
    activeChartTooltip = tip;
    positionFloatingTooltip(e, tip);
  };

  const showStationedTooltip = (e: MouseEvent): void => {
    hideChartTooltip();
    const entries = Object.entries(stationedWarships || {}).filter(([, c]) => c > 0);
    const totalStationed = entries.reduce((sum, [, c]) => sum + c, 0);
    const tip = document.createElement('div');
    tip.id = 'oc-sim-chart-tooltip';
    tip.className = 'oc-sim-wave-tooltip';
    tip.innerHTML = `
      <div class="oc-sim-wt-head">
        <strong>Stationed at Anomaly</strong>
        <span class="oc-sim-wt-mono">${totalStationed.toLocaleString()}</span>
      </div>
      <div class="oc-sim-wt-chips">
        ${entries.length > 0
          ? entries.map(([idStr, cnt]) => {
              const meta = getShipMetadata(parseInt(idStr, 10));
              return `<span class="oc-sim-wt-chip" title="${meta.name}: ${cnt.toLocaleString()}"><technology-icon regular="" ${meta.iconAttr}="" sq16="" class="oc-sim-wt-icon"></technology-icon>${formatAmount(cnt)}</span>`;
            }).join('')
          : '<span class="oc-sim-wt-empty">No ships currently stationed at this anomaly.</span>'}
      </div>
    `;
    document.body.appendChild(tip);
    activeChartTooltip = tip;
    positionFloatingTooltip(e, tip);
  };

  const render = () => {
    hideShipBonusTooltip();
    hideChartTooltip();
    const prevWavesStack = modal.querySelector('.oc-sim-waves-box');
    const prevScrollTop = prevWavesStack ? prevWavesStack.scrollTop : 0;

    const totalInputShips = Object.values(activeWarships).reduce((a, b) => a + b, 0);
    const fleetMsu = computeFleetMsu(activeWarships);
    const { deut: fleetDeut, holdHours: fleetHoldHours } = computeFooterDeut();
    const starsHtml = '★'.repeat(Math.max(1, missionData.stars || 1));

    const activePlanet = planetsList.find((p) => p.id === activePlanetId) || planetsList[0];
    const totalOriginShips = getOriginTotalShips(activePlanet);

    // Group each planet's moon on the same line as its planet
    const planetMap = new Map<string, { planet?: StationedPlanetFleet; moon?: StationedPlanetFleet }>();
    planetsList.forEach((p) => {
      const existing = planetMap.get(p.coords) || {};
      if (p.type === 'moon') existing.moon = p;
      else existing.planet = p;
      planetMap.set(p.coords, existing);
    });

    const dropdownRowsHtml = Array.from(planetMap.entries()).map(([coords, group]) => {
      const p = group.planet;
      const m = group.moon;
      const pos = parseInt(coords.split(':')[2] || '1', 10) || 1;
      const safePos = Math.min(15, Math.max(1, pos));
      const defaultPlanetImg = typeof chrome !== 'undefined' && chrome.runtime?.getURL
        ? chrome.runtime.getURL(`icons/overwatch/planet-slot-${safePos}.png`)
        : `/icons/overwatch/planet-slot-${safePos}.png`;
      const defaultMoonImg = typeof chrome !== 'undefined' && chrome.runtime?.getURL
        ? chrome.runtime.getURL('icons/overwatch/moon.jpg')
        : '/icons/overwatch/moon.jpg';
      const pImg = p?.imgUrl || defaultPlanetImg;
      const mImg = m?.imgUrl || defaultMoonImg;
      const isPlanetSelected = p && p.id === activePlanet?.id;
      const isMoonSelected = m && m.id === activePlanet?.id;

      return `
        <div class="nexus-planet-dropdown-row">
          ${p ? `
            <div class="nexus-dropdown-item planet ${isPlanetSelected ? 'selected' : ''}" data-planet-id="${p.id}" title="Select Planet: ${p.name} [${p.coords}]">
              <div class="nexus-menu-thumb-wrap">
                <img src="${pImg}" class="nexus-menu-thumb-img" alt="" onerror="this.src='${defaultPlanetImg}'; this.onerror=null;" />
              </div>
              <div class="nexus-menu-meta">
                <span class="nexus-menu-name">${p.name}</span>
                <span class="nexus-menu-coords">[${p.coords}]</span>
              </div>
              <span class="nexus-menu-type-badge planet">PLANET</span>
            </div>
          ` : `<div class="nexus-dropdown-item empty"></div>`}
          ${m ? `
            <div class="nexus-dropdown-item moon ${isMoonSelected ? 'selected' : ''}" data-planet-id="${m.id}" title="Select Moon: ${m.name} [${m.coords}]">
              <div class="nexus-menu-thumb-wrap moon">
                <img src="${mImg}" class="nexus-menu-thumb-img" alt="" onerror="this.src='${defaultMoonImg}'; this.onerror=null;" />
              </div>
              <div class="nexus-menu-meta">
                <span class="nexus-menu-name">${m.name}</span>
                <span class="nexus-menu-coords">[${m.coords}]</span>
              </div>
              <span class="nexus-menu-type-badge moon">MOON</span>
            </div>
          ` : `<div class="nexus-dropdown-no-moon" title="No moon at this coordinate"><span>—</span></div>`}
        </div>
      `;
    }).join('');

    const activePos = parseInt((activePlanet?.coords || '1:1:1').split(':')[2] || '1', 10) || 1;
    const safeActivePos = Math.min(15, Math.max(1, activePos));
    const activeDefaultImg = activePlanet?.type === 'moon'
      ? (typeof chrome !== 'undefined' && chrome.runtime?.getURL ? chrome.runtime.getURL('icons/overwatch/moon.jpg') : '/icons/overwatch/moon.jpg')
      : (typeof chrome !== 'undefined' && chrome.runtime?.getURL ? chrome.runtime.getURL(`icons/overwatch/planet-slot-${safeActivePos}.png`) : `/icons/overwatch/planet-slot-${safeActivePos}.png`);
    const activeImgUrl = activePlanet?.imgUrl || activeDefaultImg;

    // 3x4 War Fleet Grid (11 ships + Cell 12 Fleet Controls)
    const warshipCardsHtml = SIM_WARSHIP_IDS.map((id) => {
      const meta = getShipMetadata(id);
      const count = activeWarships[id] || 0;
      const avail = (activePlanet?.ships as Record<number, number> | undefined)?.[id] || 0;
      const pct = avail > 0 ? Math.min(100, Math.round((count / avail) * 100)) : (count > 0 ? 100 : 0);
      const isActive = count > 0;
      const shipLfBonus = lfBonuses.byShipId[id];
      const hasLfBuffs = shipLfBonus && shipLfBonus.totalBonusCount > 0;

      return `
        <div class="oc-sim-ship-cell ${isActive ? 'active' : ''}" data-ship-id="${id}">
          <div class="oc-sim-ship-bg" aria-hidden="true">
            <img src="${getShipBgUrl(id)}" class="oc-sim-ship-bg-icon" alt="" />
          </div>
          <div class="oc-sim-ship-content">
            <div class="oc-sim-ship-top">
              <div class="oc-sim-ship-name-wrap nexus-sim-ship-bonus-trigger" data-ship-id="${id}">
                <span class="oc-sim-ship-name" title="${meta.name}">${meta.name}</span>
                ${hasLfBuffs ? `<span class="oc-sim-lf-pill">+LF</span>` : ''}
              </div>
              <button type="button" class="oc-sim-stock-btn ${avail === 0 ? 'zero' : ''}" data-fill-id="${id}" data-fill-amt="${avail}" title="${avail > 0 ? `Fill ${avail.toLocaleString()} available on ${activePlanet?.name || 'body'}` : 'None stationed'}" ${isSimulating || avail === 0 ? 'disabled' : ''}>${formatAmount(avail)}</button>
            </div>
            <div class="oc-sim-ship-mid">
              <input type="number" min="0" step="1" class="oc-sim-num-in ${isActive ? 'nz' : ''}" data-id="${id}" value="${count > 0 ? count : ''}" placeholder="0" ${isSimulating ? 'disabled' : ''} />
              <button type="button" class="oc-sim-btn oc-sim-btn-xs" data-action="add" data-id="${id}" data-val="1000" ${isSimulating ? 'disabled' : ''}>+1k</button>
              <button type="button" class="oc-sim-btn oc-sim-btn-xs" data-action="set" data-id="${id}" data-val="0" title="Clear ${meta.name}" ${isSimulating ? 'disabled' : ''}>0</button>
            </div>
            <div class="oc-sim-stock-bar"><div class="oc-sim-stock-bar-fill" style="width:${pct}%;"></div></div>
          </div>
        </div>
      `;
    }).join('');

  const totalStationedAtAnomaly = Object.values(stationedWarships || {}).reduce((a, b) => a + b, 0);
    const actionCellHtml = `
      <div class="oc-sim-action-cell">
        <div class="oc-sim-stationed-pill ${totalStationedAtAnomaly > 0 ? 'has-ships' : ''}" id="oc-sim-stationed-trigger">
          <span class="oc-sim-stationed-lbl">Stationed Ships</span>
          <span class="oc-sim-stationed-val">${formatAmount(totalStationedAtAnomaly)}</span>
        </div>
        <div class="oc-sim-action-stack">
          <button type="button" class="oc-sim-btn" id="oc-sim-load-all" ${isSimulating || totalOriginShips === 0 ? 'disabled' : ''} title="Load all stationed ships from ${activePlanet?.name || 'body'}">Load All</button>
          <button type="button" class="oc-sim-btn" id="oc-sim-clear-all" ${isSimulating ? 'disabled' : ''} title="Clear all ship inputs">Clear All</button>
        </div>
      </div>
    `;

    // Vertical Waves Accordion (Enemy Ships | Enemy Defense 3+3 side by side)
    const selectedWavesCount = waves.filter((w) => selectedWaveNumbers.has(w.waveNumber)).length;
    const wavesHtml = waves.length === 0
      ? `<div class="oc-sim-empty-waves">No hostile combat waves detected for this anomaly mission.</div>`
      : waves.map((wave) => {
          const isSelected = selectedWaveNumbers.has(wave.waveNumber);
          const isExp = expandedWaveNumber === wave.waveNumber;
          const isSimCurrent = isSimulating && activeSimWaveNumber === wave.waveNumber;
          const isSimPending = isSimulating && isSelected && !simDoneWaveNumbers.has(wave.waveNumber) && !isSimCurrent;
          const isJustDone = simJustFinishedWave === wave.waveNumber;
          const res = simulatedResults.find((r) => r.waveNumber === wave.waveNumber);

          let statusCls = 'standby';
          let statusHtml = 'Ready';
          if (!isSelected) {
            statusCls = 'skipped';
            statusHtml = 'Skipped';
          } else if (isSimCurrent) {
            statusCls = 'simulating';
            statusHtml = '<span class="oc-sim-spin"></span> Simulating...';
          } else if (isSimPending) {
            statusCls = 'standby';
            statusHtml = 'Queued';
          } else if (res) {
            if (res.outcome === 'unreached') {
              statusCls = 'unreached';
              statusHtml = 'Unreached';
            } else if (res.outcome === 'victory') {
              statusCls = 'victory';
              statusHtml = `${res.winRateAtk >= 99 ? '100' : Math.round(res.winRateAtk)}% Win · ${res.avgRounds} ${res.avgRounds === 1 ? 'round' : 'rounds'}`;
            } else if (res.outcome === 'defeat') {
              statusCls = 'defeat';
              statusHtml = `Defeat · ${res.avgRounds} ${res.avgRounds === 1 ? 'round' : 'rounds'}`;
            } else {
              statusCls = 'standby';
              statusHtml = `Draw · ${res.avgRounds} ${res.avgRounds === 1 ? 'round' : 'rounds'}`;
            }
          }

          const flashCls = isJustDone ? (res?.outcome === 'defeat' ? 'sim-fail' : 'sim-done') : '';
          const { enemyShips, enemyDefense } = splitWaveUnits(wave.ships);
          const totalShipsCnt = enemyShips.reduce((a, [, c]) => a + c, 0);
          const totalDefCnt = enemyDefense.reduce((a, [, c]) => a + c, 0);

          const renderUnitTiles = (entries: Array<[number, number]>) => entries.map(([uId, cnt]) => {
            const meta = getShipMetadata(uId);
            return `
              <div class="oc-sim-unit-tile" title="${meta.name}: ${cnt.toLocaleString()}">
                <technology-icon regular="" ${meta.iconAttr}="" sq22="" class="oc-sim-unit-icon"></technology-icon>
                <span class="oc-sim-unit-cnt">${formatAmount(cnt)}</span>
              </div>
            `;
          }).join('');

          return `
            <div class="oc-sim-w-item ${isExp ? 'expanded' : ''} ${isSimCurrent ? 'simulating' : ''} ${flashCls} ${chartHoverWaveNum === wave.waveNumber ? 'chart-focus' : ''} ${!isSelected ? 'skipped' : ''}" data-wave-num="${wave.waveNumber}">
              <div class="oc-sim-w-summary" data-wtoggle="${wave.waveNumber}">
                <div class="oc-sim-w-summary-left">
                  <input type="checkbox" class="oc-sim-cb" data-wave-num="${wave.waveNumber}" ${isSelected ? 'checked' : ''} ${isSimulating ? 'disabled' : ''} />
                  <strong>Wave ${wave.waveNumber}</strong>
                  ${wave.arrivalFormatted ? `<span class="oc-sim-w-eta">${wave.arrivalFormatted}</span>` : ''}
                </div>
                <div class="oc-sim-w-summary-right">
                  <span class="oc-sim-status ${statusCls}">${statusHtml}</span>
                  <svg class="oc-sim-w-chevron" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="9 18 15 12 9 6"></polyline></svg>
                </div>
              </div>
              <div class="oc-sim-w-drawer">
                <div class="oc-sim-w-drawer-inner">
                  <div class="oc-sim-w-drawer-content">
                    <div class="oc-sim-w-split-units">
                      <div>
                        <div class="oc-sim-w-sec-label">
                          <span>Enemy Ships</span>
                          <span class="oc-sim-w-sec-cnt">${totalShipsCnt.toLocaleString()}</span>
                        </div>
                        ${enemyShips.length > 0
                          ? `<div class="oc-sim-unit-grid-3">${renderUnitTiles(enemyShips)}</div>`
                          : '<div class="oc-sim-w-empty-side">No enemy ships</div>'}
                      </div>
                      <div class="oc-sim-w-vsep" aria-hidden="true"></div>
                      <div>
                        <div class="oc-sim-w-sec-label">
                          <span>Enemy Defense</span>
                          <span class="oc-sim-w-sec-cnt">${totalDefCnt.toLocaleString()}</span>
                        </div>
                        ${enemyDefense.length > 0
                          ? `<div class="oc-sim-unit-grid-3">${renderUnitTiles(enemyDefense)}</div>`
                          : '<div class="oc-sim-w-empty-side">No enemy defense</div>'}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          `;
        }).join('');

    const kpiCleared = latestSummary ? `${latestSummary.wavesCleared}/${latestSummary.totalWaves}` : `0/${selectedWavesCount}`;
    const kpiClearedCol = !latestSummary ? '#838b9b' : latestSummary.allCleared ? '#34d399' : '#f87171';
    const kpiLosses = latestSummary ? (latestSummary.totalAttackerLossMsu > 0 ? `-${formatAmount1(latestSummary.totalAttackerLossMsu)}` : '0.0') : '—';
    const kpiLossesCol = !latestSummary ? '#838b9b' : latestSummary.totalAttackerLossMsu > 0 ? '#f87171' : '#34d399';
    const kpiEnemy = latestSummary ? (latestSummary.totalDefenderLossMsu > 0 ? `-${formatAmount1(latestSummary.totalDefenderLossMsu)}` : '0.0') : '—';
    const survivingMsu = latestSummary ? computeFleetMsu(latestSummary.finalSurvivingShips || {}) : 0;
    const survivingMsuPct = latestSummary && fleetMsu > 0 ? Math.min(100, Math.max(0, Math.round((survivingMsu / fleetMsu) * 100))) : 0;
    const kpiSurvival = latestSummary ? `${survivingMsuPct}%` : '—';
    const kpiSurvivalCol = !latestSummary ? '#838b9b' : survivingMsuPct >= 80 ? '#34d399' : survivingMsuPct >= 40 ? '#fbbf24' : '#f87171';
    const footerDeutInfo = computeFooterDeut();
    const totalSelectedShips = Object.values(activeWarships).reduce((a, b) => a + b, 0);
    const footerDeutMsu = footerDeutInfo.deut * 3.0;
    const deutRewardPct = remainingPoolMsu > 0 && totalSelectedShips > 0 ? (footerDeutMsu / remainingPoolMsu) * 100 : null;
    const kpiDeutPct = deutRewardPct !== null ? `${deutRewardPct.toFixed(1)}%` : '—';
    const kpiDeutPctCol = deutRewardPct === null ? '#838b9b' : deutRewardPct <= 5 ? '#34d399' : deutRewardPct <= 15 ? '#fbbf24' : '#f87171';
    const kpiDeutPctTitle = deutRewardPct !== null
      ? `Deuterium: ${formatAmount1(footerDeutMsu)} MSU / Available Pool (${remainingWavesCount}/${allAnomalyWavesCount}): ${formatAmount1(remainingPoolMsu)} MSU (${footerDeutInfo.holdHours}h hold)`
      : 'Select ships to calculate Deuterium MSU % of available reward pool';
    const hasNetProfit = !!latestSummary && remainingPoolMsu > 0;
    const earnedRewardMsu = hasNetProfit ? fullRewardPoolMsu * (latestSummary!.wavesCleared / allAnomalyWavesCount) : 0;
    const netProfitMsu = hasNetProfit ? earnedRewardMsu - latestSummary!.totalAttackerLossMsu - footerDeutMsu : 0;
    const netKeptPct = hasNetProfit ? (netProfitMsu / remainingPoolMsu) * 100 : 0;
    const kpiNetVal = hasNetProfit
      ? `${netProfitMsu > 0.05 ? '+' : netProfitMsu < -0.05 ? '-' : ''}${formatAmount1(Math.abs(netProfitMsu))}`
      : '—';
    const kpiNetCol = !hasNetProfit ? '#838b9b' : netProfitMsu > 0 ? '#34d399' : netProfitMsu < 0 ? '#f87171' : '#9ca3af';
    const kpiNetRgb = hasNetProfit ? getNetProfitRgb(netKeptPct) : '';
    const kpiNetPulseCls = hasNetProfit ? 'oc-sim-kpi-net-pulse' : '';
    const kpiNetPulseStyle = hasNetProfit ? `--oc-net-rgb:${kpiNetRgb};` : '';
    const kpiNetSub = hasNetProfit ? `${netKeptPct.toFixed(1)}% kept` : '';

    modal.innerHTML = `
      <div class="oc-sim-header">
        <div class="oc-sim-header-left">
          <h2 class="oc-sim-title">${missionData.name}</h2>
          <span class="oc-sim-pill lvl">Lvl ${missionData.level}</span>
          <span class="oc-sim-stars">${starsHtml}</span>
          <span class="oc-sim-pill ${missionData.environment === 'pvp' ? 'pvp' : 'pve'}">${missionData.environment.toUpperCase()}</span>
          <span class="oc-sim-hdiv"></span>
          <div class="oc-sim-origin-wrap">
            <button type="button" class="oc-sim-origin-btn" id="oc-sim-origin-trigger" title="Switch planet or moon">
              <img src="${activeImgUrl}" class="oc-sim-origin-img" alt="" onerror="this.src='${activeDefaultImg}'; this.onerror=null;" />
              <span>${activePlanet?.name || 'Planet'}</span>
              <span class="oc-sim-pill ${activePlanet?.type === 'moon' ? 'moon' : 'planet'}">${activePlanet?.type === 'moon' ? 'MOON' : 'PLANET'}</span>
              <span class="oc-sim-origin-coords">[${activePlanet?.coords || '1:1:1'}]</span>
              <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="6 9 12 15 18 9"></polyline></svg>
            </button>
            <div class="nexus-planet-dropdown-menu hidden oc-sim-origin-menu">
              ${dropdownRowsHtml}
            </div>
          </div>
        </div>
        <div class="oc-sim-header-right">
          <span class="oc-sim-iter-lbl">Simulations</span>
          <div class="oc-sim-seg" role="group" aria-label="Monte Carlo simulation runs">
            ${([20, 50, 100] as const).map((v) => `
              <button type="button" class="oc-sim-seg-btn ${activeIterations === v ? 'active' : ''}" data-iter="${v}" ${isSimulating ? 'disabled' : ''}>${v}x</button>
            `).join('')}
          </div>
          <button type="button" class="oc-sim-btn oc-sim-btn-xs oc-sim-btn-ghost oc-sim-close-btn" title="Close Simulator (Esc)">✕</button>
        </div>
      </div>

      <div class="oc-sim-wb-grid">
        <div class="oc-sim-wb-left">
          <div>
            <div class="oc-sim-fleet-header">
              <strong>Ship Selection</strong>
              ${renderTechWidget()}
            </div>
            <div class="oc-sim-fleet-grid">
              ${warshipCardsHtml}
              ${actionCellHtml}
            </div>
          </div>
          ${renderG1Telemetry()}
        </div>

        <div class="oc-sim-wb-right">
          <div class="oc-sim-kpi-row">
            <div class="oc-sim-kpi-c"><div class="oc-sim-kpi-l">Cleared</div><div class="oc-sim-kpi-v" id="oc-sim-kpi-v-cleared" style="color:${kpiClearedCol};">${kpiCleared}</div></div>
            <div class="oc-sim-kpi-c oc-sim-kpi-hoverable" id="oc-sim-kpi-fleet-losses"><div class="oc-sim-kpi-l">Fleet Losses</div><div class="oc-sim-kpi-v" id="oc-sim-kpi-v-losses" style="color:${kpiLossesCol};">${kpiLosses}</div></div>
            <div class="oc-sim-kpi-c"><div class="oc-sim-kpi-l">Fleet Survival</div><div class="oc-sim-kpi-v" id="oc-sim-kpi-v-survival" style="color:${kpiSurvivalCol};">${kpiSurvival}</div></div>
            <div class="oc-sim-kpi-c"><div class="oc-sim-kpi-l">Enemy Value</div><div class="oc-sim-kpi-v" id="oc-sim-kpi-v-enemy" style="color:${latestSummary ? '#fbbf24' : '#838b9b'};">${kpiEnemy}</div></div>
            <div class="oc-sim-kpi-c" title="${kpiDeutPctTitle}"><div class="oc-sim-kpi-l">Fuel Cost</div><div class="oc-sim-kpi-v" style="color:${kpiDeutPctCol};">${kpiDeutPct}</div></div>
            <div class="oc-sim-kpi-c oc-sim-kpi-hoverable ${kpiNetPulseCls}" id="oc-sim-kpi-net-profit" style="${kpiNetPulseStyle}"><div class="oc-sim-kpi-l">Est. Net Profit</div><div class="oc-sim-kpi-v-stack"><div class="oc-sim-kpi-v" id="oc-sim-kpi-v-net" style="color:${kpiNetCol};">${kpiNetVal}</div>${kpiNetSub ? `<div class="oc-sim-kpi-sub" id="oc-sim-kpi-sub-net">${kpiNetSub}</div>` : '<div class="oc-sim-kpi-sub" id="oc-sim-kpi-sub-net"></div>'}</div></div>
          </div>

          <div class="oc-sim-waves-wrap">
            <div class="oc-sim-waves-header">
              <div class="oc-sim-waves-header-left">
                <strong>Hostile Waves (${selectedWavesCount}/${waves.length})</strong>
                <span>Click wave to inspect ships & defense</span>
              </div>
              <div class="oc-sim-waves-header-actions">
                <button type="button" class="oc-sim-btn oc-sim-btn-xs" id="oc-sim-waves-all" ${isSimulating ? 'disabled' : ''}>All</button>
                <button type="button" class="oc-sim-btn oc-sim-btn-xs" id="oc-sim-waves-none" ${isSimulating ? 'disabled' : ''}>None</button>
              </div>
            </div>
            <div class="oc-sim-waves-box">
              ${wavesHtml}
            </div>
          </div>
        </div>
      </div>

      <div class="oc-sim-footer">
        <div class="oc-sim-footer-summary" id="oc-sim-footer-summary" title="Estimated flight + ${fleetHoldHours}h hold deuterium">
          <strong>${totalInputShips.toLocaleString()}</strong> ships · <strong>${formatAmount(fleetMsu)}</strong> MSU · <strong>${formatAmount(fleetDeut)}</strong> Deuterium Consumption${fleetHoldHours > 0 ? ` (${fleetHoldHours}h hold)` : ''}
        </div>
        <div class="oc-sim-footer-actions">
          <button type="button" class="oc-sim-btn oc-sim-btn-ghost" id="nexus-sim-cancel-btn">Close</button>
          <button type="button" class="oc-sim-btn oc-sim-btn-primary" id="nexus-sim-run-btn" ${totalInputShips === 0 || selectedWavesCount === 0 || isSimulating ? 'disabled' : ''}>
            ${isSimulating
              ? `<span class="oc-sim-spin dark"></span><span>Simulating Wave ${activeSimWaveNumber > 0 ? activeSimWaveNumber : ''}...</span>`
              : `<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg><span id="nexus-sim-run-label">Simulate ${selectedWavesCount} Wave${selectedWavesCount === 1 ? '' : 's'} (${activeIterations}x)</span>`}
          </button>
          <button type="button" class="oc-sim-btn oc-sim-btn-send" id="nexus-sim-send-fleet-btn" ${totalInputShips === 0 || isSimulating || (activePlanet && !activePlanet.isCurrent) ? 'disabled' : ''} title="${activePlanet && !activePlanet.isCurrent ? `Switch to ${String(activePlanet.name || '').replace(/"/g, '&quot;')} in OGame first to send this fleet` : 'Send selected fleet to this Anomaly via Fleet Dispatch'}">
            <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 2L11 13"></path><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>
            <span>Send Fleet to Anomaly</span>
          </button>
        </div>
      </div>
    `;

    wireEvents();

    const newStack = modal.querySelector<HTMLElement>('.oc-sim-waves-box');
    if (newStack && prevScrollTop > 0) newStack.scrollTop = prevScrollTop;
    if (activeSimWaveNumber >= 0) {
      const activeCard = modal.querySelector(`.oc-sim-w-item[data-wave-num="${activeSimWaveNumber}"]`);
      activeCard?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  };

  const wireEvents = () => {
    // Close buttons
    modal.querySelector('.oc-sim-close-btn')?.addEventListener('click', closeAnomalyWaveSimModal);
    modal.querySelector('#nexus-sim-cancel-btn')?.addEventListener('click', closeAnomalyWaveSimModal);

    // Custom planet dropdown toggle
    const triggerCard = modal.querySelector<HTMLElement>('#oc-sim-origin-trigger');
    const menuEl = modal.querySelector<HTMLElement>('.oc-sim-origin-menu');

    triggerCard?.addEventListener('click', (e) => {
      e.stopPropagation();
      menuEl?.classList.toggle('hidden');
    });

    // Custom dropdown item selection (planet or moon clicked on same line)
    modal.querySelectorAll<HTMLElement>('.nexus-dropdown-item[data-planet-id]').forEach((item) => {
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        const pId = item.dataset.planetId;
        if (pId) {
          activePlanetId = pId;
          menuEl?.classList.add('hidden');
          render();
        }
      });
    });

    // Close custom dropdown & unpinned tech popover on click outside
    const handleOutsideClick = (e: MouseEvent) => {
      if (menuEl && !menuEl.classList.contains('hidden')) {
        if (!triggerCard?.contains(e.target as Node) && !menuEl.contains(e.target as Node)) {
          menuEl.classList.add('hidden');
        }
      }
      const techAnchor = modal.querySelector<HTMLElement>('#oc-sim-tech-anchor');
      if (techPopoverPinned && techAnchor && !techAnchor.contains(e.target as Node)) {
        techPopoverPinned = false;
        techPopoverOpen = false;
        modal.querySelector('#oc-sim-tech-popover')?.classList.remove('open');
        modal.querySelector('#oc-sim-tech-trigger')?.classList.remove('open');
      }
    };
    document.addEventListener('click', handleOutsideClick);

    // T2 Combat Technologies popover (hover to inspect, click to pin & edit)
    const techAnchor = modal.querySelector<HTMLElement>('#oc-sim-tech-anchor');
    const techTrigger = modal.querySelector<HTMLElement>('#oc-sim-tech-trigger');
    const techPopover = modal.querySelector<HTMLElement>('#oc-sim-tech-popover');
    techAnchor?.addEventListener('mouseenter', () => {
      if (!techPopoverOpen) {
        techPopoverOpen = true;
        techPopover?.classList.add('open');
        techTrigger?.classList.add('open');
      }
    });
    techAnchor?.addEventListener('mouseleave', () => {
      if (!techPopoverPinned) {
        techPopoverOpen = false;
        techPopover?.classList.remove('open');
        techTrigger?.classList.remove('open');
      }
    });
    techTrigger?.addEventListener('click', (e) => {
      e.stopPropagation();
      techPopoverPinned = !techPopoverPinned;
      techPopoverOpen = techPopoverPinned;
      techPopover?.classList.toggle('open', techPopoverOpen);
      techTrigger.classList.toggle('open', techPopoverOpen);
    });

    const techDescs: Record<'weapons' | 'shielding' | 'armour', string> = {
      weapons: 'Firepower',
      shielding: 'Shields',
      armour: 'Hull'
    };
    const syncTechUi = (k: 'weapons' | 'shielding' | 'armour') => {
      const pv = profile[k];
      const ev = enemyTechs[k];
      const d = pv - ev;
      const pMult = 1 + pv * 0.1;
      const eMult = 1 + ev * 0.1;
      const pct = Math.round((pMult / (pMult + eMult)) * 100);
      const fill = modal.querySelector<HTMLElement>(`[data-tug-fill="${k}"]`);
      const tp = modal.querySelector<HTMLElement>(`[data-tp-lbl="${k}"]`);
      const td = modal.querySelector<HTMLElement>(`[data-td-lbl="${k}"]`);
      const te = modal.querySelector<HTMLElement>(`[data-te-lbl="${k}"]`);
      const pipVal = modal.querySelector<HTMLElement>(`[data-t2-pip-val="${k}"]`);
      const pipDot = modal.querySelector<HTMLElement>(`[data-t2-pip="${k}"] .oc-sim-t2-dot`);
      if (fill) fill.style.width = `${pct}%`;
      if (tp) tp.textContent = `+${pv * 10}% ${techDescs[k]}`;
      if (te) te.textContent = `+${ev * 10}%`;
      if (td) {
        td.textContent = `${d > 0 ? '+' : ''}${d * 10}% delta`;
        td.style.color = d < 0 ? '#f87171' : d > 0 ? '#34d399' : '#a3aab8';
      }
      if (pipVal) pipVal.textContent = d > 0 ? `+${d}` : `${d}`;
      if (pipDot) pipDot.style.background = d < 0 ? '#f87171' : d > 0 ? '#34d399' : '#838b9b';
    };

    modal.querySelectorAll<HTMLInputElement>('.oc-sim-tech-in').forEach((inp) => {
      inp.addEventListener('input', (e) => {
        const target = e.target as HTMLInputElement;
        const side = target.dataset.side;
        const tech = target.dataset.tech as 'weapons' | 'shielding' | 'armour';
        if (!tech) return;
        const val = Math.max(0, Math.min(40, cleanNumber(target.value)));
        techPopoverPinned = true;
        techPopoverOpen = true;

        if (side === 'player') {
          profile[tech] = val;
          try {
            localStorage.setItem(STORAGE_KEY_PLAYER_TECHS, JSON.stringify({
              weapons: profile.weapons,
              shielding: profile.shielding,
              armour: profile.armour,
              hyperspaceTech: profile.hyperspaceTech
            }));
          } catch {
            // Ignore
          }
        } else if (side === 'enemy') {
          enemyTechs[tech] = val;
          waves.forEach((w) => {
            w.techs = { ...enemyTechs };
          });
          try {
            localStorage.setItem(STORAGE_KEY_ENEMY_TECHS, JSON.stringify(enemyTechs));
          } catch {
            // Ignore
          }
        }
        latestSummary = null;
        simulatedResults = [];
        syncTechUi(tech);
      });
    });

    modal.querySelector('#oc-sim-tech-reset')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        localStorage.removeItem(STORAGE_KEY_PLAYER_TECHS);
        localStorage.removeItem(STORAGE_KEY_ENEMY_TECHS);
      } catch {
        // Ignore
      }
      const freshProfile = await getPlayerCombatProfile();
      profile.weapons = freshProfile.weapons;
      profile.shielding = freshProfile.shielding;
      profile.armour = freshProfile.armour;
      profile.hyperspaceTech = freshProfile.hyperspaceTech;
      const freshWaves = extractAnomalyCombatWaves(missionEl, missionData.id, missionData.level, coordsStr);
      const resetEnemyTechs = freshWaves[0]?.techs || defaultEnemyTechs;
      enemyTechs.weapons = resetEnemyTechs.weapons;
      enemyTechs.shielding = resetEnemyTechs.shielding;
      enemyTechs.armour = resetEnemyTechs.armour;
      waves.forEach((w) => {
        w.techs = { ...enemyTechs };
      });
      latestSummary = null;
      simulatedResults = [];
      techPopoverPinned = true;
      techPopoverOpen = true;
      render();
    });

    // Simulations segmented control (20x / 50x / 100x)
    modal.querySelectorAll<HTMLButtonElement>('[data-iter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (isSimulating) return;
        const val = parseInt(btn.dataset.iter || '100', 10);
        if (!isNaN(val)) {
          activeIterations = val;
          try {
            localStorage.setItem(STORAGE_KEY_ITERATIONS, String(activeIterations));
          } catch {
            // Ignore
          }
          render();
        }
      });
    });

    // Fill individual ship max from active planet/moon
    modal.querySelectorAll<HTMLButtonElement>('[data-fill-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (isSimulating) return;
        const id = parseInt(btn.dataset.fillId || '0', 10) as SimWarshipId;
        const amt = parseInt(btn.dataset.fillAmt || '0', 10);
        if (SIM_WARSHIP_IDS.includes(id) && amt > 0) {
          activeWarships[id] = amt;
          persistFleet();
          latestSummary = null;
          simulatedResults = [];
          render();
        }
      });
    });

    // Stationed Ships hover tooltip (shows ships stationed at this anomaly)
    const stationedTrigger = modal.querySelector<HTMLElement>('#oc-sim-stationed-trigger');
    stationedTrigger?.addEventListener('mouseenter', showStationedTooltip);
    stationedTrigger?.addEventListener('mousemove', showStationedTooltip);
    stationedTrigger?.addEventListener('mouseleave', hideChartTooltip);

    // Cell 12 Fleet Controls: Load All & Clear All
    modal.querySelector('#oc-sim-load-all')?.addEventListener('click', () => {
      if (isSimulating) return;
      const currentSelected = planetsList.find((p) => p.id === activePlanetId) || planetsList[0];
      if (currentSelected) {
        const shipMap = currentSelected.ships as Record<number, number>;
        SIM_WARSHIP_IDS.forEach((id) => {
          activeWarships[id] = shipMap[id] || 0;
        });
        persistFleet();
        latestSummary = null;
        simulatedResults = [];
        render();
      }
    });

    modal.querySelector('#oc-sim-clear-all')?.addEventListener('click', () => {
      if (isSimulating) return;
      SIM_WARSHIP_IDS.forEach((id) => {
        activeWarships[id] = 0;
      });
      persistFleet();
      latestSummary = null;
      simulatedResults = [];
      render();
    });

    // Ship quantity inputs
    modal.querySelectorAll<HTMLInputElement>('.oc-sim-num-in[data-id]').forEach((inp) => {
      inp.addEventListener('input', (e) => {
        const target = e.target as HTMLInputElement;
        const id = parseInt(target.dataset.id || '0', 10) as SimWarshipId;
        const val = cleanNumber(target.value);
        if (SIM_WARSHIP_IDS.includes(id)) {
          activeWarships[id] = val;
          persistFleet();
          updateSummaryPill();

          const cell = target.closest('.oc-sim-ship-cell');
          if (cell) {
            cell.classList.toggle('active', val > 0);
            target.classList.toggle('nz', val > 0);
            const activeOrigin = planetsList.find((p) => p.id === activePlanetId) || planetsList[0];
            const avail = (activeOrigin?.ships as Record<number, number> | undefined)?.[id] || 0;
            const pct = avail > 0 ? Math.min(100, Math.round((val / avail) * 100)) : (val > 0 ? 100 : 0);
            const fill = cell.querySelector<HTMLElement>('.oc-sim-stock-bar-fill');
            if (fill) fill.style.width = `${pct}%`;
          }
        }
      });
    });

    // Quick +1k / 0 buttons
    modal.querySelectorAll<HTMLButtonElement>('[data-action][data-id]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        if (isSimulating) return;
        const target = e.currentTarget as HTMLButtonElement;
        const action = target.dataset.action;
        const id = parseInt(target.dataset.id || '0', 10) as SimWarshipId;
        const val = parseInt(target.dataset.val || '0', 10);
        if (SIM_WARSHIP_IDS.includes(id)) {
          if (action === 'add') activeWarships[id] = (activeWarships[id] || 0) + val;
          else if (action === 'set') activeWarships[id] = val;
          persistFleet();
          latestSummary = null;
          simulatedResults = [];
          render();
        }
      });
    });

    // Wave selection checkboxes
    modal.querySelectorAll<HTMLInputElement>('.oc-sim-cb[data-wave-num]').forEach((cb) => {
      cb.addEventListener('click', (e) => e.stopPropagation());
      cb.addEventListener('change', (e) => {
        if (isSimulating) return;
        const input = e.currentTarget as HTMLInputElement;
        const waveNum = parseInt(input.dataset.waveNum || '0', 10);
        if (!waveNum) return;
        if (input.checked) selectedWaveNumbers.add(waveNum);
        else selectedWaveNumbers.delete(waveNum);
        latestSummary = null;
        simulatedResults = [];
        render();
      });
    });

    modal.querySelector('#oc-sim-waves-all')?.addEventListener('click', () => {
      if (isSimulating) return;
      waves.forEach((w) => selectedWaveNumbers.add(w.waveNumber));
      latestSummary = null;
      simulatedResults = [];
      render();
    });

    modal.querySelector('#oc-sim-waves-none')?.addEventListener('click', () => {
      if (isSimulating) return;
      selectedWaveNumbers.clear();
      latestSummary = null;
      simulatedResults = [];
      render();
    });

    // Single-open smooth click-to-expand accordion (no DOM rebuild so CSS transition plays smoothly)
    modal.querySelectorAll<HTMLElement>('[data-wtoggle]').forEach((summary) => {
      summary.addEventListener('click', () => {
        const wNum = parseInt(summary.dataset.wtoggle || '0', 10);
        if (!wNum) return;
        expandedWaveNumber = expandedWaveNumber === wNum ? null : wNum;
        modal.querySelectorAll<HTMLElement>('.oc-sim-w-item[data-wave-num]').forEach((item) => {
          item.classList.toggle('expanded', parseInt(item.dataset.waveNum || '0', 10) === expandedWaveNumber);
        });
      });
    });

    // Wave Analysis chart tabs (Enemies / You)
    modal.querySelectorAll<HTMLButtonElement>('[data-chart-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.chartTab as 'enemies' | 'you';
        if (tab && tab !== activeChartTab) {
          activeChartTab = tab;
          render();
        }
      });
    });

    // Total Fleet Losses & Net Profit KPI hover tooltips
    const kpiLosses = modal.querySelector<HTMLElement>('#oc-sim-kpi-fleet-losses');
    kpiLosses?.addEventListener('mouseenter', showTotalLossesTooltip);
    kpiLosses?.addEventListener('mousemove', showTotalLossesTooltip);
    kpiLosses?.addEventListener('mouseleave', hideChartTooltip);

    const kpiNetEl = modal.querySelector<HTMLElement>('#oc-sim-kpi-net-profit');
    kpiNetEl?.addEventListener('mouseenter', showNetProfitTooltip);
    kpiNetEl?.addEventListener('mousemove', showNetProfitTooltip);
    kpiNetEl?.addEventListener('mouseleave', hideChartTooltip);

    if (kpiAnimRaf !== null) {
      cancelAnimationFrame(kpiAnimRaf);
      kpiAnimRaf = null;
    }
    if (latestSummary && simJustFinishedWave >= 0) {
      const targetCleared = latestSummary.wavesCleared;
      const targetTotal = latestSummary.totalWaves;
      const targetLosses = latestSummary.totalAttackerLossMsu;
      const targetEnemy = latestSummary.totalDefenderLossMsu;
      const targetFleetMsu = computeFleetMsu(activeWarships);
      const targetSurvivingMsu = computeFleetMsu(latestSummary.finalSurvivingShips || {});
      const targetSurvival = targetFleetMsu > 0 ? Math.min(100, Math.max(0, Math.round((targetSurvivingMsu / targetFleetMsu) * 100))) : 0;
      const deutMsu = computeFooterDeut().deut * 3.0;
      const earnedMsu = remainingPoolMsu > 0 ? fullRewardPoolMsu * (targetCleared / allAnomalyWavesCount) : 0;
      const targetNet = remainingPoolMsu > 0 ? earnedMsu - targetLosses - deutMsu : 0;
      const from = prevKpiVals ?? { cleared: 0, losses: 0, survival: 100, enemy: 0, net: remainingPoolMsu > 0 ? -deutMsu : 0 };
      const elCleared = modal.querySelector<HTMLElement>('#oc-sim-kpi-v-cleared');
      const elLosses = modal.querySelector<HTMLElement>('#oc-sim-kpi-v-losses');
      const elSurvival = modal.querySelector<HTMLElement>('#oc-sim-kpi-v-survival');
      const elEnemy = modal.querySelector<HTMLElement>('#oc-sim-kpi-v-enemy');
      const elNet = modal.querySelector<HTMLElement>('#oc-sim-kpi-v-net');
      const elNetSub = modal.querySelector<HTMLElement>('#oc-sim-kpi-sub-net');
      const start = performance.now();
      const duration = 280;
      const step = (now: number) => {
        const t = Math.min(1, (now - start) / duration);
        const e = 1 - Math.pow(1 - t, 3);
        const c = Math.round(from.cleared + (targetCleared - from.cleared) * e);
        const l = from.losses + (targetLosses - from.losses) * e;
        const s = Math.round(from.survival + (targetSurvival - from.survival) * e);
        const en = from.enemy + (targetEnemy - from.enemy) * e;
        const net = from.net + (targetNet - from.net) * e;
        if (elCleared) elCleared.textContent = `${c}/${targetTotal}`;
        if (elLosses) elLosses.textContent = l > 0.05 ? `-${formatAmount1(l)}` : '0.0';
        if (elSurvival) elSurvival.textContent = `${s}%`;
        if (elEnemy) elEnemy.textContent = en > 0.05 ? `-${formatAmount1(en)}` : '0.0';
        if (remainingPoolMsu > 0) {
          const pct = (net / remainingPoolMsu) * 100;
          if (elNet) elNet.textContent = `${net > 0.05 ? '+' : net < -0.05 ? '-' : ''}${formatAmount1(Math.abs(net))}`;
          if (elNetSub) elNetSub.textContent = `${pct.toFixed(1)}% kept`;
          if (kpiNetEl) kpiNetEl.style.setProperty('--oc-net-rgb', getNetProfitRgb(pct));
        }
        if (t < 1) {
          kpiAnimRaf = requestAnimationFrame(step);
        } else {
          kpiAnimRaf = null;
        }
      };
      kpiAnimRaf = requestAnimationFrame(step);
      prevKpiVals = { cleared: targetCleared, losses: targetLosses, survival: targetSurvival, enemy: targetEnemy, net: targetNet };
    } else if (!latestSummary) {
      prevKpiVals = null;
    }

    // Chart-only hover tooltips (synced highlight on wave row)
    modal.querySelectorAll<SVGRectElement>('[data-chart-hover-wave]').forEach((rect) => {
      const wNum = parseInt(rect.getAttribute('data-chart-hover-wave') || '0', 10);
      if (!wNum) return;
      rect.addEventListener('mouseenter', (e) => {
        chartHoverWaveNum = wNum;
        modal.querySelectorAll<HTMLElement>('.oc-sim-w-item[data-wave-num]').forEach((item) => {
          item.classList.toggle('chart-focus', parseInt(item.dataset.waveNum || '0', 10) === wNum);
        });
        showChartTooltip(wNum, e as unknown as MouseEvent);
      });
      rect.addEventListener('mousemove', (e) => showChartTooltip(wNum, e as unknown as MouseEvent));
      rect.addEventListener('mouseleave', () => {
        chartHoverWaveNum = null;
        modal.querySelectorAll<HTMLElement>('.oc-sim-w-item[data-wave-num]').forEach((item) => {
          item.classList.remove('chart-focus');
        });
        hideChartTooltip();
      });
    });

    // Mouse-following hover for ship lifeform bonuses
    modal.querySelectorAll<HTMLElement>('.nexus-sim-ship-bonus-trigger').forEach((triggerEl) => {
      const sid = parseInt(triggerEl.getAttribute('data-ship-id') || '0', 10);
      const meta = getShipMetadata(sid);
      triggerEl.addEventListener('mouseenter', (e) => {
        showShipBonusTooltip(e, sid, meta.name, meta.iconAttr, lfBonuses.byShipId[sid]);
      });
      triggerEl.addEventListener('mousemove', (e) => {
        if (activeShipBonusTooltip) positionShipBonusTooltip(e, activeShipBonusTooltip);
      });
      triggerEl.addEventListener('mouseleave', hideShipBonusTooltip);
    });

    // Run simulation
    modal.querySelector('#nexus-sim-run-btn')?.addEventListener('click', () => {
      executeSimulation();
    });

    // Send fleet to Anomaly via Fleet Dispatch (active planet/moon only, zero cp= switching)
    modal.querySelector('#nexus-sim-send-fleet-btn')?.addEventListener('click', () => {
      const activeOrigin = planetsList.find((p) => p.id === activePlanetId) || planetsList[0];
      if (activeOrigin && !activeOrigin.isCurrent) return;
      const totalInput = Object.values(activeWarships).reduce((a, b) => a + b, 0);
      if (totalInput === 0 || isSimulating) return;

      const selectedShips: Record<number, number> = {};
      for (const [sId, amt] of Object.entries(activeWarships)) {
        if (amt > 0) selectedShips[Number(sId)] = amt;
      }
      if (Object.keys(selectedShips).length === 0) return;

      persistFleet();

      const sendBtn = modal.querySelector<HTMLButtonElement>('#nexus-sim-send-fleet-btn');
      if (sendBtn) {
        sendBtn.innerHTML = `<span class="oc-sim-spin"></span><span>Dispatching Fleet...</span>`;
        sendBtn.disabled = true;
      }

      const targetCoords = {
        galaxy: missionData.galaxy,
        system: missionData.system,
        position: missionData.position
      };

      const elapsedSinceOpenSeconds = Math.max(0, Math.round((Date.now() - modalOpenedAtMs) / 1000));
      const liveWaves = elapsedSinceOpenSeconds > 0
        ? waves.map((w) => (
            typeof w.arrivalSeconds === 'number' && w.arrivalSeconds > 0
              ? { ...w, arrivalSeconds: Math.max(0, w.arrivalSeconds - elapsedSinceOpenSeconds) }
              : w
          ))
        : waves;
      const freshDespawnSeconds = extractAnomalyDespawnSeconds(missionEl, missionData.id);
      const liveDespawnSeconds =
        typeof freshDespawnSeconds === 'number' && freshDespawnSeconds > 0
          ? freshDespawnSeconds
          : (missionDespawnSeconds > 0 ? Math.max(0, missionDespawnSeconds - elapsedSinceOpenSeconds) : 0);
      const maxAllWaveSeconds = liveWaves.reduce(
        (maxS, w) => Math.max(maxS, parseWaveDurationSeconds(w)),
        0
      );
      const anomalyDurationSeconds = Math.max(liveDespawnSeconds, maxAllWaveSeconds);
      const chosenHoldTime = computeRecommendedHoldTime(
        liveWaves,
        selectedWaveNumbers,
        computeActiveFlightSeconds() / 3600,
        liveDespawnSeconds
      );
      dispatchMultiFleetToAnomaly(targetCoords, selectedShips, chosenHoldTime, anomalyDurationSeconds);
    });
  };

  const persistFleet = () => {
    try {
      localStorage.setItem(missionFleetStorageKey, JSON.stringify(activeWarships));
    } catch {
      // Ignore
    }
  };

  const updateSummaryPill = () => {
    const totalInputShips = Object.values(activeWarships).reduce((a, b) => a + b, 0);
    const selectedWavesCount = waves.filter((w) => selectedWaveNumbers.has(w.waveNumber)).length;
    const fleetMsu = computeFleetMsu(activeWarships);
    const { deut: fleetDeut, holdHours: fleetHoldHours } = computeFooterDeut();
    const summaryEl = modal.querySelector('#oc-sim-footer-summary');
    if (summaryEl) {
      summaryEl.setAttribute('title', `Estimated flight + ${fleetHoldHours}h hold deuterium`);
      summaryEl.innerHTML = `<strong>${totalInputShips.toLocaleString()}</strong> ships · <strong>${formatAmount(fleetMsu)}</strong> MSU · <strong>${formatAmount(fleetDeut)}</strong> Deuterium Consumption${fleetHoldHours > 0 ? ` (${fleetHoldHours}h hold)` : ''}`;
    }
    const runBtn = modal.querySelector<HTMLButtonElement>('#nexus-sim-run-btn');
    if (runBtn && !isSimulating) {
      runBtn.disabled = totalInputShips === 0 || selectedWavesCount === 0;
    }
    const sendFleetBtn = modal.querySelector<HTMLButtonElement>('#nexus-sim-send-fleet-btn');
    const activeOrigin = planetsList.find((p) => p.id === activePlanetId) || planetsList[0];
    const isOtherPlanet = !!(activeOrigin && !activeOrigin.isCurrent);
    if (sendFleetBtn && !isSimulating) {
      sendFleetBtn.disabled = totalInputShips === 0 || isOtherPlanet;
    }
  };

  /**
   * Sequential multi-wave simulation across ONLY the selected waves,
   * with surviving ships advancing sequentially from each selected wave to the next!
   */
  const executeSimulation = async () => {
    const totalInputShips = Object.values(activeWarships).reduce((a, b) => a + b, 0);
    const wavesToSimulate = waves.filter((w) => selectedWaveNumbers.has(w.waveNumber));
    if (totalInputShips === 0 || wavesToSimulate.length === 0 || isSimulating) return;

    isSimulating = true;
    simulatedResults = [];
    latestSummary = null;
    prevKpiVals = null;
    simDoneWaveNumbers = new Set();
    simJustFinishedWave = -1;
    activeSimWaveNumber = -1;
    render();

    let currentFleet: Record<number, number> = { ...activeWarships };
    let defeatedAtWave: number | null = null;
    let totalAttackerLossMsu = 0;
    let totalDefenderLossMsu = 0;
    let totalDebrisMsu = 0;
    let totalReaperHarvestMsu = 0;

    const targetCoords = {
      galaxy: missionData.galaxy || 1,
      system: missionData.system || 1,
      position: missionData.position || 1
    };

    for (let i = 0; i < wavesToSimulate.length; i++) {
      const wave = wavesToSimulate[i];
      activeSimWaveNumber = wave.waveNumber;
      render();

      await new Promise((r) => setTimeout(r, 320));

      const initialShipCount = Object.values(currentFleet).reduce((a, b) => a + b, 0);

      if (initialShipCount <= 0 || defeatedAtWave !== null) {
        simulatedResults.push({
          waveNumber: wave.waveNumber,
          winRateAtk: 0,
          winRateDef: 100,
          winRateDraw: 0,
          avgRounds: 0,
          outcome: 'unreached',
          initialAttackerShips: { ...currentFleet },
          remainingAttackerShips: {},
          lostAttackerShips: {},
          lostDefenderShips: {},
          attackerLossMsu: 0,
          defenderLossMsu: 0,
          debrisMsu: 0,
          reaperHarvestMsu: 0,
          totalInitialShips: 0,
          totalRemainingShips: 0
        });
        simDoneWaveNumbers.add(wave.waveNumber);
        simJustFinishedWave = wave.waveNumber;
        continue;
      }

      const res = simulateSingleWave(
        wave,
        currentFleet,
        profile,
        activeIterations,
        targetCoords,
        lfBonuses,
        serverDebris.debrisFactor,
        serverDebris.deuteriumInDebris
      );
      simulatedResults.push(res);

      totalAttackerLossMsu += res.attackerLossMsu;
      totalDefenderLossMsu += res.defenderLossMsu;
      totalDebrisMsu += res.debrisMsu;
      totalReaperHarvestMsu += res.reaperHarvestMsu;

      currentFleet = { ...res.remainingAttackerShips };

      if (res.outcome === 'defeat' && defeatedAtWave === null) {
        defeatedAtWave = wave.waveNumber;
      }

      const wavesClearedSoFar = simulatedResults.filter((w) => w.outcome === 'victory').length;
      const survivingCountSoFar = Object.values(currentFleet).reduce((a, b) => a + b, 0);
      latestSummary = {
        wavesCleared: wavesClearedSoFar,
        totalWaves: wavesToSimulate.length,
        allCleared: wavesClearedSoFar === wavesToSimulate.length && defeatedAtWave === null,
        defeatedAtWave,
        totalAttackerLossMsu,
        totalDefenderLossMsu,
        totalDebrisMsu,
        totalReaperHarvestMsu,
        finalSurvivingShips: { ...currentFleet },
        totalFinalSurvivingCount: survivingCountSoFar,
        waveResults: [...simulatedResults]
      };

      simDoneWaveNumbers.add(wave.waveNumber);
      simJustFinishedWave = wave.waveNumber;
      render();
    }

    activeSimWaveNumber = -1;
    const wavesCleared = simulatedResults.filter((w) => w.outcome === 'victory').length;
    const totalFinalSurvivingCount = Object.values(currentFleet).reduce((a, b) => a + b, 0);

    latestSummary = {
      wavesCleared,
      totalWaves: wavesToSimulate.length,
      allCleared: wavesCleared === wavesToSimulate.length && defeatedAtWave === null,
      defeatedAtWave,
      totalAttackerLossMsu,
      totalDefenderLossMsu,
      totalDebrisMsu,
      totalReaperHarvestMsu,
      finalSurvivingShips: currentFleet,
      totalFinalSurvivingCount,
      waveResults: simulatedResults
    };

    isSimulating = false;
    simJustFinishedWave = -1;
    render();
  };

  // Keyboard shortcut listener
  const handleKeydown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      closeAnomalyWaveSimModal();
    } else if (e.key === 'Enter' && !e.shiftKey && (e.target as HTMLElement).tagName !== 'TEXTAREA') {
      executeSimulation();
    }
  };

  overlay.appendChild(modal);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) {
      closeAnomalyWaveSimModal();
    }
  });

  document.addEventListener('keydown', handleKeydown);
  (overlay as any)._keydownHandler = handleKeydown;

  document.body.appendChild(overlay);
  activeModalOverlay = overlay;

  render();
}

/**
 * Closes the active wave simulator modal.
 */
export function closeAnomalyWaveSimModal(): void {
  hideWaveInspectTooltip();
  hideShipBonusTooltip();
  hideChartTooltip();
  if (activeModalOverlay) {
    if ((activeModalOverlay as any)._keydownHandler) {
      document.removeEventListener('keydown', (activeModalOverlay as any)._keydownHandler);
    }
    activeModalOverlay.remove();
    activeModalOverlay = null;
  }
}
