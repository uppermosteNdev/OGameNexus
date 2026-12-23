import { db, Account, AnomalyMission, CombatReport, DebrisHarvest, Expedition, LifeformDiscovery } from '../db';
import { cleanUniverseId, isSameUniverse } from './universe';
import { fetchExternal } from './networkGuard';
import { CLOUD_WORKER_URL, getLinkedAccount, getValidAccessToken } from './googleAuth';
import {
  WrappedVmkDto,
  buildDeltaAad,
  buildSnapshotAad,
  clearLocalVmk,
  decryptSyncPayloadB64,
  decryptSyncPayloadBytes,
  encryptSyncPayloadB64,
  encryptSyncPayloadBytes,
  generateAndWrapVmk,
  loadLocalVmk,
  rewrapVmkWithNewKey,
  storeLocalVmk,
  unwrapVmk,
} from './cloudSyncCrypto';
import {
  SyncCategory,
  SYNC_CATEGORIES,
  cleanUniverseIdStrict,
  isValidPlayerId,
  gzipJson,
  sanitizeExpedition,
  sanitizeDiscovery,
  sanitizeAnomalyMission,
  sanitizeScannedAnomaly,
  sanitizeOrionScanLog,
  sanitizeCombatReport,
  sanitizeDebrisHarvest,
  mergeExpeditions,
  mergeDiscoveries,
  mergeAnomalyMissions,
  mergeCombats,
  mergeDebrisHarvests,
  SyncExpedition,
  SyncDiscovery,
  SyncAnomalyMission,
  SyncScannedAnomaly,
  SyncOrionScanLog,
  SyncCombatReport,
  SyncDebrisHarvest,
} from './cloudSyncMerge';

export const CLOUD_SYNC_CONFIG_KEY = 'nexus_cloud_sync_config';
export const CLOUD_SYNC_UPDATED_EVENT = 'nexus-cloud-sync-updated';
export const MANUAL_SYNC_COOLDOWN_MS = 30_000;
export const AUTO_ENTRY_CHECK_THROTTLE_MS = 120_000; // 2 minutes

export interface CloudE2eeStatusDto {
  encryptionVersion: number;
  vaultEpoch: number;
  wrappedVmk: string | null;
  legacyV0Allowed?: boolean;
}

export interface CloudCategoryStatusDto {
  headSeq: number;
  compactedSeq: number;
  recordCount: number;
  secondaryCount?: number;
  tertiaryCount?: number;
  hotDeltaCount?: number;
  snapshotEtag?: string | null;
  storageBytes: number;
  maxRecordTs: number;
  updatedAt: number;
  encVersion?: number;
  compactionNeeded?: boolean;
}

export interface CloudAccountStatusDto {
  universeId: string;
  universeName: string;
  playerId: string;
  playerName: string;
  createdAt: number;
  updatedAt: number;
  categories: Partial<Record<SyncCategory, CloudCategoryStatusDto>>;
}

export interface CloudAccountSyncCursor {
  enabled: boolean;
  lastPulledSeqs: Record<SyncCategory, number>;
  bootstrapped?: Partial<Record<SyncCategory, boolean>>;
  lastSyncedAt: number | null;
  lastPushedAt?: number | null;
}

export interface PendingNewSyncAccount {
  universeId: string;
  universeName: string;
  playerId: string;
  playerName: string;
}

export interface CloudSyncConfig {
  enabled: boolean;
  syncConsentAcceptedAt: number | null;
  mode: 'auto' | 'manual';
  autoIncludeNewAccounts: boolean;
  categories: Record<SyncCategory, boolean>;
  accounts: Record<string, CloudAccountSyncCursor>;
  lastStatusCheckAt: number;
  lastStatusEtag?: string;
  cachedCloudAccounts: CloudAccountStatusDto[];
  quotas?: {
    maxAccounts: number;
    usedAccounts: number;
    maxStorageBytes: number;
    usedStorageBytes: number;
  };
  lastManualSyncAt: number;
  lastSyncError: string | null;
  pendingNewAccounts: PendingNewSyncAccount[];
  e2ee?: CloudE2eeStatusDto;
  lastKnownVaultEpoch?: number;
}

export interface LocalAccountRecordCounts {
  universeId: string;
  universeName: string;
  playerId: string;
  playerName: string;
  expeditions: number;
  discoveries: number;
  anomalies: number;
  combats: number;
  debris: number;
  scannedAnomalies: number;
  orionScans: number;
}

export function accountSyncKey(universeId: string, playerId: string): string {
  return `${cleanUniverseId(universeId)}:${String(playerId).trim()}`;
}

function emptyPulledSeqs(): Record<SyncCategory, number> {
  return {
    expeditions: 0,
    discoveries: 0,
    anomalies: 0,
    combats: 0,
    debris: 0,
  };
}

export function defaultCloudSyncConfig(): CloudSyncConfig {
  return {
    enabled: false,
    syncConsentAcceptedAt: null,
    mode: 'auto',
    autoIncludeNewAccounts: true,
    categories: {
      expeditions: true,
      discoveries: true,
      anomalies: true,
      combats: true,
      debris: true,
    },
    accounts: {},
    lastStatusCheckAt: 0,
    cachedCloudAccounts: [],
    lastManualSyncAt: 0,
    lastSyncError: null,
    pendingNewAccounts: [],
  };
}

export async function getCloudSyncConfig(): Promise<CloudSyncConfig> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return defaultCloudSyncConfig();
  }
  const data = await chrome.storage.local.get(CLOUD_SYNC_CONFIG_KEY);
  const raw = data?.[CLOUD_SYNC_CONFIG_KEY];
  if (!raw || typeof raw !== 'object') {
    return defaultCloudSyncConfig();
  }
  const def = defaultCloudSyncConfig();
  return {
    ...def,
    ...raw,
    categories: { ...def.categories, ...(raw.categories || {}) },
    accounts: { ...(raw.accounts || {}) },
    cachedCloudAccounts: Array.isArray(raw.cachedCloudAccounts) ? raw.cachedCloudAccounts : [],
    pendingNewAccounts: Array.isArray(raw.pendingNewAccounts) ? raw.pendingNewAccounts : [],
  };
}

function broadcastSyncUpdate() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CLOUD_SYNC_UPDATED_EVENT));
  }
}

export async function updateCloudSyncConfig(
  updater: (prev: CloudSyncConfig) => CloudSyncConfig
): Promise<CloudSyncConfig> {
  const prev = await getCloudSyncConfig();
  const next = updater(prev);
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [CLOUD_SYNC_CONFIG_KEY]: next });
  }
  broadcastSyncUpdate();
  return next;
}

// Multi-tab / background mutual exclusion lock
export async function withCloudSyncLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis as any)?.navigator?.locks;
  if (locks && typeof locks.request === 'function') {
    return locks.request('nexus_cloud_sync_exclusive', fn);
  }
  return fn();
}

async function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchWithCloudAuth(url: string, init: RequestInit = {}): Promise<Response | null> {
  let token = await getValidAccessToken(false);
  if (!token) return null;

  const makeReq = (bearer: string) =>
    fetchExternal(url, {
      ...init,
      headers: {
        'X-Nexus-E2ee-Client': '1',
        ...(init.headers || {}),
        Authorization: `Bearer ${bearer}`,
      },
    });

  let res = await makeReq(token);
  if (res.status === 401) {
    token = await getValidAccessToken(true);
    if (!token) return res;
    res = await makeReq(token);
  }
  return res;
}

async function findLocalAccount(universeId: string, playerId: string): Promise<Account | null> {
  const cleanUni = cleanUniverseIdStrict(universeId);
  const pid = String(playerId).trim();
  const candidates = await db.accounts.where('playerId').equals(pid).toArray();
  if (candidates.length === 0) return null;
  return candidates.find((a) => !a.universe || isSameUniverse(a.universe, cleanUni)) || candidates[0];
}

// ============================================================================
// STATUS & QUOTAS
// ============================================================================

export async function fetchCloudSyncStatus(bypassEtag = false): Promise<{
  accounts: CloudAccountStatusDto[];
  quotas?: CloudSyncConfig['quotas'];
  e2ee?: CloudE2eeStatusDto;
  notModified?: boolean;
} | null> {
  const cfg = await getCloudSyncConfig();
  const headers: Record<string, string> = {
    'X-Nexus-E2ee-Client': '1',
  };
  if (!bypassEtag && cfg.lastStatusEtag) {
    headers['If-None-Match'] = cfg.lastStatusEtag;
  }

  const res = await fetchWithCloudAuth(`${CLOUD_WORKER_URL}/api/v2/cloud-sync/status`, {
    method: 'GET',
    headers,
  });
  if (!res) return null;

  if (res.status === 304) {
    await updateCloudSyncConfig((prev) => ({ ...prev, lastStatusCheckAt: Date.now(), lastSyncError: null }));
    return { accounts: cfg.cachedCloudAccounts, quotas: cfg.quotas, e2ee: cfg.e2ee, notModified: true };
  }

  if (res.status === 401) {
    return null;
  }

  const data: any = await res.json().catch(() => null);
  if (!res.ok || !data) {
    throw new Error(data?.error || `Status check failed (${res.status})`);
  }

  const etag = res.headers.get('ETag') || undefined;
  const accounts: CloudAccountStatusDto[] = Array.isArray(data.accounts) ? data.accounts : [];
  const e2ee: CloudE2eeStatusDto | undefined = data.e2ee
    ? {
        encryptionVersion: Number(data.e2ee.encryptionVersion || 0),
        vaultEpoch: Math.max(1, Number(data.e2ee.vaultEpoch || 1)),
        wrappedVmk: typeof data.e2ee.wrappedVmk === 'string' ? data.e2ee.wrappedVmk : null,
        legacyV0Allowed: data.e2ee.legacyV0Allowed !== false,
      }
    : undefined;

  await updateCloudSyncConfig((prev) => {
    const serverEpoch = e2ee?.vaultEpoch ?? prev.lastKnownVaultEpoch ?? 1;
    const prevEpoch = prev.lastKnownVaultEpoch;
    const epochChanged =
      (prevEpoch !== undefined && prevEpoch !== serverEpoch) ||
      (prevEpoch === undefined && ((e2ee?.encryptionVersion ?? 0) === 1 || serverEpoch > 1));

    // On vaultEpoch bump (v0->v1 upgrade or cloud reset), reset remote pull cursors ONLY
    // so local Dexie + dirtyQueue merge safely with the new encrypted vault.
    let nextAccounts = prev.accounts;
    if (epochChanged) {
      nextAccounts = {};
      for (const [k, acc] of Object.entries(prev.accounts)) {
        nextAccounts[k] = {
          ...acc,
          lastPulledSeqs: emptyPulledSeqs(),
          bootstrapped: {},
        };
      }
    }

    return {
      ...prev,
      lastStatusCheckAt: Date.now(),
      lastStatusEtag: etag,
      cachedCloudAccounts: accounts,
      quotas: data.quotas,
      e2ee: e2ee || prev.e2ee,
      lastKnownVaultEpoch: serverEpoch,
      accounts: nextAccounts,
      lastSyncError: null,
    };
  });

  return { accounts, quotas: data.quotas, e2ee, notModified: false };
}

export async function isE2eeVaultUnlocked(): Promise<boolean> {
  const user = await getLinkedAccount();
  if (!user?.userId) return false;
  const cfg = await getCloudSyncConfig();
  const encVersion = cfg.e2ee?.encryptionVersion ?? user.encryptionVersion ?? 0;
  if (encVersion !== 1) return true;
  const expectedEpoch = Math.max(1, Number(cfg.e2ee?.vaultEpoch ?? user.vaultEpoch ?? 1));
  const local = await loadLocalVmk(user.userId);
  if (!local?.vmk) return false;
  if (local.vaultEpoch !== expectedEpoch) {
    await clearLocalVmk(user.userId).catch(() => {});
    return false;
  }
  return true;
}

