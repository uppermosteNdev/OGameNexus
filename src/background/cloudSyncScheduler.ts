import { db } from '../db';
import { isSameUniverse } from '../utils/universe';
import { getLinkedAccount } from '../utils/googleAuth';
import {
  SyncCategory,
  SYNC_CATEGORIES,
  cleanUniverseIdStrict,
  isValidPlayerId,
} from '../utils/cloudSyncMerge';
import {
  AUTO_ENTRY_CHECK_THROTTLE_MS,
  accountSyncKey,
  fetchCloudSyncStatus,
  getCloudSyncConfig,
  isE2eeVaultUnlocked,
  pullAccountChanges,
  pushAccountData,
  syncAllOptedInAccounts,
  updateCloudSyncConfig,
  withCloudSyncLock,
} from '../utils/cloudSyncClient';

export const CLOUD_DIRTY_QUEUE_KEY = 'nexus_cloud_dirty_queue';
const DEBOUNCE_MS = 30_000;
const BACKOFF_STEPS_MS = [30_000, 120_000, 600_000];

function withJitter(baseMs: number, ratio = 0.2): number {
  const safeBase = Math.max(0, baseMs);
  const spread = safeBase * ratio;
  return Math.max(1_000, Math.round(safeBase - spread + Math.random() * spread * 2));
}

export interface DirtyQueueEntry {
  universeId: string;
  playerId: string;
  expeditionIds: string[];
  fullExpeditions?: boolean;
  discoveryIds: string[];
  fullDiscoveries?: boolean;
  missionIds: string[];
  scannedAnomalyIds: string[];
  orionScanTimestamps: number[];
  fullAnomalies?: boolean;
  includeAnomaliesExtras?: boolean;
  combatIds: string[];
  fullCombats?: boolean;
  debrisKeys: string[];
  fullDebris?: boolean;
  dirtyGen?: number;
  nextRetryAt: number;
  retryCount: number;
}

type DirtyQueueMap = Record<string, DirtyQueueEntry>;

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let isFlushingOrPulling = false;
let dirtyQueueChain: Promise<unknown> = Promise.resolve();

function withDirtyQueueLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = dirtyQueueChain.then(fn, fn);
  dirtyQueueChain = next.catch(() => {});
  return next;
}

async function readDirtyQueue(): Promise<DirtyQueueMap> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return {};
  const data = await chrome.storage.local.get(CLOUD_DIRTY_QUEUE_KEY);
  const raw = data?.[CLOUD_DIRTY_QUEUE_KEY];
  return raw && typeof raw === 'object' ? (raw as DirtyQueueMap) : {};
}

async function writeDirtyQueue(queue: DirtyQueueMap): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  await chrome.storage.local.set({ [CLOUD_DIRTY_QUEUE_KEY]: queue });
}

function scheduleTrailingFlush(delayMs = DEBOUNCE_MS): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    flushDirtySyncQueue().catch((err) => {
      console.warn('[CloudSync] Scheduled flush warning:', err?.message || err);
    });
  }, delayMs);
}

export async function getDirtyQueueStats(): Promise<{ pendingAccounts: number; pendingItems: number; syncing: boolean }> {
  const queue = await readDirtyQueue();
  const entries = Object.values(queue);
  let items = 0;
  for (const e of entries) {
    items +=
      (e.fullExpeditions ? 1 : (e.expeditionIds?.length || 0)) +
      (e.fullDiscoveries ? 1 : (e.discoveryIds?.length || 0)) +
      (e.fullAnomalies
        ? 1
        : (e.missionIds?.length || 0) +
          (e.scannedAnomalyIds?.length || 0) +
          (e.orionScanTimestamps?.length || 0) +
          (e.includeAnomaliesExtras ? 1 : 0)) +
      (e.fullCombats ? 1 : (e.combatIds?.length || 0)) +
      (e.fullDebris ? 1 : (e.debrisKeys?.length || 0));
  }
  return {
    pendingAccounts: entries.length,
    pendingItems: items,
    syncing: isFlushingOrPulling,
  };
}

