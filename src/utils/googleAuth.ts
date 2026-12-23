import { fetchExternal } from './networkGuard';
import { clearLocalVmk } from './cloudSyncCrypto';

export const CLOUD_WORKER_URL = 'https://nexus-sync-worker.nexus-overwatch.workers.dev';
export const GOOGLE_CLIENT_ID = '827037596104-kfqenf6ediif1p2dc5erta847hdmn5ep.apps.googleusercontent.com';
export const CLOUD_CONSENT_VERSION = 'v1';
export const CLOUD_AUTH_STORAGE_KEY = 'nexus_cloud_auth';
export const CLOUD_AUTH_UPDATED_EVENT = 'nexus-google-auth-updated';

const REGISTERED_EXTENSION_REDIRECT_URIS = new Set<string>([
  'https://djpbfpknhalhhjjdojgbimlnjlainnnl.chromiumapp.org/oauth2',
  'https://iadbnpggklcnmjndildidalmfgdjhakp.chromiumapp.org/oauth2',
  'https://eaba090f77f407090375108e84a30b5612222c99.extensions.allizom.org/oauth2',
]);

export interface GoogleAccount {
  id: string;
  userId: string;
  email: string;
  name: string;
  picture: string;
  consentVersion?: string;
  encryptionVersion?: number;
  vaultEpoch?: number;
  wrappedVmk?: string | null;
}

export interface CloudSessionDevice {
  sessionId: string;
  deviceLabel: string;
  browser: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  isCurrent: boolean;
}

export interface StoredCloudAuth {
  user: GoogleAccount;
  accessToken: string;
  expiresAt: number;
  refreshToken: string;
  sessionId: string;
  deviceLabel: string;
  browser: string;
  consentVersion: string;
  consentAcceptedAt: number;
}

export type GoogleSignInResult =
  | { status: 'signed_in'; user: GoogleAccount }
  | { status: 'fallback_required'; startUrl: string; reason: string }
  | { status: 'cancelled' }
  | { status: 'error'; message: string };

let activeRefreshPromise: Promise<string | null> | null = null;

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function generateRandomBase64Url(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

async function computePkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64UrlEncode(new Uint8Array(digest));
}

export function detectDeviceInfo(): { browser: string; deviceLabel: string } {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  let browser = 'Browser';
  if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/Safari\//i.test(ua)) browser = 'Safari';

  let os = 'Desktop';
  if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Macintosh|Mac OS X/i.test(ua)) os = 'macOS';
  else if (/CrOS/i.test(ua)) os = 'ChromeOS';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Linux/i.test(ua)) os = 'Linux';

  return {
    browser,
    deviceLabel: `${browser} on ${os}`,
  };
}

export async function detectDeviceInfoAsync(): Promise<{ browser: string; deviceLabel: string }> {
  const base = detectDeviceInfo();
  try {
    const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
    if (nav?.brave && typeof nav.brave.isBrave === 'function') {
      const isBrave = await nav.brave.isBrave();
      if (isBrave) {
        const osMatch = base.deviceLabel.match(/ on (.+)$/);
        const os = osMatch ? osMatch[1] : 'Desktop';
        return { browser: 'Brave', deviceLabel: `Brave on ${os}` };
      }
    }
  } catch {}
  return base;
}

async function clearLocalSyncMetadata() {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.remove(['nexus_cloud_sync_config', 'nexus_cloud_dirty_queue']);
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('nexus-cloud-sync-updated'));
  }
}

function broadcastAuthChange() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CLOUD_AUTH_UPDATED_EVENT));
  }
}

async function readStoredCloudAuth(): Promise<StoredCloudAuth | null> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return null;
  const data = await chrome.storage.local.get(CLOUD_AUTH_STORAGE_KEY);
  return (data?.[CLOUD_AUTH_STORAGE_KEY] as StoredCloudAuth) || null;
}