async function getUnlockedE2eeContext(): Promise<{
  isEncrypted: boolean;
  userId: string;
  vaultEpoch: number;
  vmk: CryptoKey | null;
}> {
  const user = await getLinkedAccount();
  if (!user?.userId) throw new Error('Not signed in to Nexus Cloud');
  const cfg = await getCloudSyncConfig();
  const encVersion = cfg.e2ee?.encryptionVersion ?? user.encryptionVersion ?? 0;
  const vaultEpoch = Math.max(1, Number(cfg.e2ee?.vaultEpoch ?? user.vaultEpoch ?? 1));
  if (encVersion !== 1) {
    return { isEncrypted: false, userId: user.userId, vaultEpoch, vmk: null };
  }
  const local = await loadLocalVmk(user.userId);
  if (!local?.vmk || local.vaultEpoch !== vaultEpoch) {
    if (local?.vmk && local.vaultEpoch !== vaultEpoch) {
      await clearLocalVmk(user.userId).catch(() => {});
    }
    throw Object.assign(
      new Error('Cloud Sync vault is locked. Enter your NX- recovery key in Settings to unlock.'),
      { errorCode: 'E2EE_LOCKED', isLocked: true }
    );
  }
  return { isEncrypted: true, userId: user.userId, vaultEpoch, vmk: local.vmk };
}

async function maybeRecoverE2eeMismatch(status: number, errData: any): Promise<void> {
  const code = errData?.errorCode;
  if (status === 409 && (code === 'E2EE_REQUIRED_REFRESH' || code === 'VAULT_EPOCH_MISMATCH')) {
    await fetchCloudSyncStatus(true).catch(() => null);
    if (code === 'VAULT_EPOCH_MISMATCH') {
      const user = await getLinkedAccount().catch(() => null);
      if (user?.userId) await clearLocalVmk(user.userId).catch(() => {});
    }
    throw Object.assign(
      new Error(errData?.error || 'Cloud Sync vault is locked. Enter your NX- recovery key in Settings to unlock.'),
      { status, errorCode: 'E2EE_LOCKED', isLocked: true }
    );
  }
}

// ============================================================================
// LOCAL DEXIE READ / ATOMIC MERGE-WRITE HELPERS
// ============================================================================

async function readLocalCategoryData(
  universeId: string,
  playerId: string,
  opts?: {
    onlyCategories?: SyncCategory[];
    expeditionIds?: Set<string>;
    discoveryIds?: Set<string>;
    missionIds?: Set<string>;
    scannedIds?: Set<string>;
    orionTimestamps?: Set<number>;
    combatIds?: Set<string>;
    debrisKeys?: Set<string>;
    includeAllAnomaliesExtras?: boolean;
  }
): Promise<{
  expeditions?: SyncExpedition[];
  discoveries?: SyncDiscovery[];
  combats?: SyncCombatReport[];
  debris?: SyncDebrisHarvest[];
  anomalies?: {
    missions: SyncAnomalyMission[];
    scannedAnomalies: SyncScannedAnomaly[];
    orionScans: SyncOrionScanLog[];
  };
  totalCounts?: {
    expeditions?: number;
    discoveries?: number;
    anomalies?: number;
    combats?: number;
    debris?: number;
    scannedAnomalies?: number;
    orionScans?: number;
  };
}> {
  const cleanUni = cleanUniverseIdStrict(universeId);
  const pid = String(playerId).trim();
  const wanted = new Set<SyncCategory>(opts?.onlyCategories || SYNC_CATEGORIES);

  const isDeltaOnly = Boolean(
    !opts?.includeAllAnomaliesExtras &&
      (!wanted.has('expeditions') || opts?.expeditionIds) &&
      (!wanted.has('discoveries') || opts?.discoveryIds) &&
      (!wanted.has('combats') || opts?.combatIds) &&
      (!wanted.has('debris') || opts?.debrisKeys) &&
      (!wanted.has('anomalies') || opts?.missionIds || opts?.scannedIds || opts?.orionTimestamps)
  );

  // Fast indexed delta path: never loads unrelated tables or full 100k+ row arrays
  if (isDeltaOnly) {
    let expeditions: SyncExpedition[] | undefined;
    if (wanted.has('expeditions') && opts?.expeditionIds && opts.expeditionIds.size > 0) {
      const rows = await db.expeditions.bulkGet(Array.from(opts.expeditionIds));
      expeditions = rows
        .filter((r: any) => Boolean(r && r.playerId === pid && (!r.universe || isSameUniverse(r.universe, cleanUni))))
        .map((e) => sanitizeExpedition(e, pid, cleanUni))
        .filter((e): e is SyncExpedition => e !== null);
    }

    let discoveries: SyncDiscovery[] | undefined;
    if (wanted.has('discoveries') && opts?.discoveryIds && opts.discoveryIds.size > 0) {
      const rows = await db.lifeformDiscoveries.bulkGet(Array.from(opts.discoveryIds));
      discoveries = rows
        .filter((r: any) => Boolean(r && r.playerId === pid && (!r.universe || isSameUniverse(r.universe, cleanUni))))
        .map((d) => sanitizeDiscovery(d, pid, cleanUni))
        .filter((d): d is SyncDiscovery => d !== null);
    }

    let combats: SyncCombatReport[] | undefined;
    if (wanted.has('combats') && opts?.combatIds && opts.combatIds.size > 0) {
      const rows = await db.combatReports.bulkGet(Array.from(opts.combatIds));
      combats = rows
        .filter((r: any) => Boolean(r && String(r.playerId) === pid && (!r.universe || isSameUniverse(r.universe, cleanUni))))
        .map((c) => sanitizeCombatReport(c, pid, cleanUni))
        .filter((c): c is SyncCombatReport => c !== null);
    }

    let debris: SyncDebrisHarvest[] | undefined;
    if (wanted.has('debris') && opts?.debrisKeys && opts.debrisKeys.size > 0) {
      const rows = await db.debrisHarvests.bulkGet(Array.from(opts.debrisKeys));
      debris = rows
        .filter((r: any) => Boolean(r && String(r.playerId) === pid && (!r.universe || isSameUniverse(r.universe, cleanUni))))
        .map((d) => sanitizeDebrisHarvest(d, pid, cleanUni))
        .filter((d): d is SyncDebrisHarvest => d !== null);
    }

    let anomalies:
      | {
          missions: SyncAnomalyMission[];
          scannedAnomalies: SyncScannedAnomaly[];
          orionScans: SyncOrionScanLog[];
        }
      | undefined;
    if (wanted.has('anomalies')) {
      let missions: SyncAnomalyMission[] = [];
      if (opts?.missionIds && opts.missionIds.size > 0) {
        const mRows = await db.anomalyMissions.bulkGet(Array.from(opts.missionIds));
        missions = mRows
          .filter((r): r is AnomalyMission => Boolean(r && String(r.playerId) === pid && (!r.universe || isSameUniverse(r.universe, cleanUni))))
          .map((m) => sanitizeAnomalyMission(m, pid, cleanUni))
          .filter((m): m is SyncAnomalyMission => m !== null);
      }

      let scannedAnomalies: SyncScannedAnomaly[] = [];
      if (opts?.scannedIds && opts.scannedIds.size > 0) {
        const keys = Array.from(opts.scannedIds).map((id) => [cleanUni, id] as [string, string]);
        const sRows = await db.scannedAnomalies.where('[universe+anomalyId]').anyOf(keys).toArray();
        scannedAnomalies = sRows
          .filter((r) => !r.playerId || r.playerId === 'unknown' || String(r.playerId) === pid)
          .map((s) => sanitizeScannedAnomaly(s, pid, cleanUni))
          .filter((s): s is SyncScannedAnomaly => s !== null);
      }

      let orionScans: SyncOrionScanLog[] = [];
      if (opts?.orionTimestamps && opts.orionTimestamps.size > 0) {
        const oRows = await db.orionScans.where('[universe+playerId]').equals([cleanUni, pid]).toArray();
        orionScans = oRows
          .filter((o) => opts.orionTimestamps!.has(o.timestamp))
          .map((o) => sanitizeOrionScanLog(o, pid, cleanUni))
          .filter((o): o is SyncOrionScanLog => o !== null);
      }

      if (missions.length > 0 || scannedAnomalies.length > 0 || orionScans.length > 0) {
        anomalies = { missions, scannedAnomalies, orionScans };
      }
    }

    // Fast 0-allocation B-tree counts only for categories included in this delta push
    const deltaCounts: NonNullable<Awaited<ReturnType<typeof readLocalCategoryData>>['totalCounts']> = {};
    const samePidCount = await db.accounts.where('playerId').equals(pid).count();
    const countPromises: Promise<void>[] = [];

    if (combats && combats.length > 0) {
      countPromises.push(
        db.combatReports
          .where('[universe+playerId]')
          .equals([cleanUni, pid])
          .count()
          .then((n) => {
            deltaCounts.combats = n;
          })
      );
    }
    if (samePidCount <= 1) {
      if (expeditions && expeditions.length > 0) {
        countPromises.push(
          db.expeditions
            .where('playerId')
            .equals(pid)
            .count()
            .then((n) => {
              deltaCounts.expeditions = n;
            })
        );
      }
      if (discoveries && discoveries.length > 0) {
        countPromises.push(
          db.lifeformDiscoveries
            .where('playerId')
            .equals(pid)
            .count()
            .then((n) => {
              deltaCounts.discoveries = n;
            })
        );
      }
      if (debris && debris.length > 0) {
        countPromises.push(
          db.debrisHarvests
            .where('playerId')
            .equals(pid)
            .count()
            .then((n) => {
              deltaCounts.debris = n;
            })
        );
      }
      if (anomalies) {
        countPromises.push(
          db.anomalyMissions
            .where('playerId')
            .equals(pid)
            .count()
            .then((n) => {
              deltaCounts.anomalies = n;
            })
        );
      }
    }
    if (countPromises.length > 0) {
      await Promise.all(countPromises);
    }

    return {
      expeditions,
      discoveries,
      combats,
      debris,
      anomalies,
      totalCounts: Object.keys(deltaCounts).length > 0 ? deltaCounts : undefined,
    };
  }

  // Full bootstrap path
  const [allExpos, allDiscs, allCombats, allDebris, allMissions, allScanned, allOrion] = await Promise.all([
    db.expeditions.where('playerId').equals(pid).toArray(),
    db.lifeformDiscoveries.where('playerId').equals(pid).toArray(),
    db.combatReports.where('playerId').equals(pid).toArray(),
    db.debrisHarvests.where('playerId').equals(pid).toArray(),
    db.anomalyMissions.where('playerId').equals(pid).toArray(),
    db.scannedAnomalies.where('universe').equals(cleanUni).toArray(),
    db.orionScans.where('[universe+playerId]').equals([cleanUni, pid]).toArray(),
  ]);

  const uniExpos = allExpos.filter((r: any) => !r.universe || isSameUniverse(r.universe, cleanUni));
  const uniDiscs = allDiscs.filter((r: any) => !r.universe || isSameUniverse(r.universe, cleanUni));
  const uniCombats = allCombats.filter((r: any) => !r.universe || isSameUniverse(r.universe, cleanUni));
  const uniDebris = allDebris.filter((r: any) => !r.universe || isSameUniverse(r.universe, cleanUni));
  const uniMissions = allMissions.filter((r) => !r.universe || isSameUniverse(r.universe, cleanUni));
  const uniScanned = allScanned.filter((r) => !r.playerId || r.playerId === 'unknown' || String(r.playerId) === pid);

  const totalCounts = {
    expeditions: uniExpos.length,
    discoveries: uniDiscs.length,
    anomalies: uniMissions.length,
    combats: uniCombats.length,
    debris: uniDebris.length,
    scannedAnomalies: uniScanned.length,
    orionScans: allOrion.length,
  };

  let expeditions: SyncExpedition[] | undefined;
  if (wanted.has('expeditions')) {
    const filtered = opts?.expeditionIds
      ? uniExpos.filter((e) => opts.expeditionIds!.has(e.messageId))
      : uniExpos;
    expeditions = filtered
      .map((e) => sanitizeExpedition(e, pid, cleanUni))
      .filter((e): e is SyncExpedition => e !== null);
  }

  let discoveries: SyncDiscovery[] | undefined;
  if (wanted.has('discoveries')) {
    const filtered = opts?.discoveryIds
      ? uniDiscs.filter((d) => opts.discoveryIds!.has(d.messageId))
      : uniDiscs;
    discoveries = filtered
      .map((d) => sanitizeDiscovery(d, pid, cleanUni))
      .filter((d): d is SyncDiscovery => d !== null);
  }

  let combats: SyncCombatReport[] | undefined;
  if (wanted.has('combats')) {
    const filtered = opts?.combatIds
      ? uniCombats.filter((c) => opts.combatIds!.has(c.messageId))
      : uniCombats;
    combats = filtered
      .map((c) => sanitizeCombatReport(c, pid, cleanUni))
      .filter((c): c is SyncCombatReport => c !== null);
  }

  let debris: SyncDebrisHarvest[] | undefined;
  if (wanted.has('debris')) {
    const filtered = opts?.debrisKeys
      ? uniDebris.filter((d) => opts.debrisKeys!.has(d.harvestKey))
      : uniDebris;
    debris = filtered
      .map((d) => sanitizeDebrisHarvest(d, pid, cleanUni))
      .filter((d): d is SyncDebrisHarvest => d !== null);
  }

  let anomalies:
    | {
        missions: SyncAnomalyMission[];
        scannedAnomalies: SyncScannedAnomaly[];
        orionScans: SyncOrionScanLog[];
      }
    | undefined;
  if (wanted.has('anomalies')) {
    const filteredMissions = opts?.missionIds
      ? uniMissions.filter((m) => opts.missionIds!.has(m.id))
      : uniMissions;
    const missions = filteredMissions
      .map((m) => sanitizeAnomalyMission(m, pid, cleanUni))
      .filter((m): m is SyncAnomalyMission => m !== null);

    const includeExtras = !opts?.missionIds || Boolean(opts?.includeAllAnomaliesExtras);
    const scannedAnomalies = includeExtras
      ? uniScanned
          .map((s) => sanitizeScannedAnomaly(s, pid, cleanUni))
          .filter((s): s is SyncScannedAnomaly => s !== null)
      : [];
    const orionScans = includeExtras
      ? allOrion
          .map((o) => sanitizeOrionScanLog(o, pid, cleanUni))
          .filter((o): o is SyncOrionScanLog => o !== null)
      : [];

    anomalies = { missions, scannedAnomalies, orionScans };
  }

  return { expeditions, discoveries, combats, debris, anomalies, totalCounts };
}