/**
 * Records changed Expedition / Discovery / Anomaly / Combat / Debris records in persistent dirty queue
 * and schedules a single 15s trailing delta push (zero polling, coalesced across categories).
 */
export async function markCloudSyncDirty(params: {
  universe?: string | null;
  playerId?: string | null;
  category: SyncCategory;
  ids?: string[];
  scannedIds?: string[];
  orionTimestamps?: number[];
  full?: boolean;
  includeAnomaliesExtras?: boolean;
  skipSchedule?: boolean;
}): Promise<void> {
  try {
    const cleanUni = cleanUniverseIdStrict(params.universe);
    const pid = String(params.playerId || '').trim();
    if (!cleanUni || !isValidPlayerId(pid)) return;

    const linked = await getLinkedAccount();
    if (!linked) return;

    const cfg = await getCloudSyncConfig();
    if (!cfg.enabled) return;
    if (!cfg.categories[params.category]) return;

    const key = accountSyncKey(cleanUni, pid);
    const existingCursor = cfg.accounts[key];

    if (!existingCursor) {
      if (cfg.autoIncludeNewAccounts) {
        await updateCloudSyncConfig((prev) => ({
          ...prev,
          accounts: {
            ...prev.accounts,
            [key]: {
              enabled: true,
              lastPulledSeqs: { expeditions: 0, discoveries: 0, anomalies: 0, combats: 0, debris: 0 },
              lastSyncedAt: null,
            },
          },
        }));
      } else {
        // Non-blocking prompt for manually managed account lists
        const accCandidates = await db.accounts.where('playerId').equals(pid).toArray();
        const accRow = accCandidates.find((a) => !a.universe || isSameUniverse(a.universe, cleanUni)) || accCandidates[0];
        await updateCloudSyncConfig((prev) => {
          const already = prev.pendingNewAccounts.some((p) => p.universeId === cleanUni && p.playerId === pid);
          if (already) return prev;
          return {
            ...prev,
            pendingNewAccounts: [
              ...prev.pendingNewAccounts,
              {
                universeId: cleanUni,
                universeName:
                  accRow?.universeName && accRow.universeName !== 'unknown' ? accRow.universeName : cleanUni,
                playerId: pid,
                playerName: accRow?.playerName || 'Commander',
              },
            ],
          };
        });
        return;
      }
    } else if (!existingCursor.enabled) {
      return;
    }

    let hasActivePause = false;
    let pauseRemainingMs = 0;
    await withDirtyQueueLock(async () => {
      const queue = await readDirtyQueue();
      const cur: DirtyQueueEntry = queue[key] || {
        universeId: cleanUni,
        playerId: pid,
        expeditionIds: [],
        discoveryIds: [],
        missionIds: [],
        scannedAnomalyIds: [],
        orionScanTimestamps: [],
        combatIds: [],
        debrisKeys: [],
        dirtyGen: 0,
        nextRetryAt: 0,
        retryCount: 0,
      };
      if (!Array.isArray(cur.scannedAnomalyIds)) cur.scannedAnomalyIds = [];
      if (!Array.isArray(cur.orionScanTimestamps)) cur.orionScanTimestamps = [];
      if (!Array.isArray(cur.combatIds)) cur.combatIds = [];
      if (!Array.isArray(cur.debrisKeys)) cur.debrisKeys = [];

      const incomingIds = (params.ids || []).map((x) => String(x).trim()).filter(Boolean);
      const incomingScanned = (params.scannedIds || []).map((x) => String(x).trim()).filter(Boolean);
      const incomingOrion = (params.orionTimestamps || []).map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0);

      if (params.category === 'expeditions') {
        if (params.full) {
          cur.fullExpeditions = true;
        } else if (incomingIds.length > 0 && !cur.fullExpeditions) {
          cur.expeditionIds = Array.from(new Set([...cur.expeditionIds, ...incomingIds])).slice(-2000);
        }
      } else if (params.category === 'discoveries') {
        if (params.full) {
          cur.fullDiscoveries = true;
        } else if (incomingIds.length > 0 && !cur.fullDiscoveries) {
          cur.discoveryIds = Array.from(new Set([...cur.discoveryIds, ...incomingIds])).slice(-2000);
        }
      } else if (params.category === 'anomalies') {
        if (params.full) {
          cur.fullAnomalies = true;
        } else {
          if (incomingIds.length > 0 && !cur.fullAnomalies) {
            cur.missionIds = Array.from(new Set([...cur.missionIds, ...incomingIds])).slice(-1000);
          }
          if (incomingScanned.length > 0 && !cur.fullAnomalies) {
            cur.scannedAnomalyIds = Array.from(new Set([...cur.scannedAnomalyIds, ...incomingScanned])).slice(-5000);
          }
          if (incomingOrion.length > 0 && !cur.fullAnomalies) {
            cur.orionScanTimestamps = Array.from(new Set([...cur.orionScanTimestamps, ...incomingOrion])).slice(-5000);
          }
        }
        if (params.includeAnomaliesExtras) {
          cur.includeAnomaliesExtras = true;
        }
      } else if (params.category === 'combats') {
        if (params.full) {
          cur.fullCombats = true;
        } else if (incomingIds.length > 0 && !cur.fullCombats) {
          cur.combatIds = Array.from(new Set([...cur.combatIds, ...incomingIds])).slice(-2000);
        }
      } else if (params.category === 'debris') {
        if (params.full) {
          cur.fullDebris = true;
        } else if (incomingIds.length > 0 && !cur.fullDebris) {
          cur.debrisKeys = Array.from(new Set([...cur.debrisKeys, ...incomingIds])).slice(-3000);
        }
      }

      const now = Date.now();
      cur.dirtyGen = (cur.dirtyGen || 0) + 1;
      // Preserve active backoffs / hard quota pauses so new game events don't trigger failing loops
      hasActivePause = Boolean(cur.nextRetryAt && cur.nextRetryAt > now);
      if (!hasActivePause) {
        cur.nextRetryAt = 0;
      } else {
        pauseRemainingMs = cur.nextRetryAt - now;
      }
      queue[key] = cur;
      await writeDirtyQueue(queue);
    });

    if (cfg.mode === 'auto' && !params.skipSchedule) {
      if (!hasActivePause) {
        scheduleTrailingFlush(withJitter(DEBOUNCE_MS));
      } else if (pauseRemainingMs <= 60_000) {
        scheduleTrailingFlush(withJitter(pauseRemainingMs));
      }
    }
  } catch (err) {
    console.warn('[CloudSync] markCloudSyncDirty error:', err);
  }
}

