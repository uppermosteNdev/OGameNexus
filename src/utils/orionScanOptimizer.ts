/**
 * Orion Scan Optimizer & Effective MSU / Lithium Math Engine
 *
 * Pure functions (zero DOM, zero network calls) implementing:
 *  1. Exact Scan Lithium Cost formula: round((LiTotal / 2) * (ScanLevel / TotalIASLevels))
 *  2. Exact Wave-Normalized Payout factor: (waves + 50) / 51
 *  3. Optimal Stopping Reservation Cutoff E* (maximum achievable Effective MSU/Li after scan costs)
 *  4. Max. Results (K -> K+1..K+3) marginal MSU/day upgrade curve
 *  5. Anomaly Discovery Limit (concurrent slots) Little's Law throughput estimator
 *  6. Simple 3-tier mission verdict classifier (STRONG TAKE / WORTH IT / SKIP)
 */

export type OrionPlaystyleFilter = 'all' | 'pvp' | 'pvp_combat' | 'pvp_delivery' | 'pve_combat' | 'pve_delivery';

/**
 * Exact set of English OGame Orion anomaly mission titles (used to identify
 * uncorrupted pre-v1.3.3 legacy scan records during one-time DB bridging).
 */
export const ENGLISH_ORION_MISSION_NAMES = new Set<string>([
  'small pirate encounter',
  'small resource delivery',
  'lost deliveries',
  'pirate ambush',
  'delivery: metal',
  'medium pirate encounter',
  'valuable delivery',
  'small alien encounter',
  'medium alien encounter',
  'rescue',
  'alien encounter',
  'resource: metal',
  'lifeform rescue',
  'delivery: crystal',
  'delivery: deuterium',
  'defend',
  'resource: crystal',
  'lost wreckage',
  'resource: deuterium',
  'fighter patrol',
  'special merchant',
  'chaos mission',
  'fighter squadron',
  'pirate hideout',
  'alien flagship',
  'mysterious cloud nebula',
]);

export function isEnglishOrionMissionName(name: string | undefined | null): boolean {
  if (!name) return false;
  return ENGLISH_ORION_MISSION_NAMES.has(name.trim().toLowerCase());
}

export interface ScannedPoolItem {
  name?: string;
  level: number;
  stars?: number;
  waves?: number;
  category?: string;
  environment?: string;
  lithiumCost: number;
  totalPossibleMsu: number;
  yieldRatio?: number;
  scanCostLithium?: number;
  durationSeconds?: number;
  scannedAt?: number;
}

export interface OrionScanCutoffOptions {
  maxResults: number;
  filterMode?: OrionPlaystyleFilter;
  currentScanCost?: number;
  currentMaxLevel?: number;
  outlierCutoff?: number;
  minSampleSize?: number;
  economySpeed?: number;
}

export interface OrionScanCutoffResult {
  ready: boolean;
  eStar: number;
  avgClaimYield: number;
  takeRate: number;
  expectedClaimsPerScan: number;
  scanShare: number;
  avgDurHours: number;
  avgLiHoursPerMission: number;
  sampleSize: number;
  matchingPoolSize: number;
  minSampleSize: number;
  maxResults: number;
  filterMode: OrionPlaystyleFilter;
}

export interface MaxResultsCurveRow {
  maxResults: number;
  isCurrent: boolean;
  eStar: number;
  gainPctFromPrev: number | null;
  extraMsuPerDayFromPrev: number | null;
  extraMsuPerDayFromCurrent: number;
  takeRate: number;
  scanShare: number;
}

export interface ConcurrentSlotsEstimate {
  activePlayHoursPerDay: number;
  steadyState24hSlots: number;
  activeSessionRawSlots: number;
  recommendedSlots: number;
  missionsPerDay: number;
  avgDurHours: number;
  avgLiHoursPerMission: number;
}

export type MissionVerdictKind = 'strong_take' | 'worth_it' | 'skip' | 'filtered' | 'learning' | 'utility' | 'premium_item';

export interface MissionVerdict {
  kind: MissionVerdictKind;
  label: string;
  cutoffUsed: number;
  isFallbackCutoff: boolean;
  deltaPct: number | null;
  sampleSize: number;
  minSampleSize: number;
}