async function saveStoredCloudAuth(payload: {
  accessToken: string;
  expiresAt: number;
  expiresInSec?: number;
  refreshToken: string;
  sessionId: string;
  user: {
    userId: string;
    email: string;
    name: string;
    picture: string;
    consentVersion?: string;
    encryptionVersion?: number;
    vaultEpoch?: number;
    wrappedVmk?: string | null;
  };
}): Promise<GoogleAccount> {
  const { browser, deviceLabel } = await detectDeviceInfoAsync();
  const prevStored = await readStoredCloudAuth();
  const isSameUser = Boolean(prevStored?.user?.userId && prevStored.user.userId === payload.user.userId);
  if (prevStored?.user?.userId && !isSameUser) {
    await clearLocalSyncMetadata();
    await clearLocalVmk(prevStored.user.userId);
  }
  // Server no longer persists Google email/name/picture in D1, so preserve locally cached profile for the same user
  const incomingName = payload.user.name && payload.user.name !== 'Nexus Cloud' ? payload.user.name : '';
  const normalizedUser: GoogleAccount = {
    id: payload.user.userId,
    userId: payload.user.userId,
    email: payload.user.email || (isSameUser ? prevStored?.user?.email || '' : ''),
    name: incomingName || (isSameUser ? prevStored?.user?.name || '' : '') || payload.user.name || 'Nexus Cloud',
    picture: payload.user.picture || (isSameUser ? prevStored?.user?.picture || '' : ''),
    consentVersion: payload.user.consentVersion || CLOUD_CONSENT_VERSION,
    encryptionVersion: payload.user.encryptionVersion ?? (isSameUser ? prevStored?.user?.encryptionVersion ?? 0 : 0),
    vaultEpoch: payload.user.vaultEpoch ?? (isSameUser ? prevStored?.user?.vaultEpoch ?? 1 : 1),
    wrappedVmk: payload.user.wrappedVmk !== undefined ? payload.user.wrappedVmk : (isSameUser ? prevStored?.user?.wrappedVmk ?? null : null),
  };

  // Compute expiry relative to local Date.now() when expiresInSec is provided so client PC clock skew
  // never causes 1h-too-early /auth/refresh spam or 1h-late 401 loops.
  const localNow = Date.now();
  const safeExpiresAt =
    typeof payload.expiresInSec === 'number' && payload.expiresInSec > 60
      ? localNow + payload.expiresInSec * 1000
      : payload.expiresAt;

  const stored: StoredCloudAuth = {
    user: normalizedUser,
    accessToken: payload.accessToken,
    expiresAt: safeExpiresAt,
    refreshToken: payload.refreshToken,
    sessionId: payload.sessionId,
    deviceLabel,
    browser,
    consentVersion: normalizedUser.consentVersion || CLOUD_CONSENT_VERSION,
    consentAcceptedAt: localNow,
  };

  await chrome.storage.local.set({ [CLOUD_AUTH_STORAGE_KEY]: stored });
  await chrome.storage.local.remove(['googleAccessToken', 'googleTokenExpiry', 'googleAccount']);
  broadcastAuthChange();
  return normalizedUser;
}

async function clearLocalCloudAuth(resetSyncMetadata = false) {
  const prev = await readStoredCloudAuth();
  await clearLocalVmk(prev?.user?.userId);
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.remove([
      CLOUD_AUTH_STORAGE_KEY,
      'googleAccessToken',
      'googleTokenExpiry',
      'googleAccount',
    ]);
  }
  if (resetSyncMetadata) {
    await clearLocalSyncMetadata();
  }
  broadcastAuthChange();
}

function getIdentityApi(): any {
  const g = globalThis as any;
  return g?.browser?.identity || (typeof chrome !== 'undefined' ? chrome.identity : null);
}