export async function flushDirtySyncQueue(forceIgnoreRetry = false): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  await withCloudSyncLock(async () => {
    const linked = await getLinkedAccount();
    if (!linked) return;

    const cfg = await getCloudSyncConfig();
    if (!cfg.enabled) return;

    const queue = await readDirtyQueue();
    const entries = Object.entries(queue);
    if (entries.length === 0) return;

    isFlushingOrPulling = true;
    try {
      const now = Date.now();
      let shortestRescheduleMs: number | null = null;
      let hasMidFlightLeftovers = false;
      let firstPushError: string | null = null;

      for (const [key, entry] of entries) {
        if (!forceIgnoreRetry && entry.nextRetryAt > now) continue;
        if (cfg.accounts[key] && !cfg.accounts[key].enabled) {
          await withDirtyQueueLock(async () => {
            const freshQ = await readDirtyQueue();
            delete freshQ[key];
            await writeDirtyQueue(freshQ);
          });
          continue;
        }

        const sentExpoSet = new Set(entry.expeditionIds || []);
        const sentDiscSet = new Set(entry.discoveryIds || []);
        const sentMissionSet = new Set(entry.missionIds || []);
        const sentScannedSet = new Set(entry.scannedAnomalyIds || []);
        const sentOrionSet = new Set(entry.orionScanTimestamps || []);
        const sentCombatSet = new Set(entry.combatIds || []);
        const sentDebrisSet = new Set(entry.debrisKeys || []);
        const sentFullExpo = Boolean(entry.fullExpeditions);
        const sentFullDisc = Boolean(entry.fullDiscoveries);
        const sentFullAnom = Boolean(entry.fullAnomalies);
        const sentIncludeExtras = Boolean(entry.includeAnomaliesExtras);
        const sentFullCombat = Boolean(entry.fullCombats);
        const sentFullDebris = Boolean(entry.fullDebris);
        const sentGen = entry.dirtyGen || 0;

        const onlyCategories: SyncCategory[] = [];
        if (cfg.categories.expeditions && (sentFullExpo || sentExpoSet.size > 0)) {
          onlyCategories.push('expeditions');
        }
        if (cfg.categories.discoveries && (sentFullDisc || sentDiscSet.size > 0)) {
          onlyCategories.push('discoveries');
        }
        if (
          cfg.categories.anomalies &&
          (sentFullAnom || sentMissionSet.size > 0 || sentScannedSet.size > 0 || sentOrionSet.size > 0 || sentIncludeExtras)
        ) {
          onlyCategories.push('anomalies');
        }
        if (cfg.categories.combats && (sentFullCombat || sentCombatSet.size > 0)) {
          onlyCategories.push('combats');
        }
        if (cfg.categories.debris && (sentFullDebris || sentDebrisSet.size > 0)) {
          onlyCategories.push('debris');
        }

        if (onlyCategories.length === 0) {
          await withDirtyQueueLock(async () => {
            const freshQ = await readDirtyQueue();
            if ((freshQ[key]?.dirtyGen || 0) === sentGen) {
              delete freshQ[key];
              await writeDirtyQueue(freshQ);
            }
          });
          continue;
        }

        const needsBootstrap = Boolean(sentFullExpo || sentFullDisc || sentFullAnom || sentFullCombat || sentFullDebris);
        try {
          const pushRes = await pushAccountData(entry.universeId, entry.playerId, {
            mode: needsBootstrap ? 'bootstrap' : 'delta',
            onlyCategories,
            expeditionIds: sentFullExpo ? undefined : sentExpoSet,
            discoveryIds: sentFullDisc ? undefined : sentDiscSet,
            missionIds: sentFullAnom ? undefined : sentMissionSet,
            scannedIds: sentFullAnom || sentIncludeExtras ? undefined : sentScannedSet,
            orionTimestamps: sentFullAnom || sentIncludeExtras ? undefined : sentOrionSet,
            includeAllAnomaliesExtras: Boolean(sentIncludeExtras || sentFullAnom),
            combatIds: sentFullCombat ? undefined : sentCombatSet,
            debrisKeys: sentFullDebris ? undefined : sentDebrisSet,
          });

          if (pushRes.pullRecommended) {
            await pullAccountChanges(entry.universeId, entry.playerId, [...SYNC_CATEGORIES]);
          }

          // Re-read storage after push under queue lock so records arriving mid-flight are NEVER dropped
          await withDirtyQueueLock(async () => {
            const latestQ = await readDirtyQueue();
            const cur = latestQ[key];
            if (!cur) return;
            cur.expeditionIds = (cur.expeditionIds || []).filter((id) => !sentExpoSet.has(id));
            cur.discoveryIds = (cur.discoveryIds || []).filter((id) => !sentDiscSet.has(id));
            cur.missionIds = (cur.missionIds || []).filter((id) => !sentMissionSet.has(id));
            cur.scannedAnomalyIds = (cur.scannedAnomalyIds || []).filter((id) => !sentScannedSet.has(id));
            cur.orionScanTimestamps = (cur.orionScanTimestamps || []).filter((ts) => !sentOrionSet.has(ts));
            cur.combatIds = (cur.combatIds || []).filter((id) => !sentCombatSet.has(id));
            cur.debrisKeys = (cur.debrisKeys || []).filter((dk) => !sentDebrisSet.has(dk));

            if (sentFullExpo && (cur.dirtyGen || 0) === sentGen) cur.fullExpeditions = false;
            if (sentFullDisc && (cur.dirtyGen || 0) === sentGen) cur.fullDiscoveries = false;
            if (sentFullAnom && (cur.dirtyGen || 0) === sentGen) cur.fullAnomalies = false;
            if (sentIncludeExtras && (cur.dirtyGen || 0) === sentGen) cur.includeAnomaliesExtras = false;
            if (sentFullCombat && (cur.dirtyGen || 0) === sentGen) cur.fullCombats = false;
            if (sentFullDebris && (cur.dirtyGen || 0) === sentGen) cur.fullDebris = false;

            const stillHasWork = Boolean(
              cur.fullExpeditions ||
                cur.fullDiscoveries ||
                cur.fullAnomalies ||
                cur.includeAnomaliesExtras ||
                cur.fullCombats ||
                cur.fullDebris ||
                cur.expeditionIds.length > 0 ||
                cur.discoveryIds.length > 0 ||
                cur.missionIds.length > 0 ||
                cur.scannedAnomalyIds.length > 0 ||
                cur.orionScanTimestamps.length > 0 ||
                (cur.combatIds?.length || 0) > 0 ||
                (cur.debrisKeys?.length || 0) > 0
            );

            if (stillHasWork) {
              cur.retryCount = 0;
              cur.nextRetryAt = 0;
              latestQ[key] = cur;
              hasMidFlightLeftovers = true;
            } else {
              delete latestQ[key];
            }
            await writeDirtyQueue(latestQ);
          });
        } catch (err: any) {
          if (!firstPushError) {
            firstPushError = err?.message || 'Push failed';
          }
          let syncErrMsg: string | null = null;
          await withDirtyQueueLock(async () => {
            const latestQ = await readDirtyQueue();
            const cur = latestQ[key] || entry;
            if (
              err?.isLocked ||
              err?.errorCode === 'E2EE_LOCKED' ||
              err?.errorCode === 'E2EE_REQUIRED_REFRESH' ||
              err?.errorCode === 'VAULT_EPOCH_MISMATCH'
            ) {
              cur.nextRetryAt = Date.now() + 6 * 3_600_000;
              latestQ[key] = cur;
              await writeDirtyQueue(latestQ);
              syncErrMsg = err?.message || 'Cloud Sync vault is locked. Enter your NX- recovery key in Settings.';
            } else if (err?.isDailyQuota) {
              const waitMs = withJitter(Math.max(60_000, Number(err.retryAfterSec || 3600) * 1000), 0.1);
              cur.nextRetryAt = Date.now() + waitMs;
              latestQ[key] = cur;
              await writeDirtyQueue(latestQ);
              syncErrMsg = err?.message || 'Daily push quota reached. Will resume after UTC midnight.';
            } else if (err?.isRateLimited) {
              const waitMs = withJitter(Math.max(5_000, (Number(err.retryAfterSec) + 2) * 1000), 0.2);
              cur.nextRetryAt = Date.now() + waitMs;
              latestQ[key] = cur;
              await writeDirtyQueue(latestQ);
              if (waitMs <= 45_000) {
                shortestRescheduleMs = shortestRescheduleMs === null ? waitMs : Math.min(shortestRescheduleMs, waitMs);
              }
            } else if (err?.isHardQuota) {
              cur.nextRetryAt = Date.now() + 6 * 3_600_000;
              latestQ[key] = cur;
              await writeDirtyQueue(latestQ);
              syncErrMsg = err?.message || 'Cloud quota limit reached. Free space or check Settings.';
            } else if (err?.isServiceUnavailable) {
              cur.nextRetryAt = Date.now() + withJitter(10 * 60_000, 0.2);
              latestQ[key] = cur;
              await writeDirtyQueue(latestQ);
              syncErrMsg = err?.message || 'Cloud Sync is temporarily offline for maintenance.';
            } else {
              const step = withJitter(
                BACKOFF_STEPS_MS[Math.min(cur.retryCount || 0, BACKOFF_STEPS_MS.length - 1)],
                0.2
              );
              cur.retryCount = (cur.retryCount || 0) + 1;
              cur.nextRetryAt = Date.now() + step;
              latestQ[key] = cur;
              await writeDirtyQueue(latestQ);
              syncErrMsg = err?.message || 'Cloud sync paused (will retry automatically)';
            }
          });
          if (syncErrMsg) {
            const msg = syncErrMsg;
            await updateCloudSyncConfig((prev) => ({
              ...prev,
              lastSyncError: msg,
            }));
          }
        }
      }

      if ((shortestRescheduleMs !== null || hasMidFlightLeftovers) && cfg.mode === 'auto') {
        scheduleTrailingFlush(shortestRescheduleMs ?? withJitter(DEBOUNCE_MS));
      }
      if (forceIgnoreRetry && firstPushError) {
        throw new Error(firstPushError);
      }
    } finally {
      isFlushingOrPulling = false;
    }
  });
}