export async function getLocalAccountRecordCounts(): Promise<LocalAccountRecordCounts[]> {
  const [accounts, expos, discs, combats, debris, missions, scanned, orion] = await Promise.all([
    db.accounts.toArray(),
    db.expeditions.toArray(),
    db.lifeformDiscoveries.toArray(),
    db.combatReports.toArray(),
    db.debrisHarvests.toArray(),
    db.anomalyMissions.toArray(),
    db.scannedAnomalies.toArray(),
    db.orionScans.toArray(),
  ]);

  return accounts
    .map((acc) => {
      const cleanUni = cleanUniverseIdStrict(acc.universe);
      if (!cleanUni || !isValidPlayerId(acc.playerId)) return null;
      const pid = String(acc.playerId).trim();
      return {
        universeId: cleanUni,
        universeName: acc.universeName && acc.universeName !== 'unknown' ? acc.universeName : cleanUni,
        playerId: pid,
        playerName: acc.playerName || 'Commander',
        expeditions: expos.filter((r: any) => r.playerId === pid && (!r.universe || isSameUniverse(r.universe, cleanUni))).length,
        discoveries: discs.filter((r: any) => r.playerId === pid && (!r.universe || isSameUniverse(r.universe, cleanUni))).length,
        combats: combats.filter((r: any) => String(r.playerId) === pid && (!r.universe || isSameUniverse(r.universe, cleanUni))).length,
        debris: debris.filter((r: any) => String(r.playerId) === pid && (!r.universe || isSameUniverse(r.universe, cleanUni))).length,
        anomalies: missions.filter((r) => r.playerId === pid && (!r.universe || isSameUniverse(r.universe, cleanUni))).length,
        scannedAnomalies: scanned.filter((r) => isSameUniverse(r.universe, cleanUni) && (!r.playerId || r.playerId === 'unknown' || String(r.playerId) === pid)).length,
        orionScans: orion.filter((r) => isSameUniverse(r.universe, cleanUni) && String(r.playerId) === pid).length,
      };
    })
    .filter((x): x is LocalAccountRecordCounts => x !== null);
}

async function applyPulledDataToDexie(
  universeId: string,
  playerId: string,
  accountMeta: { universeName?: string; playerName?: string },
  pulledCategories: Record<string, any>
): Promise<Partial<Record<SyncCategory, number>>> {
  const cleanUni = cleanUniverseIdStrict(universeId);
  const pid = String(playerId).trim();
  const committedSeqs: Partial<Record<SyncCategory, number>> = {};

  await db.transaction(
    'rw',
    [db.accounts, db.expeditions, db.lifeformDiscoveries, db.combatReports, db.debrisHarvests, db.anomalyMissions, db.scannedAnomalies, db.orionScans],
    async () => {
      // Create lightweight account stub on fresh browsers without ever overwriting an existing account
      const existingAccount = await findLocalAccount(cleanUni, pid);
      if (!existingAccount) {
        const stub: Account = {
          playerId: pid,
          playerName: accountMeta.playerName || 'Commander',
          universe: cleanUni,
          universeName: accountMeta.universeName || cleanUni,
          serverUrl: `https://${cleanUni}.ogame.gameforge.com`,
          lastSeen: Date.now(),
        };
        await db.accounts.put(stub);
      }

      const bulkPutChunked = async <T>(table: { bulkPut: (items: T[]) => Promise<any> }, items: T[]) => {
        const CHUNK = 5000;
        for (let i = 0; i < items.length; i += CHUNK) {
          await table.bulkPut(items.slice(i, i + CHUNK));
        }
      };

      if (pulledCategories.expeditions && !pulledCategories.expeditions.upToDate) {
        const incoming: SyncExpedition[] = pulledCategories.expeditions.data || [];
        if (incoming.length > 0) {
          const existing = (await db.expeditions.where('playerId').equals(pid).toArray()).filter(
            (r: any) => !r.universe || isSameUniverse(r.universe, cleanUni)
          );
          const merged =
            existing.length === 0
              ? incoming.map((r) => ({ ...r, universe: r.universe || cleanUni }))
              : mergeExpeditions(existing as SyncExpedition[], incoming, cleanUni);
          await bulkPutChunked(db.expeditions, merged as Expedition[]);
        }
        committedSeqs.expeditions = Number(pulledCategories.expeditions.headSeq || 0);
      }

      if (pulledCategories.discoveries && !pulledCategories.discoveries.upToDate) {
        const incoming: SyncDiscovery[] = pulledCategories.discoveries.data || [];
        if (incoming.length > 0) {
          const existing = (await db.lifeformDiscoveries.where('playerId').equals(pid).toArray()).filter(
            (r: any) => !r.universe || isSameUniverse(r.universe, cleanUni)
          );
          const merged =
            existing.length === 0
              ? incoming.map((r) => ({ ...r, universe: r.universe || cleanUni }))
              : mergeDiscoveries(existing as SyncDiscovery[], incoming, cleanUni);
          await bulkPutChunked(db.lifeformDiscoveries, merged as LifeformDiscovery[]);
        }
        committedSeqs.discoveries = Number(pulledCategories.discoveries.headSeq || 0);
      }

      if (pulledCategories.combats && !pulledCategories.combats.upToDate) {
        const incoming: SyncCombatReport[] = pulledCategories.combats.data || [];
        if (incoming.length > 0) {
          const allExistingForPid = await db.combatReports.where('playerId').equals(pid).toArray();
          const sameUniExisting = allExistingForPid.filter(
            (r) => !r.universe || isSameUniverse(r.universe, cleanUni)
          );
          const sameUniMap = new Map(sameUniExisting.map((r) => [r.messageId, r]));

          const incomingIds = incoming.map((r) => r.messageId).filter(Boolean);
          const conflictingIds = new Set<string>();
          const ID_LOOKUP_CHUNK = 5000;
          for (let i = 0; i < incomingIds.length; i += ID_LOOKUP_CHUNK) {
            const slice = await db.combatReports.bulkGet(incomingIds.slice(i, i + ID_LOOKUP_CHUNK));
            for (const row of slice) {
              if (row && row.universe && !isSameUniverse(row.universe, cleanUni)) {
                conflictingIds.add(row.messageId);
              }
            }
          }

          const safeIncoming = conflictingIds.size > 0
            ? incoming.filter((r) => !conflictingIds.has(r.messageId))
            : incoming;

          const toPut: CombatReport[] =
            sameUniMap.size === 0
              ? safeIncoming.map((r) => ({ ...r, universe: r.universe || cleanUni, isNew: false }) as CombatReport)
              : mergeCombats(
                  sameUniExisting as SyncCombatReport[],
                  safeIncoming,
                  cleanUni
                ).map((r) => ({ ...r, universe: r.universe || cleanUni, isNew: false }) as CombatReport);

          await bulkPutChunked(db.combatReports, toPut);
        }
        committedSeqs.combats = Number(pulledCategories.combats.headSeq || 0);
      }

      if (pulledCategories.debris && !pulledCategories.debris.upToDate) {
        const incoming: SyncDebrisHarvest[] = pulledCategories.debris.data || [];
        if (incoming.length > 0) {
          const existing = (await db.debrisHarvests.where('playerId').equals(pid).toArray()).filter(
            (r) => !r.universe || isSameUniverse(r.universe, cleanUni)
          );
          const merged =
            existing.length === 0
              ? incoming.map((r) => ({
                  ...r,
                  universe: cleanUni,
                  harvestKey: `${cleanUni}_${r.messageId}`,
                }))
              : mergeDebrisHarvests(existing as SyncDebrisHarvest[], incoming, cleanUni);
          await bulkPutChunked(db.debrisHarvests, merged as DebrisHarvest[]);
        }
        committedSeqs.debris = Number(pulledCategories.debris.headSeq || 0);
      }

      if (pulledCategories.anomalies && !pulledCategories.anomalies.upToDate) {
        const bundle = pulledCategories.anomalies.data || {};
        const incomingMissions: SyncAnomalyMission[] = bundle.missions || [];
        if (incomingMissions.length > 0) {
          const existing = (await db.anomalyMissions.where('playerId').equals(pid).toArray()).filter(
            (r) => !r.universe || isSameUniverse(r.universe, cleanUni)
          );
          const merged = mergeAnomalyMissions(existing as SyncAnomalyMission[], incomingMissions);
          await bulkPutChunked(db.anomalyMissions, merged as AnomalyMission[]);
        }

        const incomingScanned: SyncScannedAnomaly[] = bundle.scannedAnomalies || [];
        if (incomingScanned.length > 0) {
          const existingScanned = await db.scannedAnomalies.where('universe').equals(cleanUni).toArray();
          const existingById = new Map<string, any>();
          for (const row of existingScanned) {
            if (row.anomalyId) existingById.set(row.anomalyId, row);
          }

          const toUpdate: any[] = [];
          const toAddMap = new Map<string, any>();
          for (const rec of incomingScanned) {
            if (!rec?.anomalyId) continue;
            const existing = existingById.get(rec.anomalyId);
            if (existing?.id) {
              if ((rec.scannedAt || 0) >= (existing.scannedAt || 0)) {
                const updated = { ...rec, id: existing.id, universe: cleanUni };
                existingById.set(rec.anomalyId, updated);
                toUpdate.push(updated);
              }
            } else {
              const prevNew = toAddMap.get(rec.anomalyId);
              if (!prevNew || (rec.scannedAt || 0) >= (prevNew.scannedAt || 0)) {
                toAddMap.set(rec.anomalyId, { ...rec, universe: cleanUni });
              }
            }
          }
          if (toUpdate.length > 0) {
            await bulkPutChunked(db.scannedAnomalies, toUpdate);
          }
          if (toAddMap.size > 0) {
            await db.scannedAnomalies.bulkAdd(Array.from(toAddMap.values()));
          }
        }

        const incomingOrion: SyncOrionScanLog[] = bundle.orionScans || [];
        if (incomingOrion.length > 0) {
          const existingOrion = await db.orionScans.where('[universe+playerId]').equals([cleanUni, pid]).toArray();
          const seenKeys = new Set(
            existingOrion.map((o) => `${cleanUni}:${pid}:${o.timestamp}:${o.scanLevel}:${o.scanRange}`)
          );
          const toAdd = incomingOrion.filter((o) => {
            const k = `${cleanUni}:${pid}:${o.timestamp}:${o.scanLevel}:${o.scanRange}`;
            if (seenKeys.has(k)) return false;
            seenKeys.add(k);
            return true;
          });
          if (toAdd.length > 0) {
            await db.orionScans.bulkAdd(toAdd);
          }
        }

        committedSeqs.anomalies = Number(pulledCategories.anomalies.headSeq || 0);
      }
    }
  );

  return committedSeqs;
}

