// ============================================================================
// NEXUS OVERWATCH — PERSONAL VAULT CLIENT ENGINE
// Handles multi-device state synchronization between local Dexie and Cloudflare D1.
// Strictly non-destructive, enforces highest-production rule for Raid Radar.
// Robust batching with live progress reporting for massive historical archives.
// ============================================================================

import { db, Expedition, CombatReport, DebrisHarvest, LifeformDiscovery, TodoProject, SpiedPlanet, TacticalNote } from '../db';
import { getOverwatchApiUrl, fetchOverwatch } from './overwatchApi';
import { ALLY_OVERWATCH_ENABLED } from '../config/overwatchTestingConfig';
import { cleanUniverseId, isSameUniverse } from './universe';

const VAULT_KEY_PREFIX = 'nexus_vault_key_';

/**
 * Generates a high-entropy Crockford-style Vault Key:
 * Format: NX-VLT-XXXX-XXXX-XXXX
 */
export function generateNewVaultKey(): string {
  const chars = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const array = new Uint8Array(12);
  crypto.getRandomValues(array);
  let str = '';
  for (let i = 0; i < 12; i++) {
    str += chars[array[i] % chars.length];
  }
  return `NX-VLT-${str.slice(0, 4)}-${str.slice(4, 8)}-${str.slice(8, 12)}`;
}

/**
 * Retrieves the stored vault key for this player and universe.
 */
export async function getStoredVaultKey(universe: string, playerId: string): Promise<string> {
  const cleanUni = cleanUniverseId(universe);
  const cleanPid = String(playerId || '').trim();
  const storageKey = `${VAULT_KEY_PREFIX}${cleanUni}_${cleanPid}`;
  const legacyKey = `${VAULT_KEY_PREFIX}${universe}_${playerId}`;

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    try {
      const res = await chrome.storage.local.get([storageKey, legacyKey]);
      if (res?.[storageKey] && typeof res[storageKey] === 'string') {
        return res[storageKey];
      }
      if (res?.[legacyKey] && typeof res[legacyKey] === 'string') {
        // Auto-migrate legacy key to normalized format
        await saveStoredVaultKey(universe, playerId, res[legacyKey]);
        return res[legacyKey];
      }
    } catch {
      // Storage unavailable, check localStorage
    }
  }

  try {
    const val = localStorage.getItem(storageKey) || localStorage.getItem(legacyKey);
    if (val) return val;
  } catch {}

  // If no key found, auto-generate a new one and persist it
  const newKey = generateNewVaultKey();
  await saveStoredVaultKey(universe, playerId, newKey);
  return newKey;
}

/**
 * Saves or updates the stored vault key for this player and universe.
 */
export async function saveStoredVaultKey(universe: string, playerId: string, key: string): Promise<void> {
  const cleanUni = cleanUniverseId(universe);
  const cleanPid = String(playerId || '').trim();
  const storageKey = `${VAULT_KEY_PREFIX}${cleanUni}_${cleanPid}`;
  const cleanKey = key.trim();

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    try {
      await chrome.storage.local.set({ [storageKey]: cleanKey });
    } catch {}
  }

  try {
    localStorage.setItem(storageKey, cleanKey);
  } catch {}
}

export interface VaultTelemetryCounts {
  expeditions: number;
  combats: number;
  harvests: number;
  discoveries: number;
  planner: number;
  radar: number;
  notes?: number;
}

export interface VaultMaxTimestamps {
  expeditions: number;
  combats: number;
  harvests: number;
  discoveries: number;
  radar?: number;
}

export interface VaultSummaryResponse {
  success: boolean;
  vaultRegistered: boolean;
  counts: VaultTelemetryCounts;
  maxTimestamps?: VaultMaxTimestamps;
  totalSyncs: number;
  lastSentAt: number | null;
  lastFetchedAt: number | null;
  lastFullResyncAt?: number | null;
  canFullResync?: boolean;
  fullResyncCooldownMs?: number;
  canSend?: boolean;
  canFetch?: boolean;
  sendCooldownMs?: number;
  fetchCooldownMs?: number;
  cooldownSeconds?: number;
  storageBackend?: string;
  error?: string;
}

/**
 * Native Web Streams gzip compression for browser client.
 */
export async function compressPayload(obj: any): Promise<Uint8Array> {
  const jsonStr = JSON.stringify(obj);
  const stream = new Response(jsonStr).body;
  if (!stream) throw new Error('Compression stream unavailable');
  const compressedStream = stream.pipeThrough(new CompressionStream('gzip'));
  const res = new Response(compressedStream);
  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
}

/**
 * Native Web Streams gzip decompression for browser client.
 */