export interface NormalizedMissionTypeStat {
  name: string;
  count: number;
  category: string;
  totalLithium: number;
  totalMsu: number;
  rawMsuPerLi: number;
  normalized1WaveMsuPerLi: number;
  avgWaves: number;
  trusted: boolean;
}

/**
 * Exact Scan Lithium Cost formula (verified to ±0 Lithium across 10/50/150 system ranges):
 *   ScanCost = round((LiTotal / 2) * (ScanLevel / TotalIASLevels))
 */
export function calculateScanCostLithium(
  liTotalPerHour: number,
  scanLevel: number,
  totalIasLevels: number
): number {
  if (!liTotalPerHour || liTotalPerHour <= 0 || !scanLevel || scanLevel <= 0 || !totalIasLevels || totalIasLevels <= 0) {
    return 0;
  }
  return Math.round((liTotalPerHour / 2) * (scanLevel / totalIasLevels));
}

/**
 * Wave payout scaling factor: each extra wave adds +1/51 (~1.96%) to MSU/Li.
 */
export function getWaveScalingFactor(waves: number): number {
  const w = Math.max(1, Number(waves) || 1);
  return (w + 50) / 51;
}

/**
 * Normalizes a mission's MSU/Lithium to a 1-wave equivalent so multi-wave and 1-wave
 * mission types can be compared fairly.
 */
export function computeWaveNormalizedYield(msu: number, lithiumCost: number, waves: number): number {
  if (!lithiumCost || lithiumCost <= 0 || !msu || msu <= 0) return 0;
  return (msu / lithiumCost) / getWaveScalingFactor(waves);
}

export function matchesPlaystyleFilter(
  item: { category?: string; environment?: string },
  filterMode: OrionPlaystyleFilter
): boolean {
  if (filterMode === 'all') return true;
  const env = (item.environment || '').toLowerCase();
  const cat = (item.category || '').toLowerCase();
  if (filterMode === 'pvp') return env === 'pvp';
  if (filterMode === 'pvp_combat') return env === 'pvp' && cat === 'combat';
  if (filterMode === 'pvp_delivery') return env === 'pvp' && cat === 'delivery';
  if (filterMode === 'pve_combat') return env === 'pve' && cat === 'combat';
  if (filterMode === 'pve_delivery') return env === 'pve' && cat === 'delivery';
  return true;
}

function getMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

interface NormalizedPoolEntry {
  y: number;
  claimInScans: number;
  durationSec: number;
  matches: boolean;
}

function buildNormalizedPool(
  records: ScannedPoolItem[],
  options: OrionScanCutoffOptions
): { entries: NormalizedPoolEntry[]; matchingCount: number } {
  const filterMode = options.filterMode || 'all';
  const ecoSpeed = Math.max(1, Number(options.economySpeed) || 1);
  const minYieldFloor = 0.05 * ecoSpeed;
  const outlierCutoff = options.outlierCutoff ?? (15 * ecoSpeed);
  const minSampleSize = options.minSampleSize ?? 30;

  // Filter to structurally valid records (eco-scaled sanity floor & outlier cap)
  const valid = records.filter((r) => {
    const li = Number(r.lithiumCost) || 0;
    const msu = Number(r.totalPossibleMsu) || 0;
    if (li <= 0 || msu <= 0) return false;
    const y = msu / li;
    return isFinite(y) && y >= minYieldFloor && y <= outlierCutoff;
  });

  if (valid.length === 0) return { entries: [], matchingCount: 0 };

  // Narrow to current level band (>= 70% of currentMaxLevel) so low-level starter scans don't distort endgame cutoff
  let scoped = valid;
  if (options.currentMaxLevel && options.currentMaxLevel > 0) {
    const minLevel = Math.max(1, Math.floor(options.currentMaxLevel * 0.7));
    const highBand = valid.filter((r) => (Number(r.level) || 0) >= minLevel);
    if (highBand.length >= minSampleSize) {
      scoped = highBand;
    } else if (highBand.length > 0 && valid.length > minSampleSize) {
      // Fall back to most recent records if player recently leveled up
      scoped = [...valid]
        .sort((a, b) => (b.scannedAt || 0) - (a.scannedAt || 0))
        .slice(0, Math.max(minSampleSize * 2, 100));
    }
  }

  const knownScanCosts = scoped
    .map((r) => Number(r.scanCostLithium) || 0)
    .filter((v) => v > 0);
  const fallbackScanCost =
    (options.currentScanCost && options.currentScanCost > 0 ? options.currentScanCost : 0) ||
    getMedian(knownScanCosts);

  if (fallbackScanCost <= 0 && knownScanCosts.length === 0) {
    return { entries: [], matchingCount: 0 };
  }

  let matchingCount = 0;
  const entries: NormalizedPoolEntry[] = [];
  for (const r of scoped) {
    const li = Number(r.lithiumCost) || 0;
    const msu = Number(r.totalPossibleMsu) || 0;
    const refScan = (Number(r.scanCostLithium) || 0) > 0 ? Number(r.scanCostLithium) : fallbackScanCost;
    if (refScan <= 0) continue;

    const matches = matchesPlaystyleFilter(r, filterMode);
    if (matches) matchingCount++;

    entries.push({
      y: matches ? msu / li : 0, // Non-matching cards still occupy board slots!
      claimInScans: li / refScan,
      durationSec: Math.max(0, Number(r.durationSeconds) || 0),
      matches,
    });
  }

  return { entries, matchingCount };
}

