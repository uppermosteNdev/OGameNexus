import { cleanUniverseId } from '../utils/universe';

export interface NexusLoginSyncState {
  bootstrappedInSession: boolean;
  lastBootstrapAt: number;
  importExportNextResetAt: number;
  inventoryLastSyncedAt: number;
  inventoryDirty: boolean;
  inventoryDirtyReason?: string;
}

export interface LoginBootstrapDecision {
  shouldRun: boolean;
  reason: 'lobby_referrer' | 'new_browser_session' | 'first_run' | 'already_bootstrapped';
  state: NexusLoginSyncState;
}

export interface InventorySyncMeta {
  lastSyncedAt: number;
  dirty: boolean;
  dirtyReason?: string;
}

const LOGIN_STATE_PREFIX = 'nexus_login_state_';
const LOBBY_DEDUPE_MS = 60 * 1000;
const CONCURRENT_TAB_DEDUPE_MS = 15 * 1000;

export function getLoginStateStorageKey(universe: string, playerId: string): string {
  const cleanUni = cleanUniverseId(universe || window.location.hostname);
  return `${LOGIN_STATE_PREFIX}${cleanUni}_${String(playerId).trim()}`;
}

export function getInventoryMetaStorageKey(playerId: string): string {
  return `nexus_inventory_meta_${String(playerId).trim()}`;
}

function defaultLoginState(): NexusLoginSyncState {
  return {
    bootstrappedInSession: false,
    lastBootstrapAt: 0,
    importExportNextResetAt: 0,
    inventoryLastSyncedAt: 0,
    inventoryDirty: false
  };
}

function isStorageAvailable(): boolean {
  return typeof chrome !== 'undefined' && Boolean(chrome.runtime?.id) && Boolean(chrome.storage?.local);
}

/**
 * Computes the exact timestamp (ms) of the next OGame server midnight (00:00:00 server time)
 * by reading OGame's live `.OGameClock` wall clock (works accurately in any community/timezone).
 * Adds a 30s safety margin past midnight so the server has already rolled over the daily offer.
 */
export function computeNextServerMidnightMs(
  nowMs = Date.now(),
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined
): number {
  const SAFETY_BUFFER_SEC = 30;
  try {
    const clockEl = doc?.querySelector('.OGameClock');
    const clockText = clockEl?.textContent || '';
    const match = clockText.match(/(\d{1,2}):(\d{2}):(\d{2})/);
    if (match) {
      const hours = parseInt(match[1], 10);
      const minutes = parseInt(match[2], 10);
      const seconds = parseInt(match[3], 10);
      if (hours >= 0 && hours < 24 && minutes >= 0 && minutes < 60 && seconds >= 0 && seconds < 60) {
        const elapsedTodaySec = hours * 3600 + minutes * 60 + seconds;
        const remainingSec = Math.max(60, 86400 - elapsedTodaySec) + SAFETY_BUFFER_SEC;
        return nowMs + remainingSec * 1000;
      }
    }
  } catch {
    // Fallback below
  }

  // Fallback: next UTC midnight + 30s buffer
  const d = new Date(nowMs);
  const nextUtcMidnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, SAFETY_BUFFER_SEC);
  return nextUtcMidnight;
}

/**
 * Computes the next Import/Export reset timestamp (ms).
 * When an intraday multi-offer window message includes a future server time (e.g. "12:00"),
 * computes that exact upcoming server time from `.OGameClock`; otherwise falls back to next server midnight.
 */
