import { json } from 'itty-router';
import { z } from 'zod';
import {
  authenticateCloudRequest,
  checkEdgeRateLimit,
  getUserVaultState,
  isCloudSyncEnabled,
  isE2eeClientRequest,
  isLegacyV0Allowed,
} from './cloudAuth';
import {
  SyncCategory,
  SYNC_CATEGORIES,
  MAX_COMPRESSED_DELTA_BYTES,
  MAX_COMPRESSED_BOOTSTRAP_BYTES,
  MAX_UNCOMPRESSED_BYTES,
  MAX_SNAPSHOT_UNCOMPRESSED_BYTES,
  MAX_ACCOUNTS_PER_USER,
  MAX_USER_STORAGE_BYTES,
  MAX_PUSHES_PER_DAY_PER_USER,
  MAX_SNAPSHOT_PULLS_PER_DAY_PER_USER,
  DELTA_COMPACT_COUNT_THRESHOLD,
  getCompactionByteThreshold,
  cleanUniverseIdStrict,
  isValidPlayerId,
  isValidSyncCategory,
  bytesToBase64,
  base64ToBytes,
  gzipJson,
  gunzipBytesWithLimit,
  gunzipJsonWithLimit,
  compactArraySnapshotFromR2,
  sanitizeExpedition,
  sanitizeDiscovery,
  sanitizeAnomalyMission,
  sanitizeScannedAnomaly,
  sanitizeOrionScanLog,
  sanitizeCombatReport,
  sanitizeDebrisHarvest,
  mergeExpeditions,
  mergeDiscoveries,
  mergeAnomaliesBundle,
  mergeCombats,
  mergeDebrisHarvests,
  SyncExpedition,
  SyncDiscovery,
  SyncAnomaliesBundle,
  SyncCombatReport,
  SyncDebrisHarvest,
} from './cloudSyncMerge';

// ============================================================================
// OGAME NEXUS — STAGE 2+3 CLOUD SYNC ENGINE (HOT D1 DELTAS + COLD R2 COMPACTION)
// ============================================================================

const DELTA_COOLDOWN_MS = 8_000;
const BOOTSTRAP_COOLDOWN_MS = 1_200; // Fast enough for chunked initial uploads while stopping tight spam loops

function getSyncDb(env: any): D1Database {
  if (!env?.SYNC_DB) {
    throw new Error('SYNC_DB binding is not configured.');
  }
  return env.SYNC_DB;
}

function getR2Key(userId: string, universeId: string, playerId: string, category: SyncCategory): string {
  return `cloud-sync/${userId}/${universeId}/${playerId}/${category}.json.gz`;
}

function getEncryptedR2Key(
  userId: string,
  universeId: string,
  playerId: string,
  category: SyncCategory,
  vaultEpoch: number
): string {
  return `cloud-sync/${userId}/${universeId}/${playerId}/${category}.e${vaultEpoch}.enc`;
}

function e2eeClientMismatchResponse(req: Request) {
  if (isE2eeClientRequest(req)) {
    return json(
      {
        error: 'Encrypted Cloud Sync is active on this account. Enter your NX- recovery key in Settings to unlock.',
        errorCode: 'E2EE_REQUIRED_REFRESH',
      },
      { status: 409 }
    );
  }
  return json(
    {
      error: 'Update OGame Nexus to v1.3.6+ to sync with your encrypted vault.',
      errorCode: 'E2EE_UPGRADE_REQUIRED',
    },
    { status: 426 }
  );
}

function utcDayKey(ts = Date.now()): string {
  return new Date(ts).toISOString().slice(0, 10);
}