/**
 * Solves the exact optimal-stopping fixed-point equation:
 *   K * avg_i[ max(0, (y_i - E*) * claimInScans_i) ] = E*
 * where K = Max. Results per scan and claimInScans = L_claim / L_scan.
 */
export function solveOptimalCutoffEStar(
  records: ScannedPoolItem[],
  options: OrionScanCutoffOptions
): OrionScanCutoffResult {
  const K = Math.max(1, Math.min(15, Math.round(options.maxResults || 5)));
  const filterMode = options.filterMode || 'all';
  const minSampleSize = options.minSampleSize ?? 30;
  const { entries, matchingCount } = buildNormalizedPool(records, options);

  if (entries.length === 0 || matchingCount === 0) {
    return {
      ready: false,
      eStar: 0,
      avgClaimYield: 0,
      takeRate: 0,
      expectedClaimsPerScan: 0,
      scanShare: 0,
      avgDurHours: 0,
      avgLiHoursPerMission: 0,
      sampleSize: entries.length,
      matchingPoolSize: matchingCount,
      minSampleSize,
      maxResults: K,
      filterMode,
    };
  }

  const maxY = entries.reduce((mx, e) => (e.y > mx ? e.y : mx), 0);
  let lo = 0;
  let hi = Math.max(1, maxY);
  for (let iter = 0; iter < 60; iter++) {
    const mid = (lo + hi) / 2;
    let sumSurplus = 0;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (e.y > mid) {
        sumSurplus += (e.y - mid) * e.claimInScans;
      }
    }
    const lhs = K * (sumSurplus / entries.length);
    if (lhs > mid) lo = mid;
    else hi = mid;
  }

  const eStar = (lo + hi) / 2;

  let taken = 0;
  let sumClaimInScans = 0;
  let sumMsuInScans = 0;
  let sumDurSec = 0;
  let durCount = 0;

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.y > eStar) {
      taken++;
      sumClaimInScans += e.claimInScans;
      sumMsuInScans += e.y * e.claimInScans;
      if (e.durationSec > 0) {
        sumDurSec += e.durationSec;
        durCount++;
      }
    }
  }

  const takeRate = taken / entries.length;
  const expectedClaimsPerScan = K * takeRate;
  const expectedClaimLiInScansPerScan = K * (sumClaimInScans / entries.length);
  const scanShare = 1 / (1 + expectedClaimLiInScansPerScan);
  const avgClaimYield = sumClaimInScans > 0 ? sumMsuInScans / sumClaimInScans : 0;
  const avgDurHours = durCount > 0 ? sumDurSec / durCount / 3600 : 0;
  // At max scan level, 1 scan = 0.5h of LiTotal production
  const avgLiHoursPerMission = taken > 0 ? (sumClaimInScans / taken) * 0.5 : 0;

  return {
    ready: entries.length >= minSampleSize && eStar > 0,
    eStar,
    avgClaimYield,
    takeRate,
    expectedClaimsPerScan,
    scanShare,
    avgDurHours,
    avgLiHoursPerMission,
    sampleSize: entries.length,
    matchingPoolSize: matchingCount,
    minSampleSize,
    maxResults: K,
    filterMode,
  };
}

/**
 * Evaluates the marginal % and MSU/day gain of upgrading Max. Results from currentK up to currentK + 3.
 */
