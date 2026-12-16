import { json } from 'itty-router';
import { z } from 'zod';
import { authenticateCloudRequest, checkEdgeRateLimit, isCloudSyncEnabled } from './cloudAuth';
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
    const [accRes, catRes] = await syncDb.batch([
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
                  secondary_count, tertiary_count, hot_delta_count, hot_bytes, snapshot_bytes,
                  max_record_ts, updated_at
           FROM cloud_sync_categories
           WHERE user_id = ?`
        )
        .bind(auth.userId),
    ]);

    const accountsRaw = (accRes?.results || []) as any[];
    const catsRaw = (catRes?.results || []) as any[];

    const catByAcc = new Map<string, Record<string, any>>();
    let totalStorageBytes = 0;

    for (const c of catsRaw) {
      const key = `${c.universe_id}:${c.player_id}`;
      const bucket = catByAcc.get(key) || {};
      const bytes = Number(c.hot_bytes || 0) + Number(c.snapshot_bytes || 0);
      totalStorageBytes += bytes;
      bucket[c.category] = {
        headSeq: Number(c.head_seq || 0),
        compactedSeq: Number(c.compacted_seq || 0),
        recordCount: Number(c.record_count || 0),
        secondaryCount: Number(c.secondary_count || 0),
        tertiaryCount: Number(c.tertiary_count || 0),
        hotDeltaCount: Number(c.hot_delta_count || 0),
        storageBytes: bytes,
        maxRecordTs: Number(c.max_record_ts || 0),
        updatedAt: Number(c.updated_at || 0),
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
    const etag = `"sync-${accounts.length}-${etagSource.length}-${totalStorageBytes}-${etagSource.slice(0, 64)}"`;

    const ifNoneMatch = req.headers.get('If-None-Match');
    if (ifNoneMatch && ifNoneMatch === etag) {
      return new Response(null, { status: 304, headers: { ETag: etag } });
    }

    return json(
      {
        serverTime: Date.now(),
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
    if (!validated.success) {
      return json({ error: 'Invalid cloud sync push schema', details: validated.error.format() }, { status: 400 });
    }

    const body = validated.data;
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

    if (!universeId) {
      return json({ error: 'Invalid universe query parameter' }, { status: 400 });
    }
    if (!isValidPlayerId(playerId)) {
      return json({ error: 'Invalid playerId query parameter' }, { status: 400 });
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

    if (!universeId) {
      return json({ error: 'Invalid universe query parameter' }, { status: 400 });
    }
    if (!isValidPlayerId(playerId)) {
      return json({ error: 'Invalid playerId query parameter' }, { status: 400 });
    }
    if (!isValidSyncCategory(category)) {
      return json({ error: 'Invalid category query parameter' }, { status: 400 });
    }

    const syncDb = getSyncDb(env);
    const now = Date.now();
    const dayKey = utcDayKey(now);

    const [catBatch, usageBatch] = await syncDb.batch([
      syncDb
        .prepare(
          `SELECT head_seq, compacted_seq, snapshot_etag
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

    const r2Obj = await env.VAULT_BUCKET.get(getR2Key(auth.userId, universeId, playerId, category));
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
    headers.set('Content-Type', 'application/json');
    headers.set('Content-Encoding', 'gzip');
    headers.set('Cache-Control', 'private, no-store');
    headers.set('ETag', r2Obj.etag);
    headers.set('X-Nexus-Compacted-Seq', String(snapshotSeq));
    headers.set('X-Nexus-Head-Seq', String(headSeq));
    headers.set('Access-Control-Allow-Origin', '*');
    headers.set(
      'Access-Control-Expose-Headers',
      'ETag, Content-Encoding, X-Nexus-Compacted-Seq, X-Nexus-Head-Seq'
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