// Reads up to maxBytes cleanly from a Request stream (zip-bomb / bandwidth shield before gunzip)
async function readBoundedRequestBytes(req: Request, maxBytes: number): Promise<Uint8Array> {
  const lenHeader = req.headers.get('Content-Length');
  if (lenHeader) {
    const declared = parseInt(lenHeader, 10);
    if (!isNaN(declared) && declared > maxBytes) {
      throw Object.assign(new Error(`Payload exceeds ${Math.round(maxBytes / (1024 * 1024))} MB compressed limit`), {
        status: 413,
      });
    }
  }

  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw Object.assign(new Error(`Payload exceeds ${Math.round(maxBytes / (1024 * 1024))} MB compressed limit`), {
            status: 413,
          });
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function computeMaxTimestamp(items: Array<{ timestamp?: number; updatedAt?: number; scannedAt?: number }>): number {
  let maxTs = 0;
  for (const item of items) {
    const ts = item.updatedAt ?? item.timestamp ?? item.scannedAt ?? 0;
    if (ts > maxTs) maxTs = ts;
  }
  return maxTs;
}

async function decodeDeltaRow(category: SyncCategory, payloadGzB64: string): Promise<any> {
  const bytes = base64ToBytes(payloadGzB64);
  return gunzipJsonWithLimit(bytes, MAX_UNCOMPRESSED_BYTES);
}

function mergeCategoryData(category: SyncCategory, base: any, incoming: any, universeId: string): any {
  if (category === 'expeditions') {
    return mergeExpeditions(Array.isArray(base) ? base : [], Array.isArray(incoming) ? incoming : [], universeId);
  }
  if (category === 'discoveries') {
    return mergeDiscoveries(Array.isArray(base) ? base : [], Array.isArray(incoming) ? incoming : [], universeId);
  }
  if (category === 'combats') {
    return mergeCombats(Array.isArray(base) ? base : [], Array.isArray(incoming) ? incoming : [], universeId);
  }
  if (category === 'debris') {
    return mergeDebrisHarvests(Array.isArray(base) ? base : [], Array.isArray(incoming) ? incoming : [], universeId);
  }
  return mergeAnomaliesBundle(base, incoming);
}

function countCategoryRecords(category: SyncCategory, data: any): {
  primary: number;
  secondary: number;
  tertiary: number;
  maxTs: number;
} {
  if (category === 'expeditions') {
    const arr: SyncExpedition[] = Array.isArray(data) ? data : [];
    return { primary: arr.length, secondary: 0, tertiary: 0, maxTs: computeMaxTimestamp(arr) };
  }
  if (category === 'discoveries') {
    const arr: SyncDiscovery[] = Array.isArray(data) ? data : [];
    return { primary: arr.length, secondary: 0, tertiary: 0, maxTs: computeMaxTimestamp(arr) };
  }
  if (category === 'combats') {
    const arr: SyncCombatReport[] = Array.isArray(data) ? data : [];
    return { primary: arr.length, secondary: 0, tertiary: 0, maxTs: computeMaxTimestamp(arr) };
  }
  if (category === 'debris') {
    const arr: SyncDebrisHarvest[] = Array.isArray(data) ? data : [];
    return { primary: arr.length, secondary: 0, tertiary: 0, maxTs: computeMaxTimestamp(arr) };
  }
  const bundle: SyncAnomaliesBundle = data || { missions: [], scannedAnomalies: [], orionScans: [] };
  const maxTs = Math.max(
    computeMaxTimestamp(bundle.missions || []),
    computeMaxTimestamp(bundle.scannedAnomalies || []),
    computeMaxTimestamp(bundle.orionScans || [])
  );
  return {
    primary: (bundle.missions || []).length,
    secondary: (bundle.scannedAnomalies || []).length,
    tertiary: (bundle.orionScans || []).length,
    maxTs,
  };
}

// ============================================================================
// BACKGROUND COLD R2 COMPACTION (Race-free via R2 Conditional ETag)
// ============================================================================

async function compactCategoryIfNeeded(
  env: any,
  userId: string,
  universeId: string,
  playerId: string,
  category: SyncCategory,
  force = false
): Promise<void> {
  try {
    const syncDb = getSyncDb(env);
    const catRow: any = await syncDb
      .prepare(
        `SELECT head_seq, compacted_seq, hot_delta_count, hot_bytes, snapshot_bytes, snapshot_etag
         FROM cloud_sync_categories
         WHERE user_id = ? AND universe_id = ? AND player_id = ? AND category = ?`
      )
      .bind(userId, universeId, playerId, category)
      .first();

    if (!catRow || catRow.head_seq <= catRow.compacted_seq) return;
    if (
      !force &&
      catRow.hot_delta_count < DELTA_COMPACT_COUNT_THRESHOLD &&
      catRow.hot_bytes < getCompactionByteThreshold(Number(catRow.snapshot_bytes || 0))
    ) {
      return;
    }

    const targetSeq = Number(catRow.head_seq);
    const startAfterSeq = Number(catRow.compacted_seq);

    const deltasRes = await syncDb
      .prepare(
        `SELECT seq, payload_gz
         FROM cloud_sync_deltas
         WHERE user_id = ? AND universe_id = ? AND player_id = ? AND category = ? AND seq > ? AND seq <= ?
         ORDER BY seq ASC`
      )
      .bind(userId, universeId, playerId, category, startAfterSeq, targetSeq)
      .all();

    const deltaRows = deltasRes?.results || [];
    if (deltaRows.length === 0) return;

    const r2Key = getR2Key(userId, universeId, playerId, category);
    const existingObj = await env.VAULT_BUCKET.get(r2Key);

    let counts: { primary: number; secondary: number; tertiary: number; maxTs: number };
    let compactedGz: Uint8Array;

    if (category !== 'anomalies') {
      const deltaArrays: Array<SyncExpedition[] | SyncDiscovery[] | SyncCombatReport[] | SyncDebrisHarvest[]> = [];
      for (const row of deltaRows as any[]) {
        deltaArrays.push(await decodeDeltaRow(category, row.payload_gz));
      }
      const res = await compactArraySnapshotFromR2(
        category,
        existingObj?.body ?? null,
        deltaArrays,
        universeId,
        MAX_SNAPSHOT_UNCOMPRESSED_BYTES
      );
      compactedGz = res.compactedGz;
      counts = { primary: res.count, secondary: 0, tertiary: 0, maxTs: res.maxTs };
    } else {
      let baseData: any = { missions: [], scannedAnomalies: [], orionScans: [] };
      if (existingObj) {
        const compressedBytes = new Uint8Array(await existingObj.arrayBuffer());
        baseData = await gunzipJsonWithLimit(compressedBytes, MAX_SNAPSHOT_UNCOMPRESSED_BYTES);
      }

      let merged = baseData;
      for (const row of deltaRows as any[]) {
        const decoded = await decodeDeltaRow(category, row.payload_gz);
        merged = mergeCategoryData(category, merged, decoded, universeId);
      }

      counts = countCategoryRecords(category, merged);
      compactedGz = await gzipJson(merged);
    }

    // Conditional write guarantees concurrent compactions can never clobber each other
    const putOpts: R2PutOptions = existingObj
      ? {
          onlyIf: { etagMatches: existingObj.etag },
          httpMetadata: { contentType: 'application/gzip' },
          customMetadata: { compactedSeq: String(targetSeq) },
        }
      : {
          onlyIf: { etagDoesNotMatch: '*' },
          httpMetadata: { contentType: 'application/gzip' },
          customMetadata: { compactedSeq: String(targetSeq) },
        };

    const putRes = await env.VAULT_BUCKET.put(r2Key, compactedGz, putOpts);
    if (!putRes) {
      // Another worker won the compaction race — abort safely without deleting any deltas
      console.log(`[CloudSync] Conditional R2 put skipped (race lost) for ${r2Key}`);
      return;
    }

    const now = Date.now();
    await syncDb.batch([
      syncDb
        .prepare(
          `DELETE FROM cloud_sync_deltas
           WHERE user_id = ? AND universe_id = ? AND player_id = ? AND category = ? AND seq <= ?`
        )
        .bind(userId, universeId, playerId, category, targetSeq),
      syncDb
        .prepare(
          `UPDATE cloud_sync_categories
           SET compacted_seq = MAX(compacted_seq, ?),
               record_count = ?,
               secondary_count = ?,
               tertiary_count = ?,
               snapshot_etag = ?,
               snapshot_bytes = ?,
               max_record_ts = MAX(max_record_ts, ?),
               hot_delta_count = MAX(0, head_seq - MAX(compacted_seq, ?)),
               hot_bytes = COALESCE(
                 (SELECT SUM(byte_size) FROM cloud_sync_deltas
                  WHERE user_id = ? AND universe_id = ? AND player_id = ? AND category = ? AND seq > MAX(compacted_seq, ?)),
                 0
               ),
               updated_at = ?
           WHERE user_id = ? AND universe_id = ? AND player_id = ? AND category = ?`
        )
        .bind(
          targetSeq,
          counts.primary,
          counts.secondary,
          counts.tertiary,
          putRes.etag,
          compactedGz.byteLength,
          counts.maxTs,
          targetSeq,
          userId,
          universeId,
          playerId,
          category,
          targetSeq,
          now,
          userId,
          universeId,
          playerId,
          category
        ),
    ]);
  } catch (err) {
    console.error(`[CloudSync] Compaction error (${universeId}/${playerId}/${category}):`, err);
  }
}

// ============================================================================
// PUSH VALIDATION SCHEMA
// ============================================================================

const PushBodySchema = z.object({
  universeId: z.string().min(3).max(64),
  universeName: z.string().max(64).optional(),
  playerId: z.string().min(1).max(20),
  playerName: z.string().max(64).optional(),
  mode: z.enum(['delta', 'bootstrap']).default('delta'),
  bootstrapFinal: z.boolean().optional(),
  bootstrapFinalCategories: z.array(z.enum(['expeditions', 'discoveries', 'anomalies', 'combats', 'debris'])).optional(),
  knownSeqs: z
    .object({
      expeditions: z.number().int().min(0).optional(),
      discoveries: z.number().int().min(0).optional(),
      anomalies: z.number().int().min(0).optional(),
      combats: z.number().int().min(0).optional(),
      debris: z.number().int().min(0).optional(),
    })
    .optional(),
  totalCounts: z
    .object({
      expeditions: z.number().int().min(0).optional(),
      discoveries: z.number().int().min(0).optional(),
      anomalies: z.number().int().min(0).optional(),
      combats: z.number().int().min(0).optional(),
      debris: z.number().int().min(0).optional(),
      scannedAnomalies: z.number().int().min(0).optional(),
      orionScans: z.number().int().min(0).optional(),
    })
    .optional(),
  categories: z.object({
    expeditions: z.array(z.any()).max(4000).optional(),
    discoveries: z.array(z.any()).max(4000).optional(),
    combats: z.array(z.any()).max(4000).optional(),
    debris: z.array(z.any()).max(4000).optional(),
    anomalies: z
      .object({
        missions: z.array(z.any()).max(2000).optional(),
        scannedAnomalies: z.array(z.any()).max(5000).optional(),
        orionScans: z.array(z.any()).max(5000).optional(),
      })
      .optional(),
  }),
});

// ============================================================================
// HANDLER 1: GET /api/v2/cloud-sync/status
// ============================================================================

export async function handleCloudSyncStatus(req: Request, env: any) {
  if (!isCloudSyncEnabled(env)) {
    return json({ error: 'Nexus Cloud Sync is currently disabled.' }, { status: 503 });
  }
  const auth = await authenticateCloudRequest(req, env);
  if (!auth) {
    return json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (!(await checkEdgeRateLimit(env?.SYNC_READ_LIMITER, `status:${auth.userId}`))) {
    return json(
      { error: 'Too many status checks. Please slow down.', errorCode: 'RATE_LIMITED', retryAfterSec: 60 },
      { status: 429, headers: { 'Retry-After': '60' } }
    );
  }

  try {
    const syncDb = getSyncDb(env);
    const [vaultState, batchRes] = await Promise.all([
      getUserVaultState(env.DB, auth.userId),
      syncDb.batch([
        syncDb
          .prepare(
            `SELECT universe_id, universe_name, player_id, player_name, created_at, updated_at
             FROM cloud_sync_accounts
             WHERE user_id = ?
             ORDER BY updated_at DESC`
          )
          .bind(auth.userId),
        syncDb
          .prepare(
            `SELECT universe_id, player_id, category, head_seq, compacted_seq, record_count,
                    secondary_count, tertiary_count, hot_delta_count, hot_bytes, snapshot_etag, snapshot_bytes,
                    max_record_ts, updated_at, enc_version
             FROM cloud_sync_categories
             WHERE user_id = ?`
          )
          .bind(auth.userId),
      ]),
    ]);
    const [accRes, catRes] = batchRes;
    const encryptionVersion = vaultState?.encryptionVersion || 0;
    const vaultEpoch = vaultState?.vaultEpoch || 1;
    const wrappedVmk = vaultState?.wrappedVmk || null;
    const legacyV0Allowed = isLegacyV0Allowed(env);

    // Always surface HTTP 426 to legacy v1.3.5 clients once vault is E2EE v1 (no If-None-Match drift)
    if (encryptionVersion === 1 && !isE2eeClientRequest(req)) {
      return e2eeClientMismatchResponse(req);
    }

    const accountsRaw = (accRes?.results || []) as any[];
    const catsRaw = (catRes?.results || []) as any[];

    const catByAcc = new Map<string, Record<string, any>>();
    let totalStorageBytes = 0;

    for (const c of catsRaw) {
      const key = `${c.universe_id}:${c.player_id}`;
      const bucket = catByAcc.get(key) || {};
      const hotBytes = Number(c.hot_bytes || 0);
      const snapshotBytes = Number(c.snapshot_bytes || 0);
      const bytes = hotBytes + snapshotBytes;
      const hotDeltaCount = Number(c.hot_delta_count || 0);
      const encVer = Number(c.enc_version || 0);
      totalStorageBytes += bytes;
      bucket[c.category] = {
        headSeq: Number(c.head_seq || 0),
        compactedSeq: Number(c.compacted_seq || 0),
        recordCount: Number(c.record_count || 0),
        secondaryCount: Number(c.secondary_count || 0),
        tertiaryCount: Number(c.tertiary_count || 0),
        hotDeltaCount,
        snapshotEtag: c.snapshot_etag || null,
        storageBytes: bytes,
        maxRecordTs: Number(c.max_record_ts || 0),
        updatedAt: Number(c.updated_at || 0),
        encVersion: encVer,
        compactionNeeded:
          encVer === 1 &&
          Number(c.head_seq || 0) > Number(c.compacted_seq || 0) &&
          (hotDeltaCount >= DELTA_COMPACT_COUNT_THRESHOLD || hotBytes >= getCompactionByteThreshold(snapshotBytes)),
      };
      catByAcc.set(key, bucket);
    }

    const accounts = accountsRaw
      .map((a) => {
        const categories = catByAcc.get(`${a.universe_id}:${a.player_id}`) || {};
        const maxCatUpdatedAt = SYNC_CATEGORIES.reduce(
          (mx, cat) => Math.max(mx, Number(categories[cat]?.updatedAt || 0)),
          0
        );
        return {
          universeId: a.universe_id,
          universeName: a.universe_name || a.universe_id,
          playerId: a.player_id,
          playerName: a.player_name || 'Commander',
          createdAt: Number(a.created_at || 0),
          updatedAt: Math.max(Number(a.updated_at || 0), maxCatUpdatedAt),
          categories,
        };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);

    // Lightweight ETag from sequence & timestamp tuple so unchanged clients get fast 304s
    const etagSource = accounts
      .map((a) =>
        `${a.universeId}:${a.playerId}:${a.updatedAt}:` +
        SYNC_CATEGORIES.map((cat) => a.categories[cat]?.headSeq || 0).join(',')
      )
      .join('|');
    const etag = `"sync-e${encryptionVersion}-${vaultEpoch}-${accounts.length}-${etagSource.length}-${totalStorageBytes}-${etagSource.slice(0, 64)}"`;

    const ifNoneMatch = req.headers.get('If-None-Match');
    if (ifNoneMatch && ifNoneMatch === etag) {
      return new Response(null, { status: 304, headers: { ETag: etag } });
    }

    return json(
      {
        serverTime: Date.now(),
        e2ee: {
          encryptionVersion,
          vaultEpoch,
          wrappedVmk,
          legacyV0Allowed,
        },
        quotas: {
          maxAccounts: MAX_ACCOUNTS_PER_USER,
          usedAccounts: accounts.length,
          maxStorageBytes: MAX_USER_STORAGE_BYTES,
          usedStorageBytes: totalStorageBytes,
        },
        accounts,
      },
      { headers: { ETag: etag, 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    console.error('[CloudSync] status error:', err);
    return json({ error: 'Failed to load cloud sync status' }, { status: 500 });
  }
}

// ============================================================================
// HANDLER 2: POST /api/v2/cloud-sync/push
// ============================================================================

export async function handleCloudSyncPush(req: Request, env: any, ctx: ExecutionContext) {
  if (!isCloudSyncEnabled(env)) {
    return json({ error: 'Nexus Cloud Sync is currently disabled.' }, { status: 503 });
  }
  const auth = await authenticateCloudRequest(req, env);
  if (!auth) {
    return json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const isGzip = (req.headers.get('Content-Encoding') || '').toLowerCase().includes('gzip');
    let rawBytes: Uint8Array;
    try {
      rawBytes = await readBoundedRequestBytes(req, MAX_COMPRESSED_BOOTSTRAP_BYTES);
    } catch (err: any) {
      return json({ error: err?.message || 'Payload too large' }, { status: err?.status || 413 });
    }

    let parsedJson: any;
    try {
      if (isGzip) {
        parsedJson = await gunzipJsonWithLimit(rawBytes, MAX_UNCOMPRESSED_BYTES);
      } else {
        if (rawBytes.byteLength > MAX_COMPRESSED_BOOTSTRAP_BYTES) {
          return json({ error: 'Payload too large' }, { status: 413 });
        }
        parsedJson = JSON.parse(new TextDecoder().decode(rawBytes));
      }
    } catch (err: any) {
      return json({ error: err?.message || 'Malformed or oversized push payload' }, { status: 400 });
    }

    const validated = PushBodySchema.safeParse(parsedJson);
    if (!validated.success && parsedJson?.encVersion !== 1) {
      return json({ error: 'Invalid cloud sync push schema', details: validated.error.format() }, { status: 400 });
    }

    const vaultState = await getUserVaultState(env.DB, auth.userId);
    const userEncVersion = vaultState?.encryptionVersion || 0;
    const userVaultEpoch = vaultState?.vaultEpoch || 1;
    const isEncryptedPush = parsedJson?.encVersion === 1;

    if (userEncVersion === 1 && !isEncryptedPush) {
      return e2eeClientMismatchResponse(req);
    }
    if (userEncVersion === 0 && !isEncryptedPush && !isLegacyV0Allowed(env)) {
      return e2eeClientMismatchResponse(req);
    }
    if (isEncryptedPush && userEncVersion !== 1) {
      return json(
        { error: 'E2EE is not yet enabled on this account.', errorCode: 'E2EE_NOT_ENABLED' },
        { status: 409 }
      );
    }

    if (isEncryptedPush) {
      return handleEncryptedPushInternal(parsedJson, rawBytes.byteLength, auth, env, userVaultEpoch);
    }

    const body = validated.data!;
    if (body.mode === 'delta' && rawBytes.byteLength > MAX_COMPRESSED_DELTA_BYTES) {
      return json({ error: 'Delta push exceeds 2 MB compressed limit' }, { status: 413 });
    }

    const universeId = cleanUniverseIdStrict(body.universeId);
    const playerId = body.playerId.trim();
    if (!universeId) {
      return json({ error: 'Invalid universeId format' }, { status: 400 });
    }
    if (!isValidPlayerId(playerId)) {
      return json({ error: 'Invalid playerId format' }, { status: 400 });
    }

    const syncDb = getSyncDb(env);
    const now = Date.now();
    const dayKey = utcDayKey(now);

    // 1. Check daily push quota, account limit, total storage, and cooldowns
    const [usageRow, accountsCountRow, storageSumRow, existingAccRow, existingCatsRes] = await syncDb.batch([
      syncDb.prepare(`SELECT push_count FROM cloud_sync_usage WHERE user_id = ? AND day_key = ?`).bind(auth.userId, dayKey),
      syncDb.prepare(`SELECT COUNT(*) AS cnt FROM cloud_sync_accounts WHERE user_id = ?`).bind(auth.userId),
      syncDb
        .prepare(`SELECT COALESCE(SUM(hot_bytes + snapshot_bytes), 0) AS total_bytes FROM cloud_sync_categories WHERE user_id = ?`)
        .bind(auth.userId),
      syncDb
        .prepare(
          `SELECT player_id, player_name, universe_name
           FROM cloud_sync_accounts
           WHERE user_id = ? AND universe_id = ? AND player_id = ?`
        )
        .bind(auth.userId, universeId, playerId),
      syncDb
        .prepare(
          `SELECT category, head_seq, compacted_seq, record_count, secondary_count, tertiary_count,
                  hot_delta_count, hot_bytes, snapshot_bytes, max_record_ts, last_push_at
           FROM cloud_sync_categories
           WHERE user_id = ? AND universe_id = ? AND player_id = ?`
        )
        .bind(auth.userId, universeId, playerId),
    ]);

    const todayPushes = Number((usageRow?.results?.[0] as any)?.push_count || 0);
    if (todayPushes >= MAX_PUSHES_PER_DAY_PER_USER) {
      const utcNow = new Date(now);
      const nextMidnightMs = Date.UTC(
        utcNow.getUTCFullYear(),
        utcNow.getUTCMonth(),
        utcNow.getUTCDate() + 1,
        0,
        0,
        0
      );
      const retryAfterSec = Math.max(60, Math.ceil((nextMidnightMs - now) / 1000));
      return json(
        {
          error: 'Daily cloud sync push quota reached. Auto-sync will resume after UTC midnight.',
          errorCode: 'DAILY_QUOTA_EXCEEDED',
          retryAfterSec,
        },
        { status: 429, headers: { 'Retry-After': String(retryAfterSec) } }
      );
    }

    const existingAcc = existingAccRow?.results?.[0] as any;
    const isExistingAccount = Boolean(existingAcc);
    const currentAccountsCount = Number((accountsCountRow?.results?.[0] as any)?.cnt || 0);
    if (!isExistingAccount && currentAccountsCount >= MAX_ACCOUNTS_PER_USER) {
      return json(
        {
          error: `Account limit reached (max ${MAX_ACCOUNTS_PER_USER} OGame accounts per user).`,
          errorCode: 'ACCOUNT_LIMIT_REACHED',
        },
        { status: 400 }
      );
    }

    const totalStorageBytes = Number((storageSumRow?.results?.[0] as any)?.total_bytes || 0);
    if (totalStorageBytes >= MAX_USER_STORAGE_BYTES) {
      const maxMb = Math.round(MAX_USER_STORAGE_BYTES / (1024 * 1024));
      return json(
        {
          error: `Cloud storage quota reached (${maxMb} MB). Remove unused accounts to free space.`,
          errorCode: 'STORAGE_QUOTA_EXCEEDED',
        },
        { status: 413 }
      );
    }

    const catRowMap = new Map<SyncCategory, any>();
    let latestAccountPushAt = 0;
    for (const c of (existingCatsRes?.results || []) as any[]) {
      if (isValidSyncCategory(c.category)) {
        catRowMap.set(c.category, c);
        if (Number(c.last_push_at || 0) > latestAccountPushAt) {
          latestAccountPushAt = Number(c.last_push_at);
        }
      }
    }

    const requiredCooldown = body.mode === 'bootstrap' ? BOOTSTRAP_COOLDOWN_MS : DELTA_COOLDOWN_MS;
    const elapsed = now - latestAccountPushAt;
    if (latestAccountPushAt > 0 && elapsed < requiredCooldown) {
      const retryAfterSec = Math.ceil((requiredCooldown - elapsed) / 1000);
      return json(
        { error: 'Cooldown active', errorCode: 'COOLDOWN_ACTIVE', retryAfterSec },
        { status: 429, headers: { 'Retry-After': String(retryAfterSec) } }
      );
    }

    // Check whether another device already pushed newer seqs before this push
    let pullRecommended = false;
    for (const cat of SYNC_CATEGORIES) {
      const serverSeq = Number(catRowMap.get(cat)?.head_seq || 0);
      const clientKnown = body.knownSeqs?.[cat] ?? 0;
      if (serverSeq > clientKnown) {
        pullRecommended = true;
      }
    }

    // 2. Sanitize & compress each submitted category
    const sanitizedPayloads: Partial<Record<SyncCategory, { data: any; counts: ReturnType<typeof countCategoryRecords>; gzBytes: Uint8Array; b64: string }>> = {};

    if (body.categories.expeditions && body.categories.expeditions.length > 0) {
      const cleanExpos = body.categories.expeditions
        .map((r) => sanitizeExpedition(r, playerId, universeId))
        .filter((r): r is SyncExpedition => r !== null);
      if (cleanExpos.length > 0) {
        const gzBytes = await gzipJson(cleanExpos);
        sanitizedPayloads.expeditions = {
          data: cleanExpos,
          counts: countCategoryRecords('expeditions', cleanExpos),
          gzBytes,
          b64: bytesToBase64(gzBytes),
        };
      }
    }

    if (body.categories.discoveries && body.categories.discoveries.length > 0) {
      const cleanDiscs = body.categories.discoveries
        .map((r) => sanitizeDiscovery(r, playerId, universeId))
        .filter((r): r is SyncDiscovery => r !== null);
      if (cleanDiscs.length > 0) {
        const gzBytes = await gzipJson(cleanDiscs);
        sanitizedPayloads.discoveries = {
          data: cleanDiscs,
          counts: countCategoryRecords('discoveries', cleanDiscs),
          gzBytes,
          b64: bytesToBase64(gzBytes),
        };
      }
    }

    if (body.categories.anomalies) {
      const a = body.categories.anomalies;
      const missions = (a.missions || [])
        .map((r) => sanitizeAnomalyMission(r, playerId, universeId))
        .filter((r): r is NonNullable<typeof r> => r !== null);
      const scannedAnomalies = (a.scannedAnomalies || [])
        .map((r) => sanitizeScannedAnomaly(r, playerId, universeId))
        .filter((r): r is NonNullable<typeof r> => r !== null);
      const orionScans = (a.orionScans || [])
        .map((r) => sanitizeOrionScanLog(r, playerId, universeId))
        .filter((r): r is NonNullable<typeof r> => r !== null);

      if (missions.length > 0 || scannedAnomalies.length > 0 || orionScans.length > 0) {
        const bundle: SyncAnomaliesBundle = { missions, scannedAnomalies, orionScans };
        const gzBytes = await gzipJson(bundle);
        sanitizedPayloads.anomalies = {
          data: bundle,
          counts: countCategoryRecords('anomalies', bundle),
          gzBytes,
          b64: bytesToBase64(gzBytes),
        };
      }
    }

    if (body.categories.combats && body.categories.combats.length > 0) {
      const cleanCombats = body.categories.combats
        .map((r) => sanitizeCombatReport(r, playerId, universeId))
        .filter((r): r is SyncCombatReport => r !== null);
      if (cleanCombats.length > 0) {
        const gzBytes = await gzipJson(cleanCombats);
        sanitizedPayloads.combats = {
          data: cleanCombats,
          counts: countCategoryRecords('combats', cleanCombats),
          gzBytes,
          b64: bytesToBase64(gzBytes),
        };
      }
    }

    if (body.categories.debris && body.categories.debris.length > 0) {
      const cleanDebris = body.categories.debris
        .map((r) => sanitizeDebrisHarvest(r, playerId, universeId))
        .filter((r): r is SyncDebrisHarvest => r !== null);
      if (cleanDebris.length > 0) {
        const gzBytes = await gzipJson(cleanDebris);
        sanitizedPayloads.debris = {
          data: cleanDebris,
          counts: countCategoryRecords('debris', cleanDebris),
          gzBytes,
          b64: bytesToBase64(gzBytes),
        };
      }
    }

    const pushedCategories = Object.keys(sanitizedPayloads) as SyncCategory[];

    // Ensure account header row exists/updates cleanly
    const cleanPlayerName = (body.playerName || 'Commander').trim().slice(0, 64);
    const cleanUniverseName = (body.universeName || universeId).trim().slice(0, 64);

    if (pushedCategories.length === 0) {
      return json({
        pushed: [],
        pullRecommended,
        categories: Object.fromEntries(
          SYNC_CATEGORIES.map((c) => {
            const row = catRowMap.get(c);
            return [
              c,
              row
                ? {
                    headSeq: Number(row.head_seq),
                    compactedSeq: Number(row.compacted_seq),
                    recordCount: Number(row.record_count),
                  }
                : { headSeq: 0, compactedSeq: 0, recordCount: 0 },
            ];
          })
        ),
      });
    }

    // 3. Increment daily usage counter; upsert account metadata ONLY if new or display name changed
    const accountMetaChanged =
      !existingAcc ||
      (cleanPlayerName && existingAcc.player_name !== cleanPlayerName) ||
      (cleanUniverseName && existingAcc.universe_name !== cleanUniverseName);

    const usageStmt = syncDb
      .prepare(
        `INSERT INTO cloud_sync_usage (user_id, day_key, push_count) VALUES (?, ?, 1)
         ON CONFLICT(user_id, day_key) DO UPDATE SET push_count = push_count + 1`
      )
      .bind(auth.userId, dayKey);

    if (accountMetaChanged) {
      await syncDb.batch([
        syncDb
          .prepare(
            `INSERT INTO cloud_sync_accounts (user_id, universe_id, player_id, player_name, universe_name, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(user_id, universe_id, player_id) DO UPDATE SET
               player_name = COALESCE(NULLIF(excluded.player_name, ''), cloud_sync_accounts.player_name),
               universe_name = COALESCE(NULLIF(excluded.universe_name, ''), cloud_sync_accounts.universe_name),
               updated_at = excluded.updated_at`
          )
          .bind(auth.userId, universeId, playerId, cleanPlayerName, cleanUniverseName, now, now),
        usageStmt,
      ]);
    } else {
      await usageStmt.run();
    }

    // 4. Atomic CAS append per category (attempt 0 reuses Step 1 snapshot, saving a D1 read)
    const updatedSeqs: Record<string, { headSeq: number; compactedSeq: number; recordCount: number }> = {};
    const categoriesToCompact: Array<{ cat: SyncCategory; force: boolean }> = [];
    const finalCatSet = new Set<SyncCategory>(body.bootstrapFinalCategories || []);

    for (const cat of pushedCategories) {
      const payload = sanitizedPayloads[cat]!;
      let appended = false;

      for (let attempt = 0; attempt < 3; attempt++) {
        const currentRow: any =
          attempt === 0
            ? catRowMap.get(cat) || null
            : await syncDb
                .prepare(
                  `SELECT head_seq, compacted_seq, record_count, secondary_count, tertiary_count,
                          hot_delta_count, hot_bytes, snapshot_bytes, max_record_ts
                   FROM cloud_sync_categories
                   WHERE user_id = ? AND universe_id = ? AND player_id = ? AND category = ?`
                )
                .bind(auth.userId, universeId, playerId, cat)
                .first();

        const prevHeadSeq = Number(currentRow?.head_seq || 0);
        const nextSeq = prevHeadSeq + 1;
        const deltaBytes = payload.gzBytes.byteLength;
        const deltaRecordTotal = payload.counts.primary + payload.counts.secondary + payload.counts.tertiary;
        const estPrimary = Math.max(
          Number(currentRow?.record_count || 0),
          body.totalCounts?.[cat] ?? 0,
          payload.counts.primary
        );
        const estSecondary = Math.max(
          Number(currentRow?.secondary_count || 0),
          cat === 'anomalies' ? body.totalCounts?.scannedAnomalies ?? 0 : 0,
          payload.counts.secondary
        );
        const estTertiary = Math.max(
          Number(currentRow?.tertiary_count || 0),
          cat === 'anomalies' ? body.totalCounts?.orionScans ?? 0 : 0,
          payload.counts.tertiary
        );
        const nextMaxTs = Math.max(Number(currentRow?.max_record_ts || 0), payload.counts.maxTs);

        if (!currentRow) {
          try {
            await syncDb.batch([
              syncDb
                .prepare(
                  `INSERT INTO cloud_sync_categories
                   (user_id, universe_id, player_id, category, head_seq, compacted_seq, record_count,
                    secondary_count, tertiary_count, hot_delta_count, hot_bytes, snapshot_bytes,
                    max_record_ts, last_push_at, updated_at)
                   VALUES (?, ?, ?, ?, 1, 0, ?, ?, ?, 1, ?, 0, ?, ?, ?)`
                )
                .bind(
                  auth.userId,
                  universeId,
                  playerId,
                  cat,
                  estPrimary,
                  estSecondary,
                  estTertiary,
                  deltaBytes,
                  nextMaxTs,
                  now,
                  now
                ),
              syncDb
                .prepare(
                  `INSERT INTO cloud_sync_deltas
                   (user_id, universe_id, player_id, category, seq, payload_gz, record_count, byte_size, created_at)
                   VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)`
                )
                .bind(auth.userId, universeId, playerId, cat, payload.b64, deltaRecordTotal, deltaBytes, now),
            ]);

            updatedSeqs[cat] = { headSeq: 1, compactedSeq: 0, recordCount: estPrimary };
            const isCatFinal = Boolean(body.bootstrapFinal || finalCatSet.has(cat));
            if (isCatFinal || deltaBytes >= getCompactionByteThreshold(0)) {
              categoriesToCompact.push({ cat, force: isCatFinal });
            }
            appended = true;
            break;
          } catch {
            // Lost initial insert race — retry with read
            continue;
          }
        } else {
          // Existing category row: conditional update on head_seq
          const casRes = await syncDb
            .prepare(
              `UPDATE cloud_sync_categories
               SET head_seq = ?,
                   record_count = ?,
                   secondary_count = ?,
                   tertiary_count = ?,
                   hot_delta_count = hot_delta_count + 1,
                   hot_bytes = hot_bytes + ?,
                   max_record_ts = ?,
                   last_push_at = ?,
                   updated_at = ?
               WHERE user_id = ? AND universe_id = ? AND player_id = ? AND category = ? AND head_seq = ?`
            )
            .bind(
              nextSeq,
              estPrimary,
              estSecondary,
              estTertiary,
              deltaBytes,
              nextMaxTs,
              now,
              now,
              auth.userId,
              universeId,
              playerId,
              cat,
              prevHeadSeq
            )
            .run();

          if (!casRes?.meta?.changes) {
            // Concurrent push incremented head_seq — retry CAS
            pullRecommended = true;
            continue;
          }

          await syncDb
            .prepare(
              `INSERT INTO cloud_sync_deltas
               (user_id, universe_id, player_id, category, seq, payload_gz, record_count, byte_size, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .bind(auth.userId, universeId, playerId, cat, nextSeq, payload.b64, deltaRecordTotal, deltaBytes, now)
            .run();

          const newHotCount = Number(currentRow.hot_delta_count || 0) + 1;
          const newHotBytes = Number(currentRow.hot_bytes || 0) + deltaBytes;
          const adaptiveThreshold = getCompactionByteThreshold(Number(currentRow.snapshot_bytes || 0));
          const isCatFinal = Boolean(body.bootstrapFinal || finalCatSet.has(cat));
          if (
            isCatFinal ||
            newHotCount >= DELTA_COMPACT_COUNT_THRESHOLD ||
            newHotBytes >= adaptiveThreshold
          ) {
            categoriesToCompact.push({ cat, force: isCatFinal });
          }

          updatedSeqs[cat] = {
            headSeq: nextSeq,
            compactedSeq: Number(currentRow.compacted_seq || 0),
            recordCount: estPrimary,
          };
          appended = true;
          break;
        }
      }

      if (!appended) {
        return json({ error: `Concurrent push conflict on ${cat}; retry shortly` }, { status: 409 });
      }
    }

    // Also force-compact any shorter categories from earlier chunks when final bootstrap chunk finishes
    if (body.bootstrapFinal) {
      for (const c of SYNC_CATEGORIES) {
        const alreadyQueued = categoriesToCompact.some((x) => x.cat === c);
        if (!alreadyQueued && catRowMap.get(c) && Number(catRowMap.get(c).hot_delta_count || 0) > 0) {
          categoriesToCompact.push({ cat: c, force: true });
        }
      }
    }

    // Trigger asynchronous R2 compaction in waitUntil (0 latency impact on client!)
    if (categoriesToCompact.length > 0) {
      ctx.waitUntil(
        Promise.allSettled(
          categoriesToCompact.map(({ cat, force }) =>
            compactCategoryIfNeeded(env, auth.userId, universeId, playerId, cat, force)
          )
        )
      );
    }

    return json({
      pushed: pushedCategories,
      pullRecommended,
      categories: updatedSeqs,
    });
  } catch (err) {
    console.error('[CloudSync] push error:', err);
    return json({ error: 'Cloud sync push failed' }, { status: 500 });
  }
}

// ============================================================================
// HANDLER 3: GET /api/v2/cloud-sync/pull
// ============================================================================

export async function handleCloudSyncPull(req: Request, env: any) {
  if (!isCloudSyncEnabled(env)) {
    return json({ error: 'Nexus Cloud Sync is currently disabled.' }, { status: 503 });
  }
  const auth = await authenticateCloudRequest(req, env);
  if (!auth) {
    return json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (!(await checkEdgeRateLimit(env?.SYNC_READ_LIMITER, `pull:${auth.userId}`))) {
    return json(
      { error: 'Too many pull requests. Please wait a minute.', errorCode: 'RATE_LIMITED', retryAfterSec: 60 },
      { status: 429, headers: { 'Retry-After': '60' } }
    );
  }

  try {
    const url = new URL(req.url);
    const universeId = cleanUniverseIdStrict(url.searchParams.get('universe'));
    const playerId = (url.searchParams.get('playerId') || '').trim();
    const wantsEncrypted = url.searchParams.get('enc') === '1';

    if (!universeId) {
      return json({ error: 'Invalid universe query parameter' }, { status: 400 });
    }
    if (!isValidPlayerId(playerId)) {
      return json({ error: 'Invalid playerId query parameter' }, { status: 400 });
    }

    const vaultState = await getUserVaultState(env.DB, auth.userId);
    const userEncVersion = vaultState?.encryptionVersion || 0;
    const userVaultEpoch = vaultState?.vaultEpoch || 1;
    if (userEncVersion === 1 && !wantsEncrypted) {
      return e2eeClientMismatchResponse(req);
    }
    if (userEncVersion === 0 && !wantsEncrypted && !isLegacyV0Allowed(env)) {
      return e2eeClientMismatchResponse(req);
    }

    const catsParam = url.searchParams.get('categories');
    const requestedCats: SyncCategory[] = catsParam
      ? catsParam
          .split(',')
          .map((c) => c.trim())
          .filter(isValidSyncCategory)
      : [...SYNC_CATEGORIES];

    if (requestedCats.length === 0) {
      return json({ error: 'No valid categories requested' }, { status: 400 });
    }

    let afterSeqs: Partial<Record<SyncCategory, number>> = {};
    const afterRaw = url.searchParams.get('afterSeqs');
    if (afterRaw) {
      try {
        const parsed = JSON.parse(afterRaw);
        for (const cat of SYNC_CATEGORIES) {
          const val = Number(parsed?.[cat]);
          if (Number.isInteger(val) && val >= 0) afterSeqs[cat] = val;
        }
      } catch {
        return json({ error: 'Invalid afterSeqs JSON' }, { status: 400 });
      }
    }

    const syncDb = getSyncDb(env);
    const [accRow, catRes] = await syncDb.batch([
      syncDb
        .prepare(
          `SELECT universe_id, universe_name, player_id, player_name, updated_at
           FROM cloud_sync_accounts
           WHERE user_id = ? AND universe_id = ? AND player_id = ?`
        )
        .bind(auth.userId, universeId, playerId),
      syncDb
        .prepare(
          `SELECT category, head_seq, compacted_seq, record_count, secondary_count, tertiary_count
           FROM cloud_sync_categories
           WHERE user_id = ? AND universe_id = ? AND player_id = ?`
        )
        .bind(auth.userId, universeId, playerId),
    ]);

    const accountInfo = accRow?.results?.[0] as any;
    const catMap = new Map<string, any>();
    for (const c of (catRes?.results || []) as any[]) {
      catMap.set(c.category, c);
    }

    const resultCategories: Record<string, any> = {};

    for (const cat of requestedCats) {
      const catRow = catMap.get(cat);
      if (!catRow || Number(catRow.head_seq || 0) === 0) {
        resultCategories[cat] = { upToDate: true, mode: 'none', headSeq: 0, compactedSeq: 0 };
        continue;
      }

      const headSeq = Number(catRow.head_seq);
      const compactedSeq = Number(catRow.compacted_seq || 0);
      const afterSeq = afterSeqs[cat] ?? 0;

      if (afterSeq >= headSeq) {
        resultCategories[cat] = { upToDate: true, mode: 'none', headSeq, compactedSeq };
        continue;
      }

      // E2EE v1: return raw opaque ciphertext deltas; client decrypts & merges locally
      if (userEncVersion === 1) {
        if (compactedSeq > 0 && afterSeq < compactedSeq) {
          resultCategories[cat] = {
            upToDate: false,
            mode: 'needs_snapshot',
            encVersion: 1,
            vaultEpoch: userVaultEpoch,
            headSeq,
            compactedSeq,
          };
          continue;
        }
        const deltasRes = await syncDb
          .prepare(
            `SELECT seq, payload_gz, enc_iv
             FROM cloud_sync_deltas
             WHERE user_id = ? AND universe_id = ? AND player_id = ? AND category = ? AND seq > ? AND enc_version = 1
             ORDER BY seq ASC`
          )
          .bind(auth.userId, universeId, playerId, cat, afterSeq)
          .all();
        const deltas = ((deltasRes?.results || []) as any[]).map((r) => ({
          seq: Number(r.seq),
          ctB64: String(r.payload_gz || ''),
          ivB64: String(r.enc_iv || ''),
        }));
        const maxDeliveredSeq = deltas.reduce((mx, d) => Math.max(mx, d.seq), afterSeq);
        resultCategories[cat] = {
          upToDate: false,
          mode: 'delta',
          encVersion: 1,
          vaultEpoch: userVaultEpoch,
          headSeq: Math.max(headSeq, maxDeliveredSeq),
          compactedSeq,
          deltas,
        };
        continue;
      }

      // Need Cold R2 Snapshot only if client is behind compactedSeq
      let baseData: any = cat === 'anomalies' ? { missions: [], scannedAnomalies: [], orionScans: [] } : [];
      let deltaLowerBound = afterSeq;
      let pullMode: 'delta' | 'full' = 'delta';

      if (compactedSeq > 0 && afterSeq < compactedSeq) {
        if (url.searchParams.get('deferSnapshot') === '1') {
          resultCategories[cat] = {
            upToDate: false,
            mode: 'needs_snapshot',
            headSeq,
            compactedSeq,
          };
          continue;
        }
        pullMode = 'full';
        const r2Obj = await env.VAULT_BUCKET.get(getR2Key(auth.userId, universeId, playerId, cat));
        if (r2Obj) {
          const bytes = new Uint8Array(await r2Obj.arrayBuffer());
          baseData = await gunzipJsonWithLimit(bytes, MAX_SNAPSHOT_UNCOMPRESSED_BYTES);
        }
        deltaLowerBound = compactedSeq;
      }

      const deltasRes = await syncDb
        .prepare(
          `SELECT seq, payload_gz
           FROM cloud_sync_deltas
           WHERE user_id = ? AND universe_id = ? AND player_id = ? AND category = ? AND seq > ?
           ORDER BY seq ASC`
        )
        .bind(auth.userId, universeId, playerId, cat, deltaLowerBound)
        .all();

      let merged = baseData;
      let maxDeliveredSeq = pullMode === 'full' ? compactedSeq : afterSeq;
      for (const row of (deltasRes?.results || []) as any[]) {
        const decoded = await decodeDeltaRow(cat, row.payload_gz);
        merged = mergeCategoryData(cat, merged, decoded, universeId);
        if (Number(row.seq) > maxDeliveredSeq) maxDeliveredSeq = Number(row.seq);
      }

      resultCategories[cat] = {
        upToDate: false,
        mode: pullMode,
        headSeq: Math.max(headSeq, maxDeliveredSeq),
        compactedSeq,
        data: merged,
      };
    }

    return json({
      encVersion: userEncVersion,
      vaultEpoch: userVaultEpoch,
      account: accountInfo
        ? {
            universeId: accountInfo.universe_id,
            universeName: accountInfo.universe_name || accountInfo.universe_id,
            playerId: accountInfo.player_id,
            playerName: accountInfo.player_name || 'Commander',
          }
        : { universeId, universeName: universeId, playerId, playerName: 'Commander' },
      categories: resultCategories,
    });
  } catch (err) {
    console.error('[CloudSync] pull error:', err);
    return json({ error: 'Cloud sync pull failed' }, { status: 500 });
  }
}

// ============================================================================
// HANDLER 3B: GET /api/v2/cloud-sync/pull-snapshot
// Zero-copy pre-gzipped R2 snapshot passthrough (0 Worker CPU/RAM decompression)
// ============================================================================

function normalizeEtag(raw: string | null | undefined): string {
  return String(raw || '').trim().replace(/^W\//i, '').replace(/^"(.*)"$/, '$1');
}

export async function handleCloudSyncPullSnapshot(req: Request, env: any, ctx?: ExecutionContext) {
  if (!isCloudSyncEnabled(env)) {
    return json({ error: 'Nexus Cloud Sync is currently disabled.' }, { status: 503 });
  }
  const auth = await authenticateCloudRequest(req, env);
  if (!auth) {
    return json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (!(await checkEdgeRateLimit(env?.SYNC_SNAPSHOT_LIMITER, `snap:${auth.userId}`))) {
    return json(
      { error: 'Too many snapshot downloads. Please wait a minute.', errorCode: 'RATE_LIMITED', retryAfterSec: 60 },
      { status: 429, headers: { 'Retry-After': '60' } }
    );
  }

  try {
    const url = new URL(req.url);
    const universeId = cleanUniverseIdStrict(url.searchParams.get('universe'));
    const playerId = (url.searchParams.get('playerId') || '').trim();
    const category = (url.searchParams.get('category') || '').trim();
    const wantsEncrypted = url.searchParams.get('enc') === '1';

    if (!universeId) {
      return json({ error: 'Invalid universe query parameter' }, { status: 400 });
    }
    if (!isValidPlayerId(playerId)) {
      return json({ error: 'Invalid playerId query parameter' }, { status: 400 });
    }
    if (!isValidSyncCategory(category)) {
      return json({ error: 'Invalid category query parameter' }, { status: 400 });
    }

    const vaultState = await getUserVaultState(env.DB, auth.userId);
    const userEncVersion = vaultState?.encryptionVersion || 0;
    const userVaultEpoch = vaultState?.vaultEpoch || 1;
    if (userEncVersion === 1 && !wantsEncrypted) {
      return e2eeClientMismatchResponse(req);
    }
    if (userEncVersion === 0 && !wantsEncrypted && !isLegacyV0Allowed(env)) {
      return e2eeClientMismatchResponse(req);
    }

    const syncDb = getSyncDb(env);
    const now = Date.now();
    const dayKey = utcDayKey(now);

    const [catBatch, usageBatch] = await syncDb.batch([
      syncDb
        .prepare(
          `SELECT head_seq, compacted_seq, snapshot_etag, snapshot_iv, enc_version
           FROM cloud_sync_categories
           WHERE user_id = ? AND universe_id = ? AND player_id = ? AND category = ?`
        )
        .bind(auth.userId, universeId, playerId, category),
      syncDb
        .prepare(`SELECT snapshot_pull_count FROM cloud_sync_usage WHERE user_id = ? AND day_key = ?`)
        .bind(auth.userId, dayKey),
    ]);

    let catRow: any = catBatch?.results?.[0] || null;
    const reqIfNoneMatch = normalizeEtag(req.headers.get('If-None-Match'));
    const dbSnapshotEtag = normalizeEtag(catRow?.snapshot_etag);
    if (reqIfNoneMatch && dbSnapshotEtag && reqIfNoneMatch === dbSnapshotEtag) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: catRow.snapshot_etag,
          'Cache-Control': 'private, no-store',
          'Access-Control-Allow-Origin': '*',
        },
      });
    }

    const todaySnapshotPulls = Number((usageBatch?.results?.[0] as any)?.snapshot_pull_count || 0);
    if (todaySnapshotPulls >= MAX_SNAPSHOT_PULLS_PER_DAY_PER_USER) {
      const utcNow = new Date(now);
      const nextMidnightMs = Date.UTC(
        utcNow.getUTCFullYear(),
        utcNow.getUTCMonth(),
        utcNow.getUTCDate() + 1,
        0,
        0,
        0
      );
      const retryAfterSec = Math.max(60, Math.ceil((nextMidnightMs - now) / 1000));
      return json(
        {
          error: 'Daily snapshot download limit reached. Full restores resume after UTC midnight.',
          errorCode: 'DAILY_READ_QUOTA_EXCEEDED',
          retryAfterSec,
        },
        { status: 429, headers: { 'Retry-After': String(retryAfterSec) } }
      );
    }

    const r2Key =
      userEncVersion === 1
        ? getEncryptedR2Key(auth.userId, universeId, playerId, category, userVaultEpoch)
        : getR2Key(auth.userId, universeId, playerId, category);
    const r2Obj = await env.VAULT_BUCKET.get(r2Key);
    if (!r2Obj) {
      return json({ error: 'Snapshot not found' }, { status: 404 });
    }

    const trackReadPromise = syncDb
      .prepare(
        `INSERT INTO cloud_sync_usage (user_id, day_key, push_count, snapshot_pull_count)
         VALUES (?, ?, 0, 1)
         ON CONFLICT(user_id, day_key)
         DO UPDATE SET snapshot_pull_count = snapshot_pull_count + 1`
      )
      .bind(auth.userId, dayKey)
      .run()
      .catch((err: any) => console.warn('[CloudSync] snapshot read meter warn:', err));
    if (ctx?.waitUntil) {
      ctx.waitUntil(trackReadPromise);
    } else {
      await trackReadPromise;
    }

    const metaSeq = Number(r2Obj.customMetadata?.compactedSeq || 0);
    let snapshotSeq = Number.isInteger(metaSeq) && metaSeq > 0 ? metaSeq : 0;

    if (snapshotSeq === 0) {
      if (catRow?.snapshot_etag && catRow.snapshot_etag !== r2Obj.etag) {
        catRow = await syncDb
          .prepare(
            `SELECT head_seq, compacted_seq, snapshot_etag
             FROM cloud_sync_categories
             WHERE user_id = ? AND universe_id = ? AND player_id = ? AND category = ?`
          )
          .bind(auth.userId, universeId, playerId, category)
          .first();
      }
      snapshotSeq = Number(catRow?.compacted_seq || 0);
    }

    const headSeq = Math.max(snapshotSeq, Number(catRow?.head_seq || 0));

    const headers = new Headers();
    if (userEncVersion === 1) {
      headers.set('Content-Type', 'application/octet-stream');
      headers.set('X-Nexus-Enc-Version', '1');
      headers.set('X-Nexus-Enc-Iv', String(r2Obj.customMetadata?.iv || catRow?.snapshot_iv || ''));
      headers.set('X-Nexus-Vault-Epoch', String(userVaultEpoch));
    } else {
      headers.set('Content-Type', 'application/json');
      headers.set('Content-Encoding', 'gzip');
    }
    headers.set('Cache-Control', 'private, no-store');
    headers.set('ETag', r2Obj.etag);
    headers.set('X-Nexus-Compacted-Seq', String(snapshotSeq));
    headers.set('X-Nexus-Head-Seq', String(headSeq));
    headers.set('Access-Control-Allow-Origin', '*');
    headers.set(
      'Access-Control-Expose-Headers',
      'ETag, Content-Encoding, X-Nexus-Compacted-Seq, X-Nexus-Head-Seq, X-Nexus-Enc-Version, X-Nexus-Enc-Iv, X-Nexus-Vault-Epoch'
    );

    return new Response(r2Obj.body, {
      status: 200,
      encodeBody: 'manual',
      headers,
    } as any);
  } catch (err) {
    console.error('[CloudSync] pull-snapshot error:', err);
    return json({ error: 'Cloud sync snapshot pull failed' }, { status: 500 });
  }
}

// ============================================================================
// HANDLER 4: DELETE /api/v2/cloud-sync/account/:universe/:playerId
// ============================================================================

export async function handleCloudSyncDeleteAccount(req: any, env: any) {
  if (!isCloudSyncEnabled(env)) {
    return json({ error: 'Nexus Cloud Sync is currently disabled.' }, { status: 503 });
  }
  const auth = await authenticateCloudRequest(req, env, { bypassSessionCache: true });
  if (!auth) {
    return json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body: any = await req.json().catch(() => ({}));
    if (body?.confirmDelete !== true) {
      return json({ error: 'Explicit confirmDelete: true is required' }, { status: 400 });
    }

    const universeId = cleanUniverseIdStrict(req.params?.universe);
    const playerId = String(req.params?.playerId || '').trim();
    if (!universeId || !isValidPlayerId(playerId)) {
      return json({ error: 'Invalid universe or playerId parameter' }, { status: 400 });
    }

    // Delete R2 snapshots for this OGame account
    if (env.VAULT_BUCKET) {
      const prefix = `cloud-sync/${auth.userId}/${universeId}/${playerId}/`;
      let cursor: string | undefined;
      do {
        const listed = await env.VAULT_BUCKET.list({ prefix, cursor });
        if (listed.objects.length > 0) {
          await env.VAULT_BUCKET.delete(listed.objects.map((o: any) => o.key));
        }
        cursor = listed.truncated ? listed.cursor : undefined;
      } while (cursor);
    }

    const syncDb = getSyncDb(env);
    await syncDb.batch([
      syncDb
        .prepare(`DELETE FROM cloud_sync_deltas WHERE user_id = ? AND universe_id = ? AND player_id = ?`)
        .bind(auth.userId, universeId, playerId),
      syncDb
        .prepare(`DELETE FROM cloud_sync_categories WHERE user_id = ? AND universe_id = ? AND player_id = ?`)
        .bind(auth.userId, universeId, playerId),
      syncDb
        .prepare(`DELETE FROM cloud_sync_accounts WHERE user_id = ? AND universe_id = ? AND player_id = ?`)
        .bind(auth.userId, universeId, playerId),
    ]);

    return json({ success: true, deleted: true, universeId, playerId });
  } catch (err) {
    console.error('[CloudSync] delete account error:', err);
    return json({ error: 'Failed to delete cloud account data' }, { status: 500 });
  }
}

/**
 * Daily lightweight cleanup invoked at ~03:00 UTC from the Worker's existing scheduled cron.
 * Keeps cloud_sync_usage (7 days), expired/revoked sessions (30 days), and stale OAuth states bounded.
 */
export async function runDailyCloudSyncMaintenance(env: any): Promise<void> {
  if (!isCloudSyncEnabled(env)) return;
  try {
    const now = Date.now();
    const cutoffDayKey = utcDayKey(now - 7 * 24 * 60 * 60 * 1000);
    const sessionCutoff = now - 30 * 24 * 60 * 60 * 1000;
    const oauthCutoff = now - 60 * 60 * 1000;

    const tasks: Promise<any>[] = [];
    if (env.SYNC_DB) {
      tasks.push(
        env.SYNC_DB.prepare(`DELETE FROM cloud_sync_usage WHERE day_key < ?`)
          .bind(cutoffDayKey)
          .run()
      );
    }
    if (env.DB) {
      tasks.push(
        env.DB.batch([
          env.DB.prepare(
            `DELETE FROM nexus_sessions WHERE (revoked_at IS NOT NULL AND revoked_at < ?) OR expires_at < ?`
          ).bind(sessionCutoff, sessionCutoff),
          env.DB.prepare(`DELETE FROM nexus_oauth_pending WHERE expires_at < ?`).bind(oauthCutoff),
        ])
      );
    }
    await Promise.allSettled(tasks);
  } catch (err) {
    console.warn('[CloudSync] Daily maintenance warning:', err);
  }
}

// ============================================================================
// E2EE v1 ZERO-KNOWLEDGE HANDLERS (Opaque Ciphertext Only — Zero Server Decrypt)
// ============================================================================

const EncryptedDeltaBlobSchema = z.object({
  ctB64: z.string().min(16).max(6 * 1024 * 1024),
  ivB64: z.string().min(12).max(32),
  byteSize: z.number().int().min(1).max(MAX_COMPRESSED_BOOTSTRAP_BYTES),
  recordCount: z.number().int().min(0).max(500_000).optional(),
  secondaryCount: z.number().int().min(0).max(500_000).optional(),
  tertiaryCount: z.number().int().min(0).max(500_000).optional(),
  maxRecordTs: z.number().int().min(0).optional(),
});

const EncryptedPushSchema = z.object({
  encVersion: z.literal(1),
  vaultEpoch: z.number().int().min(1),
  universeId: z.string().min(3).max(64),
  universeName: z.string().max(64).optional(),
  playerId: z.string().min(1).max(20),
  playerName: z.string().max(64).optional(),
  mode: z.enum(['delta', 'bootstrap']).default('delta'),
  knownSeqs: z
    .object({
      expeditions: z.number().int().min(0).optional(),
      discoveries: z.number().int().min(0).optional(),
      anomalies: z.number().int().min(0).optional(),
      combats: z.number().int().min(0).optional(),
      debris: z.number().int().min(0).optional(),
    })
    .optional(),
  totalCounts: z
    .object({
      expeditions: z.number().int().min(0).optional(),
      discoveries: z.number().int().min(0).optional(),
      anomalies: z.number().int().min(0).optional(),
      combats: z.number().int().min(0).optional(),
      debris: z.number().int().min(0).optional(),
      scannedAnomalies: z.number().int().min(0).optional(),
      orionScans: z.number().int().min(0).optional(),
    })
    .optional(),
  encryptedCategories: z.object({
    expeditions: EncryptedDeltaBlobSchema.optional(),
    discoveries: EncryptedDeltaBlobSchema.optional(),
    anomalies: EncryptedDeltaBlobSchema.optional(),
    combats: EncryptedDeltaBlobSchema.optional(),
    debris: EncryptedDeltaBlobSchema.optional(),
  }),
});

async function handleEncryptedPushInternal(
  parsedJson: any,
  rawByteLength: number,
  auth: { userId: string },
  env: any,
  userVaultEpoch: number
) {
  const validated = EncryptedPushSchema.safeParse(parsedJson);
  if (!validated.success) {
    return json({ error: 'Invalid encrypted push schema', details: validated.error.format() }, { status: 400 });
  }
  const body = validated.data;
  if (body.vaultEpoch !== userVaultEpoch) {
    return json(
      {
        error: 'Vault epoch mismatch. Please re-sync encrypted snapshots.',
        errorCode: 'VAULT_EPOCH_MISMATCH',
        vaultEpoch: userVaultEpoch,
      },
      { status: 409 }
    );
  }
  if (body.mode === 'delta' && rawByteLength > MAX_COMPRESSED_DELTA_BYTES * 2) {
    return json({ error: 'Encrypted delta push exceeds size limit' }, { status: 413 });
  }

  const universeId = cleanUniverseIdStrict(body.universeId);
  const playerId = body.playerId.trim();
  if (!universeId) return json({ error: 'Invalid universeId format' }, { status: 400 });
  if (!isValidPlayerId(playerId)) return json({ error: 'Invalid playerId format' }, { status: 400 });

  const syncDb = getSyncDb(env);
  const now = Date.now();
  const dayKey = utcDayKey(now);

  const [usageRow, accountsCountRow, storageSumRow, existingAccRow, existingCatsRes] = await syncDb.batch([
    syncDb.prepare(`SELECT push_count FROM cloud_sync_usage WHERE user_id = ? AND day_key = ?`).bind(auth.userId, dayKey),
    syncDb.prepare(`SELECT COUNT(*) AS cnt FROM cloud_sync_accounts WHERE user_id = ?`).bind(auth.userId),
    syncDb
      .prepare(`SELECT COALESCE(SUM(hot_bytes + snapshot_bytes), 0) AS total_bytes FROM cloud_sync_categories WHERE user_id = ?`)
      .bind(auth.userId),
    syncDb
      .prepare(
        `SELECT player_id, player_name, universe_name FROM cloud_sync_accounts
         WHERE user_id = ? AND universe_id = ? AND player_id = ?`
      )
      .bind(auth.userId, universeId, playerId),
    syncDb
      .prepare(
        `SELECT category, head_seq, compacted_seq, record_count, secondary_count, tertiary_count,
                hot_delta_count, hot_bytes, snapshot_bytes, max_record_ts, last_push_at, enc_version
         FROM cloud_sync_categories
         WHERE user_id = ? AND universe_id = ? AND player_id = ?`
      )
      .bind(auth.userId, universeId, playerId),
  ]);

  const todayPushes = Number((usageRow?.results?.[0] as any)?.push_count || 0);
  if (todayPushes >= MAX_PUSHES_PER_DAY_PER_USER) {
    const utcNow = new Date(now);
    const nextMidnightMs = Date.UTC(utcNow.getUTCFullYear(), utcNow.getUTCMonth(), utcNow.getUTCDate() + 1);
    const retryAfterSec = Math.max(60, Math.ceil((nextMidnightMs - now) / 1000));
    return json(
      { error: 'Daily cloud sync push quota reached.', errorCode: 'DAILY_QUOTA_EXCEEDED', retryAfterSec },
      { status: 429, headers: { 'Retry-After': String(retryAfterSec) } }
    );
  }

  const existingAcc = existingAccRow?.results?.[0] as any;
  if (!existingAcc && Number((accountsCountRow?.results?.[0] as any)?.cnt || 0) >= MAX_ACCOUNTS_PER_USER) {
    return json(
      { error: `Account limit reached (max ${MAX_ACCOUNTS_PER_USER}).`, errorCode: 'ACCOUNT_LIMIT_REACHED' },
      { status: 400 }
    );
  }

  if (Number((storageSumRow?.results?.[0] as any)?.total_bytes || 0) >= MAX_USER_STORAGE_BYTES) {
    return json({ error: 'Cloud storage quota reached.', errorCode: 'STORAGE_QUOTA_EXCEEDED' }, { status: 413 });
  }

  const catRowMap = new Map<SyncCategory, any>();
  let latestAccountPushAt = 0;
  for (const c of (existingCatsRes?.results || []) as any[]) {
    if (isValidSyncCategory(c.category)) {
      catRowMap.set(c.category, c);
      if (Number(c.last_push_at || 0) > latestAccountPushAt) latestAccountPushAt = Number(c.last_push_at);
    }
  }

  const requiredCooldown = body.mode === 'bootstrap' ? BOOTSTRAP_COOLDOWN_MS : DELTA_COOLDOWN_MS;
  const elapsed = now - latestAccountPushAt;
  if (latestAccountPushAt > 0 && elapsed < requiredCooldown) {
    const retryAfterSec = Math.ceil((requiredCooldown - elapsed) / 1000);
    return json({ error: 'Cooldown active', errorCode: 'COOLDOWN_ACTIVE', retryAfterSec }, { status: 429, headers: { 'Retry-After': String(retryAfterSec) } });
  }

  let pullRecommended = false;
  for (const cat of SYNC_CATEGORIES) {
    const serverSeq = Number(catRowMap.get(cat)?.head_seq || 0);
    const clientKnown = body.knownSeqs?.[cat] ?? 0;
    if (serverSeq > clientKnown) pullRecommended = true;
  }

  const pushedCategories = SYNC_CATEGORIES.filter((c) => Boolean(body.encryptedCategories[c]));
  if (pushedCategories.length === 0) {
    return json({ pushed: [], pullRecommended, compactionNeeded: [], encVersion: 1, vaultEpoch: userVaultEpoch, categories: {} });
  }

  const cleanPlayerName = (body.playerName || 'Commander').trim().slice(0, 64);
  const cleanUniverseName = (body.universeName || universeId).trim().slice(0, 64);
  const accountMetaChanged =
    !existingAcc ||
    (cleanPlayerName && existingAcc.player_name !== cleanPlayerName) ||
    (cleanUniverseName && existingAcc.universe_name !== cleanUniverseName);

  const usageStmt = syncDb
    .prepare(
      `INSERT INTO cloud_sync_usage (user_id, day_key, push_count) VALUES (?, ?, 1)
       ON CONFLICT(user_id, day_key) DO UPDATE SET push_count = push_count + 1`
    )
    .bind(auth.userId, dayKey);

  if (accountMetaChanged) {
    await syncDb.batch([
      syncDb
        .prepare(
          `INSERT INTO cloud_sync_accounts (user_id, universe_id, player_id, player_name, universe_name, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, universe_id, player_id) DO UPDATE SET
             player_name = COALESCE(NULLIF(excluded.player_name, ''), cloud_sync_accounts.player_name),
             universe_name = COALESCE(NULLIF(excluded.universe_name, ''), cloud_sync_accounts.universe_name),
             updated_at = excluded.updated_at`
        )
        .bind(auth.userId, universeId, playerId, cleanPlayerName, cleanUniverseName, now, now),
      usageStmt,
    ]);
  } else {
    await usageStmt.run();
  }

  const updatedSeqs: Record<string, { headSeq: number; compactedSeq: number; recordCount: number }> = {};
  const compactionNeeded: SyncCategory[] = [];

  for (const cat of pushedCategories) {
    const blob = body.encryptedCategories[cat]!;
    let appended = false;

    for (let attempt = 0; attempt < 3; attempt++) {
      const currentRow: any =
        attempt === 0
          ? catRowMap.get(cat) || null
          : await syncDb
              .prepare(
                `SELECT head_seq, compacted_seq, record_count, secondary_count, tertiary_count,
                        hot_delta_count, hot_bytes, snapshot_bytes, max_record_ts
                 FROM cloud_sync_categories
                 WHERE user_id = ? AND universe_id = ? AND player_id = ? AND category = ?`
              )
              .bind(auth.userId, universeId, playerId, cat)
              .first();

      const prevHeadSeq = Number(currentRow?.head_seq || 0);
      const nextSeq = prevHeadSeq + 1;
      const estPrimary = Math.max(Number(currentRow?.record_count || 0), body.totalCounts?.[cat] ?? 0, blob.recordCount ?? 0);
      const estSecondary = Math.max(
        Number(currentRow?.secondary_count || 0),
        cat === 'anomalies' ? body.totalCounts?.scannedAnomalies ?? 0 : 0,
        blob.secondaryCount ?? 0
      );
      const estTertiary = Math.max(
        Number(currentRow?.tertiary_count || 0),
        cat === 'anomalies' ? body.totalCounts?.orionScans ?? 0 : 0,
        blob.tertiaryCount ?? 0
      );
      const nextMaxTs = Math.max(Number(currentRow?.max_record_ts || 0), blob.maxRecordTs ?? 0);

      if (!currentRow) {
        try {
          await syncDb.batch([
            syncDb
              .prepare(
                `INSERT INTO cloud_sync_categories
                 (user_id, universe_id, player_id, category, head_seq, compacted_seq, record_count,
                  secondary_count, tertiary_count, hot_delta_count, hot_bytes, snapshot_bytes,
                  max_record_ts, last_push_at, updated_at, enc_version)
                 VALUES (?, ?, ?, ?, 1, 0, ?, ?, ?, 1, ?, 0, ?, ?, ?, 1)`
              )
              .bind(auth.userId, universeId, playerId, cat, estPrimary, estSecondary, estTertiary, blob.byteSize, nextMaxTs, now, now),
            syncDb
              .prepare(
                `INSERT INTO cloud_sync_deltas
                 (user_id, universe_id, player_id, category, seq, payload_gz, record_count, byte_size, created_at, enc_version, enc_iv)
                 VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, 1, ?)`
              )
              .bind(auth.userId, universeId, playerId, cat, blob.ctB64, blob.recordCount ?? 0, blob.byteSize, now, blob.ivB64),
          ]);
          updatedSeqs[cat] = { headSeq: 1, compactedSeq: 0, recordCount: estPrimary };
          if (blob.byteSize >= getCompactionByteThreshold(0)) compactionNeeded.push(cat);
          appended = true;
          break;
        } catch {
          continue;
        }
      } else {
        const casRes = await syncDb
          .prepare(
            `UPDATE cloud_sync_categories
             SET head_seq = ?, record_count = ?, secondary_count = ?, tertiary_count = ?,
                 hot_delta_count = hot_delta_count + 1, hot_bytes = hot_bytes + ?,
                 max_record_ts = ?, last_push_at = ?, updated_at = ?, enc_version = 1
             WHERE user_id = ? AND universe_id = ? AND player_id = ? AND category = ? AND head_seq = ?`
          )
          .bind(nextSeq, estPrimary, estSecondary, estTertiary, blob.byteSize, nextMaxTs, now, now, auth.userId, universeId, playerId, cat, prevHeadSeq)
          .run();

        if (!casRes?.meta?.changes) {
          pullRecommended = true;
          continue;
        }

        await syncDb
          .prepare(
            `INSERT INTO cloud_sync_deltas
             (user_id, universe_id, player_id, category, seq, payload_gz, record_count, byte_size, created_at, enc_version, enc_iv)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
          )
          .bind(auth.userId, universeId, playerId, cat, nextSeq, blob.ctB64, blob.recordCount ?? 0, blob.byteSize, now, blob.ivB64)
          .run();

        const newHotCount = Number(currentRow.hot_delta_count || 0) + 1;
        const newHotBytes = Number(currentRow.hot_bytes || 0) + blob.byteSize;
        if (newHotCount >= DELTA_COMPACT_COUNT_THRESHOLD || newHotBytes >= getCompactionByteThreshold(Number(currentRow.snapshot_bytes || 0))) {
          compactionNeeded.push(cat);
        }
        updatedSeqs[cat] = { headSeq: nextSeq, compactedSeq: Number(currentRow.compacted_seq || 0), recordCount: estPrimary };
        appended = true;
        break;
      }
    }

    if (!appended) {
      return json({ error: `Concurrent push conflict on ${cat}; retry shortly` }, { status: 409 });
    }
  }

  return json({
    pushed: pushedCategories,
    pullRecommended,
    compactionNeeded,
    encVersion: 1,
    vaultEpoch: userVaultEpoch,
    categories: updatedSeqs,
  });
}

// POST /api/v2/cloud-sync/compact (Client-driven encrypted snapshot upload + upgrade staging)
export async function handleCloudSyncCompact(req: Request, env: any) {
  if (!isCloudSyncEnabled(env)) {
    return json({ error: 'Nexus Cloud Sync is currently disabled.' }, { status: 503 });
  }
  const auth = await authenticateCloudRequest(req, env);
  if (!auth) return json({ error: 'Unauthorized' }, { status: 401 });
  if (!(await checkEdgeRateLimit(env?.SYNC_SNAPSHOT_LIMITER, `compact:${auth.userId}`))) {
    return json(
      { error: 'Too many snapshot uploads. Please wait a minute.', errorCode: 'RATE_LIMITED', retryAfterSec: 60 },
      { status: 429, headers: { 'Retry-After': '60' } }
    );
  }

  try {
    const universeId = cleanUniverseIdStrict(req.headers.get('X-Nexus-Universe'));
    const playerId = String(req.headers.get('X-Nexus-Player-Id') || '').trim();
    const category = String(req.headers.get('X-Nexus-Category') || '').trim();
    const ivB64 = String(req.headers.get('X-Nexus-Enc-Iv') || '').trim();
    const stage = String(req.headers.get('X-Nexus-Stage') || 'compact').trim();
    const vaultEpoch = Number(req.headers.get('X-Nexus-Vault-Epoch') || 0);
    const expectedHeadSeq = Number(req.headers.get('X-Nexus-Expected-Head-Seq') || 0);
    const expectedEtag = req.headers.get('X-Nexus-Expected-Etag') || '';
    const recordCount = Math.max(0, Number(req.headers.get('X-Nexus-Record-Count') || 0));
    const secondaryCount = Math.max(0, Number(req.headers.get('X-Nexus-Secondary-Count') || 0));
    const tertiaryCount = Math.max(0, Number(req.headers.get('X-Nexus-Tertiary-Count') || 0));
    const maxRecordTs = Math.max(0, Number(req.headers.get('X-Nexus-Max-Record-Ts') || 0));

    if (!universeId || !isValidPlayerId(playerId) || !isValidSyncCategory(category) || !ivB64 || !Number.isInteger(vaultEpoch) || vaultEpoch < 1) {
      return json({ error: 'Missing or invalid compaction headers' }, { status: 400 });
    }

    const vaultState = await getUserVaultState(env.DB, auth.userId);
    if (!vaultState) return json({ error: 'User not found' }, { status: 401 });

    const bytes = await readBoundedRequestBytes(req, MAX_COMPRESSED_BOOTSTRAP_BYTES * 2);
    if (bytes.byteLength < 16) {
      return json({ error: 'Encrypted snapshot payload is empty or invalid' }, { status: 400 });
    }

    const r2Key = getEncryptedR2Key(auth.userId, universeId, playerId, category, vaultEpoch);

    // Upgrade staging: writes encrypted snapshot into .e{nextEpoch}.enc WITHOUT touching v0 files or D1
    if (stage === 'upgrade') {
      if (vaultState.encryptionVersion !== 0) {
        return json({ error: 'Vault is already encrypted', errorCode: 'ALREADY_ENCRYPTED' }, { status: 409 });
      }
      if (vaultEpoch !== vaultState.vaultEpoch + 1) {
        return json({ error: 'Invalid staging vault epoch', expectedEpoch: vaultState.vaultEpoch + 1 }, { status: 409 });
      }
      if (bytes.byteLength > MAX_USER_STORAGE_BYTES) {
        return json({ error: 'Cloud storage quota reached.', errorCode: 'STORAGE_QUOTA_EXCEEDED' }, { status: 413 });
      }
      const putRes = await env.VAULT_BUCKET.put(r2Key, bytes, {
        httpMetadata: { contentType: 'application/octet-stream' },
        customMetadata: { encVersion: '1', iv: ivB64, vaultEpoch: String(vaultEpoch), compactedSeq: '1' },
      });
      return json({
        success: true,
        staged: true,
        r2Key,
        etag: putRes.etag,
        snapshotBytes: bytes.byteLength,
        snapshotIv: ivB64,
        vaultEpoch,
      });
    }

    // Normal E2EE v1 compaction
    if (vaultState.encryptionVersion !== 1 || vaultEpoch !== vaultState.vaultEpoch) {
      return json(
        { error: 'Vault epoch mismatch', errorCode: 'VAULT_EPOCH_MISMATCH', vaultEpoch: vaultState.vaultEpoch },
        { status: 409 }
      );
    }

    const syncDb = getSyncDb(env);
    const [catBatch, storageBatch] = await syncDb.batch([
      syncDb
        .prepare(
          `SELECT head_seq, compacted_seq, snapshot_etag, snapshot_bytes, hot_bytes
           FROM cloud_sync_categories
           WHERE user_id = ? AND universe_id = ? AND player_id = ? AND category = ?`
        )
        .bind(auth.userId, universeId, playerId, category),
      syncDb
        .prepare(`SELECT COALESCE(SUM(hot_bytes + snapshot_bytes), 0) AS total_bytes FROM cloud_sync_categories WHERE user_id = ?`)
        .bind(auth.userId),
    ]);

    const catRow: any = catBatch?.results?.[0] || null;
    if (!catRow) {
      return json({ error: 'Category not found; retry compaction', errorCode: 'COMPACTION_CONFLICT' }, { status: 409 });
    }

    const serverHeadSeq = Number(catRow.head_seq || 0);
    const serverCompactedSeq = Number(catRow.compacted_seq || 0);
    if (
      !Number.isInteger(expectedHeadSeq) ||
      expectedHeadSeq <= 0 ||
      expectedHeadSeq > serverHeadSeq ||
      expectedHeadSeq <= serverCompactedSeq
    ) {
      return json(
        {
          error: 'Compaction sequence conflict; pull latest deltas and retry.',
          errorCode: 'COMPACTION_CONFLICT',
          headSeq: serverHeadSeq,
          compactedSeq: serverCompactedSeq,
        },
        { status: 409 }
      );
    }

    if (catRow.snapshot_etag) {
      if (!expectedEtag || normalizeEtag(expectedEtag) !== normalizeEtag(catRow.snapshot_etag)) {
        return json({ error: 'Snapshot ETag changed; retry compaction', errorCode: 'COMPACTION_CONFLICT' }, { status: 409 });
      }
    }

    const totalStorageBytes = Number((storageBatch?.results?.[0] as any)?.total_bytes || 0);
    const oldCatBytes = Number(catRow.snapshot_bytes || 0) + Number(catRow.hot_bytes || 0);
    if (totalStorageBytes - oldCatBytes + bytes.byteLength > MAX_USER_STORAGE_BYTES) {
      return json({ error: 'Cloud storage quota reached.', errorCode: 'STORAGE_QUOTA_EXCEEDED' }, { status: 413 });
    }

    const targetSeq = expectedHeadSeq;
    const putOpts: R2PutOptions = {
      httpMetadata: { contentType: 'application/octet-stream' },
      customMetadata: { encVersion: '1', iv: ivB64, vaultEpoch: String(vaultEpoch), compactedSeq: String(targetSeq) },
      onlyIf: catRow.snapshot_etag ? { etagMatches: catRow.snapshot_etag } : { etagDoesNotMatch: '*' },
    };

    const putRes = await env.VAULT_BUCKET.put(r2Key, bytes, putOpts);
    if (!putRes) {
      return json({ error: 'Concurrent compaction won the race', errorCode: 'COMPACTION_CONFLICT' }, { status: 409 });
    }

    const now = Date.now();
    await syncDb.batch([
      syncDb
        .prepare(
          `DELETE FROM cloud_sync_deltas
           WHERE user_id = ? AND universe_id = ? AND player_id = ? AND category = ? AND seq <= ?`
        )
        .bind(auth.userId, universeId, playerId, category, targetSeq),
      syncDb
        .prepare(
          `INSERT INTO cloud_sync_categories
           (user_id, universe_id, player_id, category, head_seq, compacted_seq, record_count,
            secondary_count, tertiary_count, hot_delta_count, hot_bytes, snapshot_etag, snapshot_bytes,
            max_record_ts, last_push_at, updated_at, enc_version, snapshot_iv)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, 1, ?)
           ON CONFLICT(user_id, universe_id, player_id, category) DO UPDATE SET
             head_seq = MAX(cloud_sync_categories.head_seq, excluded.head_seq),
             compacted_seq = MAX(cloud_sync_categories.compacted_seq, excluded.compacted_seq),
             record_count = excluded.record_count,
             secondary_count = excluded.secondary_count,
             tertiary_count = excluded.tertiary_count,
             snapshot_etag = excluded.snapshot_etag,
             snapshot_bytes = excluded.snapshot_bytes,
             snapshot_iv = excluded.snapshot_iv,
             enc_version = 1,
             max_record_ts = MAX(cloud_sync_categories.max_record_ts, excluded.max_record_ts),
             hot_delta_count = MAX(0, MAX(cloud_sync_categories.head_seq, excluded.head_seq) - MAX(cloud_sync_categories.compacted_seq, excluded.compacted_seq)),
             hot_bytes = COALESCE(
               (SELECT SUM(byte_size) FROM cloud_sync_deltas
                WHERE user_id = ? AND universe_id = ? AND player_id = ? AND category = ?
                  AND seq > MAX(cloud_sync_categories.compacted_seq, excluded.compacted_seq)),
               0
             ),
             updated_at = excluded.updated_at`
        )
        .bind(
          auth.userId, universeId, playerId, category, targetSeq, targetSeq,
          recordCount, secondaryCount, tertiaryCount, putRes.etag, bytes.byteLength,
          maxRecordTs, now, now, ivB64,
          auth.userId, universeId, playerId, category
        ),
    ]);

    return json({ success: true, compactedSeq: targetSeq, etag: putRes.etag, snapshotBytes: bytes.byteLength });
  } catch (err: any) {
    console.error('[CloudSync] compact error:', err);
    return json({ error: err?.message || 'Compaction failed' }, { status: err?.status || 500 });
  }
}

const CommitE2eeSchema = z.object({
  wrappedVmk: z.string().min(40).max(2048),
  vaultEpoch: z.number().int().min(1),
  expectedV0Seqs: z.record(z.string(), z.record(z.string(), z.number().int().min(0))).optional(),
  accounts: z
    .array(
      z.object({
        universeId: z.string().min(3).max(64),
        universeName: z.string().max(64).optional(),
        playerId: z.string().min(1).max(20),
        playerName: z.string().max(64).optional(),
        categories: z.array(
          z.object({
            category: z.enum(['expeditions', 'discoveries', 'anomalies', 'combats', 'debris']),
            recordCount: z.number().int().min(0),
            secondaryCount: z.number().int().min(0).optional(),
            tertiaryCount: z.number().int().min(0).optional(),
            maxRecordTs: z.number().int().min(0).optional(),
            snapshotBytes: z.number().int().min(16),
            snapshotIv: z.string().min(12).max(32),
            etag: z.string().min(1).max(256).optional(),
          })
        ),
      })
    )
    .max(MAX_ACCOUNTS_PER_USER)
    .default([]),
});

// POST /api/v2/cloud-sync/e2ee/commit (Finalizes v0 -> v1 upgrade OR new v1 setup & wipes v0 plaintext immediately)
export async function handleCloudSyncE2eeCommit(req: Request, env: any) {
  if (!isCloudSyncEnabled(env)) {
    return json({ error: 'Nexus Cloud Sync is currently disabled.' }, { status: 503 });
  }
  const auth = await authenticateCloudRequest(req, env, { bypassSessionCache: true });
  if (!auth) return json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const body = await req.json().catch(() => null);
    const parsed = CommitE2eeSchema.safeParse(body);
    if (!parsed.success) {
      return json({ error: 'Invalid E2EE commit payload', details: parsed.error.format() }, { status: 400 });
    }

    const vaultState = await getUserVaultState(env.DB, auth.userId);
    if (!vaultState) return json({ error: 'User not found' }, { status: 401 });
    if (vaultState.encryptionVersion === 1) {
      return json({ error: 'E2EE is already enabled on this account.', errorCode: 'ALREADY_ENCRYPTED' }, { status: 409 });
    }

    const nextEpoch = vaultState.vaultEpoch + 1;
    if (parsed.data.vaultEpoch !== nextEpoch) {
      return json({ error: 'Invalid vault epoch for upgrade commit', expectedEpoch: nextEpoch }, { status: 409 });
    }

    const syncDb = getSyncDb(env);

    // 1. Pre-flight v0 CAS check: ensure no other device pushed new v0 deltas during upgrade staging
    const existingV0Res = await syncDb
      .prepare(
        `SELECT universe_id, player_id, category, head_seq
         FROM cloud_sync_categories
         WHERE user_id = ? AND enc_version = 0`
      )
      .bind(auth.userId)
      .all();
    const existingV0Rows = (existingV0Res?.results || []) as any[];
    if (existingV0Rows.length > 0) {
      const expectedMap = parsed.data.expectedV0Seqs || {};
      for (const row of existingV0Rows) {
        const rowHead = Number(row.head_seq || 0);
        if (rowHead <= 0) continue;
        const k = `${row.universe_id}:${row.player_id}`;
        const expectedSeq = Number(expectedMap?.[k]?.[row.category] ?? 0);
        if (rowHead > expectedSeq) {
          return json(
            {
              error: 'Another device synced new data during upgrade. Retrying...',
              errorCode: 'UPGRADE_V0_CONFLICT',
            },
            { status: 409 }
          );
        }
      }
    }

    // 2. Verify every staged .e{nextEpoch}.enc snapshot exists in R2 & read authoritative metadata
    const verifiedAccounts: Array<{
      uni: string;
      pid: string;
      playerName: string;
      universeName: string;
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
    let totalCommittedBytes = 0;

    for (const acc of parsed.data.accounts) {
      const uni = cleanUniverseIdStrict(acc.universeId);
      const pid = acc.playerId.trim();
      if (!uni || !isValidPlayerId(pid)) {
        return json({ error: 'Invalid account metadata in commit' }, { status: 400 });
      }
      const verifiedCats: (typeof verifiedAccounts)[number]['categories'] = [];
      for (const cat of acc.categories) {
        const key = getEncryptedR2Key(auth.userId, uni, pid, cat.category, nextEpoch);
        const head = await env.VAULT_BUCKET.head(key);
        if (!head || head.size < 16) {
          return json({ error: `Missing staged encrypted snapshot for ${uni}/${pid}/${cat.category}` }, { status: 409 });
        }
        const authIv = String(head.customMetadata?.iv || cat.snapshotIv || '');
        if (!authIv) {
          return json({ error: `Missing IV metadata for ${uni}/${pid}/${cat.category}` }, { status: 409 });
        }
        totalCommittedBytes += head.size;
        verifiedCats.push({
          category: cat.category,
          recordCount: cat.recordCount,
          secondaryCount: cat.secondaryCount || 0,
          tertiaryCount: cat.tertiaryCount || 0,
          maxRecordTs: cat.maxRecordTs || 0,
          snapshotBytes: head.size,
          snapshotIv: authIv,
          etag: head.etag,
        });
      }
      verifiedAccounts.push({
        uni,
        pid,
        playerName: (acc.playerName || 'Commander').slice(0, 64),
        universeName: (acc.universeName || uni).slice(0, 64),
        categories: verifiedCats,
      });
    }

    if (totalCommittedBytes > MAX_USER_STORAGE_BYTES) {
      return json({ error: 'Cloud storage quota reached.', errorCode: 'STORAGE_QUOTA_EXCEEDED' }, { status: 413 });
    }

    // 3. Atomic single-winner flip in DB + scrub Google PII on E2EE activation
    const now = Date.now();
    const flipRes = await env.DB.prepare(
      `UPDATE nexus_users
       SET encryption_version = 1, vault_epoch = ?, wrapped_vmk = ?,
           email = '', name = NULL, picture = NULL,
           key_rotated_at = ?, updated_at = ?
       WHERE user_id = ? AND encryption_version = 0`
    )
      .bind(nextEpoch, parsed.data.wrappedVmk, now, now, auth.userId)
      .run();

    if (!flipRes?.meta?.changes) {
      return json({ error: 'E2EE is already enabled on this account.', errorCode: 'ALREADY_ENCRYPTED' }, { status: 409 });
    }

    // 4. Wipe all v0 plaintext deltas & replace categories with committed v1 snapshots (chunked ≤ 40 stmts)
    const batchStmts: D1PreparedStatement[] = [
      syncDb.prepare(`DELETE FROM cloud_sync_deltas WHERE user_id = ?`).bind(auth.userId),
      syncDb.prepare(`DELETE FROM cloud_sync_categories WHERE user_id = ? AND enc_version = 0`).bind(auth.userId),
    ];

    for (const acc of verifiedAccounts) {
      batchStmts.push(
        syncDb
          .prepare(
            `INSERT INTO cloud_sync_accounts (user_id, universe_id, player_id, player_name, universe_name, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(user_id, universe_id, player_id) DO UPDATE SET
               player_name = COALESCE(NULLIF(excluded.player_name, ''), cloud_sync_accounts.player_name),
               universe_name = COALESCE(NULLIF(excluded.universe_name, ''), cloud_sync_accounts.universe_name),
               updated_at = excluded.updated_at`
          )
          .bind(auth.userId, acc.uni, acc.pid, acc.playerName, acc.universeName, now, now)
      );
      for (const cat of acc.categories) {
        batchStmts.push(
          syncDb
            .prepare(
              `INSERT INTO cloud_sync_categories
               (user_id, universe_id, player_id, category, head_seq, compacted_seq, record_count,
                secondary_count, tertiary_count, hot_delta_count, hot_bytes, snapshot_etag, snapshot_bytes,
                max_record_ts, last_push_at, updated_at, enc_version, snapshot_iv)
               VALUES (?, ?, ?, ?, 1, 1, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, 1, ?)
               ON CONFLICT(user_id, universe_id, player_id, category) DO UPDATE SET
                 head_seq = 1, compacted_seq = 1, record_count = excluded.record_count,
                 secondary_count = excluded.secondary_count, tertiary_count = excluded.tertiary_count,
                 hot_delta_count = 0, hot_bytes = 0, snapshot_etag = excluded.snapshot_etag,
                 snapshot_bytes = excluded.snapshot_bytes, snapshot_iv = excluded.snapshot_iv,
                 max_record_ts = excluded.max_record_ts, updated_at = excluded.updated_at, enc_version = 1`
            )
            .bind(
              auth.userId, acc.uni, acc.pid, cat.category, cat.recordCount,
              cat.secondaryCount, cat.tertiaryCount, cat.etag,
              cat.snapshotBytes, cat.maxRecordTs, now, now, cat.snapshotIv
            )
        );
      }
    }

    const D1_BATCH_CHUNK = 40;
    for (let i = 0; i < batchStmts.length; i += D1_BATCH_CHUNK) {
      await syncDb.batch(batchStmts.slice(i, i + D1_BATCH_CHUNK));
    }

    // 5. Immediately wipe all legacy v0 plaintext R2 *.json.gz objects for this user
    if (env.VAULT_BUCKET) {
      const prefix = `cloud-sync/${auth.userId}/`;
      let cursor: string | undefined;
      do {
        const listed = await env.VAULT_BUCKET.list({ prefix, cursor });
        const legacyKeys = listed.objects
          .map((o: any) => String(o.key))
          .filter((k: string) => k.endsWith('.json.gz'));
        if (legacyKeys.length > 0) {
          await env.VAULT_BUCKET.delete(legacyKeys);
        }
        cursor = listed.truncated ? listed.cursor : undefined;
      } while (cursor);
    }

    return json({ success: true, encryptionVersion: 1, vaultEpoch: nextEpoch });
  } catch (err: any) {
    console.error('[CloudSync] e2ee commit error:', err);
    return json({ error: 'Failed to enable end-to-end encryption' }, { status: 500 });
  }
}

// POST /api/v2/cloud-sync/e2ee/rotate (Re-wraps existing VMK with a new NX- key — zero data re-upload)
export async function handleCloudSyncE2eeRotate(req: Request, env: any) {
  if (!isCloudSyncEnabled(env)) {
    return json({ error: 'Nexus Cloud Sync is currently disabled.' }, { status: 503 });
  }
  const auth = await authenticateCloudRequest(req, env, { bypassSessionCache: true });
  if (!auth) return json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const body: any = await req.json().catch(() => null);
    const wrappedVmk = typeof body?.wrappedVmk === 'string' ? body.wrappedVmk : '';
    if (wrappedVmk.length < 40 || wrappedVmk.length > 2048) {
      return json({ error: 'Invalid wrapped VMK payload' }, { status: 400 });
    }

    const now = Date.now();
    const res = await env.DB.prepare(
      `UPDATE nexus_users SET wrapped_vmk = ?, key_rotated_at = ?, updated_at = ?
       WHERE user_id = ? AND encryption_version = 1`
    )
      .bind(wrappedVmk, now, now, auth.userId)
      .run();

    if (!res?.meta?.changes) {
      return json({ error: 'E2EE is not enabled on this account' }, { status: 409 });
    }
    return json({ success: true, rotatedAt: now });
  } catch (err) {
    console.error('[CloudSync] e2ee rotate error:', err);
    return json({ error: 'Failed to rotate recovery key' }, { status: 500 });
  }
}

// POST /api/v2/cloud-sync/e2ee/reset (Lost key: wipes cloud data only, bumps vaultEpoch, sets fresh NX- key)
export async function handleCloudSyncE2eeReset(req: Request, env: any) {
  if (!isCloudSyncEnabled(env)) {
    return json({ error: 'Nexus Cloud Sync is currently disabled.' }, { status: 503 });
  }
  const auth = await authenticateCloudRequest(req, env, { bypassSessionCache: true });
  if (!auth) return json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const body: any = await req.json().catch(() => null);
    const wrappedVmk = typeof body?.wrappedVmk === 'string' ? body.wrappedVmk : '';
    if (body?.confirmReset !== true || wrappedVmk.length < 40 || wrappedVmk.length > 2048) {
      return json({ error: 'Explicit confirmReset: true and valid wrappedVmk required' }, { status: 400 });
    }

    const vaultState = await getUserVaultState(env.DB, auth.userId);
    if (!vaultState) return json({ error: 'User not found' }, { status: 401 });
    const nextEpoch = vaultState.vaultEpoch + 1;

    // 1. Wipe all R2 objects for this user
    if (env.VAULT_BUCKET) {
      const prefix = `cloud-sync/${auth.userId}/`;
      let cursor: string | undefined;
      do {
        const listed = await env.VAULT_BUCKET.list({ prefix, cursor });
        if (listed.objects.length > 0) {
          await env.VAULT_BUCKET.delete(listed.objects.map((o: any) => o.key));
        }
        cursor = listed.truncated ? listed.cursor : undefined;
      } while (cursor);
    }

    // 2. Wipe all SYNC_DB rows for this user
    const syncDb = getSyncDb(env);
    await syncDb.batch([
      syncDb.prepare(`DELETE FROM cloud_sync_deltas WHERE user_id = ?`).bind(auth.userId),
      syncDb.prepare(`DELETE FROM cloud_sync_categories WHERE user_id = ?`).bind(auth.userId),
      syncDb.prepare(`DELETE FROM cloud_sync_accounts WHERE user_id = ?`).bind(auth.userId),
    ]);

    // 3. Bump epoch & install fresh wrapped VMK
    const now = Date.now();
    await env.DB.prepare(
      `UPDATE nexus_users
       SET encryption_version = 1, vault_epoch = ?, wrapped_vmk = ?, key_rotated_at = ?, updated_at = ?
       WHERE user_id = ?`
    )
      .bind(nextEpoch, wrappedVmk, now, now, auth.userId)
      .run();

    return json({ success: true, encryptionVersion: 1, vaultEpoch: nextEpoch });
  } catch (err) {
    console.error('[CloudSync] e2ee reset error:', err);
    return json({ error: 'Failed to reset encrypted cloud vault' }, { status: 500 });
  }
}