async function launchWebAuthFlowCompat(identityApi: any, authUrl: string): Promise<string | null> {
  // Firefox browser.identity.launchWebAuthFlow returns a Promise; Chrome accepts a callback
  if (identityApi.launchWebAuthFlow.length <= 1) {
    return await identityApi.launchWebAuthFlow({ url: authUrl, interactive: true });
  }
  return new Promise<string | null>((resolve, reject) => {
    identityApi.launchWebAuthFlow({ url: authUrl, interactive: true }, (responseUrl?: string) => {
      const err = chrome?.runtime?.lastError;
      if (err) {
        reject(new Error(err.message || 'OAuth popup failed'));
        return;
      }
      resolve(responseUrl || null);
    });
  });
}

export function getFallbackSignInUrl(): string {
  return `${CLOUD_WORKER_URL}/api/v2/auth/google/start`;
}

/**
 * Initiates opt-in Google Sign-In using OAuth 2.0 PKCE.
 * Automatically falls back to the Worker-hosted browser flow on Opera/Edge/sideloaded builds.
 */
export async function signInWithGoogle(): Promise<GoogleSignInResult> {
  try {
    const identityApi = getIdentityApi();
    const redirectUri =
      identityApi && typeof identityApi.getRedirectURL === 'function'
        ? identityApi.getRedirectURL('oauth2')
        : '';

    if (
      !identityApi ||
      typeof identityApi.launchWebAuthFlow !== 'function' ||
      !redirectUri ||
      !REGISTERED_EXTENSION_REDIRECT_URIS.has(redirectUri)
    ) {
      return {
        status: 'fallback_required',
        startUrl: getFallbackSignInUrl(),
        reason: 'This browser build uses Nexus Browser Code Sign-In.',
      };
    }

    const state = generateRandomBase64Url(24);
    const codeVerifier = generateRandomBase64Url(32);
    const codeChallenge = await computePkceChallenge(codeVerifier);

    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', GOOGLE_CLIENT_ID);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', 'openid email profile');
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('prompt', 'select_account');

    let responseUrl: string | null = null;
    try {
      responseUrl = await launchWebAuthFlowCompat(identityApi, authUrl.toString());
    } catch (flowErr: any) {
      const msg = String(flowErr?.message || '');
      if (/cancel|closed|user did not approve/i.test(msg)) {
        return { status: 'cancelled' };
      }
      return {
        status: 'fallback_required',
        startUrl: getFallbackSignInUrl(),
        reason: msg || 'Interactive popup unavailable; use Browser Code Sign-In.',
      };
    }

    if (!responseUrl) {
      return { status: 'cancelled' };
    }

    const parsed = new URL(responseUrl);
    const oauthErr = parsed.searchParams.get('error');
    if (oauthErr) {
      if (oauthErr === 'access_denied') return { status: 'cancelled' };
      return { status: 'error', message: `Google sign-in error: ${oauthErr}` };
    }

    const returnedState = parsed.searchParams.get('state');
    const code = parsed.searchParams.get('code');
    if (!code || returnedState !== state) {
      return { status: 'error', message: 'OAuth state mismatch. Please try again.' };
    }

    const { browser, deviceLabel } = await detectDeviceInfoAsync();
    const res = await fetchExternal(`${CLOUD_WORKER_URL}/api/v2/auth/google/exchange`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Nexus-E2ee-Client': '1',
      },
      body: JSON.stringify({
        mode: 'pkce',
        code,
        codeVerifier,
        redirectUri,
        deviceLabel,
        browser,
        consentVersion: CLOUD_CONSENT_VERSION,
      }),
    });

    const data: any = await res.json().catch(() => ({}));
    if (!res.ok || !data?.accessToken || !data?.user) {
      return {
        status: 'error',
        message: data?.error || `Authentication failed (${res.status})`,
      };
    }

    const user = await saveStoredCloudAuth(data);
    return { status: 'signed_in', user };
  } catch (err: any) {
    console.error('[GoogleAuth] signInWithGoogle error:', err);
    return { status: 'error', message: err?.message || 'Unexpected sign-in error' };
  }
}