// ============================================================================
// PULL & PUSH PRIMITIVES
// ============================================================================

export async function pullAccountChanges(
  universeId: string,
  playerId: string,
  categories?: SyncCategory[],
  cloudStatusHint?: CloudAccountStatusDto,
  forceResetCats?: Set<SyncCategory>,
  opts?: { ignoreCategoryFilter?: boolean }
): Promise<boolean> {
  const cleanUni = cleanUniverseIdStrict(universeId);
  const pid = String(playerId).trim();
  if (!cleanUni || !isValidPlayerId(pid)) return false;

  const cfg = await getCloudSyncConfig();
  const key = accountSyncKey(cleanUni, pid);
  const cursor: Record<SyncCategory, number> = {
    expeditions: cfg.accounts[key]?.lastPulledSeqs?.expeditions || 0,
    discoveries: cfg.accounts[key]?.lastPulledSeqs?.discoveries || 0,
    anomalies: cfg.accounts[key]?.lastPulledSeqs?.anomalies || 0,
    combats: cfg.accounts[key]?.lastPulledSeqs?.combats || 0,
    debris: cfg.accounts[key]?.lastPulledSeqs?.debris || 0,
  };

  // Self-heal stale cursors (e.g. legacy v0 seq > new v1 headSeq, or explicit count-mismatch resync)
  for (const cat of SYNC_CATEGORIES) {
    const cloudHead = cloudStatusHint?.categories?.[cat]?.headSeq || 0;
    if (forceResetCats?.has(cat) || (cloudHead > 0 && cursor[cat] > cloudHead)) {
      cursor[cat] = 0;
    }
  }

  const targetCats = opts?.ignoreCategoryFilter
    ? (categories ? [...categories] : [...SYNC_CATEGORIES])
    : (categories || SYNC_CATEGORIES).filter((c) => cfg.categories[c]);
  if (targetCats.length === 0) return false;

  // Quick skip if status hint already confirms local cursors match cloud headSeq
  if (cloudStatusHint) {
    const anyBehind = targetCats.some((c) => (cloudStatusHint.categories?.[c]?.headSeq || 0) > (cursor[c] || 0));
    if (!anyBehind) return false;
  }

  const e2eeCtx = await getUnlockedE2eeContext();

  const fetchCategoryPull = async (cat: SyncCategory, afterSeq: number) => {
    const url = new URL(`${CLOUD_WORKER_URL}/api/v2/cloud-sync/pull`);
    url.searchParams.set('universe', cleanUni);
    url.searchParams.set('playerId', pid);
    url.searchParams.set('categories', cat);
    url.searchParams.set('afterSeqs', JSON.stringify({ [cat]: afterSeq }));
    url.searchParams.set('deferSnapshot', '1');
    if (e2eeCtx.isEncrypted) url.searchParams.set('enc', '1');

    const res = await fetchWithCloudAuth(url.toString(), { method: 'GET' });
    if (!res) throw new Error('Not signed in to Nexus Cloud');
    if (!res.ok) {
      const errData: any = await res.json().catch(() => ({}));
      await maybeRecoverE2eeMismatch(res.status, errData);
      throw Object.assign(new Error(errData?.error || `Pull failed (${res.status})`), {
        status: res.status,
        errorCode: errData?.errorCode,
      });
    }
    const respJson = (await res.json()) as any;
    const catRes = respJson?.categories?.[cat];
    if (e2eeCtx.isEncrypted && e2eeCtx.vmk && catRes && !catRes.upToDate && catRes.mode === 'delta' && Array.isArray(catRes.deltas)) {
      const aad = buildDeltaAad(e2eeCtx.userId, cleanUni, pid, cat, Number(catRes.vaultEpoch || e2eeCtx.vaultEpoch));
      let merged: any = cat === 'anomalies' ? { missions: [], scannedAnomalies: [], orionScans: [] } : [];
      for (const d of catRes.deltas) {
        const decoded = await decryptSyncPayloadB64(e2eeCtx.vmk, d.ctB64, d.ivB64, aad);
        if (cat === 'expeditions') merged = mergeExpeditions(merged, decoded || [], cleanUni);
        else if (cat === 'discoveries') merged = mergeDiscoveries(merged, decoded || [], cleanUni);
        else if (cat === 'combats') merged = mergeCombats(merged, decoded || [], cleanUni);
        else if (cat === 'debris') merged = mergeDebrisHarvests(merged, decoded || [], cleanUni);
        else {
          merged = {
            missions: mergeAnomalyMissions(merged.missions || [], decoded?.missions || []),
            scannedAnomalies: [...(merged.scannedAnomalies || []), ...(decoded?.scannedAnomalies || [])],
            orionScans: [...(merged.orionScans || []), ...(decoded?.orionScans || [])],
          };
        }
      }
      respJson.categories[cat] = { ...catRes, data: merged };
    }
    return respJson;
  };

  const fetchCategorySnapshot = async (cat: SyncCategory, fallbackSeq: number) => {
    const url = new URL(`${CLOUD_WORKER_URL}/api/v2/cloud-sync/pull-snapshot`);
    url.searchParams.set('universe', cleanUni);
    url.searchParams.set('playerId', pid);
    url.searchParams.set('category', cat);
    if (e2eeCtx.isEncrypted) url.searchParams.set('enc', '1');

    const res = await fetchWithCloudAuth(url.toString(), { method: 'GET' });
    if (!res) throw new Error('Not signed in to Nexus Cloud');
    if (!res.ok) {
      const errData: any = await res.json().catch(() => ({}));
      await maybeRecoverE2eeMismatch(res.status, errData);
      throw Object.assign(new Error(errData?.error || `Snapshot pull failed (${res.status})`), {
        status: res.status,
        errorCode: errData?.errorCode,
      });
    }
    const headerSeq = Number(res.headers.get('X-Nexus-Compacted-Seq') || 0);
    const snapshotSeq = Number.isInteger(headerSeq) && headerSeq > 0 ? headerSeq : fallbackSeq;
    const isEncSnap = res.headers.get('X-Nexus-Enc-Version') === '1';
    if (isEncSnap && e2eeCtx.vmk) {
      const ivB64 = res.headers.get('X-Nexus-Enc-Iv') || '';
      const snapEpoch = Number(res.headers.get('X-Nexus-Vault-Epoch') || e2eeCtx.vaultEpoch);
      const ctBytes = new Uint8Array(await res.arrayBuffer());
      const aad = buildSnapshotAad(e2eeCtx.userId, cleanUni, pid, cat, snapEpoch);
      const payload = await decryptSyncPayloadBytes(e2eeCtx.vmk, ctBytes, ivB64, aad);
      return { snapshotSeq, payload };
    }
    const payload = await res.json();
    return { snapshotSeq, payload };
  };

  const commitCategorySeq = async (cat: SyncCategory, seq: number) => {
    await updateCloudSyncConfig((prev) => {
      const prevAcc = prev.accounts[key] || {
        enabled: true,
        lastPulledSeqs: emptyPulledSeqs(),
        lastSyncedAt: null,
      };
      return {
        ...prev,
        accounts: {
          ...prev.accounts,
          [key]: {
            ...prevAcc,
            lastPulledSeqs: {
              ...emptyPulledSeqs(),
              ...prevAcc.lastPulledSeqs,
              [cat]: seq,
            },
            lastSyncedAt: Date.now(),
          },
        },
        lastSyncError: null,
      };
    });
  };

  const catsToFetch = targetCats.filter((cat) => {
    if (!cloudStatusHint) return true;
    return (cloudStatusHint.categories?.[cat]?.headSeq || 0) > cursor[cat];
  });
  if (catsToFetch.length === 0) return false;

  const hintAccountMeta = cloudStatusHint
    ? { universeName: cloudStatusHint.universeName, playerName: cloudStatusHint.playerName }
    : {};

  // Phase A: Download snapshots / delta probes concurrently across categories
  const prefetched = await Promise.all(
    catsToFetch.map(async (cat) => {
      const hintCat = cloudStatusHint?.categories?.[cat];
      if (hintCat && hintCat.compactedSeq > 0 && cursor[cat] < hintCat.compactedSeq) {
        try {
          const snap = await fetchCategorySnapshot(cat, hintCat.compactedSeq);
          return {
            cat,
            directSnapshot: true,
            snap,
            expectedHeadSeq: hintCat.headSeq || snap.snapshotSeq,
            catResp: null as any,
            catResult: null as any,
          };
        } catch (err: any) {
          if (err?.status !== 404) throw err;
        }
      }

      const catResp = await fetchCategoryPull(cat, cursor[cat]);
      const catResult = catResp?.categories?.[cat];
      if (!catResult || catResult.upToDate) {
        return { cat, directSnapshot: false, snap: null, expectedHeadSeq: 0, catResp, catResult };
      }
      if (catResult.mode === 'needs_snapshot') {
        const snap = await fetchCategorySnapshot(cat, Number(catResult.compactedSeq || 0));
        return {
          cat,
          directSnapshot: false,
          snap,
          expectedHeadSeq: Number(catResult.headSeq || snap.snapshotSeq),
          catResp,
          catResult,
        };
      }
      return { cat, directSnapshot: false, snap: null, expectedHeadSeq: 0, catResp, catResult };
    })
  );

  let anyUpdated = false;

  // Phase B: Commit each category sequentially to Dexie (zero IDB lock contention) & pull any tail deltas
  for (const item of prefetched) {
    const { cat } = item;
    let currentAfter = cursor[cat];
    let catResp = item.catResp;
    let catResult = item.catResult;
    let snap = item.snap;

    if (snap) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const curSnap =
          attempt === 0 && snap ? snap : await fetchCategorySnapshot(cat, Number(catResult?.compactedSeq || 0));
        const accountMeta = catResp?.account || hintAccountMeta;
        await applyPulledDataToDexie(cleanUni, pid, accountMeta, {
          [cat]: { upToDate: false, headSeq: curSnap.snapshotSeq, data: curSnap.payload },
        });
        curSnap.payload = null; // Free large parsed array promptly
        snap = null;

        currentAfter = Math.max(currentAfter, curSnap.snapshotSeq);
        await commitCategorySeq(cat, currentAfter);
        anyUpdated = true;

        const targetHead = attempt === 0 ? item.expectedHeadSeq : Number(catResult?.headSeq || 0);
        if (targetHead > currentAfter) {
          catResp = await fetchCategoryPull(cat, currentAfter);
          catResult = catResp?.categories?.[cat];
          if (!catResult || catResult.upToDate) {
            break;
          }
          if (catResult.mode !== 'needs_snapshot') {
            break;
          }
          // Concurrent compaction occurred during download — retry once cleanly
        } else {
          catResult = null;
          break;
        }
      }
    }

    if (catResult && !catResult.upToDate && catResult.mode !== 'needs_snapshot') {
      const committed = await applyPulledDataToDexie(cleanUni, pid, catResp?.account || hintAccountMeta, {
        [cat]: catResult,
      });
      if (committed[cat] !== undefined) {
        await commitCategorySeq(cat, committed[cat]!);
        anyUpdated = true;
      }
    }
  }

  return anyUpdated;
}

