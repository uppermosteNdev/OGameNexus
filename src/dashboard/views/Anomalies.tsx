import React, { useState, useMemo, useEffect } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, AnomalyMission, AnomalyWaveReceipt, CombatReport, ScannedAnomalyRecord } from '../../db';
import { SHIP_DATA } from '../../db/staticData';
import { getCombatPlayerAndEnemyLosses, recalculateAllAnomalyMissionLosses } from '../../utils/anomalyCombat';
import './Anomalies.css';
import { cleanUniverseId, isSameUniverse } from '../../utils/universe';
import { calculateLithiumProduction } from '../../utils/amortizationCalc';
import { stripLegacyBakedShipCosts as getRawWaveResources, SHIP_MSU_MAP } from '../../utils/orionShipResolver';
import { calculateGameplayInvestments } from '../../utils/gameplayInvestments';
import {
  OrionPlaystyleFilter,
  solveOptimalCutoffEStar,
  evaluateMaxResultsCurve,
  evaluateConcurrentSlotsNeeded,
  aggregateNormalizedMissionTypes
} from '../../utils/orionScanOptimizer';
import {
  Info,
  Sparkles,
  Swords,
  Truck,
  ShieldAlert,
  Award,
  TrendingUp,
  AlertTriangle,
  ChevronRight,
  X,
  Calendar,
  Compass,
  Zap,
  Crosshair,
  Layers,
  Flame,
  Check,
  CheckCircle2,
  Hourglass,
  Clock,
  Activity,
  Database,
  Ship,
  Star,
  BatteryCharging,
  RefreshCw
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer
} from 'recharts';

function formatNumber(num: number | undefined): string {
  if (num === undefined || isNaN(num)) return '0';
  if (Math.abs(num) >= 1_000_000_000) return (num / 1_000_000_000).toFixed(1) + 'B';
  if (Math.abs(num) >= 1_000_000) return (num / 1_000_000).toFixed(1) + 'M';
  if (Math.abs(num) >= 1_000) return (num / 1_000).toFixed(1) + 'K';
  return Math.round(num).toLocaleString();
}