/**
 * Completes sign-in using the 8-character one-time code from the Worker fallback page.
 */
export async function completeFallbackSignIn(
  loginCode: string
): Promise<{ ok: true; user: GoogleAccount } | { ok: false; error: string }> {
  try {
    const clean = loginCode.trim();
    if (!clean) {
      return { ok: false, error: 'Please paste the 8-character sign-in code.' };
    }

    const { browser, deviceLabel } = await detectDeviceInfoAsync();
    const res = await fetchExternal(`${CLOUD_WORKER_URL}/api/v2/auth/google/exchange`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Nexus-E2ee-Client': '1',
      },
      body: JSON.stringify({
        mode: 'fallback_code',
        loginCode: clean,
        deviceLabel,
        browser,
        consentVersion: CLOUD_CONSENT_VERSION,
      }),
    });

    const data: any = await res.json().catch(() => ({}));
    if (!res.ok || !data?.accessToken || !data?.user) {
      return { ok: false, error: data?.error || `Invalid or expired code (${res.status})` };
    }

    const user = await saveStoredCloudAuth(data);
    return { ok: true, user };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Could not redeem sign-in code' };
  }
}

/**
 * Compatibility helper used across Dashboard views.
 */
export async function linkGoogleAccount(): Promise<GoogleAccount | null> {
  const res = await signInWithGoogle();
  return res.status === 'signed_in' ? res.user : null;
}

export async function getLinkedAccount(): Promise<GoogleAccount | null> {
  const stored = await readStoredCloudAuth();
  return stored?.user || null;
}

/**
 * Returns a valid short-lived Access JWT, silently rotating the refresh token if needed.
 * Strictly lazy (only invoked on user-initiated views/actions, zero polling).
 */
export async function getValidAccessToken(forceRefresh = false): Promise<string | null> {
  const stored = await readStoredCloudAuth();
  if (!stored?.refreshToken) return null;

  const now = Date.now();
  const ttlLeft = stored.expiresAt - now;
  const clockSteppedBack = ttlLeft > 3_720_000;
  if (!forceRefresh && stored.accessToken && ttlLeft > 120_000 && !clockSteppedBack) {
    return stored.accessToken;
  }

  if (activeRefreshPromise) {
    return activeRefreshPromise;
  }

  const staleAccessToken = stored.accessToken;
  const runLockedRefresh = async (): Promise<string | null> => {
    // Re-read storage inside the cross-context lock so Dashboard & Service Worker never double-rotate
    const current = await readStoredCloudAuth();
    if (!current?.refreshToken) return null;

    const curTtlLeft = current.expiresAt - Date.now();
    if (
      current.accessToken &&
      curTtlLeft > 120_000 &&
      curTtlLeft <= 3_720_000 &&
      (!forceRefresh || current.accessToken !== staleAccessToken)
    ) {
      return current.accessToken;
    }

    try {
      const res = await fetchExternal(`${CLOUD_WORKER_URL}/api/v2/auth/refresh`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Nexus-E2ee-Client': '1',
        },
        body: JSON.stringify({ refreshToken: current.refreshToken }),
      });

      if (res.status === 401) {
        await clearLocalCloudAuth(false);
        return null;
      }

      const data: any = await res.json().catch(() => null);
      if (!res.ok || !data?.accessToken || !data?.refreshToken) {
        return null;
      }

      await saveStoredCloudAuth(data);
      return data.accessToken as string;
    } catch (err) {
      console.error('[GoogleAuth] Token refresh error:', err);
      return null;
    }
  };

  activeRefreshPromise = (async () => {
    try {
      const locks = (globalThis as any)?.navigator?.locks;
      if (locks && typeof locks.request === 'function') {
        return await locks.request('nexus_cloud_auth_refresh', runLockedRefresh);
      }
      return await runLockedRefresh();
    } finally {
      activeRefreshPromise = null;
    }
  })();

  return activeRefreshPromise;
}