async function sendCompressedPush(bodyObj: any): Promise<any> {
  const gz = await gzipJson(bodyObj);
  const res = await fetchWithCloudAuth(`${CLOUD_WORKER_URL}/api/v2/cloud-sync/push`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Encoding': 'gzip',
    },
    body: new Blob([gz.slice().buffer as ArrayBuffer]),
  });
  if (!res) throw new Error('Not signed in to Nexus Cloud');

  const data: any = await res.json().catch(() => ({}));
  if (res.status === 429) {
    const retrySec = Number(data?.retryAfterSec || res.headers.get('Retry-After') || 10);
    const isDailyQuota = data?.errorCode === 'DAILY_QUOTA_EXCEEDED' || retrySec > 300;
    throw Object.assign(new Error(data?.error || 'Cooldown active'), {
      status: 429,
      errorCode: data?.errorCode || (isDailyQuota ? 'DAILY_QUOTA_EXCEEDED' : 'COOLDOWN_ACTIVE'),
      isRateLimited: true,
      isDailyQuota,
      isHardQuota: isDailyQuota,
      retryAfterSec: retrySec,
    });
  }
  if (!res.ok) {
    await maybeRecoverE2eeMismatch(res.status, data);
    const isHardQuota = res.status === 413 || data?.errorCode === 'ACCOUNT_LIMIT_REACHED';
    const isServiceUnavailable = res.status === 503;
    throw Object.assign(new Error(data?.error || `Push failed (${res.status})`), {
      status: res.status,
      errorCode: data?.errorCode,
      isHardQuota,
      isServiceUnavailable,
    });
  }
  return data;
}

export async function pushAccountData(
  universeId: string,
  playerId: string,
  options: {
    mode: 'delta' | 'bootstrap';
    onlyCategories?: SyncCategory[];
    expeditionIds?: Set<string>;
    discoveryIds?: Set<string>;
    missionIds?: Set<string>;
    scannedIds?: Set<string>;
    orionTimestamps?: Set<number>;
    combatIds?: Set<string>;
    debrisKeys?: Set<string>;
    includeAllAnomaliesExtras?: boolean;
  }
): Promise<{ pullRecommended: boolean; pushedCategories: SyncCategory[] }> {
  const token = await getValidAccessToken(false);
  if (!token) throw new Error('Not signed in to Nexus Cloud');
  const e2eeCtx = await getUnlockedE2eeContext();

  const cleanUni = cleanUniverseIdStrict(universeId);
  const pid = String(playerId).trim();
  if (!cleanUni || !isValidPlayerId(pid)) {
    throw new Error('Invalid universe or playerId');
  }

  const accRow = await findLocalAccount(cleanUni, pid);
  const universeName =
    accRow?.universeName && accRow.universeName !== 'unknown' ? accRow.universeName : cleanUni;
  const playerName = accRow?.playerName || 'Commander';

  const cfg = await getCloudSyncConfig();
  const key = accountSyncKey(cleanUni, pid);
  const cursor: Record<SyncCategory, number> = {
    ...emptyPulledSeqs(),
    ...(cfg.accounts[key]?.lastPulledSeqs || {}),
  };

  const localData = await readLocalCategoryData(cleanUni, pid, {
    onlyCategories: options.onlyCategories,
    expeditionIds: options.expeditionIds,
    discoveryIds: options.discoveryIds,
    missionIds: options.missionIds,
    scannedIds: options.scannedIds,
    orionTimestamps: options.orionTimestamps,
    combatIds: options.combatIds,
    debrisKeys: options.debrisKeys,
    includeAllAnomaliesExtras: options.includeAllAnomaliesExtras,
  });

  const expos = localData.expeditions || [];
  const discs = localData.discoveries || [];
  const combats = localData.combats || [];
  const debris = localData.debris || [];
  const missions = localData.anomalies?.missions || [];
  const scanned = localData.anomalies?.scannedAnomalies || [];
  const orion = localData.anomalies?.orionScans || [];

  if (
    expos.length === 0 &&
    discs.length === 0 &&
    combats.length === 0 &&
    debris.length === 0 &&
    missions.length === 0 &&
    scanned.length === 0 &&
    orion.length === 0
  ) {
    return { pullRecommended: false, pushedCategories: [] };
  }

  const EXPO_CHUNK = 3500;
  const DISC_CHUNK = 3500;
  const COMBAT_CHUNK = e2eeCtx.isEncrypted ? 350 : 600;
  const DEBRIS_CHUNK = 3500;
  const MISSION_CHUNK = 1000;
  const SCANNED_CHUNK = 3500;
  const ORION_CHUNK = 3500;

  const chunks: Array<any> = [];
  if (
    options.mode === 'delta' &&
    expos.length <= EXPO_CHUNK &&
    discs.length <= DISC_CHUNK &&
    combats.length <= COMBAT_CHUNK &&
    debris.length <= DEBRIS_CHUNK &&
    missions.length <= MISSION_CHUNK
  ) {
    chunks.push({
      expeditions: expos.length > 0 ? expos : undefined,
      discoveries: discs.length > 0 ? discs : undefined,
      combats: combats.length > 0 ? combats : undefined,
      debris: debris.length > 0 ? debris : undefined,
      anomalies:
        missions.length > 0 || scanned.length > 0 || orion.length > 0
          ? { missions, scannedAnomalies: scanned, orionScans: orion }
          : undefined,
    });
  } else {
    let ei = 0;
    let di = 0;
    let ci = 0;
    let hi = 0;
    let mi = 0;
    let si = 0;
    let oi = 0;
    while (
      ei < expos.length ||
      di < discs.length ||
      ci < combats.length ||
      hi < debris.length ||
      mi < missions.length ||
      si < scanned.length ||
      oi < orion.length
    ) {
      const eSlice = expos.slice(ei, ei + EXPO_CHUNK);
      ei += eSlice.length;
      const dSlice = discs.slice(di, di + DISC_CHUNK);
      di += dSlice.length;
      const cSlice = combats.slice(ci, ci + COMBAT_CHUNK);
      ci += cSlice.length;
      const hSlice = debris.slice(hi, hi + DEBRIS_CHUNK);
      hi += hSlice.length;
      const mSlice = missions.slice(mi, mi + MISSION_CHUNK);
      mi += mSlice.length;
      const sSlice = scanned.slice(si, si + SCANNED_CHUNK);
      si += sSlice.length;
      const oSlice = orion.slice(oi, oi + ORION_CHUNK);
      oi += oSlice.length;

      chunks.push({
        ...(eSlice.length > 0 ? { expeditions: eSlice } : {}),
        ...(dSlice.length > 0 ? { discoveries: dSlice } : {}),
        ...(cSlice.length > 0 ? { combats: cSlice } : {}),
        ...(hSlice.length > 0 ? { debris: hSlice } : {}),
        ...(mSlice.length > 0 || sSlice.length > 0 || oSlice.length > 0
          ? {
              anomalies: {
                ...(mSlice.length > 0 ? { missions: mSlice } : {}),
                ...(sSlice.length > 0 ? { scannedAnomalies: sSlice } : {}),
                ...(oSlice.length > 0 ? { orionScans: oSlice } : {}),
              },
            }
          : {}),
      });
    }
  }

  const lastChunkIdx: Partial<Record<SyncCategory, number>> = {};
  for (let i = 0; i < chunks.length; i++) {
    if (chunks[i].expeditions) lastChunkIdx.expeditions = i;
    if (chunks[i].discoveries) lastChunkIdx.discoveries = i;
    if (chunks[i].combats) lastChunkIdx.combats = i;
    if (chunks[i].debris) lastChunkIdx.debris = i;
    if (chunks[i].anomalies) lastChunkIdx.anomalies = i;
  }

  let anyPullRecommended = false;
  const pushedSet = new Set<SyncCategory>();
  const compactionNeededSet = new Set<SyncCategory>();
  const returnedCategoryStats: Partial<
    Record<SyncCategory, { headSeq: number; compactedSeq: number; recordCount: number }>
  > = {};
  let latestCursor = { ...cursor };
  let sentPushCount = 0;

  const recordPushResponse = (resData: any) => {
    if (resData?.pullRecommended) anyPullRecommended = true;
    if (Array.isArray(resData?.compactionNeeded)) {
      for (const cCat of resData.compactionNeeded as SyncCategory[]) {
        compactionNeededSet.add(cCat);
      }
    }
    for (const c of (resData?.pushed || []) as SyncCategory[]) {
      pushedSet.add(c);
      const catStat = resData?.categories?.[c];
      const returnedSeq = Number(catStat?.headSeq || 0);
      if (catStat) {
        returnedCategoryStats[c] = {
          headSeq: returnedSeq,
          compactedSeq: Number(catStat.compactedSeq || 0),
          recordCount: Number(catStat.recordCount || 0),
        };
      }
      // Only advance cursor directly if we weren't already behind another device
      if (!anyPullRecommended && returnedSeq > (latestCursor[c] || 0)) {
        latestCursor[c] = returnedSeq;
      }
    }
  };

  const MAX_ENC_BATCH_B64_BYTES = 3_200_000;

  for (let idx = 0; idx < chunks.length; idx++) {
    const isFinal = idx === chunks.length - 1;
    const isBootstrap = chunks.length > 1 || options.mode === 'bootstrap';
    const bootstrapFinalCategories = isBootstrap
      ? SYNC_CATEGORIES.filter((c) => lastChunkIdx[c] === idx)
      : undefined;

    const chunkCats = chunks[idx];
    if (e2eeCtx.isEncrypted && e2eeCtx.vmk) {
      const encEntries: Array<[SyncCategory, any]> = [];
      const aadEpoch = e2eeCtx.vaultEpoch;
      const getMaxTs = (arr: any[], field = 'timestamp') =>
        arr.reduce((mx, r) => Math.max(mx, Number(r?.[field] || r?.updatedAt || r?.scannedAt || 0)), 0);

      for (const cat of SYNC_CATEGORIES) {
        const val = chunkCats[cat];
        if (!val) continue;
        const aad = buildDeltaAad(e2eeCtx.userId, cleanUni, pid, cat, aadEpoch);
        const enc = await encryptSyncPayloadB64(e2eeCtx.vmk, val, aad);
        if (cat === 'anomalies') {
          const m = val.missions || [];
          const s = val.scannedAnomalies || [];
          const o = val.orionScans || [];
          encEntries.push([
            cat,
            {
              ...enc,
              recordCount: m.length,
              secondaryCount: s.length,
              tertiaryCount: o.length,
              maxRecordTs: Math.max(getMaxTs(m, 'updatedAt'), getMaxTs(s, 'scannedAt'), getMaxTs(o, 'timestamp')),
            },
          ]);
        } else {
          encEntries.push([
            cat,
            {
              ...enc,
              recordCount: Array.isArray(val) ? val.length : 0,
              maxRecordTs: Array.isArray(val) ? getMaxTs(val) : 0,
            },
          ]);
        }
      }

      // Split encrypted categories into sub-batches ≤ 3.2 MB base64 so incompressible ciphertext never hits HTTP 413
      const subBatches: Array<Record<string, any>> = [];
      let currentBatch: Record<string, any> = {};
      let currentB64Bytes = 0;
      for (const [cat, blob] of encEntries) {
        const blobLen = String(blob.ctB64 || '').length;
        if (currentB64Bytes > 0 && currentB64Bytes + blobLen > MAX_ENC_BATCH_B64_BYTES) {
          subBatches.push(currentBatch);
          currentBatch = {};
          currentB64Bytes = 0;
        }
        currentBatch[cat] = blob;
        currentB64Bytes += blobLen;
      }
      if (Object.keys(currentBatch).length > 0) {
        subBatches.push(currentBatch);
      }

      const useBootstrapMode = chunks.length > 1 || subBatches.length > 1 || options.mode === 'bootstrap';
      for (const encryptedCategories of subBatches) {
        if (sentPushCount > 0) await sleep(1350);
        const resData = await sendCompressedPush({
          encVersion: 1,
          vaultEpoch: e2eeCtx.vaultEpoch,
          universeId: cleanUni,
          universeName,
          playerId: pid,
          playerName,
          mode: useBootstrapMode ? 'bootstrap' : options.mode,
          knownSeqs: latestCursor,
          totalCounts: localData.totalCounts,
          encryptedCategories,
        });
        sentPushCount++;
        recordPushResponse(resData);
      }
    } else {
      if (sentPushCount > 0) await sleep(1350);
      const resData = await sendCompressedPush({
        universeId: cleanUni,
        universeName,
        playerId: pid,
        playerName,
        mode: chunks.length > 1 ? 'bootstrap' : options.mode,
        bootstrapFinal: isFinal && isBootstrap,
        bootstrapFinalCategories,
        knownSeqs: latestCursor,
        totalCounts: localData.totalCounts,
        categories: chunkCats,
      });
      sentPushCount++;
      recordPushResponse(resData);
    }
  }

  const nowTs = Date.now();
  await updateCloudSyncConfig((prev) => {
    const prevAcc = prev.accounts[key] || {
      enabled: true,
      lastPulledSeqs: emptyPulledSeqs(),
      lastSyncedAt: null,
    };

    let nextCachedAccounts = prev.cachedCloudAccounts;
    const statEntries = Object.entries(returnedCategoryStats) as Array<
      [SyncCategory, { headSeq: number; compactedSeq: number; recordCount: number }]
    >;
    if (statEntries.length > 0) {
      let found = false;
      nextCachedAccounts = prev.cachedCloudAccounts.map((ca) => {
        if (accountSyncKey(ca.universeId, ca.playerId) !== key) return ca;
        found = true;
        const nextCategories = { ...ca.categories };
        for (const [cat, stat] of statEntries) {
          const prevCat = nextCategories[cat];
          nextCategories[cat] = {
            headSeq: Math.max(prevCat?.headSeq || 0, stat.headSeq),
            compactedSeq: Math.max(prevCat?.compactedSeq || 0, stat.compactedSeq),
            recordCount: Math.max(prevCat?.recordCount || 0, stat.recordCount),
            secondaryCount: prevCat?.secondaryCount,
            tertiaryCount: prevCat?.tertiaryCount,
            hotDeltaCount:
              stat.headSeq > stat.compactedSeq
                ? Math.max(prevCat?.hotDeltaCount || 0, 1)
                : 0,
            storageBytes: prevCat?.storageBytes || 0,
            maxRecordTs: prevCat?.maxRecordTs || 0,
            updatedAt: nowTs,
          };
        }
        return {
          ...ca,
          universeName: universeName || ca.universeName,
          playerName: playerName || ca.playerName,
          updatedAt: nowTs,
          categories: nextCategories,
        };
      });

      if (!found) {
        const categories: Partial<Record<SyncCategory, CloudCategoryStatusDto>> = {};
        for (const [cat, stat] of statEntries) {
          categories[cat] = {
            headSeq: stat.headSeq,
            compactedSeq: stat.compactedSeq,
            recordCount: stat.recordCount,
            storageBytes: 0,
            maxRecordTs: 0,
            updatedAt: nowTs,
          };
        }
        nextCachedAccounts = [
          {
            universeId: cleanUni,
            universeName,
            playerId: pid,
            playerName,
            createdAt: nowTs,
            updatedAt: nowTs,
            categories,
          },
          ...nextCachedAccounts,
        ];
      }
    }

    return {
      ...prev,
      lastStatusEtag: undefined, // Invalidate status ETag after local push
      cachedCloudAccounts: nextCachedAccounts,
      accounts: {
        ...prev.accounts,
        [key]: {
          ...prevAcc,
          lastPulledSeqs: anyPullRecommended ? prevAcc.lastPulledSeqs : latestCursor,
          lastSyncedAt: nowTs,
          lastPushedAt: pushedSet.size > 0 ? nowTs : (prevAcc.lastPushedAt ?? null),
        },
      },
      lastSyncError: null,
    };
  });

  // Run client-driven E2EE compaction AFTER cursor persistence (awaited inside caller's exclusive lock)
  if (e2eeCtx.isEncrypted && e2eeCtx.vmk && compactionNeededSet.size > 0) {
    for (const cCat of compactionNeededSet) {
      await compactEncryptedCategory(cleanUni, pid, cCat, e2eeCtx.userId, e2eeCtx.vaultEpoch, e2eeCtx.vmk).catch(() => {});
    }
  }

  return {
    pullRecommended: anyPullRecommended,
    pushedCategories: Array.from(pushedSet),
  };
}