export function computeNextImportExportResetMs(
  resetHintText?: string | null,
  nowMs = Date.now(),
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined
): number {
  const SAFETY_BUFFER_SEC = 30;
  try {
    if (resetHintText) {
      const hintMatch = resetHintText.match(/\b(\d{1,2})[:h](\d{2})\b/i);
      const clockText = doc?.querySelector('.OGameClock')?.textContent || '';
      const clockMatch = clockText.match(/(\d{1,2}):(\d{2}):(\d{2})/);
      if (hintMatch && clockMatch) {
        const targetH = parseInt(hintMatch[1], 10);
        const targetM = parseInt(hintMatch[2], 10);
        const curH = parseInt(clockMatch[1], 10);
        const curM = parseInt(clockMatch[2], 10);
        const curS = parseInt(clockMatch[3], 10);
        if (
          targetH >= 0 && targetH < 24 && targetM >= 0 && targetM < 60 &&
          curH >= 0 && curH < 24 && curM >= 0 && curM < 60 && curS >= 0 && curS < 60
        ) {
          const elapsedSec = curH * 3600 + curM * 60 + curS;
          const targetSec = targetH * 3600 + targetM * 60;
          if (targetSec > elapsedSec + 60) {
            return nowMs + (targetSec - elapsedSec + SAFETY_BUFFER_SEC) * 1000;
          }
        }
      }
    }
  } catch {
    // Fall back to server midnight
  }
  return computeNextServerMidnightMs(nowMs, doc);
}

export async function getLoginSyncState(universe: string, playerId: string): Promise<NexusLoginSyncState> {
  if (!playerId || !isStorageAvailable()) {
    return defaultLoginState();
  }
  const key = getLoginStateStorageKey(universe, playerId);
  try {
    const res = await chrome.storage.local.get(key);
    const raw = res?.[key];
    if (raw && typeof raw === 'object') {
      return {
        ...defaultLoginState(),
        ...raw
      };
    }
  } catch {
    // ignore storage errors on context invalidation
  }
  return defaultLoginState();
}

async function patchLoginSyncState(
  universe: string,
  playerId: string,
  patch: Partial<NexusLoginSyncState>
): Promise<NexusLoginSyncState> {
  const current = await getLoginSyncState(universe, playerId);
  const next: NexusLoginSyncState = { ...current, ...patch };
  if (playerId && isStorageAvailable()) {
    const key = getLoginStateStorageKey(universe, playerId);
    try {
      await chrome.storage.local.set({ [key]: next });
    } catch {
      // ignore storage errors
    }
  }
  return next;
}

/**
 * 3-Signal Login Bootstrap Detector (runs in <2ms, safely inside the 3.0s PAGE_LOAD window):
 * 1. Lobby Referrer: player just entered the game from lobby.ogame.gameforge.com (60s dedupe)
 * 2. New Browser Session: bootstrappedInSession was reset by background chrome.runtime.onStartup / onInstalled
 * 3. First Run / Empty Cache: no prior bootstrap recorded for this (universe, playerId)
 */
export async function shouldRunLoginBootstrap(
  universe: string,
  playerId: string,
  now = Date.now()
): Promise<LoginBootstrapDecision> {
  const state = await getLoginSyncState(universe, playerId);

  // Prevent simultaneous multi-tab startup burst from firing twice
  if (state.lastBootstrapAt > 0 && now - state.lastBootstrapAt < CONCURRENT_TAB_DEDUPE_MS) {
    return { shouldRun: false, reason: 'already_bootstrapped', state };
  }

  // Signal 1: Fresh login / 03:00 daily relog / session timeout relog / universe switch via OGame Lobby
  let fromLobby = false;
  try {
    fromLobby = typeof document !== 'undefined' && document.referrer.includes('lobby.ogame.gameforge.com');
  } catch {
    fromLobby = false;
  }

  if (fromLobby && now - state.lastBootstrapAt >= LOBBY_DEDUPE_MS) {
    return { shouldRun: true, reason: 'lobby_referrer', state };
  }

  // Signal 2: First-time visit / cleared cache
  if (!state.lastBootstrapAt) {
    return { shouldRun: true, reason: 'first_run', state };
  }

  // Signal 3: Browser restart or extension update cleared session flag
  if (!state.bootstrappedInSession) {
    return { shouldRun: true, reason: 'new_browser_session', state };
  }

  return { shouldRun: false, reason: 'already_bootstrapped', state };
}

/**
 * Atomically marks the account as bootstrapped BEFORE awaiting network fetches
 * to prevent multi-tab race conditions.
 */
export async function markLoginBootstrapped(
  universe: string,
  playerId: string,
  now = Date.now()
): Promise<NexusLoginSyncState> {
  return patchLoginSyncState(universe, playerId, {
    bootstrappedInSession: true,
    lastBootstrapAt: now
  });
}