export function evaluateMaxResultsCurve(
  records: ScannedPoolItem[],
  currentK: number,
  liTotalPerHour: number,
  options: Omit<OrionScanCutoffOptions, 'maxResults'>
): MaxResultsCurveRow[] {
  const startK = Math.max(1, Math.min(12, Math.round(currentK || 5)));
  const endK = Math.min(12, startK + 3);
  const rows: MaxResultsCurveRow[] = [];

  let baseE: number | null = null;
  let prevE: number | null = null;

  for (let K = startK; K <= endK; K++) {
    const res = solveOptimalCutoffEStar(records, { ...options, maxResults: K });
    if (baseE === null) baseE = res.eStar;
    const gainPctFromPrev = prevE && prevE > 0 ? ((res.eStar / prevE) - 1) * 100 : null;
    const extraMsuPerDayFromPrev =
      prevE !== null && liTotalPerHour > 0 ? (res.eStar - prevE) * liTotalPerHour * 24 : null;
    const extraMsuPerDayFromCurrent =
      baseE !== null && liTotalPerHour > 0 ? (res.eStar - baseE) * liTotalPerHour * 24 : 0;

    rows.push({
      maxResults: K,
      isCurrent: K === startK,
      eStar: res.eStar,
      gainPctFromPrev,
      extraMsuPerDayFromPrev,
      extraMsuPerDayFromCurrent,
      takeRate: res.takeRate,
      scanShare: res.scanShare,
    });
    prevE = res.eStar;
  }

  return rows;
}

/**
 * Little's Law throughput calculator for Anomaly Discovery Limit (concurrent slots).
 */
export function evaluateConcurrentSlotsNeeded(
  stats: OrionScanCutoffResult,
  activePlayHoursPerDay: number
): ConcurrentSlotsEstimate {
  const activeH = Math.max(1, Math.min(24, Number(activePlayHoursPerDay) || 4));
  const dailyClaimHours = 24 * Math.max(0, 1 - stats.scanShare);
  const missionsPerDay =
    stats.avgLiHoursPerMission > 0 ? dailyClaimHours / stats.avgLiHoursPerMission : 0;
  const steadyState24hSlots = (missionsPerDay * stats.avgDurHours) / 24;
  const activeSessionRawSlots = (missionsPerDay * stats.avgDurHours) / activeH;
  const recommendedSlots = Math.max(1, Math.ceil(activeSessionRawSlots) + 1);

  return {
    activePlayHoursPerDay: activeH,
    steadyState24hSlots,
    activeSessionRawSlots,
    recommendedSlots,
    missionsPerDay,
    avgDurHours: stats.avgDurHours,
    avgLiHoursPerMission: stats.avgLiHoursPerMission,
  };
}

/**
 * Classifies a scanned anomaly card into a clear 3-tier verdict above the Investigate button.
 */