export async function decompressPayload(buf: ArrayBuffer | Uint8Array): Promise<any> {
  const stream = new Response(buf as BodyInit).body;
  if (!stream) throw new Error('Decompression stream unavailable');
  const decompressedStream = stream.pipeThrough(new DecompressionStream('gzip'));
  const res = new Response(decompressedStream);
  const text = await res.text();
  return JSON.parse(text);
}

/**
 * Fetches lightweight summary telemetry from the Cloudflare edge for this player's Personal Vault.
 */
export async function fetchVaultSummary(universe: string, playerId: string, vaultKey: string): Promise<VaultSummaryResponse> {
  if (!ALLY_OVERWATCH_ENABLED) {
    return {
      success: false,
      vaultRegistered: false,
      counts: { expeditions: 0, combats: 0, harvests: 0, discoveries: 0, planner: 0, radar: 0 },
      totalSyncs: 0,
      lastSentAt: null,
      lastFetchedAt: null,
      error: 'Personal Vault is temporarily disabled for maintenance.',
    };
  }
  const baseUrl = await getOverwatchApiUrl();
  try {
    const url = new URL(`${baseUrl}/api/v1/vault/summary`);
    url.searchParams.set('universeId', universe);
    url.searchParams.set('playerId', playerId);
    url.searchParams.set('vaultKey', vaultKey);

    const res = await fetchOverwatch(url.toString(), {
      method: 'GET',
      headers: {
        'Accept': 'application/json',
        'X-Nexus-Vault-Key': vaultKey,
      },
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      return {
        success: false,
        vaultRegistered: false,
        counts: { expeditions: 0, combats: 0, harvests: 0, discoveries: 0, planner: 0, radar: 0 },
        totalSyncs: 0,
        lastSentAt: null,
        lastFetchedAt: null,
        error: (err as any).error || `HTTP ${res.status}: ${res.statusText}`,
      };
    }

    const data = await res.json();
    return data;
  } catch (err: any) {
    return {
      success: false,
      vaultRegistered: false,
      counts: { expeditions: 0, combats: 0, harvests: 0, discoveries: 0, planner: 0, radar: 0 },
      totalSyncs: 0,
      lastSentAt: null,
      lastFetchedAt: null,
      error: err.message || 'Failed to connect to Personal Vault server',
    };
  }
}

export interface VaultProgressUpdate {
  stage: string;
  current: number;
  total: number;
  percent: number;
}

export interface VaultSendResult {
  success: boolean;
  saved?: VaultTelemetryCounts;
  totalLocal?: VaultTelemetryCounts;
  isDelta?: boolean;
  lastSentAt?: number;
  error?: string;
}

/**
 * Collects local device data (stripping flavor text and massive raw DOM payloads)
 * and sends it to the Cloudflare Personal Vault edge in manageable chunks with live progress.
 * Supports intelligent Delta Sync: skips unchanged records to save bandwidth & Cloudflare D1 write quotas.
 */
export async function sendLocalDataToVault(
  universe: string,
  playerId: string,
  vaultKey: string,
  deviceLabel: string = 'Local Terminal',
  onProgress?: (progress: VaultProgressUpdate) => void,
  options?: { forceFullResync?: boolean }
): Promise<VaultSendResult> {
  if (!ALLY_OVERWATCH_ENABLED) {
    return {
      success: false,
      error: 'Personal Vault is temporarily disabled for maintenance.',
    };
  }
  const baseUrl = await getOverwatchApiUrl();
  try {
    // 1. Gather local Dexie records for this player / universe
    onProgress?.({ stage: 'Reading local database records...', current: 0, total: 100, percent: 3 });
    const pidStr = String(playerId || '').trim();
    const pidNum = Number(pidStr);
    const pidVariants: any[] = [pidStr];
    if (!isNaN(pidNum) && String(pidNum) === pidStr) {
      pidVariants.push(pidNum);
    }

    const [
      localExpeditions,
      localCombats,
      localHarvests,
      localDiscoveries,
      allProjects,
      allSpiedPlanets,
      cartSetting,
      allTacticalNotes,
    ] = await Promise.all([
      db.expeditions.where('playerId').anyOf(pidVariants).toArray(),
      db.combatReports.where('playerId').anyOf(pidVariants).toArray(),
      db.debrisHarvests.where('playerId').anyOf(pidVariants).toArray(),
      db.lifeformDiscoveries.where('playerId').anyOf(pidVariants).toArray(),
      db.todoProjects.toArray(),
      db.spiedPlanets.toArray(),
      pidStr ? db.settings.get('costs_planner_cart_' + pidStr) : Promise.resolve(null),
      db.tacticalNotes.toArray(),
    ]);

    const filteredProjects = allProjects.filter(p => p.playerId && String(p.playerId).trim() === pidStr);
    const localRadar = allSpiedPlanets.filter(p =>
      isSameUniverse(p.universe, universe) &&
      (p.userPlayerId === pidStr || (!p.userPlayerId && pidVariants.includes(String(p.userPlayerId || ''))))
    );
    const localNotes = allTacticalNotes.filter(n => isSameUniverse(n.universe, universe));

    let cartItems: any[] = [];
    if (Array.isArray((cartSetting as any)?.cartItems)) {
      cartItems = (cartSetting as any).cartItems;
    }

    // 2. Compact payloads (Strip unnecessary bulk)
    const compactedExpeditions = localExpeditions.map(e => ({
      messageId: e.messageId,
      timestamp: e.timestamp,
      coords: e.coords,
      depletion: e.depletion,
      size: e.size,
      result: e.result,
      resultDetails: e.resultDetails,
    }));

    const cleanUni = cleanUniverseId(universe);
    const compactedCombats = localCombats
      .filter(c => !c.universe || isSameUniverse(c.universe, universe))
      .map(c => ({
        messageId: c.messageId,
        universe: c.universe || cleanUni || undefined,
        timestamp: c.timestamp,
        coords: c.coords,
        winner: c.winner,
        loot: c.loot,
        debris: c.debris,
        attackerLosses: c.attackerLosses,
        defenderLosses: c.defenderLosses,
        attackerName: c.attackerName,
        defenderName: c.defenderName,
        myLosses: c.myLosses,
        isAcs: c.isAcs,
        isExpedition: c.isExpedition,
        expeditionAttackType: c.expeditionAttackType,
        honor: c.honor,
        moonChance: c.moonChance,
      }));
    const compactedHarvests = localHarvests.map(h => {
      const msgId = String(h.messageId || (h.harvestKey ? h.harvestKey.replace(/^.+?_/, '') : '') || `${h.coords}_${h.timestamp}`);
      return {
        harvestKey: `${cleanUni}_${msgId}`,
        messageId: msgId,
        timestamp: h.timestamp,
        coords: h.coords,
        recycledResources: h.recycledResources,
        recyclerAmount: h.recyclerAmount,
      };
    });

    const compactedDiscoveries = localDiscoveries.map(d => ({
      messageId: d.messageId,
      timestamp: d.timestamp,
      coords: d.coords,
      lifeform: d.lifeform,
      discoveryType: d.discoveryType,
      lifeformGainedExperience: d.lifeformGainedExperience,
      artifactsFound: d.artifactsFound,
      artifactSize: d.artifactSize,
    }));

    const compactedTodos = filteredProjects.map(p => ({
      projectKey: p.projectKey,
      name: p.name,
      type: p.type,
      targetLevel: p.targetLevel,
      planetId: p.planetId,
      planetName: p.planetName,
      coords: p.coords,
      cost: p.cost,
      msuCost: p.msuCost,
      prodDelta: p.prodDelta,
      roiHours: p.roiHours,
      timestamp: p.timestamp,
    }));

    const compactedCart = cartItems.map(c => {
      const metal = Number(c.cost?.metal || 0);
      const crystal = Number(c.cost?.crystal || 0);
      const deut = Number(c.cost?.deuterium || 0);
      const msu = Math.round(metal + crystal * 1.5 + deut * 3);
      const safeId = c.id || `${c.planetId || 'global'}_${c.category}_${c.itemName}`;
      return {
        projectKey: `cart_${encodeURIComponent(safeId)}`,
        name: c.itemName || 'Project',
        type: `cart:${c.category || 'Mines'}:${c.itemId || 0}:${c.currentLevel || 0}:${c.quantity || 1}`,
        targetLevel: Number(c.targetLevel || 1),
        planetId: c.planetId ? String(c.planetId) : null,
        planetName: c.planetName ? String(c.planetName) : null,
        coords: c.coords ? String(c.coords) : null,
        cost: { metal, crystal, deuterium: deut },
        msuCost: msu,
        prodDelta: { metal: 0, crystal: 0, deuterium: 0 },
        roiHours: 0,
        timestamp: Date.now(),
      };
    });

    const compactedPlanner = [...compactedTodos, ...compactedCart];

    const compactedRadar = localRadar.map(r => ({
      planetKey: r.planetKey || `${cleanUni}_${r.userPlayerId || pidStr}_${r.planetId || r.coords}`,
      planetId: r.planetId || r.coords,
      playerId: r.playerId,
      userPlayerId: r.userPlayerId || pidStr,
      playerName: r.playerName,
      coords: r.coords,
      metalPerHour: r.metalPerHour,
      crystalPerHour: r.crystalPerHour,
      deuteriumPerHour: r.deuteriumPerHour,
      lastSpiedMetal: r.lastSpiedMetal,
      lastSpiedCrystal: r.lastSpiedCrystal,
      lastSpiedDeuterium: r.lastSpiedDeuterium,
      lastSpiedTimestamp: r.lastSpiedTimestamp,
      playerStatus: r.playerStatus,
      lastHashCode: r.lastHashCode,
      spyCount: r.spyCount,
      confidence: r.confidence,
      lootPercentage: r.lootPercentage,
      metalCapacity: r.metalCapacity,
      crystalCapacity: r.crystalCapacity,
      deuteriumCapacity: r.deuteriumCapacity,
      metalStorageLevel: r.metalStorageLevel,
      crystalStorageLevel: r.crystalStorageLevel,
      deuteriumStorageLevel: r.deuteriumStorageLevel,
    }));

    // 3. Inspect cloud vault telemetry for smart Delta Sync
    onProgress?.({ stage: 'Checking cloud vault status & deltas...', current: 0, total: 100, percent: 6 });
    let summary: VaultSummaryResponse | null = null;
    if (!options?.forceFullResync) {
      try {
        summary = await fetchVaultSummary(cleanUni, playerId, vaultKey);
      } catch (err) {
        console.warn('[PersonalVault] Failed to retrieve summary for delta sync:', err);
      }
    }

    const serverCounts = summary?.vaultRegistered ? summary.counts : null;
    const serverMaxTimes = summary?.vaultRegistered ? summary.maxTimestamps : null;
    let isDeltaSyncActive = false;

    // 1. Delta filter for expeditions
    let expeditionsToSend = compactedExpeditions;
    if (summary?.vaultRegistered && !options?.forceFullResync) {
      const serverCount = Number(serverCounts?.expeditions || 0);
      const maxTime = Number(serverMaxTimes?.expeditions || 0);

      if (maxTime > 0) {
        expeditionsToSend = compactedExpeditions.filter(e => Number(e.timestamp || 0) > maxTime);
        isDeltaSyncActive = true;
      } else if (serverCount > 0 && compactedExpeditions.length <= serverCount) {
        expeditionsToSend = [];
        isDeltaSyncActive = true;
      } else if (serverCount > 0 && compactedExpeditions.length > serverCount) {
        expeditionsToSend = compactedExpeditions.slice(serverCount);
        isDeltaSyncActive = true;
      }
    }

    // 2. Delta filter for combats
    let combatsToSend = compactedCombats;
    if (summary?.vaultRegistered && !options?.forceFullResync) {
      const serverCount = Number(serverCounts?.combats || 0);
      const maxTime = Number(serverMaxTimes?.combats || 0);

      if (maxTime > 0) {
        combatsToSend = compactedCombats.filter(c => Number(c.timestamp || 0) > maxTime);
        isDeltaSyncActive = true;
      } else if (serverCount > 0 && compactedCombats.length <= serverCount) {
        combatsToSend = [];
        isDeltaSyncActive = true;
      } else if (serverCount > 0 && compactedCombats.length > serverCount) {
        combatsToSend = compactedCombats.slice(serverCount);
        isDeltaSyncActive = true;
      }
    }

    // 3. Delta filter for harvests
    let harvestsToSend = compactedHarvests;
    if (summary?.vaultRegistered && !options?.forceFullResync) {
      const serverCount = Number(serverCounts?.harvests || 0);
      const maxTime = Number(serverMaxTimes?.harvests || 0);

      if (maxTime > 0) {
        harvestsToSend = compactedHarvests.filter(h => Number(h.timestamp || 0) > maxTime);
        isDeltaSyncActive = true;
      } else if (serverCount > 0 && compactedHarvests.length <= serverCount) {
        harvestsToSend = [];
        isDeltaSyncActive = true;
      } else if (serverCount > 0 && compactedHarvests.length > serverCount) {
        harvestsToSend = compactedHarvests.slice(serverCount);
        isDeltaSyncActive = true;
      }
    }

    // 4. Delta filter for discoveries
    let discoveriesToSend = compactedDiscoveries;
    if (summary?.vaultRegistered && !options?.forceFullResync) {
      const serverCount = Number(serverCounts?.discoveries || 0);
      const maxTime = Number(serverMaxTimes?.discoveries || 0);

      if (maxTime > 0) {
        discoveriesToSend = compactedDiscoveries.filter(d => Number(d.timestamp || 0) > maxTime);
        isDeltaSyncActive = true;
      } else if (serverCount > 0 && compactedDiscoveries.length <= serverCount) {
        discoveriesToSend = [];
        isDeltaSyncActive = true;
      } else if (serverCount > 0 && compactedDiscoveries.length > serverCount) {
        discoveriesToSend = compactedDiscoveries.slice(serverCount);
        isDeltaSyncActive = true;
      }
    }

    console.log('[PersonalVault] Delta sync assessment:', {
      vaultRegistered: summary?.vaultRegistered,
      serverCounts,
      serverMaxTimes,
      forceFullResync: options?.forceFullResync,
      toSend: {
        expeditions: expeditionsToSend.length,
        combats: combatsToSend.length,
        harvests: harvestsToSend.length,
        discoveries: discoveriesToSend.length,
        planner: compactedPlanner.length,
        radar: compactedRadar.length,
      }
    });

    const plannerToSend = compactedPlanner;
    const radarToSend = compactedRadar;

    const totalItemsToSend =
      expeditionsToSend.length +
      combatsToSend.length +
      harvestsToSend.length +
      discoveriesToSend.length +
      plannerToSend.length +
      radarToSend.length;

    // High-Speed Cloud Sync:
    onProgress?.({
      stage: 'Preparing cloud backup...',
      current: 40,
      total: 100,
      percent: 40,
    });

    const fullPayload = {
      universeId: cleanUni,
      playerId,
      vaultKey,
      deviceLabel,
      isDelta: isDeltaSyncActive,
      isFullResync: Boolean(options?.forceFullResync),
      expeditions: expeditionsToSend,
      combats: combatsToSend,
      harvests: harvestsToSend,
      discoveries: discoveriesToSend,
      plannerProjects: plannerToSend,
      radarTargets: radarToSend,
      tacticalNotes: localNotes,
    };

    const compressed = await compressPayload(fullPayload);
    const sizeKb = (compressed.byteLength / 1024).toFixed(1);

    onProgress?.({
      stage: `Uploading backup (${sizeKb} KB) to cloud...`,
      current: 80,
      total: 100,
      percent: 80,
    });

    const res = await fetchOverwatch(`${baseUrl}/api/v1/vault/send`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Vault-Compression': 'gzip',
        'X-Nexus-Vault-Key': vaultKey,
      },
      body: compressed.buffer as ArrayBuffer,
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error((err as any).error || `HTTP ${res.status}: ${res.statusText}`);
    }

    const resData = await res.json();

    onProgress?.({
      stage: 'Synchronization Complete',
      current: totalItemsToSend,
      total: Math.max(1, totalItemsToSend),
      percent: 100,
    });

    return {
      success: true,
      isDelta: isDeltaSyncActive,
      saved: {
        expeditions: expeditionsToSend.length,
        combats: combatsToSend.length,
        harvests: harvestsToSend.length,
        discoveries: discoveriesToSend.length,
        planner: plannerToSend.length,
        radar: radarToSend.length,
        notes: localNotes.length,
      },
      totalLocal: {
        expeditions: compactedExpeditions.length,
        combats: compactedCombats.length,
        harvests: compactedHarvests.length,
        discoveries: compactedDiscoveries.length,
        planner: compactedPlanner.length,
        radar: compactedRadar.length,
      },
      lastSentAt: Date.now(),
    };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to send data to Personal Vault' };
  }
}