/**
 * Runs on natural UI entry points (Dashboard open, Terminal open, Login bootstrap).
 * Throttled to max once per 2 minutes (1 D1 status query, 0 R2 reads when unchanged).
 */
export async function triggerAutoCloudSyncEntryCheck(
  _reason: 'dashboard_open' | 'terminal_open' | 'login_bootstrap'
): Promise<{ pulled: boolean; flushed: boolean }> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { pulled: false, flushed: false };
  }

  const linked = await getLinkedAccount();
  if (!linked) return { pulled: false, flushed: false };

  const cfg = await getCloudSyncConfig();
  if (!cfg.enabled || cfg.mode !== 'auto') {
    return { pulled: false, flushed: false };
  }

  // Respect active server-imposed backoffs when flushing on tab opens (Sync Now still overrides)
  const queueBefore = await readDirtyQueue();
  const hadDirty = Object.keys(queueBefore).length > 0;
  if (hadDirty) {
    await flushDirtySyncQueue(false);
  }

  let pulledAny = false;
  await withCloudSyncLock(async () => {
    // Re-check 2-minute throttle INSIDE lock so 5 tabs opening simultaneously collapse into 1 status check
    const freshCfg = await getCloudSyncConfig();
    const checkNow = Date.now();
    if (
      freshCfg.lastStatusCheckAt &&
      checkNow >= freshCfg.lastStatusCheckAt &&
      checkNow - freshCfg.lastStatusCheckAt < AUTO_ENTRY_CHECK_THROTTLE_MS
    ) {
      return;
    }

    isFlushingOrPulling = true;
    try {
      const status = await fetchCloudSyncStatus(false);
      if (!status || status.notModified) return;

      if (status.e2ee?.encryptionVersion === 1) {
      if (!(await isE2eeVaultUnlocked())) {
        await updateCloudSyncConfig((prev) => ({
          ...prev,
          lastSyncError: 'Cloud Sync vault is locked. Enter your NX- recovery key in Settings.',
        }));
        return;
      }
    }

    const latestCfg = await getCloudSyncConfig();
      const enabledCats = SYNC_CATEGORIES.filter((c) => latestCfg.categories[c]);
      if (enabledCats.length === 0) return;

      for (const cloudAcc of status.accounts) {
        const k = accountSyncKey(cloudAcc.universeId, cloudAcc.playerId);
        const cursor = latestCfg.accounts[k];
        const isEnabled = cursor ? cursor.enabled : latestCfg.autoIncludeNewAccounts;
        if (!isEnabled) continue;

        if (!cursor) {
          await updateCloudSyncConfig((prev) => ({
            ...prev,
            accounts: {
              ...prev.accounts,
              [k]: {
                enabled: true,
                lastPulledSeqs: { expeditions: 0, discoveries: 0, anomalies: 0, combats: 0, debris: 0 },
                lastSyncedAt: null,
              },
            },
          }));
        }

        const didPull = await pullAccountChanges(cloudAcc.universeId, cloudAcc.playerId, enabledCats, cloudAcc);
        if (didPull) pulledAny = true;
      }
    } catch (err: any) {
      await updateCloudSyncConfig((prev) => ({
        ...prev,
        lastSyncError: err?.message || 'Status check failed',
      }));
    } finally {
      isFlushingOrPulling = false;
    }
  });

  return { pulled: pulledAny, flushed: hadDirty };
}

