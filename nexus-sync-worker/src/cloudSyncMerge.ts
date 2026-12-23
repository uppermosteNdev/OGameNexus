// ============================================================================
// OGAME NEXUS — SHARED DETERMINISTIC CLOUD SYNC MERGE, SANITIZER & GZIP
// Runs identically inside Cloudflare Worker & Extension (pure Web Standards).
// ============================================================================

export type SyncCategory = 'expeditions' | 'discoveries' | 'anomalies' | 'combats' | 'debris';

export const SYNC_CATEGORIES: readonly SyncCategory[] = [
  'expeditions',
  'discoveries',
  'anomalies',
  'combats',
  'debris',
] as const;

export const UNIVERSE_ID_REGEX = /^s\d{1,5}-[a-z]{2,5}$/;
export const PLAYER_ID_REGEX = /^\d{1,15}$/;

export const MAX_COMPRESSED_DELTA_BYTES = 2 * 1024 * 1024;      // 2 MB
export const MAX_COMPRESSED_BOOTSTRAP_BYTES = 5 * 1024 * 1024;  // 5 MB
export const MAX_UNCOMPRESSED_BYTES = 15 * 1024 * 1024;         // 15 MB untrusted upload zip-bomb limit
export const MAX_SNAPSHOT_UNCOMPRESSED_BYTES = 100 * 1024 * 1024; // 100 MB internal trusted R2 snapshot cap
export const MAX_ACCOUNTS_PER_USER = 20;
export const MAX_USER_STORAGE_BYTES = 50 * 1024 * 1024;         // 50 MB compressed
export const MAX_PUSHES_PER_DAY_PER_USER = 600;
export const MAX_SNAPSHOT_PULLS_PER_DAY_PER_USER = 300;

export const DELTA_COMPACT_COUNT_THRESHOLD = 100;
export const DELTA_COMPACT_BYTES_THRESHOLD = 256 * 1024;        // 256 KB minimum
export const MAX_ADAPTIVE_COMPACT_BYTES = 1024 * 1024;          // 1 MB maximum hot bytes

export function getCompactionByteThreshold(snapshotBytes: number): number {
  return Math.max(
    DELTA_COMPACT_BYTES_THRESHOLD,
    Math.min(MAX_ADAPTIVE_COMPACT_BYTES, Math.round((snapshotBytes || 0) * 0.25))
  );
}

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function cleanUniverseIdStrict(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  if (raw.includes('..') || raw.includes('\\')) return '';
  let clean = raw.trim().toLowerCase();
  if (/^https?:\/\//.test(clean)) {
    clean = clean.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  }
  clean = clean.replace(/\.ogame\.gameforge\.com$/, '');
  if (/^\d{1,5}-[a-z]{2,5}$/.test(clean)) {
    clean = 's' + clean;
  }
  return UNIVERSE_ID_REGEX.test(clean) ? clean : '';
}

export function isValidPlayerId(raw?: string | null): boolean {
  return typeof raw === 'string' && PLAYER_ID_REGEX.test(raw.trim());
}

export function isValidSyncCategory(cat: string): cat is SyncCategory {
  return (
    cat === 'expeditions' ||
    cat === 'discoveries' ||
    cat === 'anomalies' ||
    cat === 'combats' ||
    cat === 'debris'
  );
}

function finiteNum(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function nonNegNum(val: unknown, fallback = 0): number {
  const n = finiteNum(val, fallback);
  return n >= 0 ? n : fallback;
}

function clampStr(val: unknown, maxLen: number, fallback = ''): string {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function sanitizeJsonValue(val: unknown, depth = 0): unknown {
  if (depth > 5 || val === null || val === undefined) return undefined;
  const t = typeof val;
  if (t === 'boolean') return val;
  if (t === 'number') return Number.isFinite(val) ? val : 0;
  if (t === 'string') return (val as string).slice(0, 512);
  if (Array.isArray(val)) {
    return val.slice(0, 64).map((item) => sanitizeJsonValue(item, depth + 1)).filter((v) => v !== undefined);
  }
  if (t === 'object') {
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (count >= 40) break;
      if (!k || FORBIDDEN_OBJECT_KEYS.has(k) || k.length > 64) continue;
      // Reject accidental HTML / cookie blobs
      if (/cookie|token|rawhtml|bodyhtml/i.test(k)) continue;
      const cleanV = sanitizeJsonValue(v, depth + 1);
      if (cleanV !== undefined) {
        out[k] = cleanV;
        count++;
      }
    }
    return out;
  }
  return undefined;
}

function sanitizeShipsRecord(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 40) break;
    if (!k || FORBIDDEN_OBJECT_KEYS.has(k) || k.length > 48) continue;
    const qty = Math.floor(nonNegNum(v, 0));
    if (qty > 0) {
      out[k] = qty;
      count++;
    }
  }
  return out;
}

function sanitizeSafeUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 300) return undefined;
  if (/^https:\/\/[a-z0-9.-]+\//i.test(trimmed) || /^\/[a-z0-9._/-]+$/i.test(trimmed)) {
    return trimmed;
  }
  return undefined;
}

// ============================================================================
// GZIP + BASE64 + ZIP-BOMB BOUNDED DECOMPRESSION
// ============================================================================

export function bytesToBase64(bytes: Uint8Array): string {
  const NodeBuf = (globalThis as any)?.Buffer;
  if (NodeBuf && typeof NodeBuf.from === 'function') {
    return NodeBuf.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    let bin = '';
    for (let j = 0; j < slice.length; j++) {
      bin += String.fromCharCode(slice[j]);
    }
    parts.push(bin);
  }
  return btoa(parts.join(''));
}