export interface VaultFetchResult {
  success: boolean;
  hydrated?: VaultTelemetryCounts;
  lastFetchedAt?: number;
  error?: string;
}

/**
 * Fetches the source of truth from Cloudflare Personal Vault and hydrates local Dexie.
 * Enforces:
 * 1. Non-destructive merge (never wipes local entries).
 * 2. Highest production MSU/hour rule for Raid Radar coordinates.
 * 3. Latest timestamp rule for scanned resource values.
 */
export async function fetchVaultDataToLocal(
  universe: string,
  playerId: string,
  vaultKey: string,
  onProgress?: (progress: VaultProgressUpdate) => void,
  options?: { forceFullDownload?: boolean }
): Promise<VaultFetchResult> {
  if (!ALLY_OVERWATCH_ENABLED) {
    return {
      success: false,
      error: 'Personal Vault is temporarily disabled for maintenance.',
    };
  }
  const baseUrl = await getOverwatchApiUrl();
  try {
    onProgress?.({ stage: 'Connecting to Cloud Vault...', current: 0, total: 100, percent: 10 });
    const url = new URL(`${baseUrl}/api/v1/vault/fetch`);
    url.searchParams.set('universeId', universe);
    url.searchParams.set('playerId', playerId);
    url.searchParams.set('vaultKey', vaultKey);

    const pidStr = String(playerId || '').trim();
    const pidNum = Number(pidStr);
    const pidVariants: any[] = [pidStr];
    if (!isNaN(pidNum) && String(pidNum) === pidStr) {
      pidVariants.push(pidNum);
    }

    if (!options?.forceFullDownload) {
      // Fast delta query: inspect local latest timestamps accurately
      const getMaxTimestamp = async (table: any): Promise<number> => {
        try {
          const items = await table.where('playerId').anyOf(pidVariants).toArray();
          if (!items || items.length === 0) return 0;
          let max = 0;
          for (const item of items) {
            const t = Number(item.timestamp || 0);
            if (t > max) max = t;
          }
          return max;
        } catch {
          return 0;
        }
      };

      const [maxExp, maxCom, maxHarv, maxDisc] = await Promise.all([
        getMaxTimestamp(db.expeditions),
        getMaxTimestamp(db.combatReports),
        getMaxTimestamp(db.debrisHarvests),
        getMaxTimestamp(db.lifeformDiscoveries),
      ]);

      if (maxExp > 0) url.searchParams.set('sinceExpTimestamp', String(maxExp));
      if (maxCom > 0) url.searchParams.set('sinceComTimestamp', String(maxCom));
      if (maxHarv > 0) url.searchParams.set('sinceHarvTimestamp', String(maxHarv));
      if (maxDisc > 0) url.searchParams.set('sinceDiscTimestamp', String(maxDisc));
    } else {
      url.searchParams.set('forceFullDownload', '1');
      url.searchParams.set('isFullResync', '1');
    }

    const res = await fetchOverwatch(url.toString(), {
      method: 'GET',
      headers: {
        'Accept': 'application/json',
        'X-Nexus-Vault-Key': vaultKey,
        'X-Vault-Compression': 'gzip',
      },
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      return { success: false, error: (err as any).error || `HTTP ${res.status}: ${res.statusText}` };
    }

    onProgress?.({ stage: 'Processing cloud data...', current: 20, total: 100, percent: 25 });
    let data: any;
    const isCompressed = res.headers.get('x-vault-compression') === 'gzip' ||
      res.headers.get('content-type') === 'application/octet-stream';

    if (isCompressed) {
      try {
        const buf = await res.arrayBuffer();
        data = await decompressPayload(buf);
      } catch {
        data = await res.json();
      }
    } else {
      data = await res.json();
    }

    const expeditions: Expedition[] = data.expeditions || [];
    const combats: CombatReport[] = data.combats || [];
    const harvests: DebrisHarvest[] = data.harvests || [];
    const discoveries: LifeformDiscovery[] = data.discoveries || [];
    const plannerProjects: TodoProject[] = data.plannerProjects || [];
    const incomingRadar: SpiedPlanet[] = data.radarTargets || [];
    const incomingNotes: TacticalNote[] = data.tacticalNotes || [];

    // Helper to bulkPut in batches to avoid locking the IndexedDB thread
    const chunkedBulkPut = async <T>(table: any, items: T[], batchSize = 1000, label = 'records') => {
      for (let i = 0; i < items.length; i += batchSize) {
        const chunk = items.slice(i, i + batchSize);
        await table.bulkPut(chunk);
        await new Promise(resolve => setTimeout(resolve, 0)); // yield thread
      }
    };

    // Save standard append-only tables
    if (expeditions.length > 0) {
      onProgress?.({ stage: `Restoring ${expeditions.length.toLocaleString()} Expeditions...`, current: 30, total: 100, percent: 40 });
      await chunkedBulkPut(db.expeditions, expeditions, 1000, 'expeditions');
    }

    if (combats.length > 0) {
      onProgress?.({ stage: `Downloading ${combats.length.toLocaleString()} Combats...`, current: 50, total: 100, percent: 60 });
      await chunkedBulkPut(db.combatReports, combats, 1000, 'combats');
    }

    if (harvests.length > 0) {
      const cleanUni = cleanUniverseId(universe);
      const mappedHarvests: DebrisHarvest[] = harvests.map((h: any) => {
        const msgId = String(h.messageId || (h.harvestKey ? h.harvestKey.replace(/^.+?_/, '') : '') || `${h.coords}_${h.timestamp}`);
        return {
          harvestKey: `${cleanUni}_${msgId}`,
          messageId: msgId,
          playerId: String(playerId),
          universe: cleanUni,
          timestamp: Number(h.timestamp || Date.now()),
          coords: String(h.coords || ''),
          recycledResources: h.recycledResources || {
            metal: Number(h.metal || 0),
            crystal: Number(h.crystal || 0),
            deuterium: Number(h.deut || 0),
          },
          recyclerAmount: Number(h.recyclerAmount || 0),
          tracked: true,
        };
      });
      await chunkedBulkPut(db.debrisHarvests, mappedHarvests, 500, 'harvests');
    }

    if (discoveries.length > 0) {
      onProgress?.({ stage: `Downloading ${discoveries.length.toLocaleString()} Lifeform Discoveries...`, current: 70, total: 100, percent: 75 });
      await chunkedBulkPut(db.lifeformDiscoveries, discoveries, 1000, 'discoveries');
    }

    if (plannerProjects.length > 0) {
      const todoItems: TodoProject[] = [];
      const incomingCartItems: any[] = [];

      for (const p of plannerProjects) {
        if (String(p.projectKey).startsWith('cart_') || String(p.type).startsWith('cart:')) {
          // Reconstruct CartItem
          const parts = String(p.type).split(':');
          const category = parts[1] || 'Mines';
          const itemId = Number(parts[2] || 0);
          const currentLevel = Number(parts[3] || 0);
          const quantity = parts[4] ? Number(parts[4]) : undefined;
          const rawId = String(p.projectKey).replace(/^cart_/, '');
          let decodedId = rawId;
          try {
            decodedId = decodeURIComponent(rawId);
          } catch {
            decodedId = rawId;
          }

          incomingCartItems.push({
            id: decodedId || `${p.planetId || 'global'}_${category}_${p.name}`,
            planetId: p.planetId || '',
            planetName: p.planetName || '',
            coords: p.coords || '',
            category,
            itemId,
            itemName: p.name,
            currentLevel,
            targetLevel: p.targetLevel || 1,
            quantity,
            cost: {
              metal: Number(p.cost?.metal || 0),
              crystal: Number(p.cost?.crystal || 0),
              deuterium: Number(p.cost?.deuterium || 0),
            },
          });
        } else {
          todoItems.push(p);
        }
      }

      // Restore TodoProjects
      for (const p of todoItems) {
        const existing = await db.todoProjects.where('projectKey').equals(p.projectKey).first();
        if (existing) {
          await db.todoProjects.update(existing.id!, {
            name: p.name,
            type: p.type,
            targetLevel: p.targetLevel,
            planetId: p.planetId,
            planetName: p.planetName,
            coords: p.coords,
            cost: p.cost,
            msuCost: p.msuCost,
            prodDelta: p.prodDelta,
            roiHours: p.roiHours,
            timestamp: p.timestamp,
          });
        } else {
          await db.todoProjects.add(p);
        }
      }

      // Restore Costs Planner Cart items into db.settings
      if (incomingCartItems.length > 0) {
        const pidStr = String(playerId || '').trim();
        const cartKey = 'costs_planner_cart_' + pidStr;
        const currentSetting = await db.settings.get(cartKey);
        const existingCart: any[] = Array.isArray((currentSetting as any)?.cartItems)
          ? (currentSetting as any).cartItems
          : [];

        const mergedCart = [...existingCart];
        for (const inc of incomingCartItems) {
          const matchIdx = mergedCart.findIndex(c =>
            c.id === inc.id ||
            (c.category === inc.category && c.planetId === inc.planetId && c.itemName === inc.itemName)
          );
          if (matchIdx >= 0) {
            mergedCart[matchIdx] = {
              ...mergedCart[matchIdx],
              ...inc,
            };
          } else {
            mergedCart.push(inc);
          }
        }

        await db.settings.put({
          id: cartKey,
          cartItems: mergedCart,
        } as any);
      }
    }

    // Hydrate Raid Radar with smart highest-production resolution using bulkPut
    onProgress?.({ stage: 'Merging Raid Radar Targets...', current: 85, total: 100, percent: 85 });
    let radarUpdatedCount = 0;
    const allLocalRadar = await db.spiedPlanets.toArray();
    const existingLocalRadar = allLocalRadar.filter(p => isSameUniverse(p.universe, universe) && (p.userPlayerId === pidStr || (!p.userPlayerId && pidVariants.includes(String(p.userPlayerId || '')))));
    const localRadarMap = new Map<string, SpiedPlanet>();
    for (const r of existingLocalRadar) {
      if (r.coords) {
        localRadarMap.set(r.coords, r);
      }
    }

    const cleanUni = cleanUniverseId(universe);
    const resolvedRadarPlanets: SpiedPlanet[] = [];
    const obsoleteRadarKeys: string[] = [];

    for (const incoming of incomingRadar) {
      if (!incoming.coords) continue;
      const targetPlanetKey = incoming.planetKey && incoming.planetKey.startsWith(`${cleanUni}_${pidStr}_`)
        ? incoming.planetKey
        : `${cleanUni}_${pidStr}_${incoming.planetId || incoming.coords}`;

      const incomingNormalized: SpiedPlanet = {
        ...incoming,
        universe: cleanUni,
        userPlayerId: pidStr,
        planetKey: targetPlanetKey,
      };

      const local = localRadarMap.get(incoming.coords);

      if (!local) {
        resolvedRadarPlanets.push(incomingNormalized);
        radarUpdatedCount++;
      } else {
        const incomingMsuPerHour = (incoming.metalPerHour || 0) + 1.5 * (incoming.crystalPerHour || 0) + 3.0 * (incoming.deuteriumPerHour || 0);
        const localMsuPerHour = (local.metalPerHour || 0) + 1.5 * (local.crystalPerHour || 0) + 3.0 * (local.deuteriumPerHour || 0);

        const takeIncomingProduction = incomingMsuPerHour > localMsuPerHour;
        const resolvedMetalPerHour = takeIncomingProduction ? incoming.metalPerHour : local.metalPerHour;
        const resolvedCrystalPerHour = takeIncomingProduction ? incoming.crystalPerHour : local.crystalPerHour;
        const resolvedDeutPerHour = takeIncomingProduction ? incoming.deuteriumPerHour : local.deuteriumPerHour;

        const takeIncomingResources = (incoming.lastSpiedTimestamp || 0) >= (local.lastSpiedTimestamp || 0);
        const resolvedSpiedMetal = takeIncomingResources ? incoming.lastSpiedMetal : local.lastSpiedMetal;
        const resolvedSpiedCrystal = takeIncomingResources ? incoming.lastSpiedCrystal : local.lastSpiedCrystal;
        const resolvedSpiedDeut = takeIncomingResources ? incoming.lastSpiedDeuterium : local.lastSpiedDeuterium;
        const resolvedTimestamp = takeIncomingResources ? incoming.lastSpiedTimestamp : local.lastSpiedTimestamp;
        const resolvedHashCode = takeIncomingResources ? (incoming.lastHashCode || local.lastHashCode) : local.lastHashCode;
        const resolvedLootPct = takeIncomingResources ? (incoming.lootPercentage || local.lootPercentage) : local.lootPercentage;

        const resolvedMetalCap = (incoming.metalCapacity && incoming.metalCapacity > 0) ? incoming.metalCapacity : local.metalCapacity;
        const resolvedCrystalCap = (incoming.crystalCapacity && incoming.crystalCapacity > 0) ? incoming.crystalCapacity : local.crystalCapacity;
        const resolvedDeutCap = (incoming.deuteriumCapacity && incoming.deuteriumCapacity > 0) ? incoming.deuteriumCapacity : local.deuteriumCapacity;

        if (local.planetKey && local.planetKey !== targetPlanetKey) {
          obsoleteRadarKeys.push(local.planetKey);
        }

        resolvedRadarPlanets.push({
          ...local,
          planetKey: targetPlanetKey,
          universe: cleanUni,
          userPlayerId: pidStr,
          metalPerHour: resolvedMetalPerHour,
          crystalPerHour: resolvedCrystalPerHour,
          deuteriumPerHour: resolvedDeutPerHour,
          lastSpiedMetal: resolvedSpiedMetal,
          lastSpiedCrystal: resolvedSpiedCrystal,
          lastSpiedDeuterium: resolvedSpiedDeut,
          lastSpiedTimestamp: resolvedTimestamp,
          lastHashCode: resolvedHashCode,
          lootPercentage: resolvedLootPct,
          metalCapacity: resolvedMetalCap,
          crystalCapacity: resolvedCrystalCap,
          deuteriumCapacity: resolvedDeutCap,
          spyCount: Math.max(local.spyCount || 0, incoming.spyCount || 0),
          confidence: Math.max(local.confidence || 0, incoming.confidence || 0),
          playerName: incoming.playerName || local.playerName,
          playerStatus: (incoming.playerStatus && incoming.playerStatus.length > 0) ? incoming.playerStatus : local.playerStatus,
        });
        radarUpdatedCount++;
      }
    }

    if (obsoleteRadarKeys.length > 0) {
      await db.spiedPlanets.bulkDelete(obsoleteRadarKeys);
    }
    if (resolvedRadarPlanets.length > 0) {
      await chunkedBulkPut(db.spiedPlanets, resolvedRadarPlanets, 500, 'radar');
    }

    if (incomingNotes.length > 0) {
      onProgress?.({ stage: `Restoring ${incomingNotes.length.toLocaleString()} Tactical Dossiers...`, current: 90, total: 100, percent: 92 });
      await chunkedBulkPut(db.tacticalNotes, incomingNotes, 500, 'notes');
    }

    onProgress?.({ stage: 'Download Complete', current: 100, total: 100, percent: 100 });

    return {
      success: true,
      hydrated: {
        expeditions: expeditions.length,
        combats: combats.length,
        harvests: harvests.length,
        discoveries: discoveries.length,
        planner: plannerProjects.length,
        radar: radarUpdatedCount,
        notes: incomingNotes.length,
      },
      lastFetchedAt: data.lastFetchedAt || Date.now(),
    };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to download data from Personal Vault' };
  }
}