function formatDate(ts: number | undefined): string {
  if (!ts) return '-';
  const d = new Date(ts > 1_000_000_000_000 ? ts : ts * 1000);
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function isMissionEffectivelyCompleted(m: AnomalyMission, nowSec: number): boolean {
  if (m.status === 'completed') return true;
  if (m.despawnTimestamp && nowSec >= m.despawnTimestamp) return true;
  return false;
}

function findMatchingScanDurationSec(
  m: AnomalyMission,
  scans: ScannedAnomalyRecord[]
): number | null {
  if (!m.coords || scans.length === 0) return null;
  const cleanTarget = m.coords.replace(/[\[\]\s]/g, '');
  if (!cleanTarget) return null;
  const mCreatedMs = toMs(m.createdAt);

  let best: ScannedAnomalyRecord | null = null;
  let bestScore = Infinity;

  for (const s of scans) {
    if (!s.durationSeconds || s.durationSeconds <= 0) continue;
    if (m.universe && s.universe && !isSameUniverse(s.universe, m.universe)) continue;
    const scanTarget = (s.targetCoords || '').replace(/[\[\]\s]/g, '');
    if (scanTarget !== cleanTarget) continue;
    if (m.level > 0 && s.level > 0 && m.level !== s.level) continue;
    if (m.totalWaves > 0 && s.waves > 0 && m.totalWaves !== s.waves) continue;

    const scanMs = toMs(s.scannedAt);
    const diff = mCreatedMs > 0 && scanMs > 0 ? Math.abs(mCreatedMs - scanMs) : 0;
    if (diff < bestScore) {
      bestScore = diff;
      best = s;
    }
  }
  return best ? best.durationSeconds : null;
}

function getMissionProgressPct(
  m: AnomalyMission,
  nowSec: number,
  isCompleted: boolean,
  scanDurationSec: number | null
): number | null {
  if (isCompleted) return null;
  const rawEnd = m.despawnTimestamp || 0;
  const endSec = rawEnd > 1_000_000_000_000 ? Math.floor(rawEnd / 1000) : rawEnd;
  const remSec = endSec > 0 ? endSec - nowSec : 0;

  // Prefer timezone-immune scanner durationSeconds when available
  if (scanDurationSec && scanDurationSec > 0 && endSec > 0 && remSec <= scanDurationSec + 300) {
    const pct = ((scanDurationSec - Math.max(0, remSec)) / scanDurationSec) * 100;
    return Math.max(0, Math.min(100, Math.round(pct)));
  }

  // Fallback: spawnedTimestamp -> despawnTimestamp (true UTC once normalized via .OGameClock)
  const rawStart = m.spawnedTimestamp || (m.createdAt ? Math.floor(toMs(m.createdAt) / 1000) : 0);
  const startSec = rawStart > 1_000_000_000_000 ? Math.floor(rawStart / 1000) : rawStart;
  if (!startSec || !endSec || endSec <= startSec) return null;
  const pct = ((nowSec - startSec) / (endSec - startSec)) * 100;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

const LIVE_PARTICLE_COUNT = 9;

function formatRemainingDuration(secondsLeft: number): string {
  if (secondsLeft <= 0) return '<1m';
  const totalMins = Math.ceil(secondsLeft / 60);
  const days = Math.floor(totalMins / (60 * 24));
  const hours = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return `${Math.max(1, mins)}m`;
}

function formatYAxis(value: number): string {
  const absValue = Math.abs(value);
  if (absValue >= 1e12) return (value / 1e12).toFixed(1).replace(/\.0$/, '') + 'T';
  if (absValue >= 1e9) return (value / 1e9).toFixed(1).replace(/\.0$/, '') + 'B';
  if (absValue >= 1e6) return (value / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  if (absValue >= 1e3) return (value / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
  return value.toString();
}

const toLocaleDateKey = (date: Date): string => {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

function getMissionDate(m: AnomalyMission): Date {
  const ts = m.createdAt || m.spawnedTimestamp || Date.now();
  return new Date(ts > 1_000_000_000_000 ? ts : ts * 1000);
}

function toMs(ts: number | undefined): number {
  if (!ts) return 0;
  return ts > 1_000_000_000_000 ? ts : ts * 1000;
}

function getShipIconUrl(shipName: string): string {
  const slug = shipName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
  return `/icons/ships/${slug}-large.jpg`;
}

function matchCombatsToWaves(
  waves: AnomalyWaveReceipt[],
  linkedCombats: (CombatReport | undefined)[],
  waveArrivalTimes?: Record<number, number>
): { byWave: Map<number, CombatReport[]>; unmatched: CombatReport[] } {
  const byWave = new Map<number, CombatReport[]>();
  const valid = linkedCombats
    .filter((c): c is CombatReport => Boolean(c))
    .sort((a, b) => toMs(a.timestamp) - toMs(b.timestamp));

  if (valid.length === 0) return { byWave, unmatched: [] };
  if (waves.length === 0) return { byWave, unmatched: valid };

  const sortedWaves = [...waves].sort((a, b) => a.waveNumber - b.waveNumber);
  const assignedCombats = new Set<number>();
  const assignedWaves = new Set<number>();

  const assign = (cIdx: number, waveNum: number) => {
    assignedCombats.add(cIdx);
    assignedWaves.add(waveNum);
    const list = byWave.get(waveNum) || [];
    list.push(valid[cIdx]);
    byWave.set(waveNum, list);
  };

  // Pass 1: Exact hit-time match (±180s) against recorded waveArrivalTimes (handles skipped waves)
  if (waveArrivalTimes && Object.keys(waveArrivalTimes).length > 0) {
    const HIT_TOLERANCE_MS = 180 * 1000;
    const candidates: { cIdx: number; waveNum: number; diff: number }[] = [];

    valid.forEach((combat, cIdx) => {
      const cMs = toMs(combat.timestamp);
      if (cMs <= 0) return;
      for (const w of sortedWaves) {
        const hitMs = toMs(waveArrivalTimes[w.waveNumber]);
        if (hitMs <= 0) continue;
        const diff = Math.abs(cMs - hitMs);
        if (diff <= HIT_TOLERANCE_MS) {
          candidates.push({ cIdx, waveNum: w.waveNumber, diff });
        }
      }
    });

    candidates.sort((a, b) => a.diff - b.diff);
    for (const cand of candidates) {
      if (!assignedCombats.has(cand.cIdx) && !assignedWaves.has(cand.waveNum)) {
        assign(cand.cIdx, cand.waveNum);
      }
    }
  }

  // Pass 2: 1-to-1 chronological pairing when remaining unassigned counts match
  // (handles hidden low-espionage tail waves and complete legacy missions)
  const remCombatIndices = valid.map((_, i) => i).filter((i) => !assignedCombats.has(i));
  const remWaves = sortedWaves.filter((w) => !assignedWaves.has(w.waveNumber));
  if (remCombatIndices.length > 0 && remCombatIndices.length === remWaves.length) {
    remCombatIndices.forEach((cIdx, pos) => {
      assign(cIdx, remWaves[pos].waveNumber);
    });
  }

  // Pass 3: Closest unassigned wave by claimedAt (prevents stacking onto the same wave),
  // falling back to closest wave only if all waves already have a battle.
  valid.forEach((combat, cIdx) => {
    if (assignedCombats.has(cIdx)) return;
    const cMs = toMs(combat.timestamp);
    const pool = sortedWaves.filter((w) => !assignedWaves.has(w.waveNumber));
    const searchWaves = pool.length > 0 ? pool : sortedWaves;

    let bestWave: AnomalyWaveReceipt | null = null;
    let bestDiff = Infinity;
    for (const w of searchWaves) {
      const hitMs = toMs(waveArrivalTimes?.[w.waveNumber]);
      const refMs = hitMs > 0 ? hitMs : toMs(w.claimedAt);
      if (refMs > 0 && cMs > 0) {
        const diff = Math.abs(refMs - cMs);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestWave = w;
        }
      }
    }

    if (!bestWave) {
      bestWave = searchWaves[0];
    }
    assign(cIdx, bestWave.waveNumber);
  });

  return { byWave, unmatched: [] };
}

function getUniqueMissionMetrics(m: AnomalyMission) {
  let uniqueWaves: AnomalyWaveReceipt[] = [];
  if (m.waves && m.waves.length > 0) {
    const map = new Map<number, AnomalyWaveReceipt>();
    m.waves.forEach((w) => {
      const cur = map.get(w.waveNumber);
      if (!cur || (w.claimMethod === 'modal_confirmation' && cur.claimMethod !== 'modal_confirmation')) {
        map.set(w.waveNumber, w);
      }
    });
    uniqueWaves = Array.from(map.values()).sort((a, b) => a.waveNumber - b.waveNumber);
  }
  const waveGross = uniqueWaves.length > 0
    ? uniqueWaves.reduce((sum, w) => sum + (w.msuValue || 0), 0)
    : (m.totalClaimedMsu || 0);

  const debrisHarvests = m.debrisHarvests || [];
  const debrisMsu = m.totalDebrisHarvestedMsu || debrisHarvests.reduce((sum, d) => sum + (d.msuValue || 0), 0);
  const gross = waveGross + debrisMsu;

  const canonicalWaveCost = uniqueWaves.find((w) => (w.lithiumCost || 0) >= 1000)?.lithiumCost ||
    (m.completionLithiumCost && uniqueWaves.length > 0 ? Math.round(m.completionLithiumCost / uniqueWaves.length) : 0) ||
    (m.totalLithiumBudget && (m.totalWaves || uniqueWaves.length) ? Math.round(m.totalLithiumBudget / (m.totalWaves || uniqueWaves.length)) : 0);

  const wavesLithium = uniqueWaves.length > 0
    ? uniqueWaves.reduce((sum, w) => {
        const cost = (w.lithiumCost && w.lithiumCost >= 1000)
          ? w.lithiumCost
          : (canonicalWaveCost > 0 ? canonicalWaveCost : (w.lithiumCost || 0));
        return sum + cost;
      }, 0)
    : (m.totalClaimedLithium || 0);
  const hasClaimedData = uniqueWaves.length > 0 || (m.totalClaimedMsu || 0) > 0 || (m.totalClaimedLithium || 0) > 0;
  const completionLithium = hasClaimedData ? (m.completionLithiumCost || m.totalClaimedLithium || 0) : 0;
  const lithium = (completionLithium > 0 && completionLithium > wavesLithium)
    ? completionLithium
    : wavesLithium;
  const cashback = m.cashbackLithium || 0;
  const netLithium = Math.max(0, lithium - cashback);
  const losses = m.fleetLossesMsu || 0;
  const net = gross - losses;
  const yieldRatio = netLithium > 0 ? gross / netLithium : 0;

  const artifacts = uniqueWaves.length > 0
    ? uniqueWaves.reduce((sum, w) => sum + (w.artifacts || 0), 0)
    : (hasClaimedData ? (m.cumulativeRewards?.artifacts || 0) : 0);

  const lifeformXp = uniqueWaves.length > 0
    ? uniqueWaves.reduce((sum, w) => sum + (w.lifeformXp || 0), 0)
    : (hasClaimedData ? (m.cumulativeRewards?.lifeformXp || 0) : 0);

  let metal = 0;
  let crystal = 0;
  let deuterium = 0;
  const ships: Record<string, number> = {};

  if (uniqueWaves.length > 0) {
    uniqueWaves.forEach((w) => {
      const clean = getRawWaveResources(
        w.metal || 0,
        w.crystal || 0,
        w.deuterium || 0,
        w.msuValue || 0,
        w.ships,
        false
      );
      metal += clean.metal;
      crystal += clean.crystal;
      deuterium += clean.deuterium;
      if (w.ships) {
        Object.entries(w.ships).forEach(([s, c]) => {
          if (c > 0) ships[s] = (ships[s] || 0) + c;
        });
      }
    });
  } else if (hasClaimedData && m.cumulativeRewards) {
    const clean = getRawWaveResources(
      m.cumulativeRewards.metal || 0,
      m.cumulativeRewards.crystal || 0,
      m.cumulativeRewards.deuterium || 0,
      m.cumulativeRewards.msu || m.totalClaimedMsu || 0,
      m.cumulativeRewards.ships,
      true
    );
    metal += clean.metal;
    crystal += clean.crystal;
    deuterium += clean.deuterium;
    if (m.cumulativeRewards.ships) {
      Object.entries(m.cumulativeRewards.ships).forEach(([s, c]) => {
        if (c > 0) ships[s] = (ships[s] || 0) + c;
      });
    }
  }

  return {
    uniqueWaves,
    waveGross,
    debrisHarvests,
    debrisMsu,
    metal,
    crystal,
    deuterium,
    ships,
    gross,
    lithium,
    cashback,
    netLithium,
    losses,
    net,
    yieldRatio,
    artifacts,
    lifeformXp,
    canonicalWaveCost
  };
}

function getLevelBadgeStyle(level: number): { color: string; background: string; border: string; textShadow: string } {
  const lvl = Math.max(1, Math.min(1000, level || 1));
  const interpolate = (c1: [number, number, number], c2: [number, number, number], factor: number): [number, number, number] => [
    Math.round(c1[0] + (c2[0] - c1[0]) * factor),
    Math.round(c1[1] + (c2[1] - c1[1]) * factor),
    Math.round(c1[2] + (c2[2] - c1[2]) * factor),
  ];

  const GRAY: [number, number, number] = [148, 163, 184];   // #94a3b8
  const BLUE: [number, number, number] = [56, 189, 248];    // #38bdf8
  const YELLOW: [number, number, number] = [250, 204, 21];  // #facc15
  const ORANGE: [number, number, number] = [249, 115, 22];  // #f97316
  const PINK: [number, number, number] = [244, 63, 94];     // #f43f5e

  let rgb: [number, number, number];
  if (lvl <= 250) {
    rgb = interpolate(GRAY, BLUE, (lvl - 1) / 249);
  } else if (lvl <= 500) {
    rgb = interpolate(BLUE, YELLOW, (lvl - 250) / 250);
  } else if (lvl <= 750) {
    rgb = interpolate(YELLOW, ORANGE, (lvl - 500) / 250);
  } else {
    rgb = interpolate(ORANGE, PINK, (lvl - 750) / 250);
  }

  const [r, g, b] = rgb;
  return {
    color: `rgb(${r}, ${g}, ${b})`,
    background: `rgba(${r}, ${g}, ${b}, 0.12)`,
    border: `1px solid rgba(${r}, ${g}, ${b}, 0.38)`,
    textShadow: `0 0 8px rgba(${r}, ${g}, ${b}, 0.3)`
  };
}

// --- Custom Recharts Tooltip ---
const CustomTooltip = ({ active, payload, label }: any) => {
  if (active && payload && payload.length) {
    const regularPayload = payload.filter((entry: any) => entry.dataKey !== 'msu');
    const total = regularPayload.reduce((sum: number, entry: any) => sum + (Number(entry.value) || 0), 0);
    const msuEntry = payload.find((entry: any) => entry.dataKey === 'msu');

    return (
      <div
        className="glass"
        style={{
          padding: '12px 14px',
          border: '1px solid rgba(255,255,255,0.12)',
          boxShadow: '0 10px 30px rgba(0,0,0,0.6)',
          background: 'rgba(8, 14, 24, 0.96)',
          borderRadius: '8px',
          minWidth: '200px',
          pointerEvents: 'none'
        }}
      >
        <div style={{ color: '#fff', fontSize: '0.85rem', fontWeight: 700, marginBottom: '8px', borderBottom: '1px solid rgba(255,255,255,0.1)', paddingBottom: '6px' }}>
          {label}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
          {payload.map((entry: any) => (
            <div key={entry.dataKey} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '0.78rem', gap: '14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <div style={{ width: '8px', height: '8px', borderRadius: '2px', background: entry.color || entry.fill }} />
                <span style={{ color: 'rgba(255,255,255,0.75)' }}>{entry.name}</span>
              </div>
              <span style={{ fontWeight: 700, color: '#fff' }}>
                {entry.dataKey === 'yield' || (entry.name && String(entry.name).toLowerCase().includes('yield'))
                  ? `${Number(entry.value).toFixed(1)}x`
                  : Math.round(Number(entry.value) || 0).toLocaleString()}
              </span>
            </div>
          ))}
        </div>
        {regularPayload.length > 1 && !msuEntry && (
          <div style={{ marginTop: '8px', paddingTop: '6px', borderTop: '1px solid rgba(255,255,255,0.1)', fontSize: '0.8rem', fontWeight: 800, color: '#38bdf8', display: 'flex', justifyContent: 'space-between' }}>
            <span>Total</span>
            <span style={{ color: '#fff' }}>{Math.round(total).toLocaleString()}</span>
          </div>
        )}
      </div>
    );
  }
  return null;
};

// --- Constants ---
const OVERVIEW_CATEGORIES = [
  { id: 'pvp_combat', label: 'PvP Combat', color: '#f43f5e' },
  { id: 'pve_combat', label: 'PvE Combat', color: '#38bdf8' },
  { id: 'pvp_delivery', label: 'PvP Delivery', color: '#f97316' },
  { id: 'pve_delivery', label: 'PvE Delivery', color: '#10b981' }
] as const;

const RESOURCE_SERIES = [
  { id: 'metal', label: 'Metal', color: '#E6953C' },
  { id: 'crystal', label: 'Crystal', color: '#4CAEE6' },
  { id: 'deuterium', label: 'Deuterium', color: '#43D159' },
  { id: 'msu', label: 'Resource Units (MSU)', color: '#38bdf8', isDashed: true }
] as const;

const SHIP_COLORS: Record<string, string> = {
  'Light Fighter': '#38bdf8',
  'Heavy Fighter': '#0284c7',
  'Cruiser': '#818cf8',
  'Battleship': '#6366f1',
  'Battlecruiser': '#a855f7',
  'Bomber': '#ec4899',
  'Destroyer': '#f43f5e',
  'Deathstar': '#e11d48',
  'Reaper': '#fb923c',
  'Pathfinder': '#facc15',
  'Small Cargo': '#4ade80',
  'Large Cargo': '#22c55e',
  'Colony Ship': '#14b8a6',
  'Recycler': '#06b6d4',
  'Espionage Probe': '#94a3b8',
};

const DEFAULT_SHIP_COLORS = [
  '#38bdf8', '#818cf8', '#a855f7', '#ec4899', '#f43f5e',
  '#fb923c', '#facc15', '#4ade80', '#2dd4bf', '#06b6d4',
  '#e2e8f0', '#94a3b8', '#64748b'
];

function getShipColor(shipName: string, index: number): string {
  if (SHIP_COLORS[shipName]) return SHIP_COLORS[shipName];
  return DEFAULT_SHIP_COLORS[index % DEFAULT_SHIP_COLORS.length];
}

function formatShipTitle(name: string): string {
  return String(name || '')
    .trim()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

const SHIP_COST_MAP: Record<string, { metal: number; crystal: number; deuterium: number }> = (() => {
  const m: Record<string, { metal: number; crystal: number; deuterium: number }> = {};
  for (const s of SHIP_DATA) {
    const key = (s.name || '').toLowerCase().trim();
    if (key && s.metadata?.cost) {
      m[key] = {
        metal: Number(s.metadata.cost.metal) || 0,
        crystal: Number(s.metadata.cost.crystal) || 0,
        deuterium: Number(s.metadata.cost.deuterium) || 0,
      };
    }
  }
  return m;
})();

type AnomalyTabId = 'overview' | 'resources' | 'ships' | 'ships_msu' | 'lifeform_xp' | 'artifacts' | 'lithium' | 'lithium_yield' | 'scan_costs';

const ANOMALY_TABS: { id: AnomalyTabId; label: string; icon: any }[] = [
  { id: 'overview', label: 'Overview', icon: Activity },
  { id: 'resources', label: 'Resources', icon: Database },
  { id: 'ships', label: 'Ships', icon: Ship },
  { id: 'ships_msu', label: 'Ships MSU', icon: Layers },
  { id: 'lifeform_xp', label: 'Lifeform XP', icon: Zap },
  { id: 'artifacts', label: 'Artifacts', icon: Star },
  { id: 'lithium', label: 'Lithium', icon: BatteryCharging },
  { id: 'lithium_yield', label: 'Yield', icon: TrendingUp },
  { id: 'scan_costs', label: 'Scan Costs & E*', icon: Crosshair }
];

interface AnomalyBuildingMeta {
  id: number;
  name: string;
  shortName: string;
  icon: string;
  color: string;
  type: 'facility' | 'bonus';
  getEffect: (level: number) => string;
  description: string;
}

const ANOMALY_BUILDINGS: AnomalyBuildingMeta[] = [
  // Line 1: IAS levels, bonus for metal, bonus for crystal, bonus for deuterium
  {
    id: 45,
    name: 'Interstellar Anomaly Scanner',
    shortName: 'Scanner',
    icon: '/icons/facilities/interstellar_anomaly_scanner_large.jpg',
    color: '#00f2ff',
    type: 'facility',
    getEffect: (lvl) => `Level ${lvl} (Produces Lithium)`,
    description: 'Finds anomalies and produces Lithium on the planet.'
  },
  {
    id: 4003,
    name: 'Metal Recycling Unit',
    shortName: 'Metal',
    icon: '/icons/facilities/metal_recycling_unit_large.jpg',
    color: '#f97316',
    type: 'bonus',
    getEffect: (lvl) => `+${(lvl * 0.2).toFixed(1)}% Metal found`,
    description: 'Increases the Metal you find on anomaly missions (+0.2% per level).'
  },
  {
    id: 4004,
    name: 'Crystal Finishing Station',
    shortName: 'Crystal',
    icon: '/icons/facilities/crystal_finishing_station_large.jpg',
    color: '#38bdf8',
    type: 'bonus',
    getEffect: (lvl) => `+${(lvl * 0.2).toFixed(1)}% Crystal found`,
    description: 'Increases the Crystal you find on anomaly missions (+0.2% per level).'
  },
  {
    id: 4006,
    name: 'High-Pressure Deut Tanks',
    shortName: 'Deuterium',
    icon: '/icons/facilities/high-pressure_deuterium_tanks_large.jpg',
    color: '#22c55e',
    type: 'bonus',
    getEffect: (lvl) => `+${(lvl * 0.2).toFixed(1)}% Deut found`,
    description: 'Increases the Deuterium you find on anomaly missions (+0.2% per level).'
  },

  // Line 2: bonus for Lithium, bonus for Ships, bonus for species XP & Artefacts, bonus for Resource Transformation Costs (Catalytic Convertor)
  {
    id: 4002,
    name: 'Lithium Electrolysis Lab',
    shortName: 'Lithium',
    icon: '/icons/facilities/lithium_electrolysis_lab_large.jpg',
    color: '#06b6d4',
    type: 'bonus',
    getEffect: (lvl) => `+${(lvl * 0.2).toFixed(1)}% Lithium gathered`,
    description: 'Increases the amount of Lithium Cashback gathered when claiming anomaly rewards (+0.2% per level).'
  },
  {
    id: 4001,
    name: 'Intergalactic Recovery Centre',
    shortName: 'Ships',
    icon: '/icons/facilities/intergalactic_recovery_centre_large.jpg',
    color: '#facc15',
    type: 'bonus',
    getEffect: (lvl) => `+${(lvl * 0.2).toFixed(1)}% Ships found`,
    description: 'Increases the ships you find on anomaly missions (+0.2% per level).'
  },
  {
    id: 4005,
    name: 'Anomaly Analysis Centre',
    shortName: 'XP & Artefacts',
    icon: '/icons/facilities/anomaly_analysis_centre_large.jpg',
    color: '#a855f7',
    type: 'bonus',
    getEffect: (lvl) => `+${(lvl * 0.2).toFixed(1)}% XP & Artefacts`,
    description: 'Increases Lifeform XP and Artifacts found on anomaly missions (+0.2% per level).'
  },
  {
    id: 4007,
    name: 'Catalytic Convertor',
    shortName: 'Transformation Costs',
    icon: '/icons/facilities/catalytic_convertor_large.jpg',
    color: '#f59e0b',
    type: 'bonus',
    getEffect: (lvl) => `-${(lvl * 0.05).toFixed(2)}% Conversion cost`,
    description: 'Reduces the resource cost when converting Lithium into other resources (-0.05% per level).'
  }
];

const getPlanetAnomalyLevel = (planet: any, techId: number): number => {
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
};

const getLfColor = (lfId?: number) => {
  if (!lfId) return 'rgba(255,255,255,0.2)';
  switch (lfId) {
    case 1: return '#3b82f6'; // Humans
    case 2: return '#eab308'; // Rock'tal
    case 3: return '#a855f7'; // Mechas
    case 4: return '#06b6d4'; // Kaelesh
    default: return '#00f2ff';
  }
};

const getLfIcon = (lfId?: number) => {
  if (!lfId) return '';
  const lfNames = ['humans', 'rocktal', 'mechas', 'kaelesh'];
  return `/icons/lifeforms/${lfNames[lfId - 1]}-icon-large.jpg`;
};


const AnomalyResourcePill: React.FC<{
  type: 'metal' | 'crystal' | 'deuterium';
  amount: number;
}> = ({ type, amount }) => {
  if (!amount || amount <= 0) return null;

  const config = {
    metal: {
      icon: '/icons/resources/metal-icon-medium.jpg',
      label: 'Metal',
      color: '#fdba74',
      bg: 'rgba(249, 115, 22, 0.08)',
      border: 'rgba(249, 115, 22, 0.22)',
    },
    crystal: {
      icon: '/icons/resources/crystal-icon-medium.jpg',
      label: 'Crystal',
      color: '#7dd3fc',
      bg: 'rgba(56, 189, 248, 0.08)',
      border: 'rgba(56, 189, 248, 0.22)',
    },
    deuterium: {
      icon: '/icons/resources/deuterium-icon-medium.jpg',
      label: 'Deuterium',
      color: '#5eead4',
      bg: 'rgba(45, 212, 191, 0.08)',
      border: 'rgba(45, 212, 191, 0.22)',
    },
  }[type];

  return (
    <div
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        padding: '3px 8px',
        borderRadius: '6px',
        background: config.bg,
        border: `1px solid ${config.border}`,
        fontSize: '0.78rem',
        fontWeight: 600,
        color: config.color,
        fontVariantNumeric: 'tabular-nums',
      }}
      title={`${config.label}: ${amount.toLocaleString()}`}
    >
      <img
        src={config.icon}
        alt={config.label}
        style={{
          width: '18px',
          height: '18px',
          borderRadius: '3px',
          objectFit: 'cover',
          display: 'block',
          boxShadow: '0 1px 3px rgba(0,0,0,0.4)',
        }}
      />
      <span>{amount.toLocaleString()}</span>
    </div>
  );
};

const AnomalyShipPill: React.FC<{
  name: string;
  count: number;
  hideName?: boolean;
  prefix?: string;
}> = ({ name, count, hideName, prefix }) => {
  if (!count || count <= 0) return null;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
  const iconUrl = `/icons/ships/${slug}-large.jpg`;

  return (
    <div
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '5px',
        padding: '3px 7px',
        borderRadius: '5px',
        background: prefix === '-' ? 'rgba(244, 63, 94, 0.1)' : 'rgba(250, 204, 21, 0.08)',
        border: `1px solid ${prefix === '-' ? 'rgba(244, 63, 94, 0.25)' : 'rgba(250, 204, 21, 0.22)'}`,
        fontSize: '0.78rem',
        fontWeight: 700,
        color: prefix === '-' ? '#fda4af' : '#fef08a',
        fontVariantNumeric: 'tabular-nums',
      }}
      title={`${prefix || ''}${count.toLocaleString()}x ${name}`}
    >
      <img
        src={iconUrl}
        alt={name}
        onError={(e) => {
          (e.target as HTMLImageElement).src = '/icons/misc/ships-native-small.png';
        }}
        style={{
          width: '18px',
          height: '18px',
          borderRadius: '3px',
          objectFit: 'cover',
          display: 'block',
        }}
      />
      <span>{prefix || ''}{count.toLocaleString()}{hideName ? '' : ` ${name}`}</span>
    </div>
  );
};

export default function Anomalies(): React.JSX.Element {
  // 1. Resolve active account (checking URL parameters, localStorage, and lastSeen)
  const activeAccount = useLiveQuery(
    async () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const qPid = params.get('player') || params.get('playerId');
        const qUni = params.get('universe') || params.get('uni');
        if (qPid) {
          const acc = await db.accounts.get(String(qPid));
          if (acc) return acc;
        }
        if (qUni) {
          const accs = await db.accounts.toArray();
          const found = accs.find(a => isSameUniverse(a.universe, qUni));
          if (found) return found;
        }
        const savedPid = localStorage.getItem('ognexus_active_player_id');
        const savedUni = localStorage.getItem('ognexus_active_universe');
        if (savedPid) {
          const acc = await db.accounts.get(String(savedPid));
          if (acc) return acc;
        }
        if (savedUni) {
          const accs = await db.accounts.toArray();
          const found = accs.find(a => isSameUniverse(a.universe, savedUni));
          if (found) return found;
        }
        return await db.accounts.orderBy('lastSeen').reverse().first();
      } catch {
        return await db.accounts.toCollection().last();
      }
    },
    []
  );

  const allMissions = useLiveQuery(
    () => db.anomalyMissions.orderBy('createdAt').reverse().toArray(),
    []
  ) ?? [];

  const planets = useLiveQuery(
    () => db.planets.toArray(),
    []
  ) ?? [];

  const accounts = useLiveQuery(
    () => db.accounts.toArray(),
    []
  ) ?? [];

  const allOrionScans = useLiveQuery(
    () => db.orionScans.orderBy('timestamp').toArray(),
    []
  ) ?? [];

  const allScannedAnomalies = useLiveQuery(
    () => db.scannedAnomalies.toArray(),
    []
  ) ?? [];



  const userPlanets = useMemo(() => {
    const list = planets.filter(p => {
      if (activeAccount && p.playerId && String(p.playerId) !== String(activeAccount.playerId)) {
        return false;
      }
      return p.type === 'planet';
    });
    return list.sort((a, b) => {
      const [gA, sA, pA] = (a.coords || '0:0:0').split(':').map(Number);
      const [gB, sB, pB] = (b.coords || '0:0:0').split(':').map(Number);
      if (gA !== gB) return (gA || 0) - (gB || 0);
      if (sA !== sB) return (sA || 0) - (sB || 0);
      return (pA || 0) - (pB || 0);
    });
  }, [planets, activeAccount]);

  // Strictly filter anomaly missions to the active account: never spill across players/universes
  const missions = useMemo(() => {
    if (!activeAccount) return [];
    const activePid = String(activeAccount.playerId || '').trim();
    const activeUni = activeAccount.universe ? cleanUniverseId(activeAccount.universe) : '';

    return allMissions.filter(m => {
      const mPid = m.playerId ? String(m.playerId).trim() : '';
      const mUni = m.universe ? cleanUniverseId(m.universe) : '';

      // 1. Strict Player ID match if mission has a valid playerId
      if (mPid && mPid !== 'unknown') {
        if (mPid !== activePid) return false;
      }

      // 2. Universe match if mission has universe
      if (mUni && activeUni) {
        if (!isSameUniverse(mUni, activeUni)) return false;
      }

      // 3. Fallback origin coords match if mission playerId/universe was missing or unknown
      if (!mPid || mPid === 'unknown' || !mUni) {
        if (m.originCoords) {
          const cleanOrigin = m.originCoords.replace(/[\[\]]/g, '').trim();
          const planetBelongsToActive = userPlanets.some(p => {
            const pCoords = (p.coords || '').replace(/[\[\]]/g, '').trim();
            return pCoords === cleanOrigin;
          });
          if (!planetBelongsToActive) return false;
        } else {
          // If no origin coords and no matching playerId/universe, never leak to active account
          return false;
        }
      }

      return true;
    });
  }, [allMissions, activeAccount, userPlanets]);

  // Filters & Table State
  const [filterCategory, setFilterCategory] = useState<'all' | 'combat' | 'delivery'>('all');
  const [filterEnvironment, setFilterEnvironment] = useState<'all' | 'pvp' | 'pve'>('all');
  const [filterStatus, setFilterStatus] = useState<'all' | 'completed' | 'in_progress'>('all');
  const [filterMinYield, setFilterMinYield] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortKey, setSortKey] = useState<'date' | 'waves' | 'gross' | 'losses' | 'net' | 'lithium' | 'yield'>('date');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<10 | 25 | 50>(10);
  const [expandedMissionId, setExpandedMissionId] = useState<string | null>(null);
  const [expandedShipWaves, setExpandedShipWaves] = useState<Record<string, boolean>>({});
  const [planetSortBy, setPlanetSortBy] = useState<'coords' | 'scanner' | 'metal' | 'crystal' | 'deut' | 'lithium' | 'ships' | 'xpart' | 'convert' | 'total'>('coords');
  const [planetSortDir, setPlanetSortDir] = useState<'asc' | 'desc'>('desc');
  const [isInvestmentModalOpen, setIsInvestmentModalOpen] = useState(false);

  const conversionRates = useLiveQuery(() => db.settings.get('conversion_rates'));

  useEffect(() => {
    if (!isInvestmentModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsInvestmentModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isInvestmentModalOpen]);
  const [isRecalculating, setIsRecalculating] = useState(false);

  // Clear expanded mission when switching active account
  useEffect(() => {
    if (expandedMissionId && !missions.some(m => m.id === expandedMissionId)) {
      setExpandedMissionId(null);
    }
  }, [activeAccount?.playerId, activeAccount?.universe, missions, expandedMissionId]);

  useEffect(() => {
    setPage(1);
  }, [filterCategory, filterEnvironment, filterStatus, filterMinYield, searchQuery, pageSize, activeAccount?.playerId]);

  const expandedMission = useMemo(() => {
    if (!expandedMissionId) return null;
    return missions.find(m => m.id === expandedMissionId) || null;
  }, [missions, expandedMissionId]);

  const linkedCombats = useLiveQuery(async () => {
    if (!expandedMission?.combatReportIds || expandedMission.combatReportIds.length === 0) return [];
    return await db.combatReports.bulkGet(expandedMission.combatReportIds);
  }, [expandedMission?.id, expandedMission?.combatReportIds]) ?? [];

  const currentAccount = useMemo(() => {
    if (expandedMission?.playerId) {
      const match = accounts.find(a => String(a.playerId) === String(expandedMission.playerId));
      if (match) return match;
    }
    return activeAccount || accounts[0];
  }, [accounts, expandedMission, activeAccount]);

  const [activeGraphTab, setActiveGraphTab] = useState<AnomalyTabId>('resources');
  const [lithiumSubTab, setLithiumSubTab] = useState<'spent' | 'yield'>('spent');
  const [scanSubTab, setScanSubTab] = useState<'graph' | 'advisor' | 'ranking'>('graph');
  const [scanMaxResults, setScanMaxResults] = useState<number>(5);
  const [scanFilterMode, setScanFilterMode] = useState<OrionPlaystyleFilter>('all');
  const [scanActiveHours, setScanActiveHours] = useState<number>(4);
  const [confirmClearScanData, setConfirmClearScanData] = useState<boolean>(false);
  const [isClearingScanData, setIsClearingScanData] = useState<boolean>(false);

  const [hoveredBuilding, setHoveredBuilding] = useState<{
    building: AnomalyBuildingMeta;
    level: number;
    planet: any;
    rect: DOMRect | null;
  } | null>(null);

  const [hoveredShips, setHoveredShips] = useState<{
    title: string;
    ships: Record<string, number>;
    rect: DOMRect;
  } | null>(null);

  const [hoveredCombat, setHoveredCombat] = useState<{
    missionName: string;
    combat: CombatReport;
    losses: ReturnType<typeof getCombatPlayerAndEnemyLosses>;
    rect: DOMRect;
  } | null>(null);

  // Client-only clock tick (30s) so ongoing anomalies auto-flip to completed once despawnTimestamp passes
  const [nowSec, setNowSec] = useState<number>(() => Math.floor(Date.now() / 1000));
  const hasPotentiallyOngoing = useMemo(
    () => missions.some(m => !isMissionEffectivelyCompleted(m, nowSec)),
    [missions, nowSec]
  );
  useEffect(() => {
    if (!hasPotentiallyOngoing) return;
    const id = window.setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000));
    }, 30_000);
    return () => window.clearInterval(id);
  }, [hasPotentiallyOngoing]);

  const empireTotals = useMemo(() => {
    const totals: Record<number, number> = {};
    ANOMALY_BUILDINGS.forEach(b => {
      totals[b.id] = userPlanets.reduce((sum, p) => sum + getPlanetAnomalyLevel(p, b.id), 0);
    });
    return totals;
  }, [userPlanets]);

  // Series Visibility Sets for Toggles
  const [visibleOverview, setVisibleOverview] = useState<Set<string>>(
    new Set(OVERVIEW_CATEGORIES.map(c => c.id))
  );
  const [visibleResources, setVisibleResources] = useState<Set<string>>(
    new Set(RESOURCE_SERIES.map(r => r.id))
  );
  const [visibleShips, setVisibleShips] = useState<Set<string>>(new Set());
  const seenShipsRef = React.useRef<Set<string>>(new Set());
  const [visibleShipsMsu, setVisibleShipsMsu] = useState<Set<string>>(new Set(['metal', 'crystal', 'deuterium', 'totalMsu']));

  // Auto-repair existing legacy/corrupted anomaly mission records in Dexie
  useEffect(() => {
    (async () => {
      try {
                await recalculateAllAnomalyMissionLosses();
        const all = await db.anomalyMissions.toArray();
        const allPlanets = await db.planets.toArray();
        const allAccounts = await db.accounts.toArray();
        const allScanned = await db.scannedAnomalies.toArray();
        for (const m of all) {
          let needsUpdate = false;
          let name = m.name;
          let category = m.category;
          let environment = m.environment;
          let totalWaves = m.totalWaves;
          let currentWave = m.currentWave;
          let playerId = m.playerId;
          let universe = m.universe;

          // Heal generic mission names ('Anomaly Mission', 'Collected Anomaly Mission', 'Unknown Mission')
          // by correlating with historical scanned anomalies record by coordinates/universe
          const isGenericName = !name ||
            name.toLowerCase() === 'anomaly mission' ||
            name.toLowerCase() === 'collected anomaly mission' ||
            name.toLowerCase() === 'unknown mission';

          if (isGenericName && m.coords) {
            const cleanTarget = m.coords.replace(/[\[\]\s]/g, '');
            const matchedScan = allScanned.find(s => {
              if (m.universe && s.universe && !isSameUniverse(s.universe, m.universe)) return false;
              const scanTarget = s.targetCoords?.replace(/[\[\]\s]/g, '');
              if (scanTarget && scanTarget === cleanTarget) {
                // If level is recorded and matches, or wave count matches, very strong correlation
                if (m.level > 0 && s.level > 0 && m.level === s.level) return true;
                if (m.totalWaves > 0 && s.waves > 0 && m.totalWaves === s.waves) return true;
                return true;
              }
              return false;
            });

            if (matchedScan && matchedScan.name && matchedScan.name.toLowerCase() !== 'anomaly mission') {
              name = matchedScan.name;
              if (matchedScan.category && (!category || category === 'other')) {
                category = matchedScan.category;
              }
              if (matchedScan.environment && !environment) {
                environment = matchedScan.environment;
              }
              needsUpdate = true;
            }
          }

          // Heal missing or unknown playerId or universe using origin coords matched against user planets
          if (!playerId || playerId === 'unknown' || !universe) {
            const cleanOrigin = m.originCoords ? m.originCoords.replace(/[\[\]]/g, '').trim() : '';
            if (cleanOrigin) {
              const matchedPlanet = allPlanets.find(p => (p.coords || '').replace(/[\[\]]/g, '').trim() === cleanOrigin);
              if (matchedPlanet) {
                if ((!playerId || playerId === 'unknown') && matchedPlanet.playerId) {
                  playerId = String(matchedPlanet.playerId);
                  needsUpdate = true;
                }
                const matchedAcc = allAccounts.find(a => String(a.playerId) === String(matchedPlanet.playerId));
                if (!universe && matchedAcc?.universe) {
                  universe = matchedAcc.universe;
                  needsUpdate = true;
                }
              }
            }
          }

          const isCombat = category === 'combat' ||
                           (m.fleetLossesMsu || 0) > 0 ||
                           (m.combatReportIds && m.combatReportIds.length > 0) ||
                           m.name?.toLowerCase().includes('rescue') ||
                           m.name?.toLowerCase().includes('combat') ||
                           m.name?.toLowerCase().includes('resource:');
          if (isCombat && category !== 'combat') {
            category = 'combat';
            needsUpdate = true;
          }

          // Heal any previously misclassified Rescue mission using its exact scanned environment (never force Rescue to PvE)
          if (m.name?.toLowerCase().includes('rescue') && m.coords) {
            const cleanTarget = m.coords.replace(/[\[\]\s]/g, '');
            const matchedEnvScan = allScanned.find(s => {
              if (!s.environment) return false;
              if (m.universe && s.universe && !isSameUniverse(s.universe, m.universe)) return false;
              const scanTarget = s.targetCoords?.replace(/[\[\]\s]/g, '');
              if (scanTarget !== cleanTarget) return false;
              if (m.level > 0 && s.level > 0 && m.level !== s.level) return false;
              if (m.totalWaves > 0 && s.waves > 0 && m.totalWaves !== s.waves) return false;
              return true;
            });
            if (matchedEnvScan && matchedEnvScan.environment !== environment) {
              environment = matchedEnvScan.environment;
              needsUpdate = true;
            }
          }

          const derivedTotal = Math.max(
            totalWaves || 1,
            m.waves?.length || 1,
            m.combatReportIds?.length || 1
          );
          if (derivedTotal > totalWaves) {
            totalWaves = derivedTotal;
            needsUpdate = true;
          }

          let status = m.status;
          const nowSec = Math.floor(Date.now() / 1000);
          if (status === 'in_progress') {
            const isPastDespawn = m.despawnTimestamp ? nowSec >= m.despawnTimestamp : false;
            const isAllWavesCollected = (m.waves && totalWaves && m.waves.length >= totalWaves);
            const isOld = (Date.now() - (m.updatedAt || m.createdAt || 0)) > 24 * 3600 * 1000;
            if (isPastDespawn || isAllWavesCollected || isOld) {
              status = 'completed';
              currentWave = Math.max(currentWave || 1, totalWaves || 1);
              needsUpdate = true;
            }
          }

          if (status === 'completed' && currentWave < totalWaves) {
            currentWave = totalWaves;
            needsUpdate = true;
          }

          // Backfill: Heal mission 33857983 wave 2 lifeform XP
          if (m.id === '33857983' && m.waves) {
            const w2 = m.waves.find(w => w.waveNumber === 2);
            if (w2 && (!w2.lifeformXp || w2.lifeformXp === 0) && w2.metal === 10919114) {
              w2.lifeformXp = 5577;
              if (m.cumulativeRewards) {
                m.cumulativeRewards.lifeformXp = (m.cumulativeRewards.lifeformXp || 0) + 5577;
              }
              needsUpdate = true;
            }
          }

          // Backfill / Heal corrupted wave lithium costs (e.g. 172, 173, 169 matched from MSU badges)
          if (m.waves && m.waves.length > 0) {
            const hasCorruptedCosts = m.waves.some((w) => (w.lithiumCost || 0) < 1000);
            if (hasCorruptedCosts) {
              let canonicalCost = m.waves.find((w) => (w.lithiumCost || 0) >= 1000)?.lithiumCost;
              if (!canonicalCost && m.id === '33859832') {
                canonicalCost = 507791;
              }
              if (!canonicalCost && m.completionLithiumCost && m.completionLithiumCost >= 1000) {
                canonicalCost = Math.round(m.completionLithiumCost / m.waves.length);
              }
              if (!canonicalCost && m.totalLithiumBudget && m.totalLithiumBudget >= 1000) {
                canonicalCost = Math.round(m.totalLithiumBudget / (m.totalWaves || m.waves.length));
              }

              if (canonicalCost && canonicalCost >= 1000) {
                for (const w of m.waves) {
                  if ((w.lithiumCost || 0) < 1000) {
                    w.lithiumCost = canonicalCost;
                  }
                }
                const recordedWavesLithium = m.waves.reduce((sum, w) => sum + (w.lithiumCost || 0), 0);
                const completionLithium = m.completionLithiumCost || 0;
                m.totalClaimedLithium = (completionLithium > 0 && completionLithium > recordedWavesLithium)
                  ? completionLithium
                  : recordedWavesLithium;

                const grossTotal = (m.totalClaimedMsu || 0) + (m.totalDebrisHarvestedMsu || 0);
                m.msuPerLithium = m.totalClaimedLithium > 0 ? grossTotal / m.totalClaimedLithium : 0;
                needsUpdate = true;
              }
            }
          }

          if (needsUpdate) {
            await db.anomalyMissions.update(m.id, {
              status,
              name,
              playerId,
              universe,
              category,
              environment,
              totalWaves,
              currentWave,
              waves: m.waves,
              totalClaimedLithium: m.totalClaimedLithium,
              msuPerLithium: m.msuPerLithium,
              cumulativeRewards: m.cumulativeRewards,
              updatedAt: m.updatedAt || m.createdAt || Date.now()
            });
            if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
              try {
                chrome.runtime.sendMessage(
                  { type: 'CLOUD_SYNC_MARK_DIRTY', payload: { universe, playerId, category: 'anomalies', ids: [m.id] } },
                  () => { void chrome.runtime?.lastError; }
                );
              } catch {}
            }
          }
        }
      } catch (err) {
        console.warn('Failed to auto-repair anomaly records in Dexie', err);
      }
    })();
  }, []);

  // Filtered dataset
  const filteredMissions = useMemo(() => {
    return missions.filter((m) => {
      if (filterCategory !== 'all') {
        const isCombat = m.category === 'combat' ||
                         (m.fleetLossesMsu || 0) > 0 ||
                         (m.combatReportIds && m.combatReportIds.length > 0) ||
                         m.name?.toLowerCase().includes('rescue') ||
                         m.name?.toLowerCase().includes('combat') ||
                         m.name?.toLowerCase().includes('resource:');
        const effCat = isCombat ? 'combat' : 'delivery';
        if (effCat !== filterCategory) return false;
      }
      if (filterEnvironment !== 'all') {
        const isPve = m.environment === 'pve';
        const effEnv = isPve ? 'pve' : 'pvp';
        if (effEnv !== filterEnvironment) return false;
      }
      if (filterStatus !== 'all') {
        const effStatus = isMissionEffectivelyCompleted(m, nowSec) ? 'completed' : 'in_progress';
        if (effStatus !== filterStatus) return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchName = m.name?.toLowerCase().includes(q);
        const matchCoords = m.coords?.toLowerCase().includes(q);
        const matchLevel = String(m.level).includes(q);
        const matchOrigin = (m.originName?.toLowerCase().includes(q)) || (m.originCoords?.toLowerCase().includes(q));
        if (!matchName && !matchCoords && !matchLevel && !matchOrigin) return false;
      }
      return true;
    });
  }, [missions, filterCategory, filterEnvironment, filterStatus, searchQuery, nowSec]);

  // Global KPIs across filtered missions
  const stats = useMemo(() => {
    let totalGrossMsu = 0;
    let totalLossesMsu = 0;
    let totalLithiumSpent = 0;
    let totalCashback = 0;
    let totalNetLithium = 0;
    let completedCount = 0;

    filteredMissions.forEach((m) => {
      const metrics = getUniqueMissionMetrics(m);
      totalGrossMsu += metrics.gross;
      totalLossesMsu += metrics.losses;
      totalLithiumSpent += metrics.lithium;
      totalCashback += metrics.cashback;
      totalNetLithium += metrics.netLithium;
      if (isMissionEffectivelyCompleted(m, nowSec)) completedCount += 1;
    });

    const netProfitMsu = totalGrossMsu - totalLossesMsu;
    const avgYield = totalNetLithium > 0 ? totalGrossMsu / totalNetLithium : 0;
    const cashbackPct = totalLithiumSpent > 0 ? (totalCashback / totalLithiumSpent) * 100 : 0;
    const completionRate = filteredMissions.length > 0 ? (completedCount / filteredMissions.length) * 100 : 0;

    return {
      totalCount: filteredMissions.length,
      completedCount,
      completionRate,
      totalGrossMsu,
      totalLossesMsu,
      netProfitMsu,
      totalLithiumSpent,
      totalCashback,
      totalNetLithium,
      cashbackPct,
      avgYield
    };
  }, [filteredMissions, nowSec]);

  // 30-Day Timeline Baseline for Charts
  const dateTimeline = useMemo(() => {
    const results: { date: string; displayDate: string }[] = [];
    const now = new Date();
    const start = new Date();
    start.setDate(now.getDate() - 29);
    for (let d = new Date(start); d <= now; d.setDate(d.getDate() + 1)) {
      const key = toLocaleDateKey(d);
      results.push({
        date: key,
        displayDate: d.toLocaleDateString(undefined, { month: '2-digit', day: '2-digit' })
      });
    }
    return results;
  }, []);

  // 1. Overview Chart Dataset (PvP Combat, PvE Combat, PvP Delivery, PvE Delivery)
  const overviewData = useMemo(() => {
    const map: Record<string, { pvp_combat: number; pve_combat: number; pvp_delivery: number; pve_delivery: number }> = {};
    filteredMissions.forEach((m) => {
      const d = getMissionDate(m);
      const key = toLocaleDateKey(d);
      if (!map[key]) map[key] = { pvp_combat: 0, pve_combat: 0, pvp_delivery: 0, pve_delivery: 0 };

      const isCombat = m.category === 'combat' ||
        (m.fleetLossesMsu || 0) > 0 ||
        (m.combatReportIds && m.combatReportIds.length > 0) ||
        m.name?.toLowerCase().includes('rescue') ||
        m.name?.toLowerCase().includes('combat') ||
        m.name?.toLowerCase().includes('resource:');
      const isPve = m.environment === 'pve';

      if (isPve && isCombat) map[key].pve_combat++;
      else if (!isPve && isCombat) map[key].pvp_combat++;
      else if (isPve && !isCombat) map[key].pve_delivery++;
      else map[key].pvp_delivery++;
    });

    return dateTimeline.map((t) => ({
      ...t,
      ...(map[t.date] || { pvp_combat: 0, pve_combat: 0, pvp_delivery: 0, pve_delivery: 0 })
    }));
  }, [filteredMissions, dateTimeline]);

  // 2. Resources Chart Dataset (Metal, Crystal, Deuterium, MSU)
  const resourcesData = useMemo(() => {
    const map: Record<string, { metal: number; crystal: number; deuterium: number; msu: number }> = {};
    filteredMissions.forEach((m) => {
      const d = getMissionDate(m);
      const key = toLocaleDateKey(d);
      if (!map[key]) map[key] = { metal: 0, crystal: 0, deuterium: 0, msu: 0 };

      const metrics = getUniqueMissionMetrics(m);
      let met = 0;
      let cry = 0;
      let deut = 0;
      let msu = 0;

      if (metrics.uniqueWaves.length > 0) {
        metrics.uniqueWaves.forEach((w) => {
          const clean = getRawWaveResources(w.metal || 0, w.crystal || 0, w.deuterium || 0, w.msuValue || 0, w.ships, w.claimMethod === 'server_reconciliation');
          met += clean.metal;
          cry += clean.crystal;
          deut += clean.deuterium;
          msu += Math.round(clean.metal + clean.crystal * 1.5 + clean.deuterium * 3);
        });
      } else if (((m.totalClaimedMsu || 0) > 0 || (m.totalClaimedLithium || 0) > 0) && m.cumulativeRewards) {
        const clean = getRawWaveResources(
          m.cumulativeRewards.metal || 0,
          m.cumulativeRewards.crystal || 0,
          m.cumulativeRewards.deuterium || 0,
          m.cumulativeRewards.msu || m.totalClaimedMsu || 0,
          m.cumulativeRewards.ships,
          true
        );
        met += clean.metal;
        cry += clean.crystal;
        deut += clean.deuterium;
        msu += Math.round(clean.metal + clean.crystal * 1.5 + clean.deuterium * 3);
      }

      if (metrics.debrisHarvests.length > 0) {
        metrics.debrisHarvests.forEach((dh) => {
          met += dh.metal || 0;
          cry += dh.crystal || 0;
          deut += dh.deuterium || 0;
          msu += dh.msuValue || 0;
        });
      }

      map[key].metal += met;
      map[key].crystal += cry;
      map[key].deuterium += deut;
      map[key].msu += msu;
    });

    return dateTimeline.map((t) => ({
      ...t,
      ...(map[t.date] || { metal: 0, crystal: 0, deuterium: 0, msu: 0 })
    }));
  }, [filteredMissions, dateTimeline]);

  // 3. Ships Chart Dataset
  const { shipsData, availableShips } = useMemo(() => {
    const map: Record<string, Record<string, number>> = {};
    const shipSet = new Set<string>();

    filteredMissions.forEach((m) => {
      const d = getMissionDate(m);
      const key = toLocaleDateKey(d);
      if (!map[key]) map[key] = {};

      const metrics = getUniqueMissionMetrics(m);
      if (metrics.uniqueWaves.length > 0) {
        metrics.uniqueWaves.forEach((w) => {
          if (w.ships) {
            Object.entries(w.ships).forEach(([shipName, count]) => {
              if (count > 0) {
                shipSet.add(shipName);
                map[key][shipName] = (map[key][shipName] || 0) + count;
              }
            });
          }
        });
      } else if (((m.totalClaimedMsu || 0) > 0 || (m.totalClaimedLithium || 0) > 0) && m.cumulativeRewards?.ships) {
        Object.entries(m.cumulativeRewards.ships).forEach(([shipName, count]) => {
          if (count > 0) {
            shipSet.add(shipName);
            map[key][shipName] = (map[key][shipName] || 0) + count;
          }
        });
      }
    });

const SHIP_DISPLAY_ORDER = [
  'small cargo',
  'large cargo',
  'light fighter',
  'heavy fighter',
  'cruiser',
  'battleship',
  'pathfinder',
  'battlecruiser',
  'bomber',
  'destroyer',
  'reaper',
  'espionage probe',
];

function getShipOrderIndex(name: string): number {
  const idx = SHIP_DISPLAY_ORDER.indexOf(String(name || '').toLowerCase().trim());
  return idx === -1 ? SHIP_DISPLAY_ORDER.length : idx;
}

const available = Array.from(shipSet).sort((a, b) => {
  const diff = getShipOrderIndex(a) - getShipOrderIndex(b);
  return diff !== 0 ? diff : a.localeCompare(b);
});
    const data = dateTimeline.map((t) => {
      const row: any = { ...t };
      available.forEach((s) => {
        row[s] = (map[t.date] && map[t.date][s]) || 0;
      });
      return row;
    });

    return { shipsData: data, availableShips: available };
  }, [filteredMissions, dateTimeline]);

  const { shipsMsuData, shipsMsuTotals } = useMemo(() => {
    const map: Record<string, { metal: number; crystal: number; deuterium: number; totalMsu: number }> = {};
    let totalMetal = 0;
    let totalCrystal = 0;
    let totalDeuterium = 0;
    let totalMsu = 0;

    filteredMissions.forEach((m) => {
      const d = getMissionDate(m);
      const key = toLocaleDateKey(d);
      if (!map[key]) map[key] = { metal: 0, crystal: 0, deuterium: 0, totalMsu: 0 };

      const addShips = (shipsObj: Record<string, number>) => {
        Object.entries(shipsObj).forEach(([shipName, count]) => {
          const cnt = Number(count) || 0;
          if (cnt <= 0) return;
          const norm = shipName.toLowerCase().trim();
          const cost = SHIP_COST_MAP[norm];
          const met = (cost?.metal || 0) * cnt;
          const cry = (cost?.crystal || 0) * cnt;
          const deu = (cost?.deuterium || 0) * cnt;
          const msuUnit = SHIP_MSU_MAP[norm];
          const msu = msuUnit !== undefined ? msuUnit * cnt : met + cry * 1.5 + deu * 3;
          map[key].metal += met;
          map[key].crystal += cry;
          map[key].deuterium += deu;
          map[key].totalMsu += msu;
          totalMetal += met;
          totalCrystal += cry;
          totalDeuterium += deu;
          totalMsu += msu;
        });
      };

      const metrics = getUniqueMissionMetrics(m);
      if (metrics.uniqueWaves.length > 0) {
        metrics.uniqueWaves.forEach((w) => {
          if (w.ships) addShips(w.ships);
        });
      } else if (((m.totalClaimedMsu || 0) > 0 || (m.totalClaimedLithium || 0) > 0) && m.cumulativeRewards?.ships) {
        addShips(m.cumulativeRewards.ships);
      }
    });

    const data = dateTimeline.map((t) => ({
      ...t,
      metal: map[t.date]?.metal || 0,
      crystal: map[t.date]?.crystal || 0,
      deuterium: map[t.date]?.deuterium || 0,
      totalMsu: map[t.date]?.totalMsu || 0,
    }));

    return { shipsMsuData: data, shipsMsuTotals: { totalMetal, totalCrystal, totalDeuterium, totalMsu } };
  }, [filteredMissions, dateTimeline]);

  // Sync visible ships only for newly discovered ship types (never re-enable user-hidden series)
  useEffect(() => {
    if (availableShips.length === 0) return;
    const newlyFound = availableShips.filter((s) => !seenShipsRef.current.has(s));
    if (newlyFound.length === 0) return;
    newlyFound.forEach((s) => seenShipsRef.current.add(s));
    setVisibleShips((prev) => {
      const next = new Set(prev);
      newlyFound.forEach((s) => next.add(s));
      return next;
    });
  }, [availableShips]);

  // 4. Lifeform XP Dataset
  const lifeformXpData = useMemo(() => {
    const map: Record<string, { lifeformXp: number }> = {};
    filteredMissions.forEach((m) => {
      const d = getMissionDate(m);
      const key = toLocaleDateKey(d);
      if (!map[key]) map[key] = { lifeformXp: 0 };

      const metrics = getUniqueMissionMetrics(m);
      let xp = 0;
      if (metrics.uniqueWaves.length > 0) {
        metrics.uniqueWaves.forEach((w) => {
          xp += w.lifeformXp || 0;
        });
      } else if (((m.totalClaimedMsu || 0) > 0 || (m.totalClaimedLithium || 0) > 0) && m.cumulativeRewards) {
        xp += m.cumulativeRewards.lifeformXp || 0;
      }
      map[key].lifeformXp += xp;
    });

    return dateTimeline.map((t) => ({
      ...t,
      ...(map[t.date] || { lifeformXp: 0 })
    }));
  }, [filteredMissions, dateTimeline]);

  // 5. Artifacts Dataset
  const artifactsData = useMemo(() => {
    const map: Record<string, { artifacts: number }> = {};
    filteredMissions.forEach((m) => {
      const d = getMissionDate(m);
      const key = toLocaleDateKey(d);
      if (!map[key]) map[key] = { artifacts: 0 };

      const metrics = getUniqueMissionMetrics(m);
      let art = 0;
      if (metrics.uniqueWaves.length > 0) {
        metrics.uniqueWaves.forEach((w) => {
          art += w.artifacts || 0;
        });
      } else if (((m.totalClaimedMsu || 0) > 0 || (m.totalClaimedLithium || 0) > 0) && m.cumulativeRewards) {
        art += m.cumulativeRewards.artifacts || 0;
      }
      map[key].artifacts += art;
    });

    return dateTimeline.map((t) => ({
      ...t,
      ...(map[t.date] || { artifacts: 0 })
    }));
  }, [filteredMissions, dateTimeline]);

  // 6. Lithium Spent Dataset
  const lithiumData = useMemo(() => {
    const map: Record<string, { lithium: number; gross: number; missionCount: number }> = {};
    filteredMissions.forEach((m) => {
      const d = getMissionDate(m);
      const key = toLocaleDateKey(d);
      if (!map[key]) map[key] = { lithium: 0, gross: 0, missionCount: 0 };

      const metrics = getUniqueMissionMetrics(m);
      map[key].lithium += metrics.lithium;
      map[key].gross += metrics.gross;
      map[key].missionCount += 1;
    });

    return dateTimeline.map((t) => ({
      ...t,
      lithium: (map[t.date] && map[t.date].lithium) || 0,
      gross: (map[t.date] && map[t.date].gross) || 0,
      missionCount: (map[t.date] && map[t.date].missionCount) || 0,
      yield: (map[t.date] && map[t.date].lithium > 0) ? Number((map[t.date].gross / map[t.date].lithium).toFixed(1)) : 0
    }));
  }, [filteredMissions, dateTimeline]);

  // Peak daily yield across 30 days
  const peakDailyYield = useMemo(() => {
    let peak = { displayDate: '-', yield: 0 };
    lithiumData.forEach((d: any) => {
      if (d.yield > peak.yield) {
        peak = { displayDate: d.displayDate, yield: d.yield };
      }
    });
    return peak;
  }, [lithiumData]);

  // Account-scoped Scan Logs & Scanned Anomalies for Scan Costs Graph + Optimal Cutoff Advisor
  const accountScans = useMemo(() => {
    if (!activeAccount) return [];
    const activePid = String(activeAccount.playerId || '').trim();
    const activeUni = activeAccount.universe ? cleanUniverseId(activeAccount.universe) : '';
    return allOrionScans.filter((s) => {
      const sPid = s.playerId ? String(s.playerId).trim() : '';
      const sUni = s.universe ? cleanUniverseId(s.universe) : '';
      if (activePid && sPid && sPid !== 'unknown' && sPid !== activePid) return false;
      if (activeUni && sUni && !isSameUniverse(sUni, activeUni)) return false;
      return true;
    });
  }, [allOrionScans, activeAccount]);

  const accountScannedAnomalies = useMemo(() => {
    if (!activeAccount) return [];
    const activePid = String(activeAccount.playerId || '').trim();
    const activeUni = activeAccount.universe ? cleanUniverseId(activeAccount.universe) : '';
    return allScannedAnomalies.filter((r) => {
      const rPid = r.playerId ? String(r.playerId).trim() : '';
      const rUni = r.universe ? cleanUniverseId(r.universe) : '';
      if (activePid && rPid && rPid !== 'unknown' && rPid !== activePid) return false;
      if (activeUni && rUni && !isSameUniverse(rUni, activeUni)) return false;
      return true;
    });
  }, [allScannedAnomalies, activeAccount]);

  const scanAnalytics = useMemo(() => {
    const dayMap: Record<string, { scanLithium: number; scanCount: number }> = {};
    accountScans.forEach((s) => {
      const ts = Number(s.timestamp) || 0;
      const ms = ts > 1e11 ? ts : ts * 1000;
      if (!ms) return;
      const d = new Date(ms);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      if (!dayMap[key]) dayMap[key] = { scanLithium: 0, scanCount: 0 };
      dayMap[key].scanLithium += Number(s.scanCostLithium) || 0;
      dayMap[key].scanCount += 1;
    });

    const claimByDate: Record<string, { spent: number; gross: number }> = {};
    lithiumData.forEach((d: any) => {
      claimByDate[d.date] = { spent: Number(d.lithium) || 0, gross: Number(d.gross) || 0 };
    });

    const chartData = dateTimeline.map((t) => {
      const scanEntry = dayMap[t.date] || { scanLithium: 0, scanCount: 0 };
      const claimEntry = claimByDate[t.date] || { spent: 0, gross: 0 };
      const totalLi = scanEntry.scanLithium + claimEntry.spent;
      const scanSharePct = totalLi > 0 ? Number(((scanEntry.scanLithium / totalLi) * 100).toFixed(1)) : 0;
      const effectiveYield = totalLi > 0 ? Number((claimEntry.gross / totalLi).toFixed(1)) : 0;
      return {
        date: t.date,
        displayDate: t.displayDate,
        scanLithium: Math.round(scanEntry.scanLithium),
        claimLithium: Math.round(claimEntry.spent),
        scanCount: scanEntry.scanCount,
        avgCostPerScan: scanEntry.scanCount > 0 ? Math.round(scanEntry.scanLithium / scanEntry.scanCount) : 0,
        scanSharePct,
        effectiveYield
      };
    });

    const totalScanLithium30d = chartData.reduce((sum, d) => sum + d.scanLithium, 0);
    const totalScans30d = chartData.reduce((sum, d) => sum + d.scanCount, 0);
    const totalClaimLithium30d = chartData.reduce((sum, d) => sum + d.claimLithium, 0);
    const totalGross30d = lithiumData.reduce((sum: number, d: any) => sum + (Number(d.gross) || 0), 0);
    const combinedLi30d = totalScanLithium30d + totalClaimLithium30d;
    const scanSharePct30d = combinedLi30d > 0 ? (totalScanLithium30d / combinedLi30d) * 100 : 0;
    const claimYield30d = totalClaimLithium30d > 0 ? totalGross30d / totalClaimLithium30d : stats.avgYield;
    const effectiveYield30d = combinedLi30d > 0 ? totalGross30d / combinedLi30d : 0;

    // Empire Lithium/h & total IAS levels
    const ecoSpeed = Number(activeAccount?.universeSpeed) || 1;
    const totalIasLevels = empireTotals[45] || 0;
    const liTotalPerHour = userPlanets.reduce(
      (sum, p) => sum + calculateLithiumProduction(getPlanetAnomalyLevel(p, 45), ecoSpeed),
      0
    );
    const currentMaxScanCost = liTotalPerHour > 0 ? Math.round(liTotalPerHour / 2) : 0;

    const cutoffAll = solveOptimalCutoffEStar(accountScannedAnomalies, {
      maxResults: scanMaxResults,
      filterMode: 'all',
      currentScanCost: currentMaxScanCost,
      currentMaxLevel: totalIasLevels,
      economySpeed: ecoSpeed
    });
    const cutoffCombat = solveOptimalCutoffEStar(accountScannedAnomalies, {
      maxResults: scanMaxResults,
      filterMode: 'pvp_combat',
      currentScanCost: currentMaxScanCost,
      currentMaxLevel: totalIasLevels,
      economySpeed: ecoSpeed
    });
    const cutoffDelivery = solveOptimalCutoffEStar(accountScannedAnomalies, {
      maxResults: scanMaxResults,
      filterMode: 'pvp_delivery',
      currentScanCost: currentMaxScanCost,
      currentMaxLevel: totalIasLevels,
      economySpeed: ecoSpeed
    });

    const activeCutoff =
      scanFilterMode === 'pvp_combat' ? cutoffCombat :
      scanFilterMode === 'pvp_delivery' ? cutoffDelivery :
      scanFilterMode === 'pvp'
        ? solveOptimalCutoffEStar(accountScannedAnomalies, {
            maxResults: scanMaxResults,
            filterMode: 'pvp',
            currentScanCost: currentMaxScanCost,
            currentMaxLevel: totalIasLevels,
            economySpeed: ecoSpeed
          })
        : cutoffAll;

    const maxResultsCurve = evaluateMaxResultsCurve(accountScannedAnomalies, scanMaxResults, liTotalPerHour, {
      filterMode: scanFilterMode,
      currentScanCost: currentMaxScanCost,
      currentMaxLevel: totalIasLevels,
      economySpeed: ecoSpeed
    });

    const slotsEstimate = evaluateConcurrentSlotsNeeded(activeCutoff, scanActiveHours);
    const normalizedRanking = aggregateNormalizedMissionTypes(accountScannedAnomalies, 5, undefined, ecoSpeed).slice(0, 10);

    return {
      chartData,
      totalScanLithium30d,
      totalScans30d,
      avgCostPerScan: totalScans30d > 0 ? totalScanLithium30d / totalScans30d : 0,
      scanSharePct30d,
      claimYield30d,
      effectiveYield30d,
      liTotalPerHour,
      cutoffAll,
      cutoffCombat,
      cutoffDelivery,
      activeCutoff,
      maxResultsCurve,
      slotsEstimate,
      normalizedRanking
    };
  }, [
    accountScans,
    accountScannedAnomalies,
    dateTimeline,
    lithiumData,
    stats.avgYield,
    activeAccount?.universeSpeed,
    empireTotals,
    userPlanets,
    scanMaxResults,
    scanFilterMode,
    scanActiveHours
  ]);

  // Graph Tab Aggregate Summaries
  const graphSummaries = useMemo(() => {
    // Overview counts
    let pvpCombatCount = 0;
    let pveCombatCount = 0;
    let pvpDeliveryCount = 0;
    let pveDeliveryCount = 0;

    // Resource totals
    let totalMetal = 0;
    let totalCrystal = 0;
    let totalDeut = 0;
    let totalMsu = 0;

    // Ship totals
    let totalShips = 0;
    let totalShipsMsu = 0;
    const shipCounts: Record<string, number> = {};

    // LF XP & Artifacts & Lithium
    let totalLfXp = 0;
    let totalArtifacts = 0;
    let totalLithium = 0;

    filteredMissions.forEach((m) => {
      const isCombat = m.category === 'combat' ||
        (m.fleetLossesMsu || 0) > 0 ||
        (m.combatReportIds && m.combatReportIds.length > 0) ||
        m.name?.toLowerCase().includes('rescue') ||
        m.name?.toLowerCase().includes('combat') ||
        m.name?.toLowerCase().includes('resource:');
      const isPve = m.environment === 'pve';

      if (isPve && isCombat) pveCombatCount++;
      else if (!isPve && isCombat) pvpCombatCount++;
      else if (isPve && !isCombat) pveDeliveryCount++;
      else pvpDeliveryCount++;

      const metrics = getUniqueMissionMetrics(m);
      totalLithium += metrics.lithium;

      if (metrics.uniqueWaves.length > 0) {
        metrics.uniqueWaves.forEach((w) => {
          const clean = getRawWaveResources(w.metal || 0, w.crystal || 0, w.deuterium || 0, w.msuValue || 0, w.ships, w.claimMethod === 'server_reconciliation');
          totalMetal += clean.metal;
          totalCrystal += clean.crystal;
          totalDeut += clean.deuterium;
          totalMsu += Math.round(clean.metal + clean.crystal * 1.5 + clean.deuterium * 3);
          totalLfXp += w.lifeformXp || 0;
          totalArtifacts += w.artifacts || 0;
          if (w.ships) {
            Object.entries(w.ships).forEach(([s, c]) => {
              totalShips += c;
              shipCounts[s] = (shipCounts[s] || 0) + c;
              const unitMsu = SHIP_MSU_MAP[s] || SHIP_MSU_MAP[s.toLowerCase()] || 0;
              totalShipsMsu += c * unitMsu;
            });
          }
        });
      } else if (((m.totalClaimedMsu || 0) > 0 || (m.totalClaimedLithium || 0) > 0) && m.cumulativeRewards) {
        const clean = getRawWaveResources(
          m.cumulativeRewards.metal || 0,
          m.cumulativeRewards.crystal || 0,
          m.cumulativeRewards.deuterium || 0,
          m.cumulativeRewards.msu || m.totalClaimedMsu || 0,
          m.cumulativeRewards.ships,
          true
        );
        totalMetal += clean.metal;
        totalCrystal += clean.crystal;
        totalDeut += clean.deuterium;
        totalMsu += Math.round(clean.metal + clean.crystal * 1.5 + clean.deuterium * 3);
        totalLfXp += m.cumulativeRewards.lifeformXp || 0;
        totalArtifacts += m.cumulativeRewards.artifacts || 0;
        if (m.cumulativeRewards.ships) {
          Object.entries(m.cumulativeRewards.ships).forEach(([s, c]) => {
            totalShips += c;
            shipCounts[s] = (shipCounts[s] || 0) + c;
            const unitMsu = SHIP_MSU_MAP[s] || SHIP_MSU_MAP[s.toLowerCase()] || 0;
            totalShipsMsu += c * unitMsu;
          });
        }
      }

      if (metrics.debrisHarvests.length > 0) {
        metrics.debrisHarvests.forEach((dh) => {
          totalMetal += dh.metal || 0;
          totalCrystal += dh.crystal || 0;
          totalDeut += dh.deuterium || 0;
          totalMsu += dh.msuValue || 0;
        });
      }
    });

    let topShip = '-';
    let topShipCount = 0;
    Object.entries(shipCounts).forEach(([s, c]) => {
      if (c > topShipCount) {
        topShip = s;
        topShipCount = c;
      }
    });

    return {
      pvpCombatCount,
      pveCombatCount,
      pvpDeliveryCount,
      pveDeliveryCount,
      totalMetal,
      totalCrystal,
      totalDeut,
      totalMsu,
      totalShips,
      totalShipsMsu,
      topShip,
      topShipCount,
      totalLfXp,
      totalArtifacts,
      totalLithium
    };
  }, [filteredMissions]);

  // Series toggle handlers
  const toggleOverviewSeries = (id: string) => {
    setVisibleOverview((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleResourceSeries = (id: string) => {
    setVisibleResources((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleShipSeries = (name: string) => {
    setVisibleShips((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const ongoingMissions = useMemo(() => {
    return missions.filter((m) => !isMissionEffectivelyCompleted(m, nowSec));
  }, [missions, nowSec]);

  const eStarCutoff = scanAnalytics.activeCutoff.ready ? scanAnalytics.activeCutoff.eStar : null;

  const sortedMissions = useMemo(() => {
    const base = filterMinYield && eStarCutoff !== null
      ? filteredMissions.filter((m) => getUniqueMissionMetrics(m).yieldRatio >= eStarCutoff)
      : filteredMissions;

    const copy = [...base];
    copy.sort((a, b) => {
      const ma = getUniqueMissionMetrics(a);
      const mb = getUniqueMissionMetrics(b);
      let va = 0;
      let vb = 0;
      switch (sortKey) {
        case 'date':
          va = toMs(a.createdAt || a.spawnedTimestamp);
          vb = toMs(b.createdAt || b.spawnedTimestamp);
          break;
        case 'waves':
          va = a.currentWave || ma.uniqueWaves.length || 0;
          vb = b.currentWave || mb.uniqueWaves.length || 0;
          break;
        case 'gross':
          va = ma.gross;
          vb = mb.gross;
          break;
        case 'losses':
          va = ma.losses;
          vb = mb.losses;
          break;
        case 'net':
          va = ma.net;
          vb = mb.net;
          break;
        case 'lithium':
          va = ma.netLithium;
          vb = mb.netLithium;
          break;
        case 'yield':
          va = ma.yieldRatio;
          vb = mb.yieldRatio;
          break;
      }
      return sortDir === 'asc' ? va - vb : vb - va;
    });
    return copy;
  }, [filteredMissions, filterMinYield, eStarCutoff, sortKey, sortDir]);

  const totalPages = Math.max(1, Math.ceil(sortedMissions.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedMissions = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return sortedMissions.slice(start, start + pageSize);
  }, [sortedMissions, safePage, pageSize]);

  const toggleSort = (key: typeof sortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortKey(key);
      setSortDir('desc');
    }
  };

  const handlePlanetSort = (col: typeof planetSortBy) => {
    if (planetSortBy === col) {
      setPlanetSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setPlanetSortBy(col);
      setPlanetSortDir(col === 'coords' ? 'asc' : 'desc');
    }
  };

  const sortedPlanets = useMemo(() => {
    const copy = [...userPlanets];
    const dir = planetSortDir === 'asc' ? 1 : -1;
    if (planetSortBy === 'coords') {
      return planetSortDir === 'asc' ? copy : copy.reverse();
    }
    if (planetSortBy === 'total') {
      const sumAll = (p: any) => ANOMALY_BUILDINGS.reduce((s, b) => s + getPlanetAnomalyLevel(p, b.id), 0);
      copy.sort((a, b) => (sumAll(a) - sumAll(b)) * dir);
      return copy;
    }
    const techMap: Record<'scanner' | 'metal' | 'crystal' | 'deut' | 'lithium' | 'ships' | 'xpart' | 'convert', number> = {
      scanner: 45,
      metal: 4003,
      crystal: 4004,
      deut: 4006,
      lithium: 4002,
      ships: 4001,
      xpart: 4005,
      convert: 4007,
    };
    const tid = techMap[planetSortBy];
    copy.sort((a, b) => (getPlanetAnomalyLevel(a, tid) - getPlanetAnomalyLevel(b, tid)) * dir);
    return copy;
  }, [userPlanets, planetSortBy, planetSortDir]);

  const investmentBreakdown = useMemo(
    () => calculateGameplayInvestments(userPlanets, conversionRates),
    [userPlanets, conversionRates]
  );

  const activeTabMeta: Record<AnomalyTabId, { title: string; subtitle: string }> = {
    overview: { title: 'Anomaly Types Breakdown', subtitle: 'Daily frequency across PvP and PvE missions (30 Days)' },
    resources: { title: 'Resource Finds & MSU Yield', subtitle: 'Daily loot + harvested debris across all waves' },
    ships: { title: 'Ships Salvaged', subtitle: 'Daily ships recovered from anomaly waves' },
    ships_msu: { title: 'Ships Value (MSU)', subtitle: 'Daily metal, crystal, deuterium, and total MSU value of recovered ships' },
    lifeform_xp: { title: 'Lifeform XP', subtitle: 'Daily lifeform experience gained from anomalies' },
    artifacts: { title: 'Artifacts Recovered', subtitle: 'Daily artifacts recovered from anomaly missions' },
    lithium: { title: 'Lithium Fuel Spent', subtitle: 'Daily lithium spent across missions' },
    lithium_yield: { title: 'Fuel Efficiency & Yield', subtitle: 'Daily MSU return per Lithium invested' },
    scan_costs: { title: 'Scan Costs & Optimal Cutoff (E*)', subtitle: 'Daily scan spend, E* threshold, and Scanner upgrade ROI' },
  };

  return (
    <div className="anomalies-obsidian">
      <div className="ao-inner">
        {/* 1. Header */}
      <header className="ao-header">
        <div className="ao-title-group">
          <h1>Project Orion Anomalies</h1>
          <div className="ao-title-sub">
            Anomaly dashboard, wave rewards balance sheet, and colony infrastructure.
          </div>
        </div>
        <div className="ao-header-meta">
          <div className="ao-meta-pill">
            <span>Planets</span>
            <strong className="mono">{userPlanets.length}</strong>
          </div>
          <div className="ao-meta-pill">
            <span>Scanner</span>
            <strong className="mono info">{empireTotals[45] || 0} lvl</strong>
          </div>
          {eStarCutoff !== null && (
            <div className="ao-meta-pill">
              <span>E* Cutoff</span>
              <strong className="mono pos">{eStarCutoff.toFixed(1)}x</strong>
            </div>
          )}
          <button
            type="button"
            className="ao-meta-pill ao-meta-pill-btn ao-meta-pill-exp"
            onClick={() => setIsInvestmentModalOpen(true)}
            title="Inspect Expedition & Orion MSU investment breakdown"
          >
            <span>Expedition Investments</span>
            <strong className="mono">{formatNumber(investmentBreakdown.expeditionTotalMsu)} MSU</strong>
          </button>
          <button
            type="button"
            className="ao-meta-pill ao-meta-pill-btn ao-meta-pill-orion"
            onClick={() => setIsInvestmentModalOpen(true)}
            title="Inspect Expedition & Orion MSU investment breakdown"
          >
            <span>Orion Investments</span>
            <strong className="mono">{formatNumber(investmentBreakdown.orionTotalMsu)} MSU</strong>
          </button>
        </div>
      </header>

      <main className="ao-main">
        {/* 2. Hero Split Row */}
        <section className="ao-hero-split">
          {/* Left Stack: Ongoing Operations + Empire Bonus Summary */}
          <div className="ao-left-stack">
            {/* Ongoing Operations */}
            <div className="ao-card">
              <div className="ao-card-head">
                <span className="ao-card-title">Ongoing Operations</span>
                <span className="ao-live-badge">
                  <span className="ao-live-dot" />
                  {ongoingMissions.length} Active
                </span>
              </div>
              {ongoingMissions.length === 0 ? (
                <div className="mut" style={{ fontSize: "12px", padding: "8px 0" }}>
                  No active anomaly missions right now.
                </div>
              ) : (
                <div className="ao-ongoing-list">
                  {ongoingMissions.map((m) => {
                    const metrics = getUniqueMissionMetrics(m);
                    const totalW = Math.max(m.totalWaves || 1, metrics.uniqueWaves.length || 1);
                    const curW = m.currentWave || metrics.uniqueWaves.length || 0;
                    const remSec = m.despawnTimestamp ? m.despawnTimestamp - nowSec : 0;
                    const cleanCoords = m.coords?.replace(/[\[\]]/g, "").trim();
                    return (
                      <div
                        key={m.id}
                        className="ao-ongoing-item"
                        onClick={() => {
                          setExpandedMissionId(m.id);
                          document.getElementById("ao-mission-ledger")?.scrollIntoView({ behavior: "smooth", block: "start" });
                        }}
                      >
                        <div className="ao-ongoing-top">
                          <div className="ao-ongoing-name">
                            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {m.name || "Anomaly"}
                            </span>
                            {cleanCoords && <span className="coords">[{cleanCoords}]</span>}
                          </div>
                          <span className="ao-ongoing-timer">
                            {remSec > 0 ? formatRemainingDuration(remSec) : "Active"}
                          </span>
                        </div>
                        <div className="ao-ongoing-bot">
                          <div className="ao-wave-segs">
                            {Array.from({ length: Math.min(totalW, 10) }).map((_, idx) => {
                              const wNum = idx + 1;
                              const cls = wNum < curW ? "done" : wNum === curW ? "now" : "";
                              return <span key={wNum} className={`ao-wave-seg ${cls}`} />;
                            })}
                            <span className="mono mut" style={{ fontSize: "11px", marginLeft: "4px" }}>
                              {curW}/{totalW}
                            </span>
                          </div>
                          <span className={`mono ${metrics.net >= 0 ? "pos" : "neg"}`} style={{ fontSize: "11.5px", fontWeight: 700 }}>
                            {metrics.net !== 0 ? `${metrics.net >= 0 ? "+" : ""}${formatNumber(metrics.net)}` : "En route"}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Empire Bonus Summary */}
            <div className="ao-card">
              <div className="ao-card-head">
                <span className="ao-card-title">Empire Bonus Summary</span>
                <span className="ao-card-sub">{userPlanets.length} colonies</span>
              </div>
              <div className="ao-bonus-grid">
                {ANOMALY_BUILDINGS.map((b) => {
                  const totalLvl = empireTotals[b.id] || 0;
                  const valText = b.id === 45
                    ? `${totalLvl} lvl`
                    : b.id === 4007
                    ? `-${(totalLvl * 0.05).toFixed(2)}%`
                    : `+${(totalLvl * 0.2).toFixed(1)}%`;
                  return (
                    <div key={b.id} className="ao-bonus-tile" title={b.description}>
                      <img
                        src={b.icon}
                        alt={b.shortName}
                        className="ao-bonus-ico"
                        style={{ opacity: totalLvl > 0 ? 1 : 0.45 }}
                      />
                      <div style={{ minWidth: 0 }}>
                        <div className="ao-bonus-lbl">{b.shortName}</div>
                        <div className="ao-bonus-val" style={{ color: totalLvl > 0 ? b.color : "var(--oc-text-3)" }}>
                          {valText}
                          {b.type === "bonus" && <span className="ao-bonus-lvl">({totalLvl})</span>}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Right Column: Unified 8-Tab Chart Sheet */}
          <div className="ao-card ao-chart-sheet">
            <div className="ao-chart-head">
              <div>
                <div className="ao-card-title" style={{ fontSize: "14px" }}>
                  {activeTabMeta[activeGraphTab].title}
                </div>
                <div className="ao-card-sub" style={{ marginTop: "2px" }}>
                  {activeTabMeta[activeGraphTab].subtitle}
                </div>
              </div>
              <div className="ao-chart-tabs">
                {ANOMALY_TABS.map((tab) => {
                  const isActive =
                    (tab.id === "lithium" && activeGraphTab === "lithium" && lithiumSubTab === "spent") ||
                    (tab.id === "lithium_yield" && ((activeGraphTab === "lithium" && lithiumSubTab === "yield") || activeGraphTab === "lithium_yield")) ||
                    (tab.id !== "lithium" && tab.id !== "lithium_yield" && activeGraphTab === tab.id);
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      className={`ao-chart-tab ${isActive ? "active" : ""}`}
                      onClick={() => {
                        if (tab.id === "lithium") {
                          setActiveGraphTab("lithium");
                          setLithiumSubTab("spent");
                        } else if (tab.id === "lithium_yield") {
                          setActiveGraphTab("lithium_yield");
                          setLithiumSubTab("yield");
                        } else {
                          setActiveGraphTab(tab.id);
                        }
                      }}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: "12px" }}>
            {activeGraphTab === 'overview' && (
              <div style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Activity size={18} color="#f97316" />
                    <span style={{ fontSize: '0.92rem', fontWeight: 800, color: '#f8fafc', letterSpacing: '0.02em' }}>
                      Anomaly Types Breakdown
                    </span>
                  </div>
                  <span style={{ fontSize: '0.75rem', color: '#94a3b8' }}>
                    Daily frequency (30 Days)
                  </span>
                </div>

                <div style={{ display: 'flex', flex: 1, gap: '14px', minHeight: '380px' }}>
                  <div style={{ flex: 1, minWidth: 0, minHeight: '380px' }}>
                    <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0} debounce={50}>
                      <AreaChart data={overviewData}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255,255,255,0.05)" />
                        <XAxis dataKey="displayDate" axisLine={false} tickLine={false} tick={{ fill: 'rgba(255,255,255,0.5)', fontSize: 10 }} dy={8} minTickGap={25} />
                        <YAxis axisLine={false} tickLine={false} tick={{ fill: 'rgba(255,255,255,0.5)', fontSize: 11 }} allowDecimals={false} tickFormatter={formatYAxis} width={45} />
                        <Tooltip content={<CustomTooltip />} cursor={{ stroke: 'rgba(255,255,255,0.2)', strokeWidth: 1 }} />
                        {OVERVIEW_CATEGORIES.map((cat) => (
                          <Area
                            key={cat.id}
                            name={cat.label}
                            type="monotone"
                            dataKey={cat.id}
                            stackId="1"
                            stroke={cat.color}
                            fill={cat.color}
                            fillOpacity={visibleOverview.has(cat.id) ? 0.6 : 0}
                            strokeOpacity={visibleOverview.has(cat.id) ? 1 : 0}
                            strokeWidth={2}
                            hide={!visibleOverview.has(cat.id)}
                          />
                        ))}
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>

                  {/* Legends & Toggles */}
                  <div style={{ width: '145px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    {OVERVIEW_CATEGORIES.map((cat) => {
                      const isVis = visibleOverview.has(cat.id);
                      return (
                        <div
                          key={cat.id}
                          onClick={() => toggleOverviewSeries(cat.id)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                            padding: '7px 10px',
                            borderRadius: '6px',
                            cursor: 'pointer',
                            background: isVis ? 'rgba(255,255,255,0.06)' : 'transparent',
                            border: '1px solid rgba(255,255,255,0.06)',
                            transition: 'all 0.2s',
                            userSelect: 'none'
                          }}
                        >
                          <div style={{ width: '10px', height: '10px', borderRadius: '2px', background: cat.color, opacity: isVis ? 1 : 0.3, flexShrink: 0 }} />
                          <span style={{ fontSize: '0.72rem', color: isVis ? '#fff' : 'rgba(255,255,255,0.3)', fontWeight: 600 }}>
                            {cat.label}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Bottom Mini KPI Deck */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px', marginTop: 'auto' }}>
                  <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(244,63,94,0.25)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>PvP Combat</div>
                    <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#f43f5e' }}>{graphSummaries.pvpCombatCount}</div>
                  </div>
                  <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(56,189,248,0.25)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>PvE Combat</div>
                    <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#38bdf8' }}>{graphSummaries.pveCombatCount}</div>
                  </div>
                  <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(249,115,22,0.25)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>PvP Delivery</div>
                    <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#f97316' }}>{graphSummaries.pvpDeliveryCount}</div>
                  </div>
                  <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(16,185,129,0.25)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>PvE Delivery</div>
                    <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#10b981' }}>{graphSummaries.pveDeliveryCount}</div>
                  </div>
                </div>
              </div>
            )}

            {/* 2. Tab: Resources */}
            {activeGraphTab === 'resources' && (
              <div style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Database size={18} color="#38bdf8" />
                    <span style={{ fontSize: '0.92rem', fontWeight: 800, color: '#f8fafc', letterSpacing: '0.02em' }}>
                      Resource Finds & MSU Yield
                    </span>
                  </div>
                  <span style={{ fontSize: '0.75rem', color: '#94a3b8' }}>
                    Daily loot + debris (30 Days)
                  </span>
                </div>

                <div style={{ display: 'flex', flex: 1, gap: '14px', minHeight: '380px' }}>
                  <div style={{ flex: 1, minWidth: 0, minHeight: '380px' }}>
                    <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0} debounce={50}>
                      <AreaChart data={resourcesData}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255,255,255,0.05)" />
                        <XAxis dataKey="displayDate" axisLine={false} tickLine={false} tick={{ fill: 'rgba(255,255,255,0.5)', fontSize: 10 }} dy={8} minTickGap={25} />
                        <YAxis axisLine={false} tickLine={false} tick={{ fill: 'rgba(255,255,255,0.5)', fontSize: 11 }} tickFormatter={formatYAxis} width={45} />
                        <Tooltip content={<CustomTooltip />} cursor={{ stroke: 'rgba(255,255,255,0.2)', strokeWidth: 1 }} />
                        <Area name="Metal" type="monotone" dataKey="metal" stackId="1" stroke="#E6953C" fill="#E6953C" fillOpacity={visibleResources.has('metal') ? 0.6 : 0} strokeOpacity={visibleResources.has('metal') ? 1 : 0} strokeWidth={2} hide={!visibleResources.has('metal')} />
                        <Area name="Crystal" type="monotone" dataKey="crystal" stackId="1" stroke="#4CAEE6" fill="#4CAEE6" fillOpacity={visibleResources.has('crystal') ? 0.6 : 0} strokeOpacity={visibleResources.has('crystal') ? 1 : 0} strokeWidth={2} hide={!visibleResources.has('crystal')} />
                        <Area name="Deuterium" type="monotone" dataKey="deuterium" stackId="1" stroke="#43D159" fill="#43D159" fillOpacity={visibleResources.has('deuterium') ? 0.6 : 0} strokeOpacity={visibleResources.has('deuterium') ? 1 : 0} strokeWidth={2} hide={!visibleResources.has('deuterium')} />
                        <Area name="Resource Units (MSU)" type="monotone" dataKey="msu" stroke="#38bdf8" fill="#38bdf8" fillOpacity={visibleResources.has('msu') ? 0.15 : 0} strokeOpacity={visibleResources.has('msu') ? 0.85 : 0} strokeWidth={2.5} strokeDasharray="5 5" hide={!visibleResources.has('msu')} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>

                  {/* Legends & Toggles */}
                  <div style={{ width: '145px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    {RESOURCE_SERIES.map((res) => {
                      const isVis = visibleResources.has(res.id);
                      return (
                        <div
                          key={res.id}
                          onClick={() => toggleResourceSeries(res.id)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                            padding: '7px 10px',
                            borderRadius: '6px',
                            cursor: 'pointer',
                            background: isVis ? 'rgba(255,255,255,0.06)' : 'transparent',
                            border: '1px solid rgba(255,255,255,0.06)',
                            transition: 'all 0.2s',
                            userSelect: 'none'
                          }}
                        >
                          <div style={{ width: '10px', height: '10px', borderRadius: '2px', background: res.color, opacity: isVis ? 1 : 0.3, flexShrink: 0 }} />
                          <span style={{ fontSize: '0.72rem', color: isVis ? '#fff' : 'rgba(255,255,255,0.3)', fontWeight: 600 }}>
                            {res.label}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Bottom Mini KPI Deck */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px', marginTop: 'auto' }}>
                  <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(230,149,60,0.25)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Metal</div>
                    <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#E6953C' }}>+{formatNumber(graphSummaries.totalMetal)}</div>
                  </div>
                  <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(76,174,230,0.25)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Crystal</div>
                    <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#4CAEE6' }}>+{formatNumber(graphSummaries.totalCrystal)}</div>
                  </div>
                  <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(67,209,89,0.25)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Deuterium</div>
                    <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#43D159' }}>+{formatNumber(graphSummaries.totalDeut)}</div>
                  </div>
                  <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(56,189,248,0.25)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Total MSU</div>
                    <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#38bdf8' }}>+{formatNumber(graphSummaries.totalMsu)}</div>
                  </div>
                </div>
              </div>
            )}

            {/* 3. Tab: Ships */}
            {activeGraphTab === 'ships' && (
              <div style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Ship size={18} color="#a855f7" />
                    <span style={{ fontSize: '0.92rem', fontWeight: 800, color: '#f8fafc', letterSpacing: '0.02em' }}>
                      Ship Findings
                    </span>
                  </div>
                  <span style={{ fontSize: '0.75rem', color: '#94a3b8' }}>
                    All ship types found (30 Days)
                  </span>
                </div>

                <div style={{ display: 'flex', flex: 1, gap: '14px', minHeight: '380px' }}>
                  <div style={{ flex: 1, minWidth: 0, minHeight: '380px' }}>
                    {availableShips.length > 0 ? (
                      <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0} debounce={50}>
                        <AreaChart data={shipsData}>
                          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255,255,255,0.05)" />
                          <XAxis dataKey="displayDate" axisLine={false} tickLine={false} tick={{ fill: 'rgba(255,255,255,0.5)', fontSize: 10 }} dy={8} minTickGap={25} />
                          <YAxis axisLine={false} tickLine={false} tick={{ fill: 'rgba(255,255,255,0.5)', fontSize: 11 }} tickFormatter={formatYAxis} width={45} />
                          <Tooltip content={<CustomTooltip />} cursor={{ stroke: 'rgba(255,255,255,0.2)', strokeWidth: 1 }} />
                          {availableShips.map((shipName, idx) => {
                            const clr = getShipColor(shipName, idx);
                            const isVis = visibleShips.has(shipName);
                            return (
                              <Area
                                key={shipName}
                                name={formatShipTitle(shipName)}
                                type="monotone"
                                dataKey={shipName}
                                stackId="1"
                                stroke={clr}
                                fill={clr}
                                fillOpacity={isVis ? 0.6 : 0}
                                strokeOpacity={isVis ? 1 : 0}
                                strokeWidth={2}
                                hide={!isVis}
                              />
                            );
                          })}
                        </AreaChart>
                      </ResponsiveContainer>
                    ) : (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#64748b', fontSize: '0.85rem' }}>
                        No ship findings logged in recent anomaly wave rewards yet.
                      </div>
                    )}
                  </div>

                  {/* Legends & Toggles */}
                  <div style={{ width: '170px', display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '420px', overflowY: 'auto' }}>
                    {availableShips.map((shipName, idx) => {
                      const clr = getShipColor(shipName, idx);
                      const isVis = visibleShips.has(shipName);
                      const titleName = formatShipTitle(shipName);
                      return (
                        <div
                          key={shipName}
                          onClick={() => toggleShipSeries(shipName)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '7px',
                            padding: '4px 8px',
                            borderRadius: '6px',
                            cursor: 'pointer',
                            background: isVis ? 'rgba(255,255,255,0.06)' : 'transparent',
                            border: '1px solid rgba(255,255,255,0.06)',
                            transition: 'all 0.2s',
                            userSelect: 'none'
                          }}
                        >
                          <div style={{ width: '8px', height: '8px', borderRadius: '2px', background: clr, opacity: isVis ? 1 : 0.3, flexShrink: 0 }} />
                          <img
                            src={getShipIconUrl(shipName)}
                            alt={titleName}
                            style={{ width: '15px', height: '15px', borderRadius: '3px', objectFit: 'cover', flexShrink: 0, opacity: isVis ? 1 : 0.35 }}
                          />
                          <span style={{ fontSize: '0.68rem', lineHeight: 1.15, color: isVis ? '#fff' : 'rgba(255,255,255,0.3)', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {titleName}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Bottom Mini KPI Deck */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px', marginTop: 'auto' }}>
                  <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(168,85,247,0.25)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Total Ships Found</div>
                    <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#a855f7' }}>{graphSummaries.totalShips.toLocaleString()}</div>
                  </div>
                  <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(250,204,21,0.25)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Ships Value (MSU)</div>
                    <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#facc15' }}>+{formatNumber(graphSummaries.totalShipsMsu)}</div>
                  </div>
                  <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(56,189,248,0.25)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Top Ship Class</div>
                    <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#38bdf8' }}>{formatShipTitle(graphSummaries.topShip)}</div>
                  </div>
                </div>
              </div>
            )}

            {/* 3b. Tab: Ships MSU */}
            {activeGraphTab === 'ships_msu' && (
              <div style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Layers size={18} color="#facc15" />
                    <span style={{ fontSize: '0.92rem', fontWeight: 800, color: '#f8fafc', letterSpacing: '0.02em' }}>
                      Ships Resource &amp; MSU Breakdown
                    </span>
                  </div>
                  <span style={{ fontSize: '0.75rem', color: '#94a3b8' }}>
                    Daily Metal, Crystal, Deuterium &amp; Resource Units (MSU) (30 Days)
                  </span>
                </div>

                <div style={{ display: 'flex', flex: 1, gap: '14px', minHeight: '380px' }}>
                  <div style={{ flex: 1, minWidth: 0, minHeight: '380px' }}>
                    <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0} debounce={50}>
                      <AreaChart data={shipsMsuData}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255,255,255,0.05)" />
                        <XAxis dataKey="displayDate" axisLine={false} tickLine={false} tick={{ fill: 'rgba(255,255,255,0.5)', fontSize: 10 }} dy={8} minTickGap={25} />
                        <YAxis axisLine={false} tickLine={false} tick={{ fill: 'rgba(255,255,255,0.5)', fontSize: 11 }} tickFormatter={formatYAxis} width={50} />
                        <Tooltip content={<CustomTooltip />} cursor={{ stroke: 'rgba(255,255,255,0.2)', strokeWidth: 1 }} />
                        <Area name="Metal" type="monotone" dataKey="metal" stroke="#E6953C" fill="#E6953C" fillOpacity={visibleShipsMsu.has('metal') ? 0.22 : 0} strokeOpacity={visibleShipsMsu.has('metal') ? 1 : 0} strokeWidth={2} hide={!visibleShipsMsu.has('metal')} />
                        <Area name="Crystal" type="monotone" dataKey="crystal" stroke="#38bdf8" fill="#38bdf8" fillOpacity={visibleShipsMsu.has('crystal') ? 0.22 : 0} strokeOpacity={visibleShipsMsu.has('crystal') ? 1 : 0} strokeWidth={2} hide={!visibleShipsMsu.has('crystal')} />
                        <Area name="Deuterium" type="monotone" dataKey="deuterium" stroke="#34d399" fill="#34d399" fillOpacity={visibleShipsMsu.has('deuterium') ? 0.22 : 0} strokeOpacity={visibleShipsMsu.has('deuterium') ? 1 : 0} strokeWidth={2} hide={!visibleShipsMsu.has('deuterium')} />
                        <Area name="Resource Units (MSU)" type="monotone" dataKey="totalMsu" stroke="#facc15" fill="#facc15" fillOpacity={visibleShipsMsu.has('totalMsu') ? 0.12 : 0} strokeOpacity={visibleShipsMsu.has('totalMsu') ? 1 : 0} strokeWidth={2.5} hide={!visibleShipsMsu.has('totalMsu')} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>

                  {/* Right-side Legend & Toggles */}
                  <div style={{ width: '170px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    {[
                      { id: 'metal', label: 'Metal', color: '#E6953C' },
                      { id: 'crystal', label: 'Crystal', color: '#38bdf8' },
                      { id: 'deuterium', label: 'Deuterium', color: '#34d399' },
                      { id: 'totalMsu', label: 'Resource Units (MSU)', color: '#facc15' },
                    ].map((item) => {
                      const isVis = visibleShipsMsu.has(item.id);
                      return (
                        <div
                          key={item.id}
                          onClick={() => setVisibleShipsMsu((prev) => {
                            const next = new Set(prev);
                            if (next.has(item.id)) next.delete(item.id);
                            else next.add(item.id);
                            return next;
                          })}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                            padding: '6px 8px',
                            borderRadius: '6px',
                            cursor: 'pointer',
                            background: isVis ? 'rgba(255,255,255,0.06)' : 'transparent',
                            border: '1px solid rgba(255,255,255,0.06)',
                            transition: 'all 0.2s',
                            userSelect: 'none'
                          }}
                        >
                          <div style={{ width: '9px', height: '9px', borderRadius: '2px', background: item.color, opacity: isVis ? 1 : 0.3, flexShrink: 0 }} />
                          <span style={{ fontSize: '0.7rem', color: isVis ? '#fff' : 'rgba(255,255,255,0.3)', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {item.label}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px', marginTop: 'auto' }}>
                  <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(230,149,60,0.28)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Metal</div>
                    <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#E6953C' }}>+{formatNumber(shipsMsuTotals.totalMetal)}</div>
                  </div>
                  <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(56,189,248,0.28)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Crystal</div>
                    <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#38bdf8' }}>+{formatNumber(shipsMsuTotals.totalCrystal)}</div>
                  </div>
                  <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(52,211,153,0.28)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Deuterium</div>
                    <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#34d399' }}>+{formatNumber(shipsMsuTotals.totalDeuterium)}</div>
                  </div>
                  <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(250,204,21,0.3)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Total MSU</div>
                    <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#facc15' }}>+{formatNumber(shipsMsuTotals.totalMsu)}</div>
                  </div>
                </div>
              </div>
            )}

            {/* 4. Tab: Lifeform Experience */}
            {activeGraphTab === 'lifeform_xp' && (
              <div style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Zap size={18} color="#a855f7" />
                    <span style={{ fontSize: '0.92rem', fontWeight: 800, color: '#f8fafc', letterSpacing: '0.02em' }}>
                      Lifeform Experience
                    </span>
                  </div>
                  <span style={{ fontSize: '0.75rem', color: '#94a3b8' }}>
                    Daily XP finds (30 Days)
                  </span>
                </div>

                <div style={{ display: 'flex', flex: 1, gap: '14px', minHeight: '380px' }}>
                  <div style={{ flex: 1, minWidth: 0, minHeight: '380px' }}>
                    <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0} debounce={50}>
                      <AreaChart data={lifeformXpData}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255,255,255,0.05)" />
                        <XAxis dataKey="displayDate" axisLine={false} tickLine={false} tick={{ fill: 'rgba(255,255,255,0.5)', fontSize: 10 }} dy={8} minTickGap={25} />
                        <YAxis axisLine={false} tickLine={false} tick={{ fill: 'rgba(255,255,255,0.5)', fontSize: 11 }} tickFormatter={formatYAxis} width={45} />
                        <Tooltip content={<CustomTooltip />} cursor={{ stroke: 'rgba(255,255,255,0.2)', strokeWidth: 1 }} />
                        <Area name="Lifeform XP" type="monotone" dataKey="lifeformXp" stroke="#a855f7" fill="#a855f7" fillOpacity={0.55} strokeWidth={2.5} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>

                  {/* Summary Metric Card */}
                  <div style={{ width: '145px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <div style={{ background: 'rgba(168,85,247,0.1)', border: '1px solid rgba(168,85,247,0.3)', borderRadius: '6px', padding: '12px 10px', textAlign: 'center' }}>
                      <div style={{ fontSize: '0.7rem', color: '#94a3b8', fontWeight: 700 }}>TOTAL LF XP</div>
                      <div style={{ fontSize: '1.25rem', fontWeight: 800, color: '#a855f7', marginTop: '4px' }}>
                        +{formatNumber(graphSummaries.totalLfXp)}
                      </div>
                      <div style={{ fontSize: '0.68rem', color: '#94a3b8', marginTop: '4px' }}>
                        Across all waves
                      </div>
                    </div>
                  </div>
                </div>

                {/* Bottom Mini KPI Deck */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '8px', marginTop: 'auto' }}>
                  <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(168,85,247,0.25)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Total Experience</div>
                    <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#a855f7' }}>+{formatNumber(graphSummaries.totalLfXp)} XP</div>
                  </div>
                  <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(56,189,248,0.25)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Daily Average</div>
                    <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#38bdf8' }}>{Math.round(graphSummaries.totalLfXp / 30).toLocaleString()} / day</div>
                  </div>
                </div>
              </div>
            )}

            {/* 5. Tab: Artifacts */}
            {activeGraphTab === 'artifacts' && (
              <div style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Star size={18} color="#facc15" />
                    <span style={{ fontSize: '0.92rem', fontWeight: 800, color: '#f8fafc', letterSpacing: '0.02em' }}>
                      Ancient Artifacts
                    </span>
                  </div>
                  <span style={{ fontSize: '0.75rem', color: '#94a3b8' }}>
                    Daily artifact finds (30 Days)
                  </span>
                </div>

                <div style={{ display: 'flex', flex: 1, gap: '14px', minHeight: '380px' }}>
                  <div style={{ flex: 1, minWidth: 0, minHeight: '380px' }}>
                    <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0} debounce={50}>
                      <AreaChart data={artifactsData}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255,255,255,0.05)" />
                        <XAxis dataKey="displayDate" axisLine={false} tickLine={false} tick={{ fill: 'rgba(255,255,255,0.5)', fontSize: 10 }} dy={8} minTickGap={25} />
                        <YAxis axisLine={false} tickLine={false} tick={{ fill: 'rgba(255,255,255,0.5)', fontSize: 11 }} tickFormatter={formatYAxis} width={45} />
                        <Tooltip content={<CustomTooltip />} cursor={{ stroke: 'rgba(255,255,255,0.2)', strokeWidth: 1 }} />
                        <Area name="Artifacts" type="monotone" dataKey="artifacts" stroke="#facc15" fill="#facc15" fillOpacity={0.55} strokeWidth={2.5} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>

                  {/* Summary Metric Card */}
                  <div style={{ width: '145px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <div style={{ background: 'rgba(250,204,21,0.1)', border: '1px solid rgba(250,204,21,0.3)', borderRadius: '6px', padding: '12px 10px', textAlign: 'center' }}>
                      <div style={{ fontSize: '0.7rem', color: '#94a3b8', fontWeight: 700 }}>TOTAL ARTIFACTS</div>
                      <div style={{ fontSize: '1.25rem', fontWeight: 800, color: '#facc15', marginTop: '4px' }}>
                        +{graphSummaries.totalArtifacts.toLocaleString()}
                      </div>
                      <div style={{ fontSize: '0.68rem', color: '#94a3b8', marginTop: '4px' }}>
                        Lifeform Tech Tech Tree
                      </div>
                    </div>
                  </div>
                </div>

                {/* Bottom Mini KPI Deck */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '8px', marginTop: 'auto' }}>
                  <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(250,204,21,0.25)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Total Artifacts</div>
                    <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#facc15' }}>+{graphSummaries.totalArtifacts}</div>
                  </div>
                  <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(56,189,248,0.25)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Daily Average</div>
                    <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#38bdf8' }}>{(graphSummaries.totalArtifacts / 30).toFixed(1)} / day</div>
                  </div>
                </div>
              </div>
            )}

            {/* 6. Tab: Lithium Spent */}
            {(activeGraphTab === 'lithium' || activeGraphTab === 'lithium_yield') && (
              <div style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: '12px' }}>
                {/* Header with Subtabs Switcher */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    {lithiumSubTab === 'spent' ? (
                      <BatteryCharging size={18} color="#06b6d4" />
                    ) : (
                      <TrendingUp size={18} color="#34d399" />
                    )}
                    <span style={{ fontSize: '0.92rem', fontWeight: 800, color: '#f8fafc', letterSpacing: '0.02em' }}>
                      {lithiumSubTab === 'spent' ? 'Lithium Spent on Mission Rewards' : 'Lithium Yield Efficiency'}
                    </span>
                  </div>

                  {/* Subtabs Switcher */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px', background: 'rgba(0, 0, 0, 0.45)', borderRadius: '6px', padding: '3px', border: '1px solid rgba(255, 255, 255, 0.08)' }}>
                    <button
                      onClick={() => { setLithiumSubTab('spent'); setActiveGraphTab('lithium'); }}
                      style={{
                        padding: '4px 10px',
                        borderRadius: '4px',
                        fontSize: '0.72rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '5px',
                        background: lithiumSubTab === 'spent' ? 'rgba(6, 182, 212, 0.25)' : 'transparent',
                        color: lithiumSubTab === 'spent' ? '#38bdf8' : '#94a3b8',
                        border: lithiumSubTab === 'spent' ? '1px solid rgba(56, 189, 248, 0.5)' : '1px solid transparent',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      <BatteryCharging size={13} />
                      <span>Lithium Spent</span>
                    </button>
                    <button
                      onClick={() => { setLithiumSubTab('yield'); setActiveGraphTab('lithium_yield'); }}
                      style={{
                        padding: '4px 10px',
                        borderRadius: '4px',
                        fontSize: '0.72rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '5px',
                        background: lithiumSubTab === 'yield' ? 'rgba(52, 211, 153, 0.25)' : 'transparent',
                        color: lithiumSubTab === 'yield' ? '#34d399' : '#94a3b8',
                        border: lithiumSubTab === 'yield' ? '1px solid rgba(52, 211, 153, 0.5)' : '1px solid transparent',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      <TrendingUp size={13} />
                      <span>Lithium Yield</span>
                    </button>
                  </div>
                </div>

                {/* Subtab 1: Lithium Spent Chart */}
                {lithiumSubTab === 'spent' && (
                  <>
                    <div style={{ display: 'flex', flex: 1, gap: '14px', minHeight: '380px' }}>
                      <div style={{ flex: 1, minWidth: 0, minHeight: '380px' }}>
                        <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0} debounce={50}>
                          <AreaChart data={lithiumData}>
                            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255,255,255,0.05)" />
                            <XAxis dataKey="displayDate" axisLine={false} tickLine={false} tick={{ fill: 'rgba(255,255,255,0.5)', fontSize: 10 }} dy={8} minTickGap={25} />
                            <YAxis axisLine={false} tickLine={false} tick={{ fill: 'rgba(255,255,255,0.5)', fontSize: 11 }} tickFormatter={formatYAxis} width={45} />
                            <Tooltip content={<CustomTooltip />} cursor={{ stroke: 'rgba(255,255,255,0.2)', strokeWidth: 1 }} />
                            <Area name="Lithium Spent" type="monotone" dataKey="lithium" stroke="#06b6d4" fill="#06b6d4" fillOpacity={0.55} strokeWidth={2.5} />
                          </AreaChart>
                        </ResponsiveContainer>
                      </div>

                      {/* Summary Metric Card */}
                      <div style={{ width: '145px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        <div style={{ background: 'rgba(6,182,212,0.1)', border: '1px solid rgba(6,182,212,0.3)', borderRadius: '6px', padding: '12px 10px', textAlign: 'center' }}>
                          <div style={{ fontSize: '0.7rem', color: '#94a3b8', fontWeight: 700 }}>LITHIUM FUEL</div>
                          <div style={{ fontSize: '1.25rem', fontWeight: 800, color: '#06b6d4', marginTop: '4px' }}>
                            {formatNumber(graphSummaries.totalLithium)}
                          </div>
                          <div style={{ fontSize: '0.68rem', color: '#94a3b8', marginTop: '4px' }}>
                            Yield: {graphSummaries.totalLithium > 0 ? (graphSummaries.totalMsu / graphSummaries.totalLithium).toFixed(1) + 'x' : '-'}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Bottom Mini KPI Deck */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '8px', marginTop: 'auto' }}>
                      <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(6,182,212,0.25)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                        <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Total Lithium Spent</div>
                        <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#06b6d4' }}>{formatNumber(graphSummaries.totalLithium)} Lith</div>
                      </div>
                      <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(56,189,248,0.25)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                        <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>MSU per Lithium</div>
                        <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#38bdf8' }}>{graphSummaries.totalLithium > 0 ? (graphSummaries.totalMsu / graphSummaries.totalLithium).toFixed(1) + 'x' : '-'}</div>
                      </div>
                    </div>
                  </>
                )}

                {/* Subtab 2: Lithium Yield Chart */}
                {lithiumSubTab === 'yield' && (
                  <>
                    <div style={{ display: 'flex', flex: 1, gap: '14px', minHeight: '380px' }}>
                      <div style={{ flex: 1, minWidth: 0, minHeight: '380px' }}>
                        <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0} debounce={50}>
                          <AreaChart data={lithiumData}>
                            <defs>
                              <linearGradient id="yieldGradient" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="5%" stopColor="#34d399" stopOpacity={0.6}/>
                                <stop offset="95%" stopColor="#10b981" stopOpacity={0.05}/>
                              </linearGradient>
                            </defs>
                            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255,255,255,0.05)" />
                            <XAxis dataKey="displayDate" axisLine={false} tickLine={false} tick={{ fill: 'rgba(255,255,255,0.5)', fontSize: 10 }} dy={8} minTickGap={25} />
                            <YAxis axisLine={false} tickLine={false} tick={{ fill: 'rgba(255,255,255,0.5)', fontSize: 11 }} tickFormatter={(v) => `${v}x`} width={45} />
                            <Tooltip content={<CustomTooltip />} cursor={{ stroke: 'rgba(52, 211, 153, 0.3)', strokeWidth: 1 }} />
                            <Area name="Average Yield" type="monotone" dataKey="yield" stroke="#34d399" fill="url(#yieldGradient)" strokeWidth={2.5} />
                          </AreaChart>
                        </ResponsiveContainer>
                      </div>

                      {/* Summary Metric Cards */}
                      <div style={{ width: '145px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        <div style={{ background: 'rgba(52, 211, 153, 0.08)', border: '1px solid rgba(52, 211, 153, 0.28)', borderRadius: '6px', padding: '12px 10px', textAlign: 'center' }}>
                          <div style={{ fontSize: '0.7rem', color: '#94a3b8', fontWeight: 700 }}>AVG 30D YIELD</div>
                          <div style={{ fontSize: '1.25rem', fontWeight: 800, color: '#34d399', marginTop: '4px' }}>
                            {stats.avgYield > 0 ? stats.avgYield.toFixed(1) + 'x' : '-'}
                          </div>
                          <div style={{ fontSize: '0.68rem', color: '#94a3b8', marginTop: '4px' }}>
                            MSU per Lithium
                          </div>
                        </div>

                        <div style={{ background: 'rgba(250, 204, 21, 0.08)', border: '1px solid rgba(250, 204, 21, 0.28)', borderRadius: '6px', padding: '12px 10px', textAlign: 'center' }}>
                          <div style={{ fontSize: '0.7rem', color: '#94a3b8', fontWeight: 700 }}>PEAK DAY YIELD</div>
                          <div style={{ fontSize: '1.25rem', fontWeight: 800, color: '#facc15', marginTop: '4px' }}>
                            {peakDailyYield.yield > 0 ? peakDailyYield.yield.toFixed(1) + 'x' : '-'}
                          </div>
                          <div style={{ fontSize: '0.68rem', color: '#94a3b8', marginTop: '4px' }}>
                            {peakDailyYield.displayDate !== '-' ? peakDailyYield.displayDate : 'No Data'}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Bottom Mini KPI Deck */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px', marginTop: 'auto' }}>
                      <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(250, 204, 21, 0.25)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                        <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Total Gross Won</div>
                        <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#facc15' }}>+{formatNumber(stats.totalGrossMsu)}</div>
                      </div>
                      <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(6, 182, 212, 0.25)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                        <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Total Lithium Fuel</div>
                        <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#06b6d4' }}>{formatNumber(stats.totalLithiumSpent)}</div>
                        {stats.totalCashback > 0 && (
                          <div style={{ fontSize: '0.65rem', fontWeight: 700, color: '#34d399', marginTop: '2px' }}>
                            -{formatNumber(stats.totalCashback)} cashback ({stats.cashbackPct.toFixed(1)}%)
                          </div>
                        )}
                      </div>
                      <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(52, 211, 153, 0.25)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                        <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Weighted Yield</div>
                        <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#34d399' }}>{stats.avgYield > 0 ? stats.avgYield.toFixed(1) + 'x' : '-'}</div>
                      </div>
                      <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(56, 189, 248, 0.25)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                        <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Peak Day Efficiency</div>
                        <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#38bdf8' }}>{peakDailyYield.yield > 0 ? `${peakDailyYield.displayDate} (${peakDailyYield.yield}x)` : '-'}</div>
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* TAB 9: SCAN COSTS & EFFECTIVE YIELD ADVISOR */}
            {activeGraphTab === 'scan_costs' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', height: '100%' }}>
                {/* Header & Sub-Tab Switcher */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <div style={{ width: '28px', height: '28px', borderRadius: '8px', background: 'rgba(139, 92, 246, 0.16)', border: '1px solid rgba(139, 92, 246, 0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#a78bfa' }}>
                      <Crosshair size={15} />
                    </div>
                    <div>
                      <div style={{ fontSize: '0.95rem', fontWeight: 800, color: '#f1f5f9' }}>
                        Scan Costs & Effective Yield
                      </div>
                      <div style={{ fontSize: '0.7rem', color: '#94a3b8' }}>
                        Daily Scan Lithium spend, Optimal Cutoff (E*), and Scanner upgrade ROI
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', background: 'rgba(0,0,0,0.45)', borderRadius: '7px', padding: '2px', border: '1px solid rgba(255,255,255,0.08)' }}>
                      {([
                        { id: 'graph', label: 'Scan Graph' },
                        { id: 'advisor', label: 'Upgrade Advisor & E*' },
                        { id: 'ranking', label: '1-Wave Ranking' }
                      ] as const).map((st) => (
                        <button
                          key={st.id}
                          onClick={() => setScanSubTab(st.id)}
                          style={{
                            background: scanSubTab === st.id ? 'rgba(139, 92, 246, 0.25)' : 'transparent',
                            border: scanSubTab === st.id ? '1px solid rgba(167, 139, 250, 0.55)' : '1px solid transparent',
                            borderRadius: '5px',
                            color: scanSubTab === st.id ? '#ddd6fe' : '#94a3b8',
                            fontSize: '0.72rem',
                            fontWeight: 700,
                            padding: '4px 10px',
                            cursor: 'pointer'
                          }}
                        >
                          {st.label}
                        </button>
                      ))}
                    </div>

                    {!confirmClearScanData ? (
                      <button
                        type="button"
                        onClick={() => setConfirmClearScanData(true)}
                        disabled={isClearingScanData || (accountScans.length === 0 && accountScannedAnomalies.length === 0)}
                        title="Clear logged scan costs and scanned anomaly pool for this account"
                        style={{
                          background: 'rgba(239, 68, 68, 0.1)',
                          border: '1px solid rgba(248, 113, 113, 0.3)',
                          borderRadius: '6px',
                          color: (accountScans.length === 0 && accountScannedAnomalies.length === 0) ? '#64748b' : '#fca5a5',
                          fontSize: '0.7rem',
                          fontWeight: 700,
                          padding: '5px 9px',
                          cursor: (accountScans.length === 0 && accountScannedAnomalies.length === 0) ? 'not-allowed' : 'pointer',
                          opacity: (accountScans.length === 0 && accountScannedAnomalies.length === 0) ? 0.5 : 1
                        }}
                      >
                        Clear Scan Data
                      </button>
                    ) : (
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', background: 'rgba(127, 29, 29, 0.35)', border: '1px solid rgba(248, 113, 113, 0.55)', borderRadius: '6px', padding: '3px 6px' }}>
                        <span style={{ fontSize: '0.68rem', color: '#fecaca', fontWeight: 700 }}>Clear all scans?</span>
                        <button
                          type="button"
                          disabled={isClearingScanData}
                          onClick={async () => {
                            setIsClearingScanData(true);
                            try {
                              const scanIds = accountScans.map((s) => s.id).filter((id): id is number => typeof id === 'number');
                              const anomIds = accountScannedAnomalies.map((r) => r.id).filter((id): id is number => typeof id === 'number');
                              if (scanIds.length > 0) await db.orionScans.bulkDelete(scanIds);
                              if (anomIds.length > 0) await db.scannedAnomalies.bulkDelete(anomIds);
                            } catch (err) {
                              console.warn('OGame Nexus: Failed to clear Orion scan data', err);
                            } finally {
                              setIsClearingScanData(false);
                              setConfirmClearScanData(false);
                            }
                          }}
                          style={{
                            background: '#dc2626',
                            border: 'none',
                            borderRadius: '4px',
                            color: '#ffffff',
                            fontSize: '0.68rem',
                            fontWeight: 800,
                            padding: '2px 8px',
                            cursor: 'pointer'
                          }}
                        >
                          {isClearingScanData ? 'Clearing...' : 'Yes, Clear'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmClearScanData(false)}
                          style={{
                            background: 'rgba(15, 23, 42, 0.7)',
                            border: '1px solid rgba(148, 163, 184, 0.3)',
                            borderRadius: '4px',
                            color: '#cbd5e1',
                            fontSize: '0.68rem',
                            fontWeight: 700,
                            padding: '2px 7px',
                            cursor: 'pointer'
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Subtab 1: Daily Scan Costs Graph */}
                {scanSubTab === 'graph' && (
                  <>
                    <div style={{ flex: 1, minHeight: '340px', width: '100%' }}>
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={scanAnalytics.chartData} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                          <defs>
                            <linearGradient id="scanCostGrad" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="5%" stopColor="#a78bfa" stopOpacity={0.45} />
                              <stop offset="95%" stopColor="#a78bfa" stopOpacity={0.02} />
                            </linearGradient>
                            <linearGradient id="claimCostGrad" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="5%" stopColor="#06b6d4" stopOpacity={0.28} />
                              <stop offset="95%" stopColor="#06b6d4" stopOpacity={0.01} />
                            </linearGradient>
                          </defs>
                          <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" vertical={false} />
                          <XAxis dataKey="displayDate" stroke="#64748b" fontSize={10} tickLine={false} axisLine={false} minTickGap={16} />
                          <YAxis stroke="#64748b" fontSize={10} tickLine={false} axisLine={false} tickFormatter={(v) => formatNumber(v)} width={56} />
                          <Tooltip
                            content={({ active, payload, label }) => {
                              if (!active || !payload || payload.length === 0) return null;
                              const row = payload[0]?.payload;
                              if (!row) return null;
                              return (
                                <div style={{ background: 'rgba(10, 15, 28, 0.96)', border: '1px solid rgba(167, 139, 250, 0.4)', borderRadius: '8px', padding: '10px 12px', fontSize: '0.75rem', color: '#e2e8f0', boxShadow: '0 8px 24px rgba(0,0,0,0.55)' }}>
                                  <div style={{ fontWeight: 800, color: '#f8fafc', marginBottom: '6px' }}>{label}</div>
                                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '16px', marginBottom: '3px' }}>
                                    <span style={{ color: '#c4b5fd' }}>Scan Lithium:</span>
                                    <strong style={{ color: '#a78bfa' }}>{formatNumber(row.scanLithium)}</strong>
                                  </div>
                                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '16px', marginBottom: '3px' }}>
                                    <span style={{ color: '#94a3b8' }}>Scans Logged:</span>
                                    <strong>{row.scanCount} {row.avgCostPerScan > 0 ? `(${formatNumber(row.avgCostPerScan)} avg)` : ''}</strong>
                                  </div>
                                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '16px', marginBottom: '3px' }}>
                                    <span style={{ color: '#67e8f9' }}>Claim Lithium:</span>
                                    <strong style={{ color: '#06b6d4' }}>{formatNumber(row.claimLithium)}</strong>
                                  </div>
                                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '16px', borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: '4px', marginTop: '4px' }}>
                                    <span style={{ color: '#94a3b8' }}>Scan Share:</span>
                                    <strong style={{ color: row.scanSharePct > 30 ? '#f87171' : '#34d399' }}>{row.scanSharePct.toFixed(1)}%</strong>
                                  </div>
                                </div>
                              );
                            }}
                          />
                          <Area type="monotone" dataKey="claimLithium" name="Claim Lithium" stroke="#06b6d4" strokeWidth={1.6} fill="url(#claimCostGrad)" />
                          <Area type="monotone" dataKey="scanLithium" name="Scan Lithium" stroke="#a78bfa" strokeWidth={2.2} fill="url(#scanCostGrad)" />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px', marginTop: 'auto' }}>
                      <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(167, 139, 250, 0.3)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                        <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>30D Scan Lithium</div>
                        <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#a78bfa' }}>{formatNumber(scanAnalytics.totalScanLithium30d)}</div>
                        <div style={{ fontSize: '0.65rem', color: '#64748b' }}>{scanAnalytics.totalScans30d} scans logged</div>
                      </div>
                      <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(251, 146, 60, 0.28)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                        <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Scan Spend Share</div>
                        <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#fb923c' }}>{scanAnalytics.scanSharePct30d.toFixed(1)}%</div>
                        <div style={{ fontSize: '0.65rem', color: '#64748b' }}>of total Lithium used</div>
                      </div>
                      <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(52, 211, 153, 0.28)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                        <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Effective MSU / Li</div>
                        <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#34d399' }}>
                          {scanAnalytics.effectiveYield30d > 0 ? `${scanAnalytics.effectiveYield30d.toFixed(1)}x` : '-'}
                        </div>
                        <div style={{ fontSize: '0.65rem', color: '#64748b' }}>
                          vs {scanAnalytics.claimYield30d > 0 ? `${scanAnalytics.claimYield30d.toFixed(1)}x` : '-'} claim
                        </div>
                      </div>
                      <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(56, 189, 248, 0.3)', borderRadius: '6px', padding: '8px 10px', textAlign: 'center' }}>
                        <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Optimal Cutoff (E*)</div>
                        <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#38bdf8' }}>
                          {scanAnalytics.cutoffAll.ready ? `${scanAnalytics.cutoffAll.eStar.toFixed(1)}x` : 'Learning'}
                        </div>
                        <div style={{ fontSize: '0.65rem', color: '#64748b' }}>
                          {scanAnalytics.cutoffAll.sampleSize} scanned missions
                        </div>
                      </div>
                    </div>
                  </>
                )}

                {/* Subtab 2: Upgrade Advisor (Max. Results & Concurrent Slots) + Playstyle Cutoffs */}
                {scanSubTab === 'advisor' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    {/* Controls Row */}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center', justifyContent: 'space-between', background: 'rgba(0,0,0,0.28)', padding: '8px 10px', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.06)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '0.68rem', color: '#94a3b8', fontWeight: 700 }}>PLAYSTYLE:</span>
                        {([
                          { id: 'all', label: 'All' },
                          { id: 'pvp_combat', label: 'PvP Combats' },
                          { id: 'pvp_delivery', label: 'PvP Deliveries' }
                        ] as const).map((m) => (
                          <button
                            key={m.id}
                            onClick={() => setScanFilterMode(m.id)}
                            style={{
                              background: scanFilterMode === m.id ? 'rgba(56, 189, 248, 0.2)' : 'rgba(15, 23, 42, 0.7)',
                              border: scanFilterMode === m.id ? '1px solid rgba(56, 189, 248, 0.55)' : '1px solid rgba(148,163,184,0.2)',
                              borderRadius: '5px',
                              color: scanFilterMode === m.id ? '#7dd3fc' : '#94a3b8',
                              fontSize: '0.7rem',
                              fontWeight: 700,
                              padding: '3px 8px',
                              cursor: 'pointer'
                            }}
                          >
                            {m.label}
                          </button>
                        ))}
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.7rem', color: '#94a3b8', fontWeight: 700 }}>
                          Max. Results:
                          <select
                            value={scanMaxResults}
                            onChange={(e) => setScanMaxResults(Number(e.target.value))}
                            style={{ background: '#0f172a', color: '#f1f5f9', border: '1px solid rgba(148,163,184,0.3)', borderRadius: '5px', padding: '2px 6px', fontSize: '0.72rem' }}
                          >
                            {[3, 4, 5, 6, 7, 8].map((k) => <option key={k} value={k}>{k}</option>)}
                          </select>
                        </label>

                        <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.7rem', color: '#94a3b8', fontWeight: 700 }}>
                          Active Play / Day:
                          <select
                            value={scanActiveHours}
                            onChange={(e) => setScanActiveHours(Number(e.target.value))}
                            style={{ background: '#0f172a', color: '#f1f5f9', border: '1px solid rgba(148,163,184,0.3)', borderRadius: '5px', padding: '2px 6px', fontSize: '0.72rem' }}
                          >
                            {[2, 4, 8, 12, 16, 24].map((h) => <option key={h} value={h}>{h}h</option>)}
                          </select>
                        </label>
                      </div>
                    </div>

                    {!scanAnalytics.activeCutoff.ready ? (
                      <div style={{ padding: '24px', textAlign: 'center', color: '#94a3b8', fontSize: '0.8rem', background: 'rgba(0,0,0,0.22)', borderRadius: '8px', border: '1px dashed rgba(148,163,184,0.2)' }}>
                        Collecting scanned anomaly history ({scanAnalytics.activeCutoff.sampleSize}/{scanAnalytics.activeCutoff.minSampleSize} scanned missions). Keep scanning in-game and your personal cutoff & upgrade ROI will unlock automatically.
                      </div>
                    ) : (
                      <div style={{ display: 'grid', gridTemplateColumns: '1.25fr 1fr', gap: '10px' }}>
                        {/* Left: Max. Results Upgrade ROI Table */}
                        <div style={{ background: 'rgba(0,0,0,0.28)', border: '1px solid rgba(56, 189, 248, 0.22)', borderRadius: '8px', padding: '10px 12px' }}>
                          <div style={{ fontSize: '0.75rem', fontWeight: 800, color: '#e2e8f0', marginBottom: '6px' }}>
                            Max. Results Upgrade ROI ({formatNumber(scanAnalytics.liTotalPerHour)} Li/h)
                          </div>
                          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.72rem' }}>
                            <thead>
                              <tr style={{ color: '#94a3b8', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
                                <th style={{ textAlign: 'left', padding: '4px 4px' }}>Results</th>
                                <th style={{ textAlign: 'right', padding: '4px 4px' }}>Cutoff E*</th>
                                <th style={{ textAlign: 'right', padding: '4px 4px' }}>Gain</th>
                                <th style={{ textAlign: 'right', padding: '4px 4px' }}>Extra MSU/d</th>
                              </tr>
                            </thead>
                            <tbody>
                              {scanAnalytics.maxResultsCurve.map((r) => (
                                <tr key={r.maxResults} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)', background: r.isCurrent ? 'rgba(56,189,248,0.08)' : 'transparent' }}>
                                  <td style={{ padding: '5px 4px', fontWeight: 700, color: r.isCurrent ? '#7dd3fc' : '#e2e8f0' }}>
                                    {r.maxResults} {r.isCurrent ? '(now)' : ''}
                                  </td>
                                  <td style={{ padding: '5px 4px', textAlign: 'right', fontWeight: 700, color: '#f8fafc' }}>{r.eStar.toFixed(2)}x</td>
                                  <td style={{ padding: '5px 4px', textAlign: 'right', color: '#34d399', fontWeight: 700 }}>
                                    {r.gainPctFromPrev !== null ? `+${r.gainPctFromPrev.toFixed(1)}%` : '—'}
                                  </td>
                                  <td style={{ padding: '5px 4px', textAlign: 'right', color: '#fbbf24', fontWeight: 700 }}>
                                    {r.extraMsuPerDayFromPrev !== null ? `+${formatNumber(r.extraMsuPerDayFromPrev)}` : '—'}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>

                        {/* Right: Concurrent Slots (Anomaly Discovery Limit) */}
                        <div style={{ background: 'rgba(0,0,0,0.28)', border: '1px solid rgba(52, 211, 153, 0.22)', borderRadius: '8px', padding: '10px 12px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                          <div>
                            <div style={{ fontSize: '0.75rem', fontWeight: 800, color: '#e2e8f0', marginBottom: '6px' }}>
                              Anomaly Discovery Limit (Slots)
                            </div>
                            <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', marginBottom: '8px' }}>
                              <span style={{ fontSize: '1.6rem', fontWeight: 900, color: '#34d399' }}>
                                {scanAnalytics.slotsEstimate.recommendedSlots}
                              </span>
                              <span style={{ fontSize: '0.72rem', color: '#94a3b8' }}>
                                recommended slots for {scanActiveHours}h/day active play
                              </span>
                            </div>
                            <div style={{ fontSize: '0.7rem', color: '#94a3b8', lineHeight: 1.5 }}>
                              <div>• Avg taken mission: <strong style={{ color: '#e2e8f0' }}>{scanAnalytics.activeCutoff.avgLiHoursPerMission.toFixed(1)}h Li</strong> · <strong style={{ color: '#e2e8f0' }}>{scanAnalytics.activeCutoff.avgDurHours.toFixed(1)}h</strong> duration</div>
                              <div>• 24h steady pace needs: <strong style={{ color: '#e2e8f0' }}>{scanAnalytics.slotsEstimate.steadyState24hSlots.toFixed(2)} slots</strong></div>
                              <div>• Expected taken per scan: <strong style={{ color: '#38bdf8' }}>{scanAnalytics.activeCutoff.expectedClaimsPerScan.toFixed(2)}</strong> ({(scanAnalytics.activeCutoff.takeRate * 100).toFixed(1)}% of cards)</div>
                            </div>
                          </div>
                          <div style={{ fontSize: '0.67rem', color: '#64748b', marginTop: '8px', borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: '6px' }}>
                            Extra slots beyond {scanAnalytics.slotsEstimate.recommendedSlots} add 0 MSU/day unless your Lithium tank hits the 168h cap.
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Subtab 3: 1-Wave Normalized Mission Ranking */}
                {scanSubTab === 'ranking' && (
                  <div style={{ background: 'rgba(0,0,0,0.28)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: '8px', padding: '10px 12px', overflowX: 'auto' }}>
                    <div style={{ fontSize: '0.72rem', color: '#94a3b8', marginBottom: '8px' }}>
                      Normalized to 1-wave equivalent using <code style={{ color: '#7dd3fc' }}>(waves + 50) / 51</code> so multi-wave missions don&apos;t skew mission-type comparisons.
                    </div>
                    {scanAnalytics.normalizedRanking.length === 0 ? (
                      <div style={{ padding: '20px', textAlign: 'center', color: '#64748b', fontSize: '0.78rem' }}>
                        No scanned anomalies logged yet.
                      </div>
                    ) : (
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.73rem' }}>
                        <thead>
                          <tr style={{ color: '#94a3b8', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
                            <th style={{ textAlign: 'left', padding: '4px 6px' }}>Mission</th>
                            <th style={{ textAlign: 'right', padding: '4px 6px' }}>1-Wave MSU/Li</th>
                            <th style={{ textAlign: 'right', padding: '4px 6px' }}>Raw MSU/Li</th>
                            <th style={{ textAlign: 'right', padding: '4px 6px' }}>Avg Waves</th>
                            <th style={{ textAlign: 'right', padding: '4px 6px' }}>Samples</th>
                          </tr>
                        </thead>
                        <tbody>
                          {scanAnalytics.normalizedRanking.map((m) => (
                            <tr key={m.name} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                              <td style={{ padding: '5px 6px', fontWeight: 700, color: '#e2e8f0' }}>{m.name}</td>
                              <td style={{ padding: '5px 6px', textAlign: 'right', fontWeight: 800, color: '#38bdf8' }}>{m.normalized1WaveMsuPerLi.toFixed(1)}x</td>
                              <td style={{ padding: '5px 6px', textAlign: 'right', color: '#cbd5e1' }}>{m.rawMsuPerLi.toFixed(1)}x</td>
                              <td style={{ padding: '5px 6px', textAlign: 'right', color: '#94a3b8' }}>{m.avgWaves.toFixed(1)}</td>
                              <td style={{ padding: '5px 6px', textAlign: 'right', color: m.trusted ? '#34d399' : '#64748b' }}>{m.count}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
        </section>

        {/* 3. Full-Width Mission Ledger (Clean Table) */}
        <section id="ao-mission-ledger" className="ledger-section">
          <div className="ledger-bar">
            <div className="ledger-title">
              <h2>Missions</h2>
              <span className="ledger-count">
                {sortedMissions.length} ·{" "}
                <span className={stats.netProfitMsu >= 0 ? "pos" : "neg"}>
                  {stats.netProfitMsu >= 0 ? "+" : ""}{formatNumber(stats.netProfitMsu)}
                </span>
              </span>
            </div>

            <div className="ledger-controls">
              <div className="seg-ctrl" role="group" aria-label="Mission type">
                {(["all", "combat", "delivery"] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={filterCategory === cat ? "active" : ""}
                    onClick={() => setFilterCategory(cat)}
                  >
                    {cat === "all" ? "All" : cat === "combat" ? "Combat" : "Delivery"}
                  </button>
                ))}
              </div>

              <div className="seg-ctrl" role="group" aria-label="Environment">
                {(["all", "pvp", "pve"] as const).map((env) => (
                  <button
                    key={env}
                    type="button"
                    className={filterEnvironment === env ? "active" : ""}
                    onClick={() => setFilterEnvironment(env)}
                  >
                    {env === "all" ? "Any" : env.toUpperCase()}
                  </button>
                ))}
              </div>

              <div className="seg-ctrl" role="group" aria-label="Status">
                {(["all", "in_progress", "completed"] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    className={filterStatus === st ? "active" : ""}
                    onClick={() => setFilterStatus(st)}
                  >
                    {st === "all" ? "All Status" : st === "in_progress" ? "Ongoing" : "Done"}
                  </button>
                ))}
              </div>

              <button
                type="button"
                className={`ep-filter-btn ${filterMinYield ? "active" : ""}`}
                disabled={eStarCutoff === null}
                title={eStarCutoff !== null ? `Filter missions meeting E* cutoff (${eStarCutoff.toFixed(1)}x)` : "Scan more anomalies to unlock E* cutoff"}
                onClick={() => setFilterMinYield((v) => !v)}
              >
                E*+
              </button>

              <div className="seg-ctrl" role="group" aria-label="Rows per page">
                {([10, 25, 50] as const).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    className={pageSize === sz ? "active" : ""}
                    onClick={() => setPageSize(sz)}
                  >
                    {sz}
                  </button>
                ))}
              </div>

              <input
                type="text"
                className="search-input"
                placeholder="Search or coords..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
          </div>

          <div className="clean-table-wrap">
            <table className="clean-table">
              <thead>
                <tr>
                  <th style={{ width: "28px" }} />
                  <th
                    className={`sortable ${sortKey === "date" ? "sort-active" : ""}`}
                    onClick={() => toggleSort("date")}
                  >
                    Mission {sortKey === "date" ? (sortDir === "desc" ? "↓" : "↑") : ""}
                  </th>
                  <th>Loot</th>
                  <th
                    className={`r sortable ${sortKey === "waves" ? "sort-active" : ""}`}
                    onClick={() => toggleSort("waves")}
                  >
                    Waves {sortKey === "waves" ? (sortDir === "desc" ? "↓" : "↑") : ""}
                  </th>
                  <th
                    className={`r sortable ${sortKey === "gross" ? "sort-active" : ""}`}
                    onClick={() => toggleSort("gross")}
                  >
                    Loot MSU {sortKey === "gross" ? (sortDir === "desc" ? "↓" : "↑") : ""}
                  </th>
                  <th
                    className={`r sortable ${sortKey === "losses" ? "sort-active" : ""}`}
                    onClick={() => toggleSort("losses")}
                  >
                    Losses {sortKey === "losses" ? (sortDir === "desc" ? "↓" : "↑") : ""}
                  </th>
                  <th
                    className={`r sortable ${sortKey === "net" ? "sort-active" : ""}`}
                    onClick={() => toggleSort("net")}
                  >
                    Profit {sortKey === "net" ? (sortDir === "desc" ? "↓" : "↑") : ""}
                  </th>
                  <th
                    className={`r sortable ${sortKey === "lithium" ? "sort-active" : ""}`}
                    onClick={() => toggleSort("lithium")}
                  >
                    <img className="li-ico" src="/icons/misc/lithium-large.png" alt="Lithium" style={{ marginRight: "4px" }} />
                    Lithium {sortKey === "lithium" ? (sortDir === "desc" ? "↓" : "↑") : ""}
                  </th>
                  <th
                    className={`r sortable ${sortKey === "yield" ? "sort-active" : ""}`}
                    onClick={() => toggleSort("yield")}
                  >
                    Yield {sortKey === "yield" ? (sortDir === "desc" ? "↓" : "↑") : ""}
                  </th>
                </tr>
              </thead>
              <tbody>
                {paginatedMissions.length === 0 ? (
                  <tr>
                    <td colSpan={9} style={{ padding: "36px", textAlign: "center", color: "var(--oc-text-3)" }}>
                      No anomaly mission telemetry recorded for this filter.
                    </td>
                  </tr>
                ) : (
                  paginatedMissions.map((m) => {
                    const metrics = getUniqueMissionMetrics(m);
                    const isExpanded = expandedMissionId === m.id;
                    const isCompleted = isMissionEffectivelyCompleted(m, nowSec);
                    const isPve = m.environment === "pve";
                    const isCombat =
                      m.category === "combat" ||
                      (m.fleetLossesMsu || 0) > 0 ||
                      (m.combatReportIds && m.combatReportIds.length > 0) ||
                      m.name?.toLowerCase().includes("rescue") ||
                      m.name?.toLowerCase().includes("combat") ||
                      m.name?.toLowerCase().includes("resource:");
                    const cleanTargetCoords = m.coords?.replace(/[\[\]]/g, "").trim();
                    const remSec = m.despawnTimestamp ? m.despawnTimestamp - nowSec : 0;
                    const isDefeat = metrics.gross <= 0 && metrics.losses > 0;
                    const dotClass = !isCompleted ? "live" : isDefeat ? "defeat" : "done";

                    const shipsMsu = Object.entries(metrics.ships || {}).reduce((acc, [s, c]) => {
                      const unit = SHIP_MSU_MAP[s] || SHIP_MSU_MAP[s.toLowerCase()] || 0;
                      return acc + c * unit;
                    }, 0);
                    const mixDenom = Math.max(1, metrics.metal + metrics.crystal * 1.5 + metrics.deuterium * 3 + shipsMsu);
                    const pctMetal = (metrics.metal / mixDenom) * 100;
                    const pctCrystal = ((metrics.crystal * 1.5) / mixDenom) * 100;
                    const pctDeut = ((metrics.deuterium * 3) / mixDenom) * 100;
                    const pctShips = (shipsMsu / mixDenom) * 100;

                    const totalShipsCount = Object.values(metrics.ships || {}).reduce((s, v) => s + v, 0);
                    const totalWavesCount = Math.max(m.totalWaves || 1, metrics.uniqueWaves.length || 1);
                    const curWavesCount = m.currentWave || metrics.uniqueWaves.length || 0;
                    const scanDurationSec = !isCompleted ? findMatchingScanDurationSec(m, accountScannedAnomalies) : null;
                    const progressPct = getMissionProgressPct(m, nowSec, isCompleted, scanDurationSec);
                    const beatsEStar = eStarCutoff !== null && metrics.yieldRatio >= eStarCutoff;

                    const { byWave, unmatched } = isExpanded
                      ? matchCombatsToWaves(metrics.uniqueWaves, linkedCombats, m.waveArrivalTimes)
                      : { byWave: new Map<number, CombatReport[]>(), unmatched: [] as CombatReport[] };

                    const totalEnemyKilledMsu = isExpanded
                      ? linkedCombats.reduce((sum, c) => sum + (c ? getCombatPlayerAndEnemyLosses(c).enemyDestroyedMsu : 0), 0)
                      : 0;

                    return (
                      <React.Fragment key={m.id}>
                        <tr
                          className={`m-row ${isExpanded ? "expanded" : ""}`}
                          onClick={() => setExpandedMissionId(isExpanded ? null : m.id)}
                        >
                          <td className="chev-cell">
                            <span className="chev-icon">›</span>
                          </td>
                          <td className={!isCompleted ? "m-live-cell" : undefined}>
                            {!isCompleted && (
                              <span className="m-live-particles" aria-hidden="true">
                                {Array.from({ length: LIVE_PARTICLE_COUNT }).map((_, i) => (
                                  <span key={i} className={`m-p m-p-${i + 1}`} />
                                ))}
                              </span>
                            )}
                            <div className="m-cell">
                              <img
                                className={`anom-ico ${isPve ? "pve" : "pvp"}`}
                                src="/icons/misc/anomaly-medium.png"
                                alt={isPve ? "PvE" : "PvP"}
                              />
                              {dotClass === "done" ? (
                                <Check size={13} strokeWidth={2.75} className="s-status-ico done" />
                              ) : dotClass === "live" ? (
                                <Hourglass size={13} strokeWidth={2.2} className="s-status-ico live" />
                              ) : (
                                <span className={`s-dot ${dotClass}`} />
                              )}
                              <div>
                                <div className="m-name">{m.name || "Anomaly"}</div>
                                <div className="m-meta">
                                  {cleanTargetCoords ? `${cleanTargetCoords} · ` : ""}
                                  {m.level > 0 ? `Lv ${m.level} · ` : ""}
                                  {isPve ? "PvE" : "PvP"} {isCombat ? "Combat" : "Delivery"} ·{" "}
                                  {!isCompleted && remSec > 0 ? (
                                    <span className="live-time">{formatRemainingDuration(remSec)} left</span>
                                  ) : (
                                    formatDate(m.createdAt || m.spawnedTimestamp)
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="mix-cell">
                            <div className="mix-bar">
                              {pctMetal > 0 && <span style={{ width: `${pctMetal}%`, background: "var(--oc-metal)" }} />}
                              {pctCrystal > 0 && <span style={{ width: `${pctCrystal}%`, background: "var(--oc-crystal)" }} />}
                              {pctDeut > 0 && <span style={{ width: `${pctDeut}%`, background: "var(--oc-deut)" }} />}
                              {pctShips > 0 && <span style={{ width: `${pctShips}%`, background: "var(--oc-ships)" }} />}
                            </div>
                            <div className="mix-sub">
                              {metrics.lifeformXp > 0 || metrics.artifacts > 0 ? (
                                <>
                                  {metrics.lifeformXp > 0 && (
                                    <span className="xp-c">+{formatNumber(metrics.lifeformXp)} XP</span>
                                  )}
                                  {metrics.lifeformXp > 0 && metrics.artifacts > 0 && " · "}
                                  {metrics.artifacts > 0 && (
                                    <span className="ships-c">+{formatNumber(metrics.artifacts)} Art</span>
                                  )}
                                </>
                              ) : isDefeat ? (
                                <span className="neg">Defeat</span>
                              ) : metrics.gross === 0 && !isCompleted ? (
                                "In transit"
                              ) : metrics.metal > 0 && metrics.crystal === 0 && metrics.deuterium === 0 && totalShipsCount === 0 ? (
                                "Metal only"
                              ) : metrics.crystal > 0 && metrics.metal === 0 && metrics.deuterium === 0 && totalShipsCount === 0 ? (
                                "Crystal only"
                              ) : metrics.deuterium > 0 && metrics.metal === 0 && metrics.crystal === 0 && totalShipsCount === 0 ? (
                                "Deut only"
                              ) : (
                                "Resources"
                              )}
                            </div>
                          </td>
                          <td className="r" style={{ whiteSpace: "nowrap" }}>
                            {curWavesCount}/{totalWavesCount}
                            {progressPct !== null && (
                              <span className="m-wave-pct"> ({progressPct}% complete)</span>
                            )}
                          </td>
                          <td className="r">
                            {metrics.gross > 0 ? `+${formatNumber(metrics.gross)}` : <span className="mut">—</span>}
                          </td>
                          <td className={`r ${metrics.losses > 0 ? "neg" : "mut"}`}>
                            {metrics.losses > 0 ? `-${formatNumber(metrics.losses)}` : "—"}
                          </td>
                          <td className={`r ${metrics.net >= 0 ? "pos" : "neg"}`} style={{ fontWeight: 700 }}>
                            {metrics.net !== 0 ? `${metrics.net >= 0 ? "+" : ""}${formatNumber(metrics.net)}` : <span className="mut">—</span>}
                          </td>
                          <td className="r">
                            {metrics.netLithium > 0 ? (
                              <>
                                <div>{formatNumber(metrics.netLithium)}</div>
                                {metrics.cashback > 0 && (
                                  <div className="pos" style={{ fontSize: "10px" }}>
                                    -{formatNumber(metrics.cashback)} back
                                  </div>
                                )}
                              </>
                            ) : (
                              <span className="mut">—</span>
                            )}
                          </td>
                          <td className="r">
                            {metrics.yieldRatio > 0 ? (
                              <span className="yield-cell">
                                <span className={`yield-dot ${beatsEStar ? "ep" : "sub"}`} />
                                <span className={beatsEStar ? "pos" : ""}>{metrics.yieldRatio.toFixed(1)}x</span>
                              </span>
                            ) : (
                              <span className="mut">—</span>
                            )}
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="detail-row">
                            <td colSpan={9}>
                              <div className="o1-tear">
                                {/* Left Summary Column */}
                                <div className="o1-left">
                                  <div className="o1-kicker">
                                    <span>TOTAL LOOT</span>
                                    <span className="mono pos">
                                      {metrics.yieldRatio > 0 ? `${metrics.yieldRatio.toFixed(1)}x` : "—"}
                                    </span>
                                  </div>
                                  <div className={`o1-big-num ${metrics.net >= 0 ? "pos" : "neg"}`}>
                                    {metrics.net >= 0 ? "+" : ""}{formatNumber(metrics.net)}
                                    <span className="o1-big-sub">MSU profit</span>
                                  </div>
                                  <div className="mix-bar" style={{ width: "100%", height: "6px" }}>
                                    {pctMetal > 0 && <span style={{ width: `${pctMetal}%`, background: "var(--oc-metal)" }} />}
                                    {pctCrystal > 0 && <span style={{ width: `${pctCrystal}%`, background: "var(--oc-crystal)" }} />}
                                    {pctDeut > 0 && <span style={{ width: `${pctDeut}%`, background: "var(--oc-deut)" }} />}
                                    {pctShips > 0 && <span style={{ width: `${pctShips}%`, background: "var(--oc-ships)" }} />}
                                  </div>

                                  <div className="o1-kv-list">
                                    <div className="o1-kv">
                                      <span className="k">
                                        <img className="res-ico" src="/icons/resources/metal-icon-medium.jpg" alt="" /> Metal
                                      </span>
                                      <span className="v">{formatNumber(metrics.metal)}</span>
                                    </div>
                                    <div className="o1-kv">
                                      <span className="k">
                                        <img className="res-ico" src="/icons/resources/crystal-icon-medium.jpg" alt="" /> Crystal
                                      </span>
                                      <span className="v">{formatNumber(metrics.crystal)}</span>
                                    </div>
                                    <div className="o1-kv">
                                      <span className="k">
                                        <img className="res-ico" src="/icons/resources/deuterium-icon-medium.jpg" alt="" /> Deuterium
                                      </span>
                                      <span className="v">{formatNumber(metrics.deuterium)}</span>
                                    </div>
                                    <div className="o1-kv">
                                      <span className="k">
                                        <img className="res-ico" src="/icons/misc/ships-native-small.png" alt="" /> Ships ({totalShipsCount.toLocaleString()})
                                      </span>
                                      <span className="v ships-c">{shipsMsu > 0 ? `+${formatNumber(shipsMsu)}` : "—"}</span>
                                    </div>
                                    <div className="o1-kv">
                                      <span className="k">
                                        <img className="res-ico" src="/icons/ships/recycler-large.jpg" alt="" /> Debris
                                      </span>
                                      <span className="v info">{metrics.debrisMsu > 0 ? `+${formatNumber(metrics.debrisMsu)}` : "—"}</span>
                                    </div>
                                    <div className="o1-kv">
                                      <span className="k">
                                        <img className="res-ico" src="/icons/lifeforms/xp-native-large.png" alt="" /> Lifeform XP
                                      </span>
                                      <span className="v xp-c">{metrics.lifeformXp > 0 ? `+${formatNumber(metrics.lifeformXp)}` : "—"}</span>
                                    </div>
                                    <div className="o1-kv">
                                      <span className="k">
                                        <img className="res-ico" src="/icons/lifeforms/artifact-native-large.png" alt="" /> Artifacts
                                      </span>
                                      <span className="v ships-c">{metrics.artifacts > 0 ? `+${formatNumber(metrics.artifacts)}` : "—"}</span>
                                    </div>
                                    <div className="o1-kv sep">
                                      <span className="k">
                                        <img className="li-ico" src="/icons/misc/lithium-large.png" alt="" /> Lithium spent
                                      </span>
                                      <span className="v info">{formatNumber(metrics.netLithium)}</span>
                                    </div>
                                    <div className="o1-kv">
                                      <span className="k">Ship losses</span>
                                      <span className={`v ${metrics.losses > 0 ? "neg" : "mut"}`}>
                                        {metrics.losses > 0 ? `-${formatNumber(metrics.losses)}` : "—"}
                                      </span>
                                    </div>
                                  </div>
                                </div>

                                {/* Right Column: Wave-Aligned Breakdown + Battles */}
                                <div className="o1-right">
                                  <div className="o1-kicker" style={{ marginBottom: "8px" }}>
                                    <span>WAVES &amp; BATTLES ({curWavesCount}/{totalWavesCount})</span>
                                    <span style={{ textTransform: "none", letterSpacing: 0 }}>
                                      Hover ships or battles
                                    </span>
                                  </div>

                                  <table className="wave-grid-tbl">
                                    <thead>
                                      <tr>
                                        <th>Wave</th>
                                        <th className="r">
                                          <img className="li-ico" src="/icons/misc/lithium-large.png" alt="" style={{ marginRight: "4px" }} />
                                          Lithium
                                        </th>
                                        <th className="r">
                                          <img className="res-ico" src="/icons/resources/metal-icon-medium.jpg" alt="" style={{ marginRight: "4px" }} />
                                          Metal
                                        </th>
                                        <th className="r">
                                          <img className="res-ico" src="/icons/resources/crystal-icon-medium.jpg" alt="" style={{ marginRight: "4px" }} />
                                          Crystal
                                        </th>
                                        <th className="r">
                                          <img className="res-ico" src="/icons/resources/deuterium-icon-medium.jpg" alt="" style={{ marginRight: "4px" }} />
                                          Deut
                                        </th>
                                        <th className="r">
                                          <img className="ship-hdr-ico" src="/icons/misc/ships-native-small.png" alt="" style={{ marginRight: "4px" }} />
                                          Ships Found
                                        </th>
                                        <th className="r msu-col">MSU</th>
                                        <th className="btl-col">Battle</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {metrics.uniqueWaves.map((w) => {
                                        const cleanRes = getRawWaveResources(
                                          w.metal || 0,
                                          w.crystal || 0,
                                          w.deuterium || 0,
                                          w.msuValue || 0,
                                          w.ships,
                                          false
                                        );
                                        const shipEntries = Object.entries(w.ships || {}).filter(([, c]) => c > 0);
                                        const waveKey = `${m.id}_w${w.waveNumber}`;
                                        const trayOpen = Boolean(expandedShipWaves[waveKey]);
                                        const waveCombats = byWave.get(w.waveNumber) || [];

                                        return (
                                          <React.Fragment key={w.waveNumber}>
                                            <tr>
                                              <td>
                                                <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontWeight: 700 }}>
                                                  <span className="s-dot done" style={{ width: "6px", height: "6px" }} />
                                                  W{w.waveNumber}
                                                </span>
                                              </td>
                                              <td className="r info">
                                                {w.lithiumCost && w.lithiumCost > 0 ? formatNumber(w.lithiumCost) : <span className="mut">—</span>}
                                              </td>
                                              <td className="r">{cleanRes.metal > 0 ? formatNumber(cleanRes.metal) : <span className="mut">—</span>}</td>
                                              <td className="r">{cleanRes.crystal > 0 ? formatNumber(cleanRes.crystal) : <span className="mut">—</span>}</td>
                                              <td className="r">{cleanRes.deuterium > 0 ? formatNumber(cleanRes.deuterium) : <span className="mut">—</span>}</td>
                                              <td className="r">
                                                {shipEntries.length === 0 ? (
                                                  <span className="mut">—</span>
                                                ) : (
                                                  <div
                                                    className="ship-cluster"
                                                    onMouseEnter={(e) =>
                                                      setHoveredShips({
                                                        title: `Wave ${w.waveNumber} Ships`,
                                                        ships: w.ships || {},
                                                        rect: e.currentTarget.getBoundingClientRect()
                                                      })
                                                    }
                                                    onMouseLeave={() => setHoveredShips(null)}
                                                  >
                                                    {shipEntries.slice(0, 2).map(([sName, count]) => (
                                                      <span key={sName} className="ship-chip">
                                                        <img
                                                          src={getShipIconUrl(sName)}
                                                          alt={sName}
                                                          onError={(e) => {
                                                            (e.target as HTMLImageElement).src = "/icons/misc/ships-native-small.png";
                                                          }}
                                                        />
                                                        {count.toLocaleString()}
                                                      </span>
                                                    ))}
                                                    {shipEntries.length > 2 && (
                                                      <button
                                                        type="button"
                                                        className="ship-more-btn"
                                                        onClick={(e) => {
                                                          e.stopPropagation();
                                                          setExpandedShipWaves((prev) => ({ ...prev, [waveKey]: !prev[waveKey] }));
                                                        }}
                                                      >
                                                        {trayOpen ? "Hide" : `+${shipEntries.length - 2}`}
                                                      </button>
                                                    )}
                                                  </div>
                                                )}
                                              </td>
                                              <td className="r msu-col" style={{ fontWeight: 700 }}>
                                                +{formatNumber(w.msuValue || 0)}
                                              </td>
                                              <td className="btl-col">
                                                {waveCombats.length === 0 ? (
                                                  <span className="mut">—</span>
                                                ) : (
                                                  <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
                                                    {waveCombats.map((combat) => {
                                                      const cLosses = getCombatPlayerAndEnemyLosses(combat);
                                                      const isLoss = cLosses.isLoss;
                                                      const cls = isLoss ? "defeat" : cLosses.playerLossesMsu > 0 ? "losses" : "flawless";
                                                      const dotCls = isLoss ? "defeat" : cLosses.playerLossesMsu > 0 ? "live" : "done";
                                                      return (
                                                        <div
                                                          key={combat.messageId}
                                                          className={`btl-card ${cls}`}
                                                          onMouseEnter={(e) =>
                                                            setHoveredCombat({
                                                              missionName: m.name || "Anomaly",
                                                              combat,
                                                              losses: cLosses,
                                                              rect: e.currentTarget.getBoundingClientRect()
                                                            })
                                                          }
                                                          onMouseLeave={() => setHoveredCombat(null)}
                                                        >
                                                          <span className="btl-name">
                                                            <span className={`s-dot ${dotCls}`} />
                                                            {m.name || "Anomaly"}
                                                          </span>
                                                          <span className="btl-status">
                                                            {isLoss
                                                              ? `Defeat · -${formatNumber(cLosses.playerLossesMsu)} Losses`
                                                              : cLosses.playerLossesMsu > 0
                                                              ? `-${formatNumber(cLosses.playerLossesMsu)} Losses`
                                                              : "Flawless"}
                                                          </span>
                                                        </div>
                                                      );
                                                    })}
                                                  </div>
                                                )}
                                              </td>
                                            </tr>

                                            {trayOpen && shipEntries.length > 2 && (
                                              <tr>
                                                <td colSpan={8} style={{ padding: "6px 8px" }}>
                                                  <div className="ship-tray-grid">
                                                    {shipEntries.map(([sName, count]) => (
                                                      <div key={sName} className="ship-tray-item">
                                                        <span className="lhs">
                                                          <img
                                                            src={getShipIconUrl(sName)}
                                                            alt={sName}
                                                            onError={(e) => {
                                                              (e.target as HTMLImageElement).src = "/icons/misc/ships-native-small.png";
                                                            }}
                                                          />
                                                          <span>{sName}</span>
                                                        </span>
                                                        <span className="mono ships-c" style={{ fontWeight: 700 }}>
                                                          {count.toLocaleString()}
                                                        </span>
                                                      </div>
                                                    ))}
                                                  </div>
                                                </td>
                                              </tr>
                                            )}
                                          </React.Fragment>
                                        );
                                      })}

                                      {/* Unmatched combats (e.g. 0 waves claimed / fleet wiped out) */}
                                      {unmatched.map((combat) => {
                                        const cLosses = getCombatPlayerAndEnemyLosses(combat);
                                        const isLoss = cLosses.isLoss;
                                        const cls = isLoss ? "defeat" : cLosses.playerLossesMsu > 0 ? "losses" : "flawless";
                                        const dotCls = isLoss ? "defeat" : cLosses.playerLossesMsu > 0 ? "live" : "done";
                                        return (
                                          <tr key={combat.messageId}>
                                            <td className="mut">—</td>
                                            <td className="r mut">—</td>
                                            <td className="r mut">—</td>
                                            <td className="r mut">—</td>
                                            <td className="r mut">—</td>
                                            <td className="r mut">—</td>
                                            <td className="r msu-col mut">—</td>
                                            <td className="btl-col">
                                              <div
                                                className={`btl-card ${cls}`}
                                                onMouseEnter={(e) =>
                                                  setHoveredCombat({
                                                    missionName: m.name || "Anomaly",
                                                    combat,
                                                    losses: cLosses,
                                                    rect: e.currentTarget.getBoundingClientRect()
                                                  })
                                                }
                                                onMouseLeave={() => setHoveredCombat(null)}
                                              >
                                                <span className="btl-name">
                                                  <span className={`s-dot ${dotCls}`} />
                                                  {m.name || "Anomaly"}
                                                </span>
                                                <span className="btl-status">
                                                  {isLoss
                                                    ? `Defeat · -${formatNumber(cLosses.playerLossesMsu)} Losses`
                                                    : cLosses.playerLossesMsu > 0
                                                    ? `-${formatNumber(cLosses.playerLossesMsu)} Losses`
                                                    : "Flawless"}
                                                </span>
                                              </div>
                                            </td>
                                          </tr>
                                        );
                                      })}

                                      {/* Collected Debris Row */}
                                      {metrics.debrisMsu > 0 && (
                                        <tr className="df-row">
                                          <td className="info" style={{ fontWeight: 700 }}>Collected Debris</td>
                                          <td className="r mut">—</td>
                                          <td className="r mut">—</td>
                                          <td className="r mut">—</td>
                                          <td className="r mut">—</td>
                                          <td className="r mut">—</td>
                                          <td className="r msu-col info" style={{ fontWeight: 700 }}>
                                            +{formatNumber(metrics.debrisMsu)}
                                          </td>
                                          <td className="btl-col" />
                                        </tr>
                                      )}

                                      {/* Total Row */}
                                      <tr className="sum-row">
                                        <td>Total</td>
                                        <td className="r info">{formatNumber(metrics.netLithium)}</td>
                                        <td className="r">{formatNumber(metrics.metal)}</td>
                                        <td className="r">{formatNumber(metrics.crystal)}</td>
                                        <td className="r">{formatNumber(metrics.deuterium)}</td>
                                        <td
                                          className="r ships-c"
                                          onMouseEnter={(e) => {
                                            if (totalShipsCount > 0) {
                                              setHoveredShips({
                                                title: "Total Ships Found",
                                                ships: metrics.ships || {},
                                                rect: e.currentTarget.getBoundingClientRect()
                                              });
                                            }
                                          }}
                                          onMouseLeave={() => setHoveredShips(null)}
                                        >
                                          {totalShipsCount > 0 ? totalShipsCount.toLocaleString() : <span className="mut">—</span>}
                                        </td>
                                        <td className="r msu-col pos">+{formatNumber(metrics.gross)}</td>
                                        <td className="btl-col">
                                          {linkedCombats.length > 0 ? (
                                            <span className="mono" style={{ fontSize: "11px" }}>
                                              <span className="info">{formatNumber(totalEnemyKilledMsu)} killed</span>
                                              {metrics.losses > 0 && (
                                                <>
                                                  {" · "}
                                                  <span className="neg">-{formatNumber(metrics.losses)} lost</span>
                                                </>
                                              )}
                                            </span>
                                          ) : (
                                            <span className="mut">—</span>
                                          )}
                                        </td>
                                      </tr>
                                    </tbody>
                                  </table>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination Bar */}
          <div className="pager-bar">
            <div className="pager-info">
              {sortedMissions.length === 0
                ? "Showing 0 missions"
                : `Showing ${(safePage - 1) * pageSize + 1}–${Math.min(safePage * pageSize, sortedMissions.length)} of ${sortedMissions.length} missions`}
            </div>
            <div className="pager-btns">
              <button
                type="button"
                className="pager-btn"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Prev
              </button>
              {Array.from({ length: totalPages }).map((_, idx) => {
                const pNum = idx + 1;
                if (totalPages > 7 && Math.abs(pNum - safePage) > 2 && pNum !== 1 && pNum !== totalPages) {
                  if (pNum === 2 || pNum === totalPages - 1) {
                    return (
                      <span key={pNum} className="mut" style={{ padding: "0 4px" }}>
                        …
                      </span>
                    );
                  }
                  return null;
                }
                return (
                  <button
                    key={pNum}
                    type="button"
                    className={`pager-btn ${pNum === safePage ? "active" : ""}`}
                    onClick={() => setPage(pNum)}
                  >
                    {pNum}
                  </button>
                );
              })}
              <button
                type="button"
                className="pager-btn"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                Next
              </button>
            </div>
          </div>
        </section>

        {/* 4. Full-Width Colony Infrastructure Matrix */}
        <section className="ledger-section">
            <div className="infra-head">
              <div>
                <div className="ao-card-title" style={{ fontSize: "14px" }}>
                  Colony Infrastructure Matrix
                </div>
                <div className="ao-card-sub" style={{ marginTop: "2px" }}>
                  {sortedPlanets.length} planets · Hover any facility tile for colony effect and empire cumulative impact
                </div>
              </div>
            </div>

          {sortedPlanets.length === 0 ? (
            <div className="mut" style={{ padding: "28px", textAlign: "center", fontSize: "12px" }}>
              No colony data synchronized yet. Visit your empire or facilities in OGame to synchronize.
            </div>
          ) : (
            <div className="infra-table-wrap">
              <table className="infra-table">
                <thead>
                  <tr>
                    {(
                      [
                        { id: "coords", label: "Colony", cls: "l" },
                        { id: "scanner", label: "Scanner", cls: "" },
                        { id: "metal", label: "Metal", cls: "" },
                        { id: "crystal", label: "Crystal", cls: "" },
                        { id: "deut", label: "Deuterium", cls: "" },
                        { id: "lithium", label: "Lithium", cls: "" },
                        { id: "ships", label: "Ships", cls: "" },
                        { id: "xpart", label: "XP & Art", cls: "" },
                        { id: "convert", label: "Convert", cls: "" },
                        { id: "total", label: "Total Lvls", cls: "r" },
                      ] as const
                    ).map((col) => {
                      const active = planetSortBy === col.id;
                      return (
                        <th
                          key={col.id}
                          className={col.cls}
                          onClick={() => handlePlanetSort(col.id)}
                          style={{
                            cursor: "pointer",
                            userSelect: "none",
                            color: active ? "#f8fafc" : undefined,
                          }}
                        >
                          {col.label}
                          {active ? (planetSortDir === "asc" ? " ↑" : " ↓") : ""}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {sortedPlanets.map((p, idx) => {
                    const totalPlanetLvls = ANOMALY_BUILDINGS.reduce((sum, b) => sum + getPlanetAnomalyLevel(p, b.id), 0);
                    const lfName = p.lifeformId ? ['Humans', "Rock'tal", 'Mechas', 'Kaelesh'][p.lifeformId - 1] : '';
                    return (
                      <tr key={p.id || p.coords || idx}>
                        <td className="l">
                          <div className="infra-colony">
                            <img
                              className="infra-planet-ico"
                              src={p.imgUrl || '/icons/planets/dry-large.jpg'}
                              alt=""
                            />
                            <div>
                              <div className="infra-planet-name">{p.name}</div>
                              <div className="infra-planet-meta">
                                [{p.coords === '0:0:0' ? 'Unknown' : p.coords}]
                                {lfName && (
                                  <span style={{ color: getLfColor(p.lifeformId), marginLeft: '5px', fontFamily: 'var(--oc-font-sans)', fontWeight: 600 }}>
                                    {lfName}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        </td>
                        {ANOMALY_BUILDINGS.map((b) => {
                          const lvl = getPlanetAnomalyLevel(p, b.id);
                          return (
                            <td key={b.id}>
                              <div
                                className={`infra-tile ${lvl > 0 ? '' : 'dim'}`}
                                onMouseEnter={(e) =>
                                  setHoveredBuilding({
                                    building: b,
                                    level: lvl,
                                    planet: p,
                                    rect: e.currentTarget.getBoundingClientRect()
                                  })
                                }
                                onMouseLeave={() => setHoveredBuilding(null)}
                              >
                                <img src={b.icon} alt={b.shortName} />
                                <span className="infra-lvl-badge">{lvl}</span>
                              </div>
                            </td>
                          );
                        })}
                        <td className="r">{totalPlanetLvls}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
      </div>

      {/* Hover Tooltip: Ships Breakdown */}
      {hoveredShips && (() => {
        const entries = Object.entries(hoveredShips.ships || {}).filter(([, c]) => c > 0);
        if (entries.length === 0) return null;
        const left = Math.min(Math.max(12, hoveredShips.rect.left), window.innerWidth - 280);
        const top = Math.min(hoveredShips.rect.bottom + 8, window.innerHeight - 240);
        return (
          <div className="lab-tooltip" style={{ left, top }}>
            <div className="tt-head">
              <span>{hoveredShips.title}</span>
              <span className="mono ships-c">
                {entries.reduce((s, [, c]) => s + c, 0).toLocaleString()}
              </span>
            </div>
            {entries.map(([sName, count]) => (
              <div key={sName} className="tt-row">
                <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", color: "var(--oc-text-2)" }}>
                  <img
                    src={getShipIconUrl(sName)}
                    alt=""
                    style={{ width: "16px", height: "16px", borderRadius: "3px", objectFit: "cover" }}
                    onError={(e) => {
                      (e.target as HTMLImageElement).src = "/icons/misc/ships-native-small.png";
                    }}
                  />
                  {formatShipTitle(sName)}
                </span>
                <span className="mono ships-c" style={{ fontWeight: 700 }}>{count.toLocaleString()}</span>
              </div>
            ))}
          </div>
        );
      })()}

      {/* Hover Tooltip: Combat Breakdown (no Trade/Rounds) */}
      {hoveredCombat && (() => {
        const { missionName, losses, rect } = hoveredCombat;
        const isLoss = losses.isLoss;
        const lostEntries = Object.entries(losses.playerLostShips || {}).filter(([, c]) => c > 0);
        const left = Math.min(Math.max(12, rect.left), window.innerWidth - 300);
        const top = Math.min(rect.bottom + 8, window.innerHeight - 260);
        return (
          <div className="lab-tooltip" style={{ left, top }}>
            <div className="tt-head">
              <span className={isLoss ? "neg" : losses.playerLossesMsu > 0 ? "live" : "pos"}>
                {isLoss ? "Defeat" : "Victory"}
              </span>
              <span className="mono mut">
                {losses.playerLossesMsu > 0 ? `-${formatNumber(losses.playerLossesMsu)} lost` : "Flawless"}
              </span>
            </div>
            <div style={{ fontWeight: 700, marginBottom: "6px", color: "var(--oc-text)" }}>{missionName}</div>
            <div className="tt-row">
              <span className="mut">Enemy killed</span>
              <span className="mono info" style={{ fontWeight: 700 }}>{formatNumber(losses.enemyDestroyedMsu)} MSU</span>
            </div>
            <div className="tt-row">
              <span className="mut">Ships lost</span>
              <span className={`mono ${losses.playerLossesMsu > 0 ? "neg" : "pos"}`} style={{ fontWeight: 700 }}>
                {losses.playerLossesMsu > 0 ? `-${formatNumber(losses.playerLossesMsu)} MSU` : "0 MSU"}
              </span>
            </div>
            {lostEntries.length > 0 && (
              <>
                <div className="tt-sep" />
                {lostEntries.map(([sName, count]) => (
                  <div key={sName} className="tt-row">
                    <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", color: "var(--oc-text-2)" }}>
                      <img
                        src={getShipIconUrl(sName)}
                        alt=""
                        style={{ width: "16px", height: "16px", borderRadius: "3px", objectFit: "cover" }}
                        onError={(e) => {
                          (e.target as HTMLImageElement).src = "/icons/misc/ships-native-small.png";
                        }}
                      />
                      {sName}
                    </span>
                    <span className="mono neg" style={{ fontWeight: 700 }}>-{count.toLocaleString()}</span>
                  </div>
                ))}
              </>
            )}
          </div>
        );
      })()}

      {/* Floating Anomaly Building Tooltip */}
      <AnimatePresence>
        {hoveredBuilding && (() => {
          const b = hoveredBuilding.building;
          const TOOLTIP_WIDTH = 340;
          const TOOLTIP_MARGIN = 20;

          const iconRect = hoveredBuilding.rect || { left: 0, top: 0, width: 0, height: 0, bottom: 0 };
          const centerX = iconRect.left + iconRect.width / 2;

          let leftPos = centerX - TOOLTIP_WIDTH / 2;
          if (leftPos < TOOLTIP_MARGIN) leftPos = TOOLTIP_MARGIN;
          if (leftPos + TOOLTIP_WIDTH > window.innerWidth - TOOLTIP_MARGIN) {
            leftPos = window.innerWidth - TOOLTIP_WIDTH - TOOLTIP_MARGIN;
          }

          const spaceAbove = iconRect.top;
          const spaceBelow = window.innerHeight - iconRect.bottom;
          const preferAbove = spaceAbove > 360 || spaceAbove > spaceBelow;

          const verticalPos = preferAbove
            ? { bottom: window.innerHeight - iconRect.top + 10 }
            : { top: iconRect.bottom + 10 };

          const totalEmpireLevel = empireTotals[b.id] || 0;

          return (
            <motion.div
              initial={{ opacity: 0, scale: 0.92, y: preferAbove ? 8 : -8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.92, y: preferAbove ? 8 : -8 }}
              style={{
                position: 'fixed',
                left: leftPos,
                ...verticalPos,
                width: TOOLTIP_WIDTH + 'px',
                background: 'rgba(10, 15, 25, 0.98)',
                backdropFilter: 'blur(20px)',
                borderRadius: '18px',
                border: `1.5px solid ${b.color}99`,
                boxShadow: `0 20px 50px rgba(0,0,0,0.85), 0 0 25px ${b.color}33`,
                padding: '18px',
                zIndex: 10000,
                pointerEvents: 'none',
                overflow: 'hidden'
              }}
            >
              {/* Header */}
              <div style={{ display: 'flex', gap: '14px', alignItems: 'center', marginBottom: '14px' }}>
                <div style={{ position: 'relative', flexShrink: 0 }}>
                  <img
                    src={b.icon}
                    style={{
                      width: '60px',
                      height: '60px',
                      borderRadius: '12px',
                      border: `2px solid ${b.color}`,
                      objectFit: 'cover',
                      boxShadow: '0 6px 14px rgba(0,0,0,0.5)'
                    }}
                    alt=""
                  />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: '10px', fontWeight: 900, color: b.color, letterSpacing: '0.08em', textTransform: 'uppercase' }}>
                    {b.type === 'facility' ? 'Colony Facility' : 'Bonus Facility'}
                  </div>
                  <h4 style={{ margin: '2px 0 0 0', fontSize: '15px', fontWeight: 900, color: '#fff', letterSpacing: '-0.01em', lineHeight: 1.2 }}>
                    {b.name}
                  </h4>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '6px' }}>
                    <span style={{ fontSize: '11px', color: '#94a3b8' }}>
                      {hoveredBuilding.planet.name} [{hoveredBuilding.planet.coords}]
                    </span>
                    <span style={{
                      background: hoveredBuilding.level > 0 ? `${b.color}22` : 'rgba(255,255,255,0.05)',
                      color: hoveredBuilding.level > 0 ? b.color : '#64748b',
                      border: `1px solid ${hoveredBuilding.level > 0 ? b.color + '55' : 'rgba(255,255,255,0.1)'}`,
                      padding: '1px 6px',
                      borderRadius: '4px',
                      fontSize: '10px',
                      fontWeight: 800
                    }}>
                      Lv {hoveredBuilding.level}
                    </span>
                  </div>
                </div>
              </div>

              {/* Local Effect */}
              <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: '10px', padding: '10px 12px', border: '1px solid rgba(255,255,255,0.06)', marginBottom: '10px' }}>
                <div style={{ fontSize: '10px', fontWeight: 800, color: 'rgba(255,255,255,0.4)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '4px' }}>
                  Colony Status
                </div>
                <div style={{ fontSize: '13px', fontWeight: 700, color: hoveredBuilding.level > 0 ? '#fff' : '#64748b' }}>
                  {hoveredBuilding.level > 0 ? b.getEffect(hoveredBuilding.level) : 'Not constructed on this colony'}
                </div>
              </div>

              {/* Empire Cumulative Impact */}
              <div style={{ background: `${b.color}10`, borderRadius: '10px', padding: '10px 12px', border: `1px solid ${b.color}33`, marginBottom: '10px' }}>
                <div style={{ fontSize: '10px', fontWeight: 800, color: b.color, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '4px', display: 'flex', justifyContent: 'space-between' }}>
                  <span>Empire Cumulative Impact</span>
                  <span>{totalEmpireLevel} Total Lvls</span>
                </div>
                <div style={{ fontSize: '13px', fontWeight: 800, color: '#fff' }}>
                  {b.getEffect(totalEmpireLevel)}
                </div>
              </div>

              {/* Description */}
              <div style={{ fontSize: '11px', color: '#94a3b8', lineHeight: 1.4 }}>
                {b.description}
              </div>
            </motion.div>
          );
        })()}
      </AnimatePresence>

      {/* Split Gameplay Investment Breakdown Modal */}
      <AnimatePresence>
        {isInvestmentModalOpen && (
          <motion.div
            className="ao-inv-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            onClick={() => setIsInvestmentModalOpen(false)}
          >
            <motion.div
              className="ao-inv-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="ao-inv-modal-title"
              initial={{ opacity: 0, y: 10, scale: 0.985 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.985 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="ao-inv-header">
                <div>
                  <h2 id="ao-inv-modal-title" className="ao-inv-title">
                    Empire Gameplay Investments
                  </h2>
                  <div className="ao-inv-sub">
                    Cumulative construction &amp; research spend across {userPlanets.length} planets · Rates {investmentBreakdown.rates.metal}:{investmentBreakdown.rates.crystal}:{investmentBreakdown.rates.deuterium}
                  </div>
                </div>
                <button
                  type="button"
                  className="ao-inv-close"
                  onClick={() => setIsInvestmentModalOpen(false)}
                  aria-label="Close investments breakdown"
                >
                  <X size={16} />
                </button>
              </div>

              <div className="ao-inv-split">
                {(
                  [
                    {
                      key: 'exp',
                      title: 'Expedition Investments',
                      totalLabel: 'Total Expedition Investment',
                      totalMsu: investmentBreakdown.expeditionTotalMsu,
                      items: investmentBreakdown.expedition,
                      paneCls: 'ao-inv-pane-exp',
                    },
                    {
                      key: 'orion',
                      title: 'Orion Investments',
                      totalLabel: 'Total Orion Investment',
                      totalMsu: investmentBreakdown.orionTotalMsu,
                      items: investmentBreakdown.orion,
                      paneCls: 'ao-inv-pane-orion',
                    },
                  ] as const
                ).map((pane) => {
                  const activeItems = pane.items.filter((i) => i.applies);
                  const inactiveItems = pane.items.filter((i) => !i.applies);
                  return (
                    <section key={pane.key} className={`ao-inv-pane ${pane.paneCls}`}>
                      <div className="ao-inv-pane-head">
                        <span className="ao-inv-pane-title">{pane.title}</span>
                        <span className="ao-inv-pane-meta">{activeItems.length} active</span>
                      </div>
                      <div className="ao-inv-list">
                        {activeItems.map((item) => (
                          <div key={item.key} className="ao-inv-row">
                            <div className="ao-inv-item-left">
                              <img src={item.icon} alt={item.name} className="ao-inv-icon" />
                              <div className="ao-inv-item-text">
                                <span className="ao-inv-item-name">{item.name}</span>
                                {item.note && <span className="ao-inv-item-note">{item.note}</span>}
                              </div>
                            </div>
                            <div className="ao-inv-item-right">
                              <span className="ao-inv-lvl mono">Lv {item.totalLevels}</span>
                              <span className="ao-inv-msu mono">{formatNumber(item.msu)} MSU</span>
                            </div>
                          </div>
                        ))}
                        {inactiveItems.length > 0 && (
                          <>
                            <div className="ao-inv-divider">
                              <span>No investment / Doesn&apos;t Apply</span>
                            </div>
                            {inactiveItems.map((item) => (
                              <div key={item.key} className="ao-inv-row empty">
                                <div className="ao-inv-item-left">
                                  <img src={item.icon} alt={item.name} className="ao-inv-icon" />
                                  <div className="ao-inv-item-text">
                                    <span className="ao-inv-item-name">{item.name}</span>
                                    {item.note && <span className="ao-inv-item-note">{item.note}</span>}
                                  </div>
                                </div>
                                <div className="ao-inv-item-right">
                                  <span className="ao-inv-lvl mono">Lv {item.totalLevels}</span>
                                  <span className="ao-inv-msu mono">—</span>
                                </div>
                              </div>
                            ))}
                          </>
                        )}
                      </div>
                      <div className="ao-inv-total">
                        <span className="ao-inv-total-label">{pane.totalLabel}</span>
                        <strong className="ao-inv-total-val mono">
                          {formatNumber(pane.totalMsu)} MSU
                        </strong>
                      </div>
                    </section>
                  );
                })}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

    </div>
  );
}