export function base64ToBytes(b64: string): Uint8Array {
  const NodeBuf = (globalThis as any)?.Buffer;
  if (NodeBuf && typeof NodeBuf.from === 'function') {
    const buf = NodeBuf.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export async function gzipJson(data: unknown): Promise<Uint8Array> {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(data));
  const stream = new Blob([jsonBytes]).stream().pipeThrough(new CompressionStream('gzip'));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

export async function gunzipBytesWithLimit(
  compressed: Uint8Array | ReadableStream<Uint8Array>,
  maxUncompressedBytes = MAX_UNCOMPRESSED_BYTES
): Promise<Uint8Array> {
  const inputStream =
    compressed instanceof Uint8Array
      ? new Blob([compressed]).stream()
      : compressed;

  const decompressedStream = inputStream.pipeThrough(new DecompressionStream('gzip'));
  const reader = decompressedStream.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        totalBytes += value.byteLength;
        if (totalBytes > maxUncompressedBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`Decompressed payload exceeds ${Math.round(maxUncompressedBytes / (1024 * 1024))} MB limit`);
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export async function gunzipJsonWithLimit<T = any>(
  compressed: Uint8Array,
  maxUncompressedBytes = MAX_UNCOMPRESSED_BYTES
): Promise<T> {
  const bytes = await gunzipBytesWithLimit(compressed, maxUncompressedBytes);
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

// ============================================================================
// SYNC RECORD TYPES & ALLOWLISTED SANITIZERS
// ============================================================================

export interface SyncExpedition {
  messageId: string;
  playerId: string;
  universe?: string;
  timestamp: number;
  coords: string;
  depletion: number;
  size: number;
  result: string;
  resultDetails?: any;
  tracked: boolean;
}

export interface SyncDiscovery {
  messageId: string;
  playerId: string;
  universe?: string;
  timestamp: number;
  coords: string;
  lifeform?: number;
  discoveryType: string;
  lifeformGainedExperience?: number;
  artifactsFound?: number;
  artifactSize?: string;
  tracked: boolean;
}

export interface SyncAnomalyWaveReceipt {
  waveNumber: number;
  metal: number;
  crystal: number;
  deuterium: number;
  ships: Record<string, number>;
  artifacts: number;
  lifeformXp: number;
  lithiumCost: number;
  msuValue: number;
  claimedAt: number;
  claimMethod: 'modal_confirmation' | 'server_reconciliation';
}

export interface SyncAnomalyDebrisReceipt {
  messageId: string;
  timestamp: number;
  combatReportId?: string;
  waveNumber?: number;
  reaperCount: number;
  cargoCapacity: number;
  metal: number;
  crystal: number;
  deuterium: number;
  msuValue: number;
}

export interface SyncAnomalyMission {
  id: string;
  playerId: string;
  universe: string;
  name: string;
  level: number;
  stars: number;
  category: 'combat' | 'delivery' | 'other';
  environment: 'pvp' | 'pve';
  coords: string;
  originCoords?: string;
  originName?: string;
  originImgUrl?: string;
  totalWaves: number;
  currentWave: number;
  spawnedTimestamp: number;
  despawnTimestamp?: number;
  waveArrivalTimes?: Record<number, number>;
  totalLithiumBudget: number;
  completionLithiumCost?: number;
  status: 'in_progress' | 'completed' | 'expired' | 'abandoned';
  createdAt: number;
  updatedAt: number;
  waves: SyncAnomalyWaveReceipt[];
  totalClaimedLithium: number;
  cashbackLithium?: number;
  totalClaimedMsu: number;
  debrisHarvests?: SyncAnomalyDebrisReceipt[];
  totalDebrisHarvestedMsu?: number;
  cumulativeRewards?: {
    metal: number;
    crystal: number;
    deuterium: number;
    ships: Record<string, number>;
    artifacts: number;
    lifeformXp: number;
    msu: number;
  };
  combatReportIds: string[];
  fleetLossesMsu: number;
  enemyDestroyedMsu: number;
  netProfitMsu: number;
  msuPerLithium: number;
}

export interface SyncScannedAnomaly {
  anomalyId: string;
  universe: string;
  playerId: string;
  scannedAt: number;
  name: string;
  stars: number;
  level: number;
  category: 'combat' | 'delivery' | 'other';
  environment: 'pvp' | 'pve';
  targetCoords: string;
  originCoords?: string;
  distance: number;
  durationSeconds: number;
  durationText: string;
  waves: number;
  lithiumCost: number;
  scanCostLithium?: number;
  scanLevelSetting?: number;
  scanRangeSystems?: number;
  metal: number;
  crystal: number;
  deuterium: number;
  totalPossibleMsu: number;
  yieldRatio: number;
  hourlyMsu: number;
  hourlyLithium: number;
  isPureResource: boolean;
  hasShips: boolean;
  shipsText?: string;
  shipsMsu?: number;
  hasArtifacts: boolean;
  artifactsAmount?: string;
  hasExperience: boolean;
  experienceAmount?: string;
  items?: string;
}

export interface SyncOrionScanLog {
  universe: string;
  playerId: string;
  timestamp: number;
  scanLevel: number;
  scanRange: number;
  scanCostLithium: number;
  resultsCount: number;
  source?: 'indicator' | 'backfill';
}

export interface SyncAnomaliesBundle {
  missions: SyncAnomalyMission[];
  scannedAnomalies: SyncScannedAnomaly[];
  orionScans: SyncOrionScanLog[];
}

export interface SyncCombatFleetTech {
  technologyId: number;
  amount: number;
}

export interface SyncCombatFleetResearch {
  id: number;
  percentage: number;
}

export interface SyncCombatFleetParticipant {
  fleetId?: number;
  side: string;
  isAttacker?: boolean;
  isDefender?: boolean;
  player?: {
    id?: string | number;
    name?: string;
  };
  combatResearchPercentage?: SyncCombatFleetResearch[];
  combatTechnologies?: SyncCombatFleetTech[];
}

export interface SyncCombatRound {
  fleets: Array<{
    fleetId?: number;
    side: string;
    technologies: Array<{
      technologyId: number;
      destroyedTotal: number;
    }>;
  }>;
}

export interface SyncCombatReport {
  messageId: string;
  timestamp: number;
  playerId: string;
  universe: string;
  coords: string;
  winner: string;
  loot?: {
    metal: number;
    crystal: number;
    deuterium: number;
    food: number;
  };
  debris?: {
    metal: number;
    crystal: number;
    deuterium: number;
  };
  attackerLosses: number;
  defenderLosses: number;
  attackerName?: string;
  defenderName?: string;
  myLosses?: number;
  honor?: number;
  moonChance?: number;
  isAcs: boolean;
  isExpedition: boolean;
  expeditionAttackType?: number | string | null;
  isAnomaly?: boolean;
  anomalyId?: number;
  anomalyName?: string;
  tracked: boolean;
  rawFleets?: SyncCombatFleetParticipant[];
  rawCombatRounds?: SyncCombatRound[];
  rawResult?: any;
}

export interface SyncDebrisHarvest {
  messageId: string;
  timestamp: number;
  harvestKey: string;
  playerId: string;
  universe: string;
  coords: string;
  recycledResources?: {
    metal: number;
    crystal: number;
    deuterium: number;
  };
  recyclerAmount?: number;
  totalCapacity?: number;
  isReaperHarvest?: boolean;
  reaperCount?: number;
  tracked: boolean;
}

export function sanitizeExpedition(raw: any, playerId: string, universeId: string): SyncExpedition | null {
  if (!raw || typeof raw !== 'object') return null;
  const messageId = clampStr(String(raw.messageId ?? ''), 64);
  if (!messageId) return null;

  const details = raw.resultDetails !== undefined ? sanitizeJsonValue(raw.resultDetails) : undefined;
  return {
    messageId,
    playerId,
    universe: universeId,
    timestamp: nonNegNum(raw.timestamp, 0),
    coords: clampStr(raw.coords, 32, '?:?:16'),
    depletion: nonNegNum(raw.depletion, 0),
    size: nonNegNum(raw.size, 0),
    result: clampStr(raw.result, 64, 'unknown'),
    ...(details !== undefined ? { resultDetails: details } : {}),
    tracked: Boolean(raw.tracked ?? true),
  };
}

export function sanitizeDiscovery(raw: any, playerId: string, universeId: string): SyncDiscovery | null {
  if (!raw || typeof raw !== 'object') return null;
  const messageId = clampStr(String(raw.messageId ?? ''), 64);
  if (!messageId) return null;

  const out: SyncDiscovery = {
    messageId,
    playerId,
    universe: universeId,
    timestamp: nonNegNum(raw.timestamp, 0),
    coords: clampStr(raw.coords, 32, '?:?:?'),
    discoveryType: clampStr(raw.discoveryType, 64, 'unknown'),
    tracked: Boolean(raw.tracked ?? true),
  };
  if (raw.lifeform !== undefined && raw.lifeform !== null) out.lifeform = nonNegNum(raw.lifeform, 0);
  if (raw.lifeformGainedExperience !== undefined && raw.lifeformGainedExperience !== null) {
    out.lifeformGainedExperience = nonNegNum(raw.lifeformGainedExperience, 0);
  }
  if (raw.artifactsFound !== undefined && raw.artifactsFound !== null) {
    out.artifactsFound = nonNegNum(raw.artifactsFound, 0);
  }
  const artifactSize = clampStr(raw.artifactSize, 32);
  if (artifactSize) out.artifactSize = artifactSize;
  return out;
}

function sanitizeWaveReceipt(raw: any): SyncAnomalyWaveReceipt | null {
  if (!raw || typeof raw !== 'object') return null;
  const waveNumber = Math.floor(nonNegNum(raw.waveNumber, 0));
  if (waveNumber <= 0 || waveNumber > 100) return null;
  const claimMethod: 'modal_confirmation' | 'server_reconciliation' =
    raw.claimMethod === 'server_reconciliation' ? 'server_reconciliation' : 'modal_confirmation';

  return {
    waveNumber,
    metal: nonNegNum(raw.metal, 0),
    crystal: nonNegNum(raw.crystal, 0),
    deuterium: nonNegNum(raw.deuterium, 0),
    ships: sanitizeShipsRecord(raw.ships),
    artifacts: nonNegNum(raw.artifacts, 0),
    lifeformXp: nonNegNum(raw.lifeformXp, 0),
    lithiumCost: nonNegNum(raw.lithiumCost, 0),
    msuValue: nonNegNum(raw.msuValue, 0),
    claimedAt: nonNegNum(raw.claimedAt, 0),
    claimMethod,
  };
}

function sanitizeDebrisReceipt(raw: any): SyncAnomalyDebrisReceipt | null {
  if (!raw || typeof raw !== 'object') return null;
  const messageId = clampStr(String(raw.messageId ?? ''), 64);
  if (!messageId) return null;

  const out: SyncAnomalyDebrisReceipt = {
    messageId,
    timestamp: nonNegNum(raw.timestamp, 0),
    reaperCount: nonNegNum(raw.reaperCount, 0),
    cargoCapacity: nonNegNum(raw.cargoCapacity, 0),
    metal: nonNegNum(raw.metal, 0),
    crystal: nonNegNum(raw.crystal, 0),
    deuterium: nonNegNum(raw.deuterium, 0),
    msuValue: nonNegNum(raw.msuValue, 0),
  };
  const crId = clampStr(raw.combatReportId, 64);
  if (crId) out.combatReportId = crId;
  if (raw.waveNumber !== undefined) out.waveNumber = Math.floor(nonNegNum(raw.waveNumber, 0));
  return out;
}

export function sanitizeAnomalyMission(raw: any, playerId: string, universeId: string): SyncAnomalyMission | null {
  if (!raw || typeof raw !== 'object') return null;
  const id = clampStr(String(raw.id ?? ''), 64);
  if (!id) return null;

  const category = raw.category === 'combat' || raw.category === 'delivery' ? raw.category : 'other';
  const environment = raw.environment === 'pvp' ? 'pvp' : 'pve';
  const status =
    raw.status === 'completed' || raw.status === 'expired' || raw.status === 'abandoned'
      ? raw.status
      : 'in_progress';

  const waves = Array.isArray(raw.waves)
    ? raw.waves.slice(0, 50).map(sanitizeWaveReceipt).filter((w: any): w is SyncAnomalyWaveReceipt => w !== null)
    : [];

  const debrisHarvests = Array.isArray(raw.debrisHarvests)
    ? raw.debrisHarvests.slice(0, 50).map(sanitizeDebrisReceipt).filter((d: any): d is SyncAnomalyDebrisReceipt => d !== null)
    : undefined;

  const combatReportIds: string[] = Array.isArray(raw.combatReportIds)
    ? Array.from(new Set<string>(raw.combatReportIds.slice(0, 100).map((x: any) => clampStr(String(x), 64)).filter(Boolean)))
    : [];

  let waveArrivalTimes: Record<number, number> | undefined;
  if (raw.waveArrivalTimes && typeof raw.waveArrivalTimes === 'object' && !Array.isArray(raw.waveArrivalTimes)) {
    const cleanArrivals: Record<number, number> = {};
    for (const [k, v] of Object.entries(raw.waveArrivalTimes).slice(0, 50)) {
      const waveNum = parseInt(k, 10);
      const ts = nonNegNum(v, 0);
      if (waveNum >= 1 && waveNum <= 50 && ts > 0) {
        cleanArrivals[waveNum] = ts;
      }
    }
    if (Object.keys(cleanArrivals).length > 0) {
      waveArrivalTimes = cleanArrivals;
    }
  }

  const out: SyncAnomalyMission = {
    id,
    playerId,
    universe: universeId,
    name: clampStr(raw.name, 120, 'Anomaly Mission'),
    level: nonNegNum(raw.level, 1),
    stars: nonNegNum(raw.stars, 1),
    category,
    environment,
    coords: clampStr(raw.coords, 32),
    totalWaves: Math.max(1, Math.floor(nonNegNum(raw.totalWaves, 1))),
    currentWave: Math.floor(nonNegNum(raw.currentWave, 0)),
    spawnedTimestamp: nonNegNum(raw.spawnedTimestamp, 0),
    totalLithiumBudget: nonNegNum(raw.totalLithiumBudget, 0),
    status,
    createdAt: nonNegNum(raw.createdAt, 0),
    updatedAt: nonNegNum(raw.updatedAt, 0),
    waves,
    ...(waveArrivalTimes ? { waveArrivalTimes } : {}),
    totalClaimedLithium: nonNegNum(raw.totalClaimedLithium, 0),
    totalClaimedMsu: nonNegNum(raw.totalClaimedMsu, 0),
    combatReportIds,
    fleetLossesMsu: nonNegNum(raw.fleetLossesMsu, 0),
    enemyDestroyedMsu: nonNegNum(raw.enemyDestroyedMsu, 0),
    netProfitMsu: finiteNum(raw.netProfitMsu, 0),
    msuPerLithium: finiteNum(raw.msuPerLithium, 0),
  };

  const originCoords = clampStr(raw.originCoords, 32);
  if (originCoords) out.originCoords = originCoords;
  const originName = clampStr(raw.originName, 64);
  if (originName) out.originName = originName;
  const originImgUrl = sanitizeSafeUrl(raw.originImgUrl);
  if (originImgUrl) out.originImgUrl = originImgUrl;
  if (raw.despawnTimestamp !== undefined) out.despawnTimestamp = nonNegNum(raw.despawnTimestamp, 0);
  if (raw.completionLithiumCost !== undefined) out.completionLithiumCost = nonNegNum(raw.completionLithiumCost, 0);
  if (raw.cashbackLithium !== undefined && nonNegNum(raw.cashbackLithium, 0) > 0) {
    out.cashbackLithium = nonNegNum(raw.cashbackLithium, 0);
  }
  if (debrisHarvests && debrisHarvests.length > 0) out.debrisHarvests = debrisHarvests;
  if (raw.totalDebrisHarvestedMsu !== undefined) out.totalDebrisHarvestedMsu = nonNegNum(raw.totalDebrisHarvestedMsu, 0);

  if (raw.cumulativeRewards && typeof raw.cumulativeRewards === 'object') {
    out.cumulativeRewards = {
      metal: nonNegNum(raw.cumulativeRewards.metal, 0),
      crystal: nonNegNum(raw.cumulativeRewards.crystal, 0),
      deuterium: nonNegNum(raw.cumulativeRewards.deuterium, 0),
      ships: sanitizeShipsRecord(raw.cumulativeRewards.ships),
      artifacts: nonNegNum(raw.cumulativeRewards.artifacts, 0),
      lifeformXp: nonNegNum(raw.cumulativeRewards.lifeformXp, 0),
      msu: nonNegNum(raw.cumulativeRewards.msu, 0),
    };
  }

  return out;
}

export function sanitizeScannedAnomaly(raw: any, playerId: string, universeId: string): SyncScannedAnomaly | null {
  if (!raw || typeof raw !== 'object') return null;
  const anomalyId = clampStr(String(raw.anomalyId ?? ''), 64);
  if (!anomalyId) return null;

  const category = raw.category === 'combat' || raw.category === 'delivery' ? raw.category : 'other';
  const environment = raw.environment === 'pvp' ? 'pvp' : 'pve';

  const out: SyncScannedAnomaly = {
    anomalyId,
    universe: universeId,
    playerId,
    scannedAt: nonNegNum(raw.scannedAt, 0),
    name: clampStr(raw.name, 120, 'Anomaly'),
    stars: nonNegNum(raw.stars, 1),
    level: nonNegNum(raw.level, 1),
    category,
    environment,
    targetCoords: clampStr(raw.targetCoords, 32),
    distance: nonNegNum(raw.distance, 0),
    durationSeconds: nonNegNum(raw.durationSeconds, 0),
    durationText: clampStr(raw.durationText, 48),
    waves: Math.max(1, Math.floor(nonNegNum(raw.waves, 1))),
    lithiumCost: nonNegNum(raw.lithiumCost, 0),
    metal: nonNegNum(raw.metal, 0),
    crystal: nonNegNum(raw.crystal, 0),
    deuterium: nonNegNum(raw.deuterium, 0),
    totalPossibleMsu: nonNegNum(raw.totalPossibleMsu, 0),
    yieldRatio: nonNegNum(raw.yieldRatio, 0),
    hourlyMsu: nonNegNum(raw.hourlyMsu, 0),
    hourlyLithium: nonNegNum(raw.hourlyLithium, 0),
    isPureResource: Boolean(raw.isPureResource),
    hasShips: Boolean(raw.hasShips),
    hasArtifacts: Boolean(raw.hasArtifacts),
    hasExperience: Boolean(raw.hasExperience),
  };

  const originCoords = clampStr(raw.originCoords, 32);
  if (originCoords) out.originCoords = originCoords;
  if (raw.scanCostLithium !== undefined) out.scanCostLithium = nonNegNum(raw.scanCostLithium, 0);
  if (raw.scanLevelSetting !== undefined) out.scanLevelSetting = nonNegNum(raw.scanLevelSetting, 0);
  if (raw.scanRangeSystems !== undefined) out.scanRangeSystems = nonNegNum(raw.scanRangeSystems, 0);
  const shipsText = clampStr(raw.shipsText, 240);
  if (shipsText) out.shipsText = shipsText;
  if (raw.shipsMsu !== undefined) out.shipsMsu = nonNegNum(raw.shipsMsu, 0);
  const artifactsAmount = clampStr(raw.artifactsAmount, 64);
  if (artifactsAmount) out.artifactsAmount = artifactsAmount;
  const experienceAmount = clampStr(raw.experienceAmount, 64);
  if (experienceAmount) out.experienceAmount = experienceAmount;
  const items = clampStr(raw.items, 240);
  if (items) out.items = items;

  return out;
}

export function sanitizeOrionScanLog(raw: any, playerId: string, universeId: string): SyncOrionScanLog | null {
  if (!raw || typeof raw !== 'object') return null;
  const timestamp = nonNegNum(raw.timestamp, 0);
  if (timestamp <= 0) return null;

  const out: SyncOrionScanLog = {
    universe: universeId,
    playerId,
    timestamp,
    scanLevel: nonNegNum(raw.scanLevel, 0),
    scanRange: nonNegNum(raw.scanRange, 0),
    scanCostLithium: nonNegNum(raw.scanCostLithium, 0),
    resultsCount: nonNegNum(raw.resultsCount, 0),
  };
  if (raw.source === 'indicator' || raw.source === 'backfill') {
    out.source = raw.source;
  }
  return out;
}

export function sanitizeCombatReport(raw: any, playerId: string, universeId: string): SyncCombatReport | null {
  if (!raw || typeof raw !== 'object') return null;
  const messageId = clampStr(String(raw.messageId ?? ''), 64);
  if (!messageId) return null;

  const timestamp = nonNegNum(raw.timestamp, 0);
  const out: SyncCombatReport = {
    messageId,
    timestamp,
    playerId,
    universe: universeId,
    coords: clampStr(raw.coords, 32, '?:?:?'),
    winner: clampStr(raw.winner || raw.rawResult?.winner, 24, 'none'),
    attackerLosses: nonNegNum(raw.attackerLosses, 0),
    defenderLosses: nonNegNum(raw.defenderLosses, 0),
    isAcs: Boolean(raw.isAcs),
    isExpedition: Boolean(raw.isExpedition),
    tracked: Boolean(raw.tracked ?? false),
  };

  if (raw.loot && typeof raw.loot === 'object') {
    out.loot = {
      metal: nonNegNum(raw.loot.metal, 0),
      crystal: nonNegNum(raw.loot.crystal, 0),
      deuterium: nonNegNum(raw.loot.deuterium, 0),
      food: nonNegNum(raw.loot.food, 0),
    };
  }
  if (raw.debris && typeof raw.debris === 'object') {
    out.debris = {
      metal: nonNegNum(raw.debris.metal, 0),
      crystal: nonNegNum(raw.debris.crystal, 0),
      deuterium: nonNegNum(raw.debris.deuterium, 0),
    };
  }

  const attName = clampStr(raw.attackerName, 64);
  if (attName) out.attackerName = attName;
  const defName = clampStr(raw.defenderName, 64);
  if (defName) out.defenderName = defName;
  if (raw.myLosses !== undefined && raw.myLosses !== null) out.myLosses = nonNegNum(raw.myLosses, 0);
  if (raw.honor !== undefined && raw.honor !== null) out.honor = finiteNum(raw.honor, 0);
  if (raw.moonChance !== undefined && raw.moonChance !== null) out.moonChance = nonNegNum(raw.moonChance, 0);

  if (raw.expeditionAttackType === 1 || raw.expeditionAttackType === 2) {
    out.expeditionAttackType = raw.expeditionAttackType;
  } else if (raw.expeditionAttackType === 'pirates' || raw.expeditionAttackType === 'aliens') {
    out.expeditionAttackType = raw.expeditionAttackType;
  }

  if (raw.isAnomaly) out.isAnomaly = true;
  if (raw.anomalyId !== undefined && raw.anomalyId !== null && finiteNum(raw.anomalyId, 0) > 0) {
    out.anomalyId = Math.floor(finiteNum(raw.anomalyId, 0));
  }
  const anomName = clampStr(raw.anomalyName, 96);
  if (anomName) out.anomalyName = anomName;

  if (Array.isArray(raw.rawFleets) && raw.rawFleets.length > 0) {
    const compactFleets: SyncCombatFleetParticipant[] = [];
    for (const f of raw.rawFleets.slice(0, 32)) {
      if (!f || typeof f !== 'object') continue;
      const side = clampStr(f.side, 16) || (f.isAttacker ? 'attacker' : f.isDefender ? 'defender' : '');
      const participant: SyncCombatFleetParticipant = { side: side || 'attacker' };
      if (f.fleetId !== undefined && f.fleetId !== null && Number.isFinite(Number(f.fleetId))) {
        participant.fleetId = Number(f.fleetId);
      }
      if (f.isAttacker) participant.isAttacker = true;
      if (f.isDefender) participant.isDefender = true;
      if (f.player && typeof f.player === 'object') {
        const pObj: { id?: string | number; name?: string } = {};
        if (f.player.id !== undefined && f.player.id !== null) {
          const pId = clampStr(String(f.player.id), 24);
          if (pId) pObj.id = pId;
        }
        const pName = clampStr(f.player.name, 64);
        if (pName) pObj.name = pName;
        if (pObj.id !== undefined || pObj.name) participant.player = pObj;
      }
      if (Array.isArray(f.combatResearchPercentage)) {
        const res = f.combatResearchPercentage
          .filter((r: any) => r && (Number(r.id) === 109 || Number(r.id) === 110 || Number(r.id) === 111))
          .slice(0, 3)
          .map((r: any) => ({ id: Number(r.id), percentage: nonNegNum(r.percentage, 0) }));
        if (res.length > 0) participant.combatResearchPercentage = res;
      }
      if (Array.isArray(f.combatTechnologies)) {
        const techs = f.combatTechnologies
          .filter((t: any) => t && Number(t.technologyId) > 0 && nonNegNum(t.amount, 0) > 0)
          .slice(0, 40)
          .map((t: any) => ({
            technologyId: Math.floor(Number(t.technologyId)),
            amount: Math.floor(nonNegNum(t.amount, 0)),
          }));
        if (techs.length > 0) participant.combatTechnologies = techs;
      }
      compactFleets.push(participant);
    }
    if (compactFleets.length > 0) out.rawFleets = compactFleets;
  }

  // Keep only the final round's cumulative destroyedTotal > 0 per fleet
  const sourceRounds = Array.isArray(raw.rawCombatRounds)
    ? raw.rawCombatRounds
    : Array.isArray(raw.rawResult?.combatRounds)
      ? raw.rawResult.combatRounds
      : null;

  if (sourceRounds && sourceRounds.length > 0) {
    const lastRound = sourceRounds[sourceRounds.length - 1];
    if (lastRound && Array.isArray(lastRound.fleets)) {
      const compactRoundFleets: SyncCombatRound['fleets'] = [];
      for (const rf of lastRound.fleets.slice(0, 32)) {
        if (!rf || typeof rf !== 'object' || !Array.isArray(rf.technologies)) continue;
        const destroyedTechs = rf.technologies
          .filter((t: any) => t && Number(t.technologyId) > 0 && nonNegNum(t.destroyedTotal ?? t.destroyed, 0) > 0)
          .slice(0, 40)
          .map((t: any) => ({
            technologyId: Math.floor(Number(t.technologyId)),
            destroyedTotal: Math.floor(nonNegNum(t.destroyedTotal ?? t.destroyed, 0)),
          }));
        if (destroyedTechs.length > 0) {
          const rfOut: SyncCombatRound['fleets'][number] = {
            side: clampStr(rf.side, 16) || 'attacker',
            technologies: destroyedTechs,
          };
          if (rf.fleetId !== undefined && rf.fleetId !== null && Number.isFinite(Number(rf.fleetId))) {
            rfOut.fleetId = Number(rf.fleetId);
          }
          compactRoundFleets.push(rfOut);
        }
      }
      if (compactRoundFleets.length > 0) {
        out.rawCombatRounds = [{ fleets: compactRoundFleets }];
      }
    }
  }

  return out;
}

export function sanitizeDebrisHarvest(raw: any, playerId: string, universeId: string): SyncDebrisHarvest | null {
  if (!raw || typeof raw !== 'object') return null;
  const messageId = clampStr(String(raw.messageId ?? ''), 64);
  if (!messageId) return null;

  const out: SyncDebrisHarvest = {
    messageId,
    timestamp: nonNegNum(raw.timestamp, 0),
    harvestKey: `${universeId}_${messageId}`,
    playerId,
    universe: universeId,
    coords: clampStr(raw.coords, 32, '?:?:?'),
    tracked: Boolean(raw.tracked ?? true),
  };

  if (raw.recycledResources && typeof raw.recycledResources === 'object') {
    out.recycledResources = {
      metal: nonNegNum(raw.recycledResources.metal, 0),
      crystal: nonNegNum(raw.recycledResources.crystal, 0),
      deuterium: nonNegNum(raw.recycledResources.deuterium, 0),
    };
  }
  if (raw.recyclerAmount !== undefined && raw.recyclerAmount !== null) {
    out.recyclerAmount = Math.floor(nonNegNum(raw.recyclerAmount, 0));
  }
  if (raw.totalCapacity !== undefined && raw.totalCapacity !== null) {
    out.totalCapacity = Math.floor(nonNegNum(raw.totalCapacity, 0));
  }
  if (raw.isReaperHarvest) out.isReaperHarvest = true;
  if (raw.reaperCount !== undefined && raw.reaperCount !== null && nonNegNum(raw.reaperCount, 0) > 0) {
    out.reaperCount = Math.floor(nonNegNum(raw.reaperCount, 0));
  }
  return out;
}

// ============================================================================
// DETERMINISTIC ZERO-LOSS SMART MERGE FUNCTIONS
// ============================================================================

export function mergeOneExpedition(
  prev: SyncExpedition,
  rec: SyncExpedition,
  universeId: string
): SyncExpedition {
  const prevScore = (prev.tracked ? 2 : 0) + (prev.resultDetails ? 1 : 0);
  const nextScore = (rec.tracked ? 2 : 0) + (rec.resultDetails ? 1 : 0);
  if (nextScore > prevScore) {
    return { ...rec, universe: rec.universe || prev.universe || universeId };
  }
  if (!prev.resultDetails && rec.resultDetails) {
    return { ...prev, resultDetails: rec.resultDetails };
  }
  if (!prev.tracked && rec.tracked) {
    return { ...prev, tracked: true };
  }
  return prev;
}

export function mergeExpeditions(
  existing: SyncExpedition[],
  incoming: SyncExpedition[],
  universeId: string
): SyncExpedition[] {
  const map = new Map<string, SyncExpedition>();
  const addRecord = (raw: SyncExpedition) => {
    const rec: SyncExpedition = { ...raw, universe: raw.universe || universeId };
    const prev = map.get(rec.messageId);
    map.set(rec.messageId, prev ? mergeOneExpedition(prev, rec, universeId) : rec);
  };

  for (const r of existing) addRecord(r);
  for (const r of incoming) addRecord(r);

  return Array.from(map.values()).sort((a, b) => a.timestamp - b.timestamp);
}

export function mergeOneDiscovery(
  prev: SyncDiscovery,
  rec: SyncDiscovery,
  universeId: string
): SyncDiscovery {
  const scoreDiscovery = (d: SyncDiscovery) =>
    (d.tracked ? 4 : 0) +
    (d.lifeformGainedExperience ? 2 : 0) +
    (d.artifactsFound ? 2 : 0) +
    (d.lifeform ? 1 : 0);

  if (scoreDiscovery(rec) > scoreDiscovery(prev)) {
    return {
      ...rec,
      universe: rec.universe || prev.universe || universeId,
      tracked: Boolean(rec.tracked || prev.tracked),
    };
  }
  if (!prev.tracked && rec.tracked) {
    return { ...prev, tracked: true };
  }
  return prev;
}

export function mergeDiscoveries(
  existing: SyncDiscovery[],
  incoming: SyncDiscovery[],
  universeId: string
): SyncDiscovery[] {
  const map = new Map<string, SyncDiscovery>();
  const addRecord = (raw: SyncDiscovery) => {
    const rec: SyncDiscovery = { ...raw, universe: raw.universe || universeId };
    const prev = map.get(rec.messageId);
    map.set(rec.messageId, prev ? mergeOneDiscovery(prev, rec, universeId) : rec);
  };

  for (const r of existing) addRecord(r);
  for (const r of incoming) addRecord(r);

  return Array.from(map.values()).sort((a, b) => a.timestamp - b.timestamp);
}

const STATUS_RANK: Record<SyncAnomalyMission['status'], number> = {
  in_progress: 1,
  expired: 2,
  abandoned: 3,
  completed: 4,
};

const GENERIC_MISSION_NAMES = new Set([
  '',
  'anomaly mission',
  'unknown mission',
  'collected anomaly mission',
]);

function isGenericMissionName(name?: string): boolean {
  return GENERIC_MISSION_NAMES.has((name || '').trim().toLowerCase());
}

export function mergeAnomalyMission(a: SyncAnomalyMission, b: SyncAnomalyMission): SyncAnomalyMission {
  const status = STATUS_RANK[b.status] >= STATUS_RANK[a.status] ? b.status : a.status;

  // Prefer specific localized name over placeholder
  let resolvedName = a.name;
  if (!isGenericMissionName(b.name) && (isGenericMissionName(a.name) || b.updatedAt >= a.updatedAt)) {
    resolvedName = b.name;
  } else if (isGenericMissionName(resolvedName) && b.name) {
    resolvedName = b.name;
  }

  // Never downgrade a known combat mission
  const aIsCombat = a.category === 'combat' || (a.combatReportIds?.length || 0) > 0 || (a.fleetLossesMsu || 0) > 0;
  const bIsCombat = b.category === 'combat' || (b.combatReportIds?.length || 0) > 0 || (b.fleetLossesMsu || 0) > 0;
  let resolvedCategory: SyncAnomalyMission['category'] = a.category || 'other';
  if (aIsCombat || bIsCombat) {
    resolvedCategory = 'combat';
  } else if (b.category !== 'other' && a.category === 'other') {
    resolvedCategory = b.category;
  }

  // Union waves by waveNumber, preferring modal_confirmation > server_reconciliation
  const waveMap = new Map<number, SyncAnomalyWaveReceipt>();
  const addWave = (w: SyncAnomalyWaveReceipt) => {
    const prev = waveMap.get(w.waveNumber);
    if (!prev) {
      waveMap.set(w.waveNumber, w);
      return;
    }
    const prevScore =
      (prev.claimMethod === 'modal_confirmation' ? 10 : 0) +
      (Object.keys(prev.ships || {}).length > 0 ? 2 : 0) +
      (prev.msuValue > 0 ? 1 : 0);
    const nextScore =
      (w.claimMethod === 'modal_confirmation' ? 10 : 0) +
      (Object.keys(w.ships || {}).length > 0 ? 2 : 0) +
      (w.msuValue > 0 ? 1 : 0);
    const winner = nextScore >= prevScore ? w : prev;
    const loser = winner === w ? prev : w;
    waveMap.set(w.waveNumber, {
      ...winner,
      lithiumCost: Math.max(winner.lithiumCost || 0, loser.lithiumCost || 0),
    });
  };
  for (const w of a.waves || []) addWave(w);
  for (const w of b.waves || []) addWave(w);
  const waves = Array.from(waveMap.values()).sort((x, y) => x.waveNumber - y.waveNumber);

  // Union debris harvests by messageId
  const debrisMap = new Map<string, SyncAnomalyDebrisReceipt>();
  for (const d of a.debrisHarvests || []) debrisMap.set(d.messageId, d);
  for (const d of b.debrisHarvests || []) debrisMap.set(d.messageId, d);
  const debrisHarvests = Array.from(debrisMap.values()).sort((x, y) => x.timestamp - y.timestamp);

  // Union combat report IDs
  const combatReportIds = Array.from(new Set([...(a.combatReportIds || []), ...(b.combatReportIds || [])]));

  // Recompute financial totals faithfully (matching src/content/orion.ts)
  const wavesMsu = waves.reduce((s, w) => s + (w.msuValue || 0), 0);
  const totalClaimedMsu = waves.length > 0 ? wavesMsu : Math.max(a.totalClaimedMsu || 0, b.totalClaimedMsu || 0);

  const wavesLithium = waves.reduce((s, w) => s + (w.lithiumCost || 0), 0);
  const completionLithiumCost = Math.max(a.completionLithiumCost || 0, b.completionLithiumCost || 0) || undefined;
  const maxStoredLithium = Math.max(a.totalClaimedLithium || 0, b.totalClaimedLithium || 0, completionLithiumCost || 0);
  const totalClaimedLithium = Math.max(wavesLithium, maxStoredLithium);
  const cashbackLithium = Math.max(a.cashbackLithium || 0, b.cashbackLithium || 0) || undefined;

  const debrisMsuFromReceipts = debrisHarvests.reduce((s, d) => s + (d.msuValue || 0), 0);
  const totalDebrisHarvestedMsu = Math.max(
    debrisMsuFromReceipts,
    a.totalDebrisHarvestedMsu || 0,
    b.totalDebrisHarvestedMsu || 0
  );

  const fleetLossesMsu = Math.max(a.fleetLossesMsu || 0, b.fleetLossesMsu || 0);
  const enemyDestroyedMsu = Math.max(a.enemyDestroyedMsu || 0, b.enemyDestroyedMsu || 0);
  const grossTotal = totalClaimedMsu + totalDebrisHarvestedMsu;
  const netProfitMsu = grossTotal - fleetLossesMsu;
  const netLithium = Math.max(0, totalClaimedLithium - (cashbackLithium || 0));
  const msuPerLithium = netLithium > 0 ? grossTotal / netLithium : 0;

  const newer = b.updatedAt >= a.updatedAt ? b : a;
  const older = newer === b ? a : b;

  return {
    id: a.id,
    playerId: a.playerId || b.playerId,
    universe: a.universe || b.universe,
    name: resolvedName,
    level: Math.max(a.level || 1, b.level || 1),
    stars: Math.max(a.stars || 1, b.stars || 1),
    category: resolvedCategory,
    environment: a.environment === 'pvp' || b.environment === 'pvp' ? 'pvp' : 'pve',
    coords: newer.coords || older.coords,
    originCoords: newer.originCoords || older.originCoords,
    originName: newer.originName || older.originName,
    originImgUrl: newer.originImgUrl || older.originImgUrl,
    totalWaves: Math.max(a.totalWaves || 1, b.totalWaves || 1, waves.length || 1),
    currentWave: Math.max(a.currentWave || 0, b.currentWave || 0, waves.length || 0),
    spawnedTimestamp:
      Math.min(a.spawnedTimestamp || Infinity, b.spawnedTimestamp || Infinity) === Infinity
        ? 0
        : Math.min(a.spawnedTimestamp || Infinity, b.spawnedTimestamp || Infinity),
    despawnTimestamp: Math.max(a.despawnTimestamp || 0, b.despawnTimestamp || 0) || undefined,
    ...(Object.keys({ ...(older.waveArrivalTimes || {}), ...(newer.waveArrivalTimes || {}) }).length > 0
      ? { waveArrivalTimes: { ...(older.waveArrivalTimes || {}), ...(newer.waveArrivalTimes || {}) } }
      : {}),
    totalLithiumBudget: Math.max(a.totalLithiumBudget || 0, b.totalLithiumBudget || 0),
    ...(completionLithiumCost ? { completionLithiumCost } : {}),
    status,
    createdAt: Math.min(a.createdAt || Date.now(), b.createdAt || Date.now()),
    updatedAt: Math.max(a.updatedAt || 0, b.updatedAt || 0),
    waves,
    totalClaimedLithium,
    ...(cashbackLithium ? { cashbackLithium } : {}),
    totalClaimedMsu,
    ...(debrisHarvests.length > 0 ? { debrisHarvests } : {}),
    ...(totalDebrisHarvestedMsu > 0 ? { totalDebrisHarvestedMsu } : {}),
    ...(newer.cumulativeRewards || older.cumulativeRewards
      ? { cumulativeRewards: newer.cumulativeRewards || older.cumulativeRewards }
      : {}),
    combatReportIds,
    fleetLossesMsu,
    enemyDestroyedMsu,
    netProfitMsu,
    msuPerLithium,
  };
}

export function mergeAnomalyMissions(
  existing: SyncAnomalyMission[],
  incoming: SyncAnomalyMission[]
): SyncAnomalyMission[] {
  const map = new Map<string, SyncAnomalyMission>();
  const add = (m: SyncAnomalyMission) => {
    const prev = map.get(m.id);
    map.set(m.id, prev ? mergeAnomalyMission(prev, m) : m);
  };
  for (const m of existing) add(m);
  for (const m of incoming) add(m);
  return Array.from(map.values()).sort((a, b) => a.createdAt - b.createdAt);
}

export function mergeScannedAnomalies(
  existing: SyncScannedAnomaly[],
  incoming: SyncScannedAnomaly[]
): SyncScannedAnomaly[] {
  const map = new Map<string, SyncScannedAnomaly>();
  const keyOf = (r: SyncScannedAnomaly) => `${r.universe}:${r.anomalyId}`;
  const add = (r: SyncScannedAnomaly) => {
    const k = keyOf(r);
    const prev = map.get(k);
    if (!prev || r.scannedAt >= prev.scannedAt) {
      map.set(k, r);
    }
  };
  for (const r of existing) add(r);
  for (const r of incoming) add(r);
  return Array.from(map.values()).sort((a, b) => a.scannedAt - b.scannedAt);
}

export function mergeOrionScans(
  existing: SyncOrionScanLog[],
  incoming: SyncOrionScanLog[]
): SyncOrionScanLog[] {
  const map = new Map<string, SyncOrionScanLog>();
  const keyOf = (r: SyncOrionScanLog) =>
    `${r.universe}:${r.playerId}:${r.timestamp}:${r.scanLevel}:${r.scanRange}`;
  const add = (r: SyncOrionScanLog) => {
    const k = keyOf(r);
    const prev = map.get(k);
    if (!prev || r.resultsCount >= prev.resultsCount) {
      map.set(k, r);
    }
  };
  for (const r of existing) add(r);
  for (const r of incoming) add(r);
  return Array.from(map.values()).sort((a, b) => a.timestamp - b.timestamp);
}

export function mergeAnomaliesBundle(
  existing: SyncAnomaliesBundle | null | undefined,
  incoming: SyncAnomaliesBundle | null | undefined
): SyncAnomaliesBundle {
  return {
    missions: mergeAnomalyMissions(existing?.missions || [], incoming?.missions || []),
    scannedAnomalies: mergeScannedAnomalies(existing?.scannedAnomalies || [], incoming?.scannedAnomalies || []),
    orionScans: mergeOrionScans(existing?.orionScans || [], incoming?.orionScans || []),
  };
}

export function mergeOneCombatReport(
  prev: SyncCombatReport,
  rec: SyncCombatReport,
  universeId: string
): SyncCombatReport {
  const bestName = (a?: string, b?: string) => {
    const cleanA = (a || '').trim();
    const cleanB = (b || '').trim();
    if (cleanA && cleanA !== 'Unknown' && cleanA !== 'Expedition Hostile') return cleanA;
    if (cleanB && cleanB !== 'Unknown' && cleanB !== 'Expedition Hostile') return cleanB;
    return cleanA || cleanB || undefined;
  };

  // Never downgrade richer local unstripped rawResult / full multi-round rawCombatRounds
  const prevRoundsLen = Array.isArray(prev.rawCombatRounds) ? prev.rawCombatRounds.length : 0;
  const nextRoundsLen = Array.isArray(rec.rawCombatRounds) ? rec.rawCombatRounds.length : 0;
  const keepPrevRounds = prevRoundsLen > nextRoundsLen || (prevRoundsLen > 0 && Boolean(prev.rawResult));

  const prevFleetsLen = Array.isArray(prev.rawFleets) ? prev.rawFleets.length : 0;
  const nextFleetsLen = Array.isArray(rec.rawFleets) ? rec.rawFleets.length : 0;
  const keepPrevFleets = Boolean(prev.rawResult) || prevFleetsLen >= nextFleetsLen;

  const out: SyncCombatReport = {
    ...rec,
    ...prev,
    messageId: prev.messageId || rec.messageId,
    timestamp: Math.max(prev.timestamp || 0, rec.timestamp || 0),
    universe: prev.universe || rec.universe || universeId,
    attackerName: bestName(prev.attackerName, rec.attackerName),
    defenderName: bestName(prev.defenderName, rec.defenderName),
    tracked: Boolean(prev.tracked || rec.tracked),
    isAnomaly: Boolean(prev.isAnomaly || rec.isAnomaly),
    anomalyId: prev.anomalyId ?? rec.anomalyId,
    anomalyName: prev.anomalyName || rec.anomalyName,
    expeditionAttackType: prev.expeditionAttackType ?? rec.expeditionAttackType,
    rawFleets: keepPrevFleets ? (prev.rawFleets || rec.rawFleets) : (rec.rawFleets || prev.rawFleets),
    rawCombatRounds: keepPrevRounds ? prev.rawCombatRounds : (rec.rawCombatRounds || prev.rawCombatRounds),
  };

  if (prev.rawResult || rec.rawResult) {
    out.rawResult = prev.rawResult || rec.rawResult;
  }
  return out;
}

export function mergeCombats(
  existing: SyncCombatReport[],
  incoming: SyncCombatReport[],
  universeId: string
): SyncCombatReport[] {
  const map = new Map<string, SyncCombatReport>();
  const addRecord = (raw: SyncCombatReport) => {
    const rec: SyncCombatReport = { ...raw, universe: raw.universe || universeId };
    if (!rec.messageId) return;
    const prev = map.get(rec.messageId);
    map.set(rec.messageId, prev ? mergeOneCombatReport(prev, rec, universeId) : rec);
  };

  for (const r of existing) addRecord(r);
  for (const r of incoming) addRecord(r);

  return Array.from(map.values()).sort((a, b) => a.timestamp - b.timestamp);
}

export function mergeOneDebrisHarvest(
  prev: SyncDebrisHarvest,
  rec: SyncDebrisHarvest,
  universeId: string
): SyncDebrisHarvest {
  const uni = prev.universe || rec.universe || universeId;
  const msgId = prev.messageId || rec.messageId;
  return {
    ...rec,
    ...prev,
    messageId: msgId,
    timestamp: Math.max(prev.timestamp || 0, rec.timestamp || 0),
    harvestKey: `${uni}_${msgId}`,
    universe: uni,
    tracked: Boolean(prev.tracked || rec.tracked),
    isReaperHarvest: Boolean(prev.isReaperHarvest || rec.isReaperHarvest),
    reaperCount: Math.max(prev.reaperCount || 0, rec.reaperCount || 0) || undefined,
    recyclerAmount: prev.recyclerAmount ?? rec.recyclerAmount,
    totalCapacity: prev.totalCapacity ?? rec.totalCapacity,
    recycledResources: prev.recycledResources || rec.recycledResources,
  };
}

export function mergeDebrisHarvests(
  existing: SyncDebrisHarvest[],
  incoming: SyncDebrisHarvest[],
  universeId: string
): SyncDebrisHarvest[] {
  const map = new Map<string, SyncDebrisHarvest>();
  const addRecord = (raw: SyncDebrisHarvest) => {
    const uni = raw.universe || universeId;
    const rec: SyncDebrisHarvest = {
      ...raw,
      universe: uni,
      harvestKey: raw.harvestKey || `${uni}_${raw.messageId}`,
    };
    if (!rec.messageId) return;
    const prev = map.get(rec.messageId);
    map.set(rec.messageId, prev ? mergeOneDebrisHarvest(prev, rec, universeId) : rec);
  };

  for (const r of existing) addRecord(r);
  for (const r of incoming) addRecord(r);

  return Array.from(map.values()).sort((a, b) => a.timestamp - b.timestamp);
}

/**
 * Low-memory streaming compactor for top-level JSON arrays (expeditions / discoveries / combats / debris) in R2.
 * Never materializes all historical records as V8 objects at once; only hot deltas live in a Map,
 * while unchanged R2 records pass straight through DecompressionStream -> CompressionStream.
 */
export async function compactArraySnapshotFromR2(
  category: 'expeditions' | 'discoveries' | 'combats' | 'debris',
  r2Stream: ReadableStream<Uint8Array> | null,
  deltaArrays: Array<SyncExpedition[] | SyncDiscovery[] | SyncCombatReport[] | SyncDebrisHarvest[]>,
  universeId: string,
  maxUncompressedBytes = MAX_SNAPSHOT_UNCOMPRESSED_BYTES
): Promise<{ compactedGz: Uint8Array; count: number; maxTs: number }> {
  const deltaMap = new Map<string, any>();
  const mergeOne =
    category === 'expeditions'
      ? mergeOneExpedition
      : category === 'discoveries'
        ? mergeOneDiscovery
        : category === 'combats'
          ? mergeOneCombatReport
          : mergeOneDebrisHarvest;

  for (const arr of deltaArrays) {
    if (!Array.isArray(arr)) continue;
    for (const raw of arr) {
      if (!raw || typeof raw !== 'object') continue;
      const rec: any = { ...raw, universe: (raw as any).universe || universeId };
      const key = String(rec.messageId || '');
      if (!key) continue;
      const prev = deltaMap.get(key);
      deltaMap.set(key, prev ? mergeOne(prev, rec, universeId) : rec);
    }
  }

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const compressedStream = readable.pipeThrough(new CompressionStream('gzip'));
  const outBufferPromise = new Response(compressedStream).arrayBuffer();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();

  let emittedCount = 0;
  let maxTs = 0;
  let batchParts: string[] = [];
  let batchLen = 0;

  const flushBatch = async () => {
    if (batchParts.length === 0) return;
    const text = batchParts.join('');
    batchParts = [];
    batchLen = 0;
    await writer.write(encoder.encode(text));
  };

  const emitObjectJson = async (objStr: string, ts: number) => {
    if (ts > maxTs) maxTs = ts;
    const prefix = emittedCount === 0 ? '[\n' : ',\n';
    batchParts.push(prefix, objStr);
    batchLen += prefix.length + objStr.length;
    emittedCount++;
    if (batchLen >= 131072) {
      await flushBatch();
    }
  };

  try {
    if (r2Stream) {
      const decompressedStream = r2Stream.pipeThrough(new DecompressionStream('gzip'));
      const reader = decompressedStream.getReader();
      const decoder = new TextDecoder('utf-8');

      let totalBytes = 0;
      let carry = '';
      let scanIdx = 0;
      let depth = 0;
      let inString = false;
      let escaped = false;
      let objStart = -1;

      const handleObjStr = async (objStr: string) => {
        const fastMsgMatch = /"messageId"\s*:\s*"([^"\\]+)"/.exec(objStr);
        let msgId = fastMsgMatch ? fastMsgMatch[1] : '';
        let parsedObj: any = null;
        if (!msgId) {
          parsedObj = JSON.parse(objStr);
          msgId = String(parsedObj?.messageId || '');
        }

        if (msgId && deltaMap.has(msgId)) {
          const prevRec = parsedObj ?? JSON.parse(objStr);
          if (!prevRec.universe) prevRec.universe = universeId;
          const merged = mergeOne(prevRec, deltaMap.get(msgId), universeId);
          deltaMap.delete(msgId);
          await emitObjectJson(JSON.stringify(merged), Number(merged?.timestamp || 0));
          return;
        }

        const ts = parsedObj
          ? Number(parsedObj?.timestamp || 0)
          : Number(/"timestamp"\s*:\s*(\d+)/.exec(objStr)?.[1] || 0);
        await emitObjectJson(objStr, ts);
      };

      const processTextChunk = async (piece: string) => {
        if (!piece) return;
        carry += piece;
        for (; scanIdx < carry.length; scanIdx++) {
          const ch = carry[scanIdx];
          if (depth === 0) {
            if (ch === '{') {
              depth = 1;
              objStart = scanIdx;
              inString = false;
              escaped = false;
            }
          } else if (inString) {
            if (escaped) {
              escaped = false;
            } else if (ch === '\\') {
              escaped = true;
            } else if (ch === '"') {
              inString = false;
            }
          } else if (ch === '"') {
            inString = true;
          } else if (ch === '{') {
            depth++;
          } else if (ch === '}') {
            depth--;
            if (depth === 0) {
              const objStr = carry.slice(objStart, scanIdx + 1);
              objStart = -1;
              await handleObjStr(objStr);
            }
          }
        }

        if (depth === 0) {
          carry = '';
          scanIdx = 0;
          objStart = -1;
        } else if (objStart > 0) {
          carry = carry.slice(objStart);
          scanIdx -= objStart;
          objStart = 0;
        }
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            totalBytes += value.byteLength;
            if (totalBytes > maxUncompressedBytes) {
              await reader.cancel().catch(() => {});
              throw new Error(
                `Decompressed snapshot exceeds ${Math.round(maxUncompressedBytes / (1024 * 1024))} MB limit`
              );
            }
            await processTextChunk(decoder.decode(value, { stream: true }));
          }
        }
        await processTextChunk(decoder.decode());
        if (depth !== 0) {
          throw new Error('Corrupt or truncated JSON array in R2 snapshot');
        }
      } finally {
        reader.releaseLock();
      }
    }

    const remaining = Array.from(deltaMap.values());
    if (emittedCount === 0 && remaining.length > 1) {
      remaining.sort((a, b) => Number(a?.timestamp || 0) - Number(b?.timestamp || 0));
    }
    for (const item of remaining) {
      await emitObjectJson(JSON.stringify(item), Number(item?.timestamp || 0));
    }

    batchParts.push(emittedCount === 0 ? '[]' : '\n]');
    await flushBatch();
    await writer.close();

    const buf = await outBufferPromise;
    return {
      compactedGz: new Uint8Array(buf),
      count: emittedCount,
      maxTs,
    };
  } catch (err) {
    await writer.abort(err).catch(() => {});
    await outBufferPromise.catch(() => {});
    throw err;
  }
}