// ============================================================================
// HIGH-LEVEL ORCHESTRATORS (Pull -> Merge -> Push)
// ============================================================================

export async function syncSingleAccountFull(
  universeId: string,
  playerId: string,
  cloudStatusHint?: CloudAccountStatusDto
): Promise<boolean> {
  const cleanUni = cleanUniverseIdStrict(universeId);
  const pid = String(playerId).trim();
  const cfg = await getCloudSyncConfig();
  const enabledCats = SYNC_CATEGORIES.filter((c) => cfg.categories[c]);
  if (enabledCats.length === 0 || !cleanUni || !isValidPlayerId(pid)) return false;

  const key = accountSyncKey(cleanUni, pid);

  // Record which categories had local data BEFORE pulling from cloud, so a fresh browser
  // doesn't turn around and re-upload 80,000 freshly pulled records right back to the server.
  const [rawExpos, rawDiscs, rawCombats, rawDebris, rawMissions, localScanCount, localOrionCount] = await Promise.all([
    db.expeditions.where('playerId').equals(pid).toArray(),
    db.lifeformDiscoveries.where('playerId').equals(pid).toArray(),
    db.combatReports.where('playerId').equals(pid).toArray(),
    db.debrisHarvests.where('playerId').equals(pid).toArray(),
    db.anomalyMissions.where('playerId').equals(pid).toArray(),
    db.scannedAnomalies.where('universe').equals(cleanUni).count(),
    db.orionScans.where('[universe+playerId]').equals([cleanUni, pid]).count(),
  ]);

  const localExpCount = rawExpos.filter((r: any) => !r.universe || isSameUniverse(r.universe, cleanUni)).length;
  const localDiscCount = rawDiscs.filter((r: any) => !r.universe || isSameUniverse(r.universe, cleanUni)).length;
  const localCombatCount = rawCombats.filter((r: any) => !r.universe || isSameUniverse(r.universe, cleanUni)).length;
  const localDebrisCount = rawDebris.filter((r: any) => !r.universe || isSameUniverse(r.universe, cleanUni)).length;
  const localAnomCount = rawMissions.filter((r) => !r.universe || isSameUniverse(r.universe, cleanUni)).length;

  const localBeforeMap: Record<SyncCategory, number> = {
    expeditions: localExpCount,
    discoveries: localDiscCount,
    anomalies: localAnomCount,
    combats: localCombatCount,
    debris: localDebrisCount,
  };

  // Self-heal stale cursors on manual Sync Now when cloud clearly has more records than local
  const stalePullCats = new Set<SyncCategory>();
  if (cloudStatusHint) {
    const existingCursor = cfg.accounts[key]?.lastPulledSeqs;
    for (const cat of enabledCats) {
      const cloudCat = cloudStatusHint.categories?.[cat];
      if (!cloudCat || cloudCat.headSeq <= 0) continue;
      const localSeq = existingCursor?.[cat] || 0;
      const missingPrimary = (cloudCat.recordCount || 0) > localBeforeMap[cat];
      const missingExtras =
        cat === 'anomalies' &&
        ((cloudCat.secondaryCount || 0) > localScanCount || (cloudCat.tertiaryCount || 0) > localOrionCount);
      if (localSeq >= cloudCat.headSeq && (missingPrimary || missingExtras)) {
        stalePullCats.add(cat);
      }
    }
  }

  let didTransfer = await pullAccountChanges(
    cleanUni,
    pid,
    enabledCats,
    cloudStatusHint,
    stalePullCats.size > 0 ? stalePullCats : undefined
  );

  const freshCfg = await getCloudSyncConfig();
  const cursor = freshCfg.accounts[key];
  const bootstrappedPatch: Partial<Record<SyncCategory, boolean>> = { ...(cursor?.bootstrapped || {}) };
  let stampedExisting = false;

  const catsToBootstrap: SyncCategory[] = [];
  for (const cat of enabledCats) {
    if (cursor?.bootstrapped?.[cat]) continue;

    const cloudCat = cloudStatusHint?.categories?.[cat];
    const hasPulledCursor = (cursor?.lastPulledSeqs?.[cat] || 0) > 0;
    const extrasAligned =
      cat !== 'anomalies' ||
      Boolean(
        cloudCat &&
          (cloudCat.secondaryCount || 0) >= localScanCount &&
          (cloudCat.tertiaryCount || 0) >= localOrionCount
      );

    // Fresh browser with 0 local records before pull: everything was just pulled cleanly
    if (localBeforeMap[cat] === 0 && (cat !== 'anomalies' || localScanCount + localOrionCount === 0)) {
      bootstrappedPatch[cat] = true;
      stampedExisting = true;
      continue;
    }

    // Existing already-synced browser upgrading from earlier build: cloud already matches local count
    if (hasPulledCursor && cloudCat && (cloudCat.recordCount || 0) >= localBeforeMap[cat] && extrasAligned) {
      bootstrappedPatch[cat] = true;
      stampedExisting = true;
      continue;
    }

    catsToBootstrap.push(cat);
  }

  if (catsToBootstrap.length > 0) {
    const pushRes = await pushAccountData(cleanUni, pid, {
      mode: 'bootstrap',
      onlyCategories: catsToBootstrap,
      includeAllAnomaliesExtras: catsToBootstrap.includes('anomalies'),
    });
    if (pushRes.pushedCategories.length > 0) {
      didTransfer = true;
    }

    for (const c of catsToBootstrap) {
      bootstrappedPatch[c] = true;
    }
    stampedExisting = true;

    if (pushRes.pullRecommended) {
      await pullAccountChanges(cleanUni, pid, enabledCats);
      didTransfer = true;
    }
  }

  if (stampedExisting) {
    await updateCloudSyncConfig((prev) => {
      const prevAcc = prev.accounts[key] || {
        enabled: true,
        lastPulledSeqs: emptyPulledSeqs(),
        lastSyncedAt: null,
      };
      return {
        ...prev,
        accounts: {
          ...prev.accounts,
          [key]: {
            ...prevAcc,
            bootstrapped: {
              ...prevAcc.bootstrapped,
              ...bootstrappedPatch,
            },
          },
        },
      };
    });
  }

  return didTransfer;
}

export async function syncAllOptedInAccounts(
  onProgress?: (msg: string) => void
): Promise<{ syncedCount: number; errors: string[] }> {
  return withCloudSyncLock(async () => {
    const token = await getValidAccessToken(false);
    if (!token) throw new Error('Please sign in with Google first.');

    onProgress?.('Checking cloud status...');
    const statusRes = await fetchCloudSyncStatus(true);
    const cloudAccounts = statusRes?.accounts || [];
    const cloudMap = new Map<string, CloudAccountStatusDto>();
    for (const ca of cloudAccounts) {
      cloudMap.set(accountSyncKey(ca.universeId, ca.playerId), ca);
    }

    const localAccounts = await getLocalAccountRecordCounts();
    const cfg = await getCloudSyncConfig();

    const targets = new Map<string, { universeId: string; playerId: string; label: string }>();
    for (const la of localAccounts) {
      const k = accountSyncKey(la.universeId, la.playerId);
      if (cfg.accounts[k]?.enabled ?? true) {
        targets.set(k, {
          universeId: la.universeId,
          playerId: la.playerId,
          label: `${la.playerName} (${la.universeName})`,
        });
      }
    }
    for (const ca of cloudAccounts) {
      const k = accountSyncKey(ca.universeId, ca.playerId);
      if (cfg.accounts[k]?.enabled ?? true) {
        if (!targets.has(k)) {
          targets.set(k, {
            universeId: ca.universeId,
            playerId: ca.playerId,
            label: `${ca.playerName} (${ca.universeName})`,
          });
        }
      }
    }

    let syncedCount = 0;
    let anyChanged = false;
    const errors: string[] = [];

    for (const [k, target] of targets.entries()) {
      try {
        onProgress?.(`Syncing ${target.label}...`);
        const changed = await syncSingleAccountFull(target.universeId, target.playerId, cloudMap.get(k));
        if (changed) anyChanged = true;
        syncedCount++;
      } catch (err: any) {
        errors.push(`${target.label}: ${err?.message || 'Sync error'}`);
      }
    }

    if (anyChanged || errors.length > 0) {
      await fetchCloudSyncStatus(true).catch(() => null);
    }
    await updateCloudSyncConfig((prev) => ({
      ...prev,
      lastManualSyncAt: Date.now(),
      lastSyncError: errors.length > 0 ? errors[0] : null,
    }));

    return { syncedCount, errors };
  });
}