export async function resumePendingCloudSyncOnStartup(): Promise<void> {
  try {
    const queue = await readDirtyQueue();
    if (Object.keys(queue).length === 0) return;
    const linked = await getLinkedAccount();
    if (!linked) return;
    const cfg = await getCloudSyncConfig();
    if (!cfg.enabled || cfg.mode !== 'auto') return;
    scheduleTrailingFlush(2_500);
  } catch {}
}

export async function queueStrandedAnomaliesForManualSync(): Promise<void> {
  try {
    const linked = await getLinkedAccount();
    if (!linked) return;
    const cfg = await getCloudSyncConfig();
    if (!cfg.enabled || !cfg.categories.anomalies) return;

    const now = Date.now();
    for (const [key, cursor] of Object.entries(cfg.accounts)) {
      if (!cursor?.enabled || !cursor?.bootstrapped?.anomalies) continue;
      const sepIdx = key.lastIndexOf(':');
      if (sepIdx <= 0) continue;
      const cleanUni = cleanUniverseIdStrict(key.slice(0, sepIdx));
      const pid = key.slice(sepIdx + 1).trim();
      if (!cleanUni || !isValidPlayerId(pid)) continue;

      // On first v1.3.6 manual sync (lastPushedAt unset), inspect the last 48h to rescue pre-update stranded claims
      const sinceMs =
        cursor.lastPushedAt && cursor.lastPushedAt > 0
          ? cursor.lastPushedAt - 60_000
          : (cursor.lastSyncedAt || now) - 48 * 60 * 60 * 1000;

      const rows = await db.anomalyMissions.where('playerId').equals(pid).toArray();
      const stranded = rows
        .filter((r) => {
          if (r.universe && !isSameUniverse(r.universe, cleanUni)) return false;
          const ts = r.updatedAt || r.createdAt || 0;
          if (ts <= sinceMs) return false;
          return (
            (r.waves?.length || 0) > 0 ||
            (r.totalClaimedMsu || 0) > 0 ||
            (r.totalClaimedLithium || 0) > 0 ||
            (r.fleetLossesMsu || 0) > 0 ||
            (r.combatReportIds?.length || 0) > 0
          );
        })
        .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0))
        .slice(0, 200);

      if (stranded.length > 0) {
        await markCloudSyncDirty({
          universe: cleanUni,
          playerId: pid,
          category: 'anomalies',
          ids: stranded.map((m) => String(m.id)),
          skipSchedule: true,
        });
      }
    }
  } catch (err) {
    console.warn('[CloudSync] queueStrandedAnomaliesForManualSync error:', err);
  }
}

export async function runManualCloudSyncAll(): Promise<{ syncedCount: number; errors: string[] }> {
  await queueStrandedAnomaliesForManualSync();

  let flushError: string | null = null;
  try {
    await flushDirtySyncQueue(true);
  } catch (err: any) {
    flushError = err?.message || 'Failed to push local changes';
  }

  const res = await syncAllOptedInAccounts();
  if (flushError) {
    const errors = [flushError, ...res.errors];
    await updateCloudSyncConfig((prev) => ({
      ...prev,
      lastSyncError: errors[0],
    }));
    return { syncedCount: res.syncedCount, errors };
  }
  return res;
}