/**
 * Reverts session bootstrap flag if a login bootstrap completely failed (e.g. offline),
 * allowing the next active page navigation to retry once.
 */
export async function clearAccountBootstrapFlag(universe: string, playerId: string): Promise<void> {
  await patchLoginSyncState(universe, playerId, {
    bootstrappedInSession: false,
    lastBootstrapAt: 0
  });
}

/**
 * Returns true only when Import/Export has not been checked for the current OGame server day.
 */
export async function isImportExportRefreshNeeded(
  universe: string,
  playerId: string,
  now = Date.now()
): Promise<boolean> {
  const state = await getLoginSyncState(universe, playerId);
  if (!state.importExportNextResetAt) return true;
  return now >= state.importExportNextResetAt;
}

/**
 * Records that Import/Export is synchronized for the current server day until next server midnight.
 */
export async function markImportExportSynced(
  universe: string,
  playerId: string,
  nextResetAt?: number
): Promise<number> {
  const resetTs = nextResetAt ?? computeNextServerMidnightMs();
  await patchLoginSyncState(universe, playerId, {
    importExportNextResetAt: resetTs
  });
  return resetTs;
}

export async function getInventoryMeta(universe: string, playerId: string): Promise<InventorySyncMeta> {
  if (!playerId || !isStorageAvailable()) {
    return { lastSyncedAt: 0, dirty: false };
  }
  if (universe) {
    const state = await getLoginSyncState(universe, playerId);
    if (state.inventoryLastSyncedAt > 0 || state.inventoryDirty) {
      return {
        lastSyncedAt: state.inventoryLastSyncedAt,
        dirty: state.inventoryDirty,
        dirtyReason: state.inventoryDirtyReason
      };
    }
  }
  try {
    const metaKey = getInventoryMetaStorageKey(playerId);
    const timeKey = `nexus_player_inventory_time_${String(playerId).trim()}`;
    const res = await chrome.storage.local.get([metaKey, timeKey]);
    const meta = res?.[metaKey];
    if (meta && typeof meta === 'object') {
      return {
        lastSyncedAt: Number(meta.lastSyncedAt || res?.[timeKey] || 0),
        dirty: Boolean(meta.dirty),
        dirtyReason: meta.dirtyReason
      };
    }
    return {
      lastSyncedAt: Number(res?.[timeKey] || 0),
      dirty: false
    };
  } catch {
    return { lastSyncedAt: 0, dirty: false };
  }
}

export async function markInventorySynced(
  universe: string,
  playerId: string,
  now = Date.now()
): Promise<void> {
  if (!playerId) return;
  if (universe) {
    await patchLoginSyncState(universe, playerId, {
      inventoryLastSyncedAt: now,
      inventoryDirty: false,
      inventoryDirtyReason: undefined
    });
  }
  if (isStorageAvailable()) {
    try {
      await chrome.storage.local.set({
        [getInventoryMetaStorageKey(playerId)]: {
          lastSyncedAt: now,
          dirty: false
        } as InventorySyncMeta
      });
    } catch {
      // ignore
    }
  }
}

export async function markInventoryDirty(
  universe: string,
  playerId: string,
  reason = 'New items obtained'
): Promise<void> {
  if (!playerId) return;
  let lastSyncedAt = 0;
  if (universe) {
    const next = await patchLoginSyncState(universe, playerId, {
      inventoryDirty: true,
      inventoryDirtyReason: reason
    });
    lastSyncedAt = next.inventoryLastSyncedAt;
  }
  if (isStorageAvailable()) {
    try {
      const metaKey = getInventoryMetaStorageKey(playerId);
      if (!lastSyncedAt) {
        const res = await chrome.storage.local.get([metaKey, `nexus_player_inventory_time_${String(playerId).trim()}`]);
        lastSyncedAt = Number(res?.[metaKey]?.lastSyncedAt || res?.[`nexus_player_inventory_time_${String(playerId).trim()}`] || 0);
      }
      await chrome.storage.local.set({
        [metaKey]: {
          lastSyncedAt,
          dirty: true,
          dirtyReason: reason
        } as InventorySyncMeta
      });
    } catch {
      // ignore
    }
  }
}