export async function removeAccountFromCloud(universeId: string, playerId: string): Promise<void> {
  const cleanUni = cleanUniverseIdStrict(universeId);
  const pid = String(playerId).trim();
  const res = await fetchWithCloudAuth(
    `${CLOUD_WORKER_URL}/api/v2/cloud-sync/account/${encodeURIComponent(cleanUni)}/${encodeURIComponent(pid)}`,
    {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmDelete: true }),
    }
  );
  if (!res) throw new Error('Not signed in to Nexus Cloud');

  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Remove failed (${res.status})`);
  }

  const key = accountSyncKey(cleanUni, pid);
  await updateCloudSyncConfig((prev) => ({
    ...prev,
    lastStatusEtag: undefined,
    accounts: {
      ...prev.accounts,
      [key]: {
        enabled: false,
        lastPulledSeqs: emptyPulledSeqs(),
        bootstrapped: {},
        lastSyncedAt: null,
      },
    },
    cachedCloudAccounts: prev.cachedCloudAccounts.filter(
      (a) => accountSyncKey(a.universeId, a.playerId) !== key
    ),
  }));

  // Clear any paused 413/400 backoff timers on remaining queued accounts now that cloud space/slots freed up
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    const qData = await chrome.storage.local.get('nexus_cloud_dirty_queue');
    const q = qData?.nexus_cloud_dirty_queue;
    if (q && typeof q === 'object') {
      delete q[key];
      for (const entry of Object.values<any>(q)) {
        if (entry && typeof entry === 'object') {
          entry.nextRetryAt = 0;
          entry.retryCount = 0;
        }
      }
      await chrome.storage.local.set({ nexus_cloud_dirty_queue: q });
    }
  }
}

// ============================================================================
// E2EE v1 LIFECYCLE HELPERS (Setup, Upgrade, Unlock, Rotate, Reset, Compact)
// ============================================================================

async function buildFullCategoryPayload(cleanUni: string, pid: string, cat: SyncCategory): Promise<{
  payload: any;
  recordCount: number;
  secondaryCount: number;
  tertiaryCount: number;
  maxRecordTs: number;
}> {
  const data = await readLocalCategoryData(cleanUni, pid, { onlyCategories: [cat], includeAllAnomaliesExtras: cat === 'anomalies' });
  const getMaxTs = (arr: any[], field = 'timestamp') =>
    arr.reduce((mx, r) => Math.max(mx, Number(r?.[field] || r?.updatedAt || r?.scannedAt || 0)), 0);

  if (cat === 'anomalies') {
    const bundle = data.anomalies || { missions: [], scannedAnomalies: [], orionScans: [] };
    return {
      payload: bundle,
      recordCount: bundle.missions.length,
      secondaryCount: bundle.scannedAnomalies.length,
      tertiaryCount: bundle.orionScans.length,
      maxRecordTs: Math.max(
        getMaxTs(bundle.missions, 'updatedAt'),
        getMaxTs(bundle.scannedAnomalies, 'scannedAt'),
        getMaxTs(bundle.orionScans, 'timestamp')
      ),
    };
  }

  const arr = (data as any)[cat] || [];
  return {
    payload: arr,
    recordCount: Array.isArray(arr) ? arr.length : 0,
    secondaryCount: 0,
    tertiaryCount: 0,
    maxRecordTs: Array.isArray(arr) ? getMaxTs(arr) : 0,
  };
}

async function uploadEncryptedSnapshot(params: {
  userId: string;
  universeId: string;
  playerId: string;
  category: SyncCategory;
  vaultEpoch: number;
  vmk: CryptoKey;
  stage: 'compact' | 'upgrade';
  expectedHeadSeq?: number;
  expectedEtag?: string;
  prebuiltFull?: Awaited<ReturnType<typeof buildFullCategoryPayload>>;
}): Promise<{ etag: string; snapshotBytes: number; snapshotIv: string; recordCount: number; secondaryCount: number; tertiaryCount: number; maxRecordTs: number }> {
  const full = params.prebuiltFull ?? (await buildFullCategoryPayload(params.universeId, params.playerId, params.category));
  const aad = buildSnapshotAad(params.userId, params.universeId, params.playerId, params.category, params.vaultEpoch);
  const { ctBytes, ivB64 } = await encryptSyncPayloadBytes(params.vmk, full.payload, aad);

  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
    'X-Nexus-Universe': params.universeId,
    'X-Nexus-Player-Id': params.playerId,
    'X-Nexus-Category': params.category,
    'X-Nexus-Vault-Epoch': String(params.vaultEpoch),
    'X-Nexus-Enc-Iv': ivB64,
    'X-Nexus-Stage': params.stage,
    'X-Nexus-Record-Count': String(full.recordCount),
    'X-Nexus-Secondary-Count': String(full.secondaryCount),
    'X-Nexus-Tertiary-Count': String(full.tertiaryCount),
    'X-Nexus-Max-Record-Ts': String(full.maxRecordTs),
  };
  if (params.expectedHeadSeq) headers['X-Nexus-Expected-Head-Seq'] = String(params.expectedHeadSeq);
  if (params.expectedEtag) headers['X-Nexus-Expected-Etag'] = params.expectedEtag;

  const res = await fetchWithCloudAuth(`${CLOUD_WORKER_URL}/api/v2/cloud-sync/compact`, {
    method: 'POST',
    headers,
    body: new Blob([ctBytes.slice().buffer as ArrayBuffer]),
  });
  if (!res) throw new Error('Not signed in to Nexus Cloud');
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(data?.error || `Snapshot upload failed (${res.status})`), {
      status: res.status,
      errorCode: data?.errorCode,
    });
  }
  return {
    etag: String(data.etag || ''),
    snapshotBytes: ctBytes.byteLength,
    snapshotIv: ivB64,
    recordCount: full.recordCount,
    secondaryCount: full.secondaryCount,
    tertiaryCount: full.tertiaryCount,
    maxRecordTs: full.maxRecordTs,
  };
}

export async function compactEncryptedCategory(
  universeId: string,
  playerId: string,
  category: SyncCategory,
  userId: string,
  vaultEpoch: number,
  vmk: CryptoKey
): Promise<boolean> {
  try {
    const status = await fetchCloudSyncStatus(true);
    const key = accountSyncKey(universeId, playerId);
    const cloudAcc = status?.accounts?.find((a) => accountSyncKey(a.universeId, a.playerId) === key);
    const cloudCat = cloudAcc?.categories?.[category];
    const remoteHeadSeq = Number(cloudCat?.headSeq || 0);
    const remoteCompactedSeq = Number(cloudCat?.compactedSeq || 0);
    if (remoteHeadSeq <= 0 || remoteHeadSeq <= remoteCompactedSeq) {
      return false;
    }

    // Ensure local Dexie has merged 100% of cloud deltas up to remoteHeadSeq before compacting
    await pullAccountChanges(universeId, playerId, [category], cloudAcc, undefined, { ignoreCategoryFilter: true });
    const cfg = await getCloudSyncConfig();
    const localSeq = Number(cfg.accounts[key]?.lastPulledSeqs?.[category] || 0);
    if (localSeq <= 0 || localSeq < remoteHeadSeq) {
      return false;
    }

    const snap = await uploadEncryptedSnapshot({
      userId,
      universeId,
      playerId,
      category,
      vaultEpoch,
      vmk,
      stage: 'compact',
      expectedHeadSeq: localSeq,
      expectedEtag: cloudCat?.snapshotEtag || undefined,
    });

    await updateCloudSyncConfig((prev) => ({
      ...prev,
      lastStatusEtag: undefined,
      cachedCloudAccounts: prev.cachedCloudAccounts.map((ca) => {
        if (accountSyncKey(ca.universeId, ca.playerId) !== key) return ca;
        const prevCat = ca.categories?.[category];
        return {
          ...ca,
          categories: {
            ...ca.categories,
            [category]: {
              ...(prevCat || {
                headSeq: localSeq,
                compactedSeq: localSeq,
                recordCount: snap.recordCount,
                storageBytes: snap.snapshotBytes,
                maxRecordTs: snap.maxRecordTs,
                updatedAt: Date.now(),
              }),
              compactedSeq: localSeq,
              hotDeltaCount: 0,
              snapshotEtag: snap.etag,
              storageBytes: snap.snapshotBytes,
              recordCount: snap.recordCount,
              secondaryCount: snap.secondaryCount,
              tertiaryCount: snap.tertiaryCount,
              maxRecordTs: snap.maxRecordTs,
              compactionNeeded: false,
              updatedAt: Date.now(),
            },
          },
        };
      }),
    }));
    return true;
  } catch (err) {
    console.warn('[CloudSync] Client compaction skipped:', err);
    return false;
  }
}

export async function enableOrUpgradeE2ee(
  recoveryKey: string,
  onProgress?: (msg: string) => void,
  opts?: {
    selectedCategories?: Record<SyncCategory, boolean>;
    selectedAccounts?: Record<string, boolean>;
  }
): Promise<{ vaultEpoch: number; hadLegacyBackup: boolean }> {
  return withCloudSyncLock(async () => {
    const user = await getLinkedAccount();
    if (!user?.userId) throw new Error('Please sign in with Google first.');

    onProgress?.('Generating encryption keys locally...');
    const { vmk, wrappedVmk } = await generateAndWrapVmk(recoveryKey);
    const wrappedVmkStr = JSON.stringify(wrappedVmk);

    for (let attempt = 0; attempt < 2; attempt++) {
      onProgress?.(attempt === 0 ? 'Checking cloud vault...' : 'Re-syncing new cloud data before retry...');
      const status = await fetchCloudSyncStatus(true);
      if (!status) throw new Error('Could not reach Nexus Cloud.');

      const currentEnc = status.e2ee?.encryptionVersion ?? 0;
      if (currentEnc === 1) {
        throw new Error('End-to-end encryption is already enabled on this account.');
      }
      const nextEpoch = Math.max(1, Number(status.e2ee?.vaultEpoch || 1)) + 1;

      const cloudAccounts = status.accounts || [];
      const hadLegacyBackup = cloudAccounts.length > 0;
      const expectedV0Seqs: Record<string, Partial<Record<SyncCategory, number>>> = {};

      // Pull & merge ALL existing v0 plaintext cloud data across ALL 5 categories; NEVER swallow errors
      for (const ca of cloudAccounts) {
        const k = accountSyncKey(ca.universeId, ca.playerId);
        expectedV0Seqs[k] = {};
        for (const cat of SYNC_CATEGORIES) {
          const headSeq = Number(ca.categories?.[cat]?.headSeq || 0);
          if (headSeq > 0) expectedV0Seqs[k][cat] = headSeq;
        }
        onProgress?.(`Merging ${ca.playerName} (${ca.universeName})...`);
        await pullAccountChanges(
          ca.universeId,
          ca.playerId,
          [...SYNC_CATEGORIES],
          ca,
          attempt === 0 ? new Set(SYNC_CATEGORIES) : undefined,
          { ignoreCategoryFilter: true }
        );
      }

      const cfgBefore = await getCloudSyncConfig();
      const localAccounts = await getLocalAccountRecordCounts();
      const targets = new Map<string, { universeId: string; universeName: string; playerId: string; playerName: string }>();

      // Always include ALL existing v0 cloud accounts so alt-device accounts are NEVER wiped on commit
      for (const ca of cloudAccounts) {
        const k = accountSyncKey(ca.universeId, ca.playerId);
        targets.set(k, {
          universeId: ca.universeId,
          universeName: ca.universeName,
          playerId: ca.playerId,
          playerName: ca.playerName,
        });
      }

      for (const la of localAccounts) {
        const k = accountSyncKey(la.universeId, la.playerId);
        const shouldInclude = opts?.selectedAccounts
          ? Boolean(opts.selectedAccounts[k])
          : hadLegacyBackup
            ? Boolean(cfgBefore.accounts[k]?.enabled)
            : (cfgBefore.accounts[k]?.enabled ?? true);
        if (!shouldInclude) continue;
        if (!targets.has(k)) {
          targets.set(k, {
            universeId: la.universeId,
            universeName: la.universeName,
            playerId: la.playerId,
            playerName: la.playerName,
          });
        }
      }

      const effectiveCats = opts?.selectedCategories || cfgBefore.categories;
      const stagedCatsByAcc = new Map<string, Set<SyncCategory>>();
      const commitAccounts: Array<{
        universeId: string;
        universeName: string;
        playerId: string;
        playerName: string;
        categories: Array<{
          category: SyncCategory;
          recordCount: number;
          secondaryCount: number;
          tertiaryCount: number;
          maxRecordTs: number;
          snapshotBytes: number;
          snapshotIv: string;
          etag: string;
        }>;
      }> = [];

      for (const [k, target] of targets.entries()) {
        const committedCats: (typeof commitAccounts)[number]['categories'] = [];
        const stagedSet = new Set<SyncCategory>();
        const catsToCheck = hadLegacyBackup
          ? [...SYNC_CATEGORIES]
          : SYNC_CATEGORIES.filter((c) => effectiveCats[c]);

        for (const cat of catsToCheck) {
          const full = await buildFullCategoryPayload(target.universeId, target.playerId, cat);
          const totalRecs = full.recordCount + full.secondaryCount + full.tertiaryCount;
          if (totalRecs === 0) continue;

          onProgress?.(`Encrypting & uploading ${target.playerName} — ${cat}...`);
          const snap = await uploadEncryptedSnapshot({
            userId: user.userId,
            universeId: target.universeId,
            playerId: target.playerId,
            category: cat,
            vaultEpoch: nextEpoch,
            vmk,
            stage: 'upgrade',
            prebuiltFull: full,
          });
          stagedSet.add(cat);
          committedCats.push({
            category: cat,
            recordCount: snap.recordCount,
            secondaryCount: snap.secondaryCount,
            tertiaryCount: snap.tertiaryCount,
            maxRecordTs: snap.maxRecordTs,
            snapshotBytes: snap.snapshotBytes,
            snapshotIv: snap.snapshotIv,
            etag: snap.etag,
          });
        }

        stagedCatsByAcc.set(k, stagedSet);
        if (committedCats.length > 0 || hadLegacyBackup) {
          commitAccounts.push({ ...target, categories: committedCats });
        }
      }

      onProgress?.(hadLegacyBackup ? 'Finalizing encryption & wiping legacy copy...' : 'Finalizing encrypted cloud vault...');
      const commitRes = await fetchWithCloudAuth(`${CLOUD_WORKER_URL}/api/v2/cloud-sync/e2ee/commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          wrappedVmk: wrappedVmkStr,
          vaultEpoch: nextEpoch,
          expectedV0Seqs: hadLegacyBackup ? expectedV0Seqs : undefined,
          accounts: commitAccounts,
        }),
      });
      if (!commitRes) throw new Error('Not signed in to Nexus Cloud');
      const commitData: any = await commitRes.json().catch(() => ({}));
      if (commitRes.status === 409 && commitData?.errorCode === 'UPGRADE_V0_CONFLICT' && attempt === 0) {
        continue;
      }
      if (!commitRes.ok) {
        throw new Error(commitData?.error || `Failed to finalize encryption (${commitRes.status})`);
      }

      await storeLocalVmk(user.userId, nextEpoch, vmk);
      await updateCloudSyncConfig((prev) => {
        const nextAccs: Record<string, CloudAccountSyncCursor> = { ...prev.accounts };
        if (opts?.selectedAccounts) {
          for (const [k, enabled] of Object.entries(opts.selectedAccounts)) {
            nextAccs[k] = {
              ...(nextAccs[k] || { lastPulledSeqs: emptyPulledSeqs(), lastSyncedAt: null }),
              enabled,
            };
          }
        }
        const now = Date.now();
        for (const [k] of targets.entries()) {
          const staged = stagedCatsByAcc.get(k) || new Set<SyncCategory>();
          nextAccs[k] = {
            enabled: opts?.selectedAccounts?.[k] ?? prev.accounts[k]?.enabled ?? true,
            lastPulledSeqs: {
              expeditions: staged.has('expeditions') ? 1 : 0,
              discoveries: staged.has('discoveries') ? 1 : 0,
              anomalies: staged.has('anomalies') ? 1 : 0,
              combats: staged.has('combats') ? 1 : 0,
              debris: staged.has('debris') ? 1 : 0,
            },
            bootstrapped: {
              expeditions: true,
              discoveries: true,
              anomalies: true,
              combats: true,
              debris: true,
            },
            lastSyncedAt: now,
            lastPushedAt: now,
          };
        }
        return {
          ...prev,
          enabled: true,
          syncConsentAcceptedAt: prev.syncConsentAcceptedAt || now,
          categories: opts?.selectedCategories ? { ...opts.selectedCategories } : prev.categories,
          pendingNewAccounts: [],
          lastStatusEtag: undefined,
          lastKnownVaultEpoch: nextEpoch,
          e2ee: {
            encryptionVersion: 1,
            vaultEpoch: nextEpoch,
            wrappedVmk: wrappedVmkStr,
            legacyV0Allowed: prev.e2ee?.legacyV0Allowed,
          },
          accounts: nextAccs,
          lastSyncError: null,
        };
      });

      await fetchCloudSyncStatus(true).catch(() => null);
      return { vaultEpoch: nextEpoch, hadLegacyBackup };
    }

    throw new Error('Upgrade conflicted with another active device. Please try again.');
  });
}