export async function fetchCloudSessionInfo(): Promise<{
  user: GoogleAccount;
  currentSessionId: string;
  sessions: CloudSessionDevice[];
} | null> {
  let token = await getValidAccessToken(false);
  if (!token) return null;

  let res = await fetchExternal(`${CLOUD_WORKER_URL}/api/v2/auth/me`, {
    headers: {
      Authorization: `Bearer ${token}`,
      'X-Nexus-E2ee-Client': '1',
    },
  });

  if (res.status === 401) {
    token = await getValidAccessToken(true);
    if (!token) return null;
    res = await fetchExternal(`${CLOUD_WORKER_URL}/api/v2/auth/me`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Nexus-E2ee-Client': '1',
      },
    });
  }

  if (res.status === 401) {
    await clearLocalCloudAuth();
    return null;
  }

  if (!res.ok) {
    throw new Error(`Failed to load cloud session (${res.status})`);
  }

  const data: any = await res.json();
  const stored = await readStoredCloudAuth();
  const incomingName = data.user.name && data.user.name !== 'Nexus Cloud' ? data.user.name : '';
  const updatedUser: GoogleAccount = {
    id: data.user.userId,
    userId: data.user.userId,
    email: data.user.email || stored?.user?.email || '',
    name: incomingName || stored?.user?.name || data.user.name || 'Nexus Cloud',
    picture: data.user.picture || stored?.user?.picture || '',
    consentVersion: data.user.consentVersion,
    encryptionVersion: data.user.encryptionVersion ?? stored?.user?.encryptionVersion ?? 0,
    vaultEpoch: data.user.vaultEpoch ?? stored?.user?.vaultEpoch ?? 1,
    wrappedVmk: data.user.wrappedVmk !== undefined ? data.user.wrappedVmk : (stored?.user?.wrappedVmk ?? null),
  };
  if (stored && data?.user) {
    await chrome.storage.local.set({
      [CLOUD_AUTH_STORAGE_KEY]: { ...stored, user: updatedUser },
    });
  }

  return {
    user: updatedUser,
    currentSessionId: data.currentSessionId,
    sessions: data.sessions || [],
  };
}

export async function revokeCloudSession(sessionId: string): Promise<boolean> {
  const token = await getValidAccessToken(false);
  if (!token) return false;
  const res = await fetchExternal(`${CLOUD_WORKER_URL}/api/v2/auth/logout`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ sessionId }),
  });
  return res.ok;
}

export async function unlinkGoogleAccount(): Promise<void> {
  try {
    const token = await getValidAccessToken(false);
    if (token) {
      await fetchExternal(`${CLOUD_WORKER_URL}/api/v2/auth/logout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({}),
      }).catch(() => {});
    }
  } finally {
    await clearLocalCloudAuth(true);
  }
}

export async function logoutAllDevices(): Promise<boolean> {
  const token = await getValidAccessToken(false);
  if (token) {
    const res = await fetchExternal(`${CLOUD_WORKER_URL}/api/v2/auth/logout-all`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => null);
    await clearLocalCloudAuth(true);
    return Boolean(res?.ok);
  }
  await clearLocalCloudAuth(true);
  return true;
}

export async function deleteCloudAccount(): Promise<{ ok: boolean; error?: string }> {
  const token = await getValidAccessToken(false);
  if (!token) {
    return { ok: false, error: 'Your cloud session expired. Please sign in again to delete your account.' };
  }

  const res = await fetchExternal(`${CLOUD_WORKER_URL}/api/v2/auth/account`, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ confirmDelete: true }),
  });

  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { ok: false, error: data?.error || `Delete failed (${res.status})` };
  }

  await clearLocalCloudAuth(true);
  return { ok: true };
}