export function classifyMissionVerdict(
  yieldRatio: number,
  matchesFilter: boolean,
  cutoffResult: OrionScanCutoffResult | null,
  fallbackPastYield: number = 0,
  flags?: { hasPremiumItem?: boolean; isUtility?: boolean }
): MissionVerdict {
  const sampleSize = cutoffResult?.sampleSize || 0;
  const minSampleSize = cutoffResult?.minSampleSize || 30;
  const useFallback = !cutoffResult?.ready;
  const cutoff = useFallback ? fallbackPastYield : cutoffResult!.eStar;

  if (flags?.hasPremiumItem) {
    return {
      kind: 'premium_item',
      label: 'PREMIUM ITEM',
      cutoffUsed: cutoff,
      isFallbackCutoff: useFallback,
      deltaPct: cutoff > 0 && yieldRatio > 0 ? ((yieldRatio / cutoff) - 1) * 100 : null,
      sampleSize,
      minSampleSize,
    };
  }

  if (!matchesFilter) {
    return {
      kind: 'filtered',
      label: 'FILTERED',
      cutoffUsed: cutoff,
      isFallbackCutoff: useFallback,
      deltaPct: null,
      sampleSize,
      minSampleSize,
    };
  }

  if (flags?.isUtility && (!yieldRatio || yieldRatio <= 0)) {
    return {
      kind: 'utility',
      label: 'UTILITY',
      cutoffUsed: cutoff,
      isFallbackCutoff: useFallback,
      deltaPct: null,
      sampleSize,
      minSampleSize,
    };
  }

  if (!cutoff || cutoff <= 0) {
    return {
      kind: 'learning',
      label: `LEARNING (${sampleSize}/${minSampleSize})`,
      cutoffUsed: 0,
      isFallbackCutoff: true,
      deltaPct: null,
      sampleSize,
      minSampleSize,
    };
  }

  if (!yieldRatio || yieldRatio <= 0) {
    return {
      kind: 'utility',
      label: 'UTILITY',
      cutoffUsed: cutoff,
      isFallbackCutoff: useFallback,
      deltaPct: null,
      sampleSize,
      minSampleSize,
    };
  }

  const deltaPct = ((yieldRatio / cutoff) - 1) * 100;

  if (yieldRatio >= cutoff * 1.15) {
    return {
      kind: 'strong_take',
      label: 'STRONG TAKE',
      cutoffUsed: cutoff,
      isFallbackCutoff: useFallback,
      deltaPct,
      sampleSize,
      minSampleSize,
    };
  }

  if (yieldRatio >= cutoff) {
    return {
      kind: 'worth_it',
      label: 'WORTH IT',
      cutoffUsed: cutoff,
      isFallbackCutoff: useFallback,
      deltaPct,
      sampleSize,
      minSampleSize,
    };
  }

  return {
    kind: 'skip',
    label: 'SKIP',
    cutoffUsed: cutoff,
    isFallbackCutoff: useFallback,
    deltaPct,
    sampleSize,
    minSampleSize,
  };
}

/**
 * Ranks mission types fairly by 1-wave normalized MSU/Li using (waves + 50) / 51.
 */
export function aggregateNormalizedMissionTypes(
  records: ScannedPoolItem[],
  minTrustedCount: number = 5,
  outlierCutoff?: number,
  economySpeed: number = 1
): NormalizedMissionTypeStat[] {
  const ecoSpeed = Math.max(1, Number(economySpeed) || 1);
  const minYieldFloor = 0.05 * ecoSpeed;
  const maxYieldCap = outlierCutoff ?? (15 * ecoSpeed);
  const byName = new Map<
    string,
    {
      name: string;
      category: string;
      count: number;
      totalLithium: number;
      totalMsu: number;
      waveWeightedLi: number;
      totalWaves: number;
    }
  >();

  for (const r of records) {
    const name = (r.name || '').trim();
    const li = Number(r.lithiumCost) || 0;
    const msu = Number(r.totalPossibleMsu) || 0;
    if (!name || li <= 0 || msu <= 0) continue;
    const y = msu / li;
    if (!isFinite(y) || y < minYieldFloor || y > maxYieldCap) continue;

    const waves = Math.max(1, Number(r.waves) || 1);
    const wf = getWaveScalingFactor(waves);
    const cur = byName.get(name) || {
      name,
      category: (r.category || 'combat').toLowerCase(),
      count: 0,
      totalLithium: 0,
      totalMsu: 0,
      waveWeightedLi: 0,
      totalWaves: 0,
    };
    cur.count += 1;
    cur.totalLithium += li;
    cur.totalMsu += msu;
    cur.waveWeightedLi += li * wf;
    cur.totalWaves += waves;
    byName.set(name, cur);
  }

  const allStats = Array.from(byName.values()).map((g) => ({
    name: g.name,
    category: g.category,
    count: g.count,
    totalLithium: g.totalLithium,
    totalMsu: g.totalMsu,
    rawMsuPerLi: g.totalLithium > 0 ? g.totalMsu / g.totalLithium : 0,
    normalized1WaveMsuPerLi: g.waveWeightedLi > 0 ? g.totalMsu / g.waveWeightedLi : 0,
    avgWaves: g.count > 0 ? g.totalWaves / g.count : 1,
    trusted: g.count >= minTrustedCount,
  }));

  // If we have enough trusted mission types (>= 3), exclude 1-2 sample noise rows
  const trustedCount = allStats.filter((s) => s.trusted).length;
  const filtered = trustedCount >= 3 ? allStats.filter((s) => s.count >= 3) : allStats;

  return filtered.sort((a, b) => {
    if (a.trusted !== b.trusted) return a.trusted ? -1 : 1;
    return b.normalized1WaveMsuPerLi - a.normalized1WaveMsuPerLi;
  });
}