export async function unlockE2eeVault(
  recoveryKey: string,
  opts?: { enableSync?: boolean }
): Promise<void> {
  const user = await getLinkedAccount();
  if (!user?.userId) throw new Error('Please sign in with Google first.');
  const status = await fetchCloudSyncStatus(true);
  const rawWrapped = status?.e2ee?.wrappedVmk || user.wrappedVmk;
  if (!rawWrapped) {
    throw new Error('Encrypted vault metadata not found on server.');
  }
  const wrapped: WrappedVmkDto = JSON.parse(rawWrapped);
  const vmk = await unwrapVmk(recoveryKey, wrapped);
  const epoch = Math.max(1, Number(status?.e2ee?.vaultEpoch || user.vaultEpoch || 1));
  await storeLocalVmk(user.userId, epoch, vmk);

  // Clear any 6h locked-vault backoffs on pending dirty items; promote capped queues to full bootstrap
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    const qData = await chrome.storage.local.get('nexus_cloud_dirty_queue');
    const q = qData?.nexus_cloud_dirty_queue;
    if (q && typeof q === 'object') {
      for (const entry of Object.values<any>(q)) {
        if (!entry || typeof entry !== 'object') continue;
        entry.nextRetryAt = 0;
        entry.retryCount = 0;
        if ((entry.expeditionIds?.length || 0) >= 2000) entry.fullExpeditions = true;
        if ((entry.discoveryIds?.length || 0) >= 2000) entry.fullDiscoveries = true;
        if ((entry.missionIds?.length || 0) >= 1000) entry.fullAnomalies = true;
        if ((entry.combatIds?.length || 0) >= 2000) entry.fullCombats = true;
        if ((entry.debrisKeys?.length || 0) >= 3000) entry.fullDebris = true;
      }
      await chrome.storage.local.set({ nexus_cloud_dirty_queue: q });
    }
  }

  await updateCloudSyncConfig((prev) => {
    const resetAccounts: Record<string, CloudAccountSyncCursor> = {};
    for (const [k, acc] of Object.entries(prev.accounts)) {
      resetAccounts[k] = {
        ...acc,
        lastPulledSeqs: emptyPulledSeqs(),
        bootstrapped: {},
      };
    }
    return {
      ...prev,
      enabled: opts?.enableSync ? true : prev.enabled,
      syncConsentAcceptedAt: opts?.enableSync ? (prev.syncConsentAcceptedAt || Date.now()) : prev.syncConsentAcceptedAt,
      lastStatusCheckAt: 0,
      lastStatusEtag: undefined,
      lastKnownVaultEpoch: epoch,
      accounts: resetAccounts,
      lastSyncError: null,
    };
  });
}

export async function rotateE2eeRecoveryKey(currentKey: string, newKey: string): Promise<void> {
  const user = await getLinkedAccount();
  if (!user?.userId) throw new Error('Please sign in with Google first.');
  const status = await fetchCloudSyncStatus(true);
  const rawWrapped = status?.e2ee?.wrappedVmk || user.wrappedVmk;
  if (!rawWrapped) throw new Error('Encrypted vault metadata not found.');

  const currentWrapped: WrappedVmkDto = JSON.parse(rawWrapped);
  const { vmk, wrappedVmk } = await rewrapVmkWithNewKey(currentKey, newKey, currentWrapped);
  const wrappedStr = JSON.stringify(wrappedVmk);

  const res = await fetchWithCloudAuth(`${CLOUD_WORKER_URL}/api/v2/cloud-sync/e2ee/rotate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ wrappedVmk: wrappedStr }),
  });
  if (!res) throw new Error('Not signed in to Nexus Cloud');
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `Key rotation failed (${res.status})`);

  const epoch = Math.max(1, Number(status?.e2ee?.vaultEpoch || user.vaultEpoch || 1));
  await storeLocalVmk(user.userId, epoch, vmk);
  await updateCloudSyncConfig((prev) => ({
    ...prev,
    lastStatusEtag: undefined,
    e2ee: prev.e2ee ? { ...prev.e2ee, wrappedVmk: wrappedStr } : undefined,
    lastSyncError: null,
  }));
}

export async function resetEncryptedCloudVault(
  newRecoveryKey: string,
  onProgress?: (msg: string) => void
): Promise<{ vaultEpoch: number }> {
  const nextEpoch = await withCloudSyncLock(async () => {
    const user = await getLinkedAccount();
    if (!user?.userId) throw new Error('Please sign in with Google first.');

    onProgress?.('Generating fresh recovery key...');
    const { vmk, wrappedVmk } = await generateAndWrapVmk(newRecoveryKey);
    const wrappedStr = JSON.stringify(wrappedVmk);

    onProgress?.('Wiping encrypted cloud backup...');
    const res = await fetchWithCloudAuth(`${CLOUD_WORKER_URL}/api/v2/cloud-sync/e2ee/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmReset: true, wrappedVmk: wrappedStr }),
    });
    if (!res) throw new Error('Not signed in to Nexus Cloud');
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || `Vault reset failed (${res.status})`);

    const epoch = Math.max(1, Number(data.vaultEpoch || 1));
    await storeLocalVmk(user.userId, epoch, vmk);
    await updateCloudSyncConfig((prev) => {
      const resetAccounts: Record<string, CloudAccountSyncCursor> = {};
      for (const [k, acc] of Object.entries(prev.accounts)) {
        resetAccounts[k] = {
          ...acc,
          lastPulledSeqs: emptyPulledSeqs(),
          bootstrapped: {},
          lastSyncedAt: null,
          lastPushedAt: null,
        };
      }
      return {
        ...prev,
        enabled: true,
        syncConsentAcceptedAt: prev.syncConsentAcceptedAt || Date.now(),
        lastStatusEtag: undefined,
        lastKnownVaultEpoch: epoch,
        cachedCloudAccounts: [],
        e2ee: {
          encryptionVersion: 1,
          vaultEpoch: epoch,
          wrappedVmk: wrappedStr,
          legacyV0Allowed: prev.e2ee?.legacyV0Allowed,
        },
        accounts: resetAccounts,
        lastSyncError: null,
      };
    });
    return epoch;
  });

  // Run outside withCloudSyncLock — syncAllOptedInAccounts acquires the non-reentrant Web Lock
  onProgress?.('Uploading local data encrypted...');
  await syncAllOptedInAccounts(onProgress);
  return { vaultEpoch: nextEpoch };
}
