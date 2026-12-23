import { json } from 'itty-router';
import { z } from 'zod';
import { timingSafeEqual } from './crypto';

// ============================================================================
// OGAME NEXUS — STAGE 1: GOOGLE OAUTH 2.0 PKCE & CLOUD SESSION ENGINE
// ============================================================================

export const WORKER_ORIGIN = 'https://nexus-sync-worker.nexus-overwatch.workers.dev';
export const WORKER_CALLBACK_URI = `${WORKER_ORIGIN}/api/v2/auth/google/callback`;

export const ALLOWED_EXTENSION_REDIRECT_URIS = new Set<string>([
  'https://djpbfpknhalhhjjdojgbimlnjlainnnl.chromiumapp.org/oauth2',
  'https://iadbnpggklcnmjndildidalmfgdjhakp.chromiumapp.org/oauth2',
  'https://eaba090f77f407090375108e84a30b5612222c99.extensions.allizom.org/oauth2',
]);

const ACCESS_TOKEN_TTL_SEC = 60 * 60; // 1 hour
const REFRESH_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days
const OAUTH_STATE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const FALLBACK_LOGIN_CODE_TTL_MS = 120 * 1000; // 120 seconds
const SESSION_CACHE_TTL_MS = 90 * 1000; // 90 seconds bounded in-isolate auth cache
const SESSION_CACHE_MAX_ENTRIES = 5000;

interface CachedSessionEntry {
  userId: string;
  email: string;
  expiresAt: number;
  cachedUntil: number;
}

const sessionVerifyCache = new Map<string, CachedSessionEntry>();

function purgeCachedSession(opts: { sessionId?: string; userId?: string }) {
  if (opts.sessionId) {
    sessionVerifyCache.delete(opts.sessionId);
  }
  if (opts.userId) {
    for (const [sid, entry] of sessionVerifyCache.entries()) {
      if (entry.userId === opts.userId) {
        sessionVerifyCache.delete(sid);
      }
    }
  }
}

const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // 32 chars, no 0/O/1/I

export interface CloudUserDto {
  userId: string;
  email: string;
  name: string;
  picture: string;
  consentVersion: string;
  encryptionVersion?: number;
  vaultEpoch?: number;
  wrappedVmk?: string | null;
}

export interface CloudJwtPayload {
  sub: string;
  sid: string;
  email: string;
  iat: number;
  exp: number;
}

export interface AuthenticatedCloudContext {
  userId: string;
  sessionId: string;
  email: string;
}

export function isCloudSyncEnabled(env: any): boolean {
  return String(env?.CLOUD_SYNC_ENABLED ?? 'true').toLowerCase() !== 'false';
}

export function isLegacyV0Allowed(env: any): boolean {
  return String(env?.ALLOW_LEGACY_V0_SYNC ?? 'true').toLowerCase() !== 'false';
}

export function isE2eeClientRequest(req: Request): boolean {
  return req.headers.get('X-Nexus-E2ee-Client') === '1';
}

export async function hashGoogleSub(sub: string, pepper: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`NX_GSUB:${sub}:${pepper}`)
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export interface UserVaultState {
  encryptionVersion: number;
  vaultEpoch: number;
  wrappedVmk: string | null;
}

export async function getUserVaultState(db: D1Database, userId: string): Promise<UserVaultState | null> {
  const row: any = await db
    .prepare(`SELECT encryption_version, vault_epoch, wrapped_vmk FROM nexus_users WHERE user_id = ?`)
    .bind(userId)
    .first();
  if (!row) return null;
  return {
    encryptionVersion: Number(row.encryption_version || 0),
    vaultEpoch: Math.max(1, Number(row.vault_epoch || 1)),
    wrappedVmk: typeof row.wrapped_vmk === 'string' ? row.wrapped_vmk : null,
  };
}

export function getClientIp(req: Request): string {
  return req.headers.get('CF-Connecting-IP') || req.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() || 'unknown';
}

export async function checkEdgeRateLimit(limiter: any, key: string): Promise<boolean> {
  if (!limiter || typeof limiter.limit !== 'function') return true;
  try {
    const res = await limiter.limit({ key });
    return res?.success !== false;
  } catch {
    return true;
  }
}

function getAuthPepper(env: any): string {
  const val = typeof env?.AUTH_TOKEN_PEPPER === 'string' ? env.AUTH_TOKEN_PEPPER.trim() : '';
  if (!val) {
    throw new Error('AUTH_TOKEN_PEPPER is not configured in Cloudflare Worker secrets.');
  }
  return val;
}

function getGoogleClientId(env: any): string {
  const val = typeof env?.GOOGLE_CLIENT_ID === 'string' ? env.GOOGLE_CLIENT_ID.trim() : '';
  if (!val) {
    throw new Error('GOOGLE_CLIENT_ID is not configured.');
  }
  return val;
}

function getGoogleClientSecret(env: any): string {
  const val = typeof env?.GOOGLE_CLIENT_SECRET === 'string' ? env.GOOGLE_CLIENT_SECRET.trim() : '';
  if (!val) {
    throw new Error('GOOGLE_CLIENT_SECRET is not configured in Cloudflare Worker secrets.');
  }
  return val;
}

// ============================================================================
// CRYPTO & ENCODING PRIMITIVES (Web Crypto API)
// ============================================================================

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlDecode(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function sha256Base64Url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return base64UrlEncode(new Uint8Array(digest));
}

export async function hashRefreshToken(refreshToken: string, pepper: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`${refreshToken}:${pepper}`)
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function generateSecureRandomBase64Url(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

export function generateLoginCode(): string {
  // 32-char alphabet -> 256 is an exact multiple of 32 (no modulo bias)
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let raw = '';
  for (let i = 0; i < 8; i++) {
    raw += CODE_ALPHABET[bytes[i] & 31];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

export function normalizeLoginCode(code: string): string {
  const clean = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean.length !== 8) return '';
  return `${clean.slice(0, 4)}-${clean.slice(4, 8)}`;
}

export function isAllowedRedirectUri(uri: string): boolean {
  return ALLOWED_EXTENSION_REDIRECT_URIS.has(uri);
}

// ============================================================================
// HS256 ACCESS JWT (Sign & Verify)
// ============================================================================

async function importHmacKey(pepper: string, usages: Array<'sign' | 'verify'>): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(pepper),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    usages
  );
}

export async function signAccessJwt(payload: CloudJwtPayload, pepper: string): Promise<string> {
  const enc = new TextEncoder();
  const headerB64 = base64UrlEncode(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const payloadB64 = base64UrlEncode(enc.encode(JSON.stringify(payload)));
  const signingInput = `${headerB64}.${payloadB64}`;
  const key = await importHmacKey(pepper, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(signingInput));
  return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;
}

export async function verifyAccessJwt(token: string, pepper: string): Promise<CloudJwtPayload | null> {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;

    const header = JSON.parse(new TextDecoder().decode(base64UrlDecode(headerB64)));
    if (header?.alg !== 'HS256' || header?.typ !== 'JWT') return null;

    const key = await importHmacKey(pepper, ['verify']);
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      base64UrlDecode(sigB64),
      new TextEncoder().encode(`${headerB64}.${payloadB64}`)
    );
    if (!valid) return null;

    const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(payloadB64))) as CloudJwtPayload;
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      !payload ||
      typeof payload.sub !== 'string' ||
      typeof payload.sid !== 'string' ||
      typeof payload.exp !== 'number' ||
      payload.exp <= nowSec
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

// ============================================================================
// GOOGLE ID_TOKEN VERIFICATION (RS256 via Google JWKS + Cloudflare Cache)
// ============================================================================

async function fetchGoogleJwks(bypassCache = false): Promise<{ keys: any[] }> {
  const cache = (caches as any)?.default;
  const cacheKey = new Request(GOOGLE_JWKS_URL, { method: 'GET' });

  if (!bypassCache && cache) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return cached.json();
    }
  }

  const res = await fetch(GOOGLE_JWKS_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch Google JWKS (${res.status})`);
  }

  const bodyText = await res.text();
  if (cache) {
    await cache.put(
      cacheKey,
      new Response(bodyText, {
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'public, max-age=3600',
        },
      })
    );
  }
  return JSON.parse(bodyText);
}

interface VerifiedGoogleClaims {
  sub: string;
  email: string;
  name: string;
  picture: string;
}

async function verifyGoogleIdToken(idToken: string, expectedClientId: string): Promise<VerifiedGoogleClaims> {
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Google id_token');
  }
  const [headerB64, payloadB64, sigB64] = parts;

  const header = JSON.parse(new TextDecoder().decode(base64UrlDecode(headerB64)));
  if (header?.alg !== 'RS256' || typeof header?.kid !== 'string') {
    throw new Error('Unsupported Google id_token algorithm or missing kid');
  }

  let jwks = await fetchGoogleJwks(false);
  let jwk = jwks.keys?.find((k: any) => k.kid === header.kid && k.alg === 'RS256');
  if (!jwk) {
    // Handle Google key rotation by bypassing cached JWKS once
    jwks = await fetchGoogleJwks(true);
    jwk = jwks.keys?.find((k: any) => k.kid === header.kid && k.alg === 'RS256');
  }
  if (!jwk) {
    throw new Error('Matching Google JWKS key not found');
  }

  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );

  const verified = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    base64UrlDecode(sigB64),
    new TextEncoder().encode(`${headerB64}.${payloadB64}`)
  );
  if (!verified) {
    throw new Error('Invalid Google id_token signature');
  }

  const claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(payloadB64)));
  const nowSec = Math.floor(Date.now() / 1000);

  if (claims.iss !== 'https://accounts.google.com' && claims.iss !== 'accounts.google.com') {
    throw new Error('Invalid Google id_token issuer');
  }
  if (claims.aud !== expectedClientId) {
    throw new Error('Google id_token audience mismatch');
  }
  if (typeof claims.exp !== 'number' || claims.exp <= nowSec) {
    throw new Error('Google id_token expired');
  }
  if (claims.email_verified !== true) {
    throw new Error('Google account email is not verified');
  }
  if (typeof claims.sub !== 'string' || !claims.sub || typeof claims.email !== 'string' || !claims.email) {
    throw new Error('Google id_token missing required identity claims');
  }

  return {
    sub: claims.sub,
    email: claims.email,
    name: typeof claims.name === 'string' && claims.name.trim() ? claims.name.trim() : claims.email.split('@')[0],
    picture: typeof claims.picture === 'string' ? claims.picture : '',
  };
}

// ============================================================================
// GOOGLE TOKEN EXCHANGE & USER/SESSION HELPERS
// ============================================================================

async function exchangeGoogleAuthCode(params: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  clientId: string;
  clientSecret: string;
}): Promise<VerifiedGoogleClaims> {
  const form = new URLSearchParams({
    client_id: params.clientId,
    client_secret: params.clientSecret,
    code: params.code,
    code_verifier: params.codeVerifier,
    redirect_uri: params.redirectUri,
    grant_type: 'authorization_code',
  });

  const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });

  const tokenData: any = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenData?.id_token) {
    const errMsg = tokenData?.error_description || tokenData?.error || `HTTP ${tokenRes.status}`;
    throw new Error(`Google code exchange failed: ${errMsg}`);
  }

  return verifyGoogleIdToken(tokenData.id_token, params.clientId);
}

async function upsertGoogleUser(
  db: D1Database,
  claims: VerifiedGoogleClaims,
  pepper: string,
  consentVersion = 'v1',
  isE2eeClient = true
): Promise<CloudUserDto> {
  const now = Date.now();
  const subHash = await hashGoogleSub(claims.sub, pepper);
  const maskedSub = `hashed:${subHash}`;

  const existing: any = await db
    .prepare(
      `SELECT user_id, consent_version, encryption_version, vault_epoch, wrapped_vmk
       FROM nexus_users
       WHERE google_sub_hash = ? OR google_sub = ? OR google_sub = ?`
    )
    .bind(subHash, maskedSub, claims.sub)
    .first();

  if (existing) {
    const encVer = Number(existing.encryption_version || 0);
    // Keep cached Google profile for legacy v0 users so sibling v1.3.5 devices stay intact until E2EE commit
    const shouldScrub = isE2eeClient && encVer === 1;
    await db
      .prepare(
        `UPDATE nexus_users
         SET google_sub = ?, google_sub_hash = ?, email = ?, name = ?, picture = ?,
             consent_version = ?, consent_accepted_at = ?, updated_at = ?
         WHERE user_id = ?`
      )
      .bind(
        maskedSub,
        subHash,
        shouldScrub ? '' : claims.email,
        shouldScrub ? null : claims.name,
        shouldScrub ? null : claims.picture,
        consentVersion,
        now,
        now,
        existing.user_id
      )
      .run();

    return {
      userId: existing.user_id,
      email: claims.email,
      name: claims.name,
      picture: claims.picture,
      consentVersion,
      encryptionVersion: encVer,
      vaultEpoch: Math.max(1, Number(existing.vault_epoch || 1)),
      wrappedVmk: typeof existing.wrapped_vmk === 'string' ? existing.wrapped_vmk : null,
    };
  }

  const userId = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO nexus_users
       (user_id, google_sub, google_sub_hash, email, name, picture, consent_version, consent_accepted_at,
        encryption_version, vault_epoch, wrapped_vmk, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1, NULL, ?, ?)`
    )
    .bind(
      userId,
      maskedSub,
      subHash,
      isE2eeClient ? '' : claims.email,
      isE2eeClient ? null : claims.name,
      isE2eeClient ? null : claims.picture,
      consentVersion,
      now,
      now,
      now
    )
    .run();

  return {
    userId,
    email: claims.email,
    name: claims.name,
    picture: claims.picture,
    consentVersion,
    encryptionVersion: 0,
    vaultEpoch: 1,
    wrappedVmk: null,
  };
}

async function createSessionTokens(
  db: D1Database,
  user: CloudUserDto,
  deviceLabel: string,
  browser: string,
  pepper: string
) {
  const now = Date.now();
  const nowSec = Math.floor(now / 1000);
  const sessionId = crypto.randomUUID();
  const refreshToken = generateSecureRandomBase64Url(32);
  const refreshTokenHash = await hashRefreshToken(refreshToken, pepper);
  const sessionExpiresAt = now + REFRESH_TOKEN_TTL_MS;

  await db
    .prepare(
      `INSERT INTO nexus_sessions
       (session_id, user_id, refresh_token_hash, device_label, browser, created_at, last_seen_at, expires_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`
    )
    .bind(sessionId, user.userId, refreshTokenHash, deviceLabel, browser, now, now, sessionExpiresAt)
    .run();

  const expSec = nowSec + ACCESS_TOKEN_TTL_SEC;
  const accessToken = await signAccessJwt(
    {
      sub: user.userId,
      sid: sessionId,
      email: '',
      iat: nowSec,
      exp: expSec,
    },
    pepper
  );

  return {
    accessToken,
    expiresAt: expSec * 1000,
    expiresInSec: ACCESS_TOKEN_TTL_SEC,
    refreshToken,
    sessionId,
    user,
  };
}

// ============================================================================
// PROTECTED REQUEST AUTHENTICATOR (Reusable by Stage 2+ routes)
// ============================================================================

export async function authenticateCloudRequest(
  req: Request,
  env: any,
  opts?: { bypassSessionCache?: boolean }
): Promise<AuthenticatedCloudContext | null> {
  if (!isCloudSyncEnabled(env)) return null;
  const authHeader = req.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;

  let pepper: string;
  try {
    pepper = getAuthPepper(env);
  } catch {
    return null;
  }

  const payload = await verifyAccessJwt(token, pepper);
  if (!payload) return null;

  const now = Date.now();
  if (!opts?.bypassSessionCache) {
    const cached = sessionVerifyCache.get(payload.sid);
    if (cached && cached.userId === payload.sub && cached.cachedUntil > now && cached.expiresAt > now) {
      return {
        userId: payload.sub,
        sessionId: payload.sid,
        email: payload.email,
      };
    }
  }

  const session: any = await env.DB.prepare(
    `SELECT session_id, user_id, expires_at
     FROM nexus_sessions
     WHERE session_id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ?`
  )
    .bind(payload.sid, payload.sub, now)
    .first();

  if (!session) {
    sessionVerifyCache.delete(payload.sid);
    return null;
  }

  if (sessionVerifyCache.size >= SESSION_CACHE_MAX_ENTRIES) {
    const oldestKey = sessionVerifyCache.keys().next().value;
    if (oldestKey) sessionVerifyCache.delete(oldestKey);
  }
  const expiresAt = Number(session.expires_at || now + SESSION_CACHE_TTL_MS);
  sessionVerifyCache.set(payload.sid, {
    userId: payload.sub,
    email: payload.email,
    expiresAt,
    cachedUntil: Math.min(expiresAt, now + SESSION_CACHE_TTL_MS),
  });

  return {
    userId: payload.sub,
    sessionId: payload.sid,
    email: payload.email,
  };
}

// ============================================================================
// ROUTE HANDLERS (/api/v2/auth/*)
// ============================================================================

const ExchangeSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('pkce'),
    code: z.string().min(4).max(2048),
    codeVerifier: z.string().min(43).max(128),
    redirectUri: z.string().url(),
    deviceLabel: z.string().min(1).max(80).default('Desktop Browser'),
    browser: z.string().min(1).max(40).default('Chromium'),
    consentVersion: z.string().min(1).max(20).default('v1'),
  }),
  z.object({
    mode: z.literal('fallback_code'),
    loginCode: z.string().min(8).max(16),
    deviceLabel: z.string().min(1).max(80).default('Desktop Browser'),
    browser: z.string().min(1).max(40).default('Fallback'),
    consentVersion: z.string().min(1).max(20).default('v1'),
  }),
]);

export async function handleAuthGoogleExchange(req: Request, env: any) {
  if (!isCloudSyncEnabled(env)) {
    return json({ error: 'Nexus Cloud Sync is currently disabled.' }, { status: 503 });
  }
  if (!(await checkEdgeRateLimit(env?.AUTH_IP_LIMITER, `exchange:${getClientIp(req)}`))) {
    return json({ error: 'Too many authentication attempts. Please wait a minute.' }, { status: 429, headers: { 'Retry-After': '60' } });
  }

  try {
    const body = await req.json().catch(() => null);
    const parsed = ExchangeSchema.safeParse(body);
    if (!parsed.success) {
      return json({ error: 'Invalid authentication payload', details: parsed.error.format() }, { status: 400 });
    }

    const pepper = getAuthPepper(env);
    const data = parsed.data;
    const isE2eeClient = isE2eeClientRequest(req);
    let user: CloudUserDto;

    if (data.mode === 'pkce') {
      if (!isAllowedRedirectUri(data.redirectUri)) {
        return json({ error: 'Disallowed OAuth redirect_uri' }, { status: 400 });
      }

      const clientId = getGoogleClientId(env);
      const clientSecret = getGoogleClientSecret(env);

      let claims: VerifiedGoogleClaims;
      try {
        claims = await exchangeGoogleAuthCode({
          code: data.code,
          codeVerifier: data.codeVerifier,
          redirectUri: data.redirectUri,
          clientId,
          clientSecret,
        });
      } catch (err: any) {
        return json({ error: err?.message || 'Google authentication failed' }, { status: 401 });
      }

      user = await upsertGoogleUser(env.DB, claims, pepper, data.consentVersion, isE2eeClient);
    } else {
      const normalizedCode = normalizeLoginCode(data.loginCode);
      if (!normalizedCode) {
        return json({ error: 'Invalid login code format' }, { status: 400 });
      }

      const now = Date.now();
      const pending: any = await env.DB.prepare(
        `SELECT state_id, user_id, expires_at, used_at
         FROM nexus_oauth_pending
         WHERE login_code = ? AND mode = 'fallback'`
      )
        .bind(normalizedCode)
        .first();

      if (!pending || !pending.user_id) {
        return json({ error: 'Invalid or unknown login code' }, { status: 401 });
      }
      if (pending.used_at !== null) {
        return json({ error: 'Login code has already been used' }, { status: 401 });
      }
      if (pending.expires_at <= now) {
        return json({ error: 'Login code has expired. Please start sign-in again.' }, { status: 401 });
      }

      // Single-use atomic claim
      const claimResult = await env.DB.prepare(
        `UPDATE nexus_oauth_pending
         SET used_at = ?
         WHERE state_id = ? AND used_at IS NULL AND expires_at > ?`
      )
        .bind(now, pending.state_id, now)
        .run();

      if (!claimResult?.meta?.changes) {
        return json({ error: 'Login code was already redeemed' }, { status: 401 });
      }

      const dbUser: any = await env.DB.prepare(
        `SELECT user_id, email, name, picture, consent_version, encryption_version, vault_epoch, wrapped_vmk
         FROM nexus_users WHERE user_id = ?`
      )
        .bind(pending.user_id)
        .first();

      if (!dbUser) {
        return json({ error: 'Associated user account not found' }, { status: 401 });
      }

      const encVer = Number(dbUser.encryption_version || 0);
      let hasLegacySyncData = false;
      if (isE2eeClient && encVer === 0 && env.SYNC_DB) {
        const legacyAcc = await env.SYNC_DB.prepare(
          `SELECT 1 FROM cloud_sync_accounts WHERE user_id = ? LIMIT 1`
        )
          .bind(dbUser.user_id)
          .first()
          .catch(() => null);
        hasLegacySyncData = Boolean(legacyAcc);
      }
      const shouldScrub = isE2eeClient && (encVer === 1 || !hasLegacySyncData);

      if (shouldScrub) {
        await env.DB.prepare(
          `UPDATE nexus_users SET email = '', name = NULL, picture = NULL, consent_version = ?, consent_accepted_at = ?, updated_at = ? WHERE user_id = ?`
        )
          .bind(data.consentVersion, now, now, dbUser.user_id)
          .run();
      } else {
        await env.DB.prepare(
          `UPDATE nexus_users SET consent_version = ?, consent_accepted_at = ?, updated_at = ? WHERE user_id = ?`
        )
          .bind(data.consentVersion, now, now, dbUser.user_id)
          .run();
      }

      const cachedEmail = typeof dbUser.email === 'string' ? dbUser.email : '';
      user = {
        userId: dbUser.user_id,
        email: cachedEmail,
        name: dbUser.name || (cachedEmail ? cachedEmail.split('@')[0] : 'Nexus Cloud'),
        picture: typeof dbUser.picture === 'string' ? dbUser.picture : '',
        consentVersion: data.consentVersion,
        encryptionVersion: encVer,
        vaultEpoch: Math.max(1, Number(dbUser.vault_epoch || 1)),
        wrappedVmk: typeof dbUser.wrapped_vmk === 'string' ? dbUser.wrapped_vmk : null,
      };
    }

    const sessionPayload = await createSessionTokens(
      env.DB,
      user,
      data.deviceLabel.trim(),
      data.browser.trim(),
      pepper
    );
    return json(sessionPayload);
  } catch (err: any) {
    console.error('[CloudAuth] exchange error:', err);
    return json({ error: 'Authentication exchange failed' }, { status: 500 });
  }
}

export async function handleAuthGoogleStart(req: Request, env: any) {
  if (!isCloudSyncEnabled(env)) {
    return new Response('Nexus Cloud Sync is currently disabled.', { status: 503 });
  }
  if (!(await checkEdgeRateLimit(env?.AUTH_IP_LIMITER, `start:${getClientIp(req)}`))) {
    return new Response('Too many sign-in attempts. Please wait a minute.', { status: 429, headers: { 'Retry-After': '60' } });
  }

  try {
    const clientId = getGoogleClientId(env);
    const now = Date.now();
    const stateId = generateSecureRandomBase64Url(24);
    const codeVerifier = generateSecureRandomBase64Url(32);
    const codeChallenge = await sha256Base64Url(codeVerifier);

    // Clean stale pending entries opportunistically
    await env.DB.prepare(`DELETE FROM nexus_oauth_pending WHERE expires_at < ?`)
      .bind(now - 60_000)
      .run();

    await env.DB.prepare(
      `INSERT INTO nexus_oauth_pending
       (state_id, mode, code_verifier, login_code, user_id, device_label, browser, created_at, expires_at, used_at)
       VALUES (?, 'fallback', ?, NULL, NULL, NULL, NULL, ?, ?, NULL)`
    )
      .bind(stateId, codeVerifier, now, now + OAUTH_STATE_TTL_MS)
      .run();

    const authUrl = new URL(GOOGLE_AUTH_URL);
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', WORKER_CALLBACK_URI);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', 'openid email profile');
    authUrl.searchParams.set('state', stateId);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('prompt', 'select_account');

    return Response.redirect(authUrl.toString(), 302);
  } catch (err: any) {
    console.error('[CloudAuth] start error:', err);
    return new Response('Failed to initiate Google Sign-In.', { status: 500 });
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderFallbackHtml(title: string, bodyHtml: string, status = 200): Response {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(title)} — OGame Nexus</title>
  <style>
    body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center;
      background:#060b14; color:#e2e8f0; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; padding:24px; }
    .card { max-width:440px; width:100%; background:#0c1526; border:1px solid rgba(0,242,255,0.22);
      border-radius:16px; padding:28px; box-shadow:0 20px 50px rgba(0,0,0,0.6); text-align:center; }
    h1 { margin:0 0 10px; font-size:20px; color:#fff; }
    p { margin:0 0 18px; font-size:14px; line-height:1.5; color:#94a3b8; }
    .code { font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:28px; font-weight:800;
      letter-spacing:3px; color:#00f2ff; background:rgba(0,242,255,0.08); border:1px solid rgba(0,242,255,0.35);
      border-radius:12px; padding:14px 18px; margin:16px 0; user-select:all; }
    button { background:#00f2ff; color:#060b14; border:none; border-radius:10px; padding:11px 20px;
      font-weight:800; font-size:14px; cursor:pointer; width:100%; }
    button:hover { opacity:0.92; }
    .hint { margin-top:12px; font-size:12px; color:#64748b; }
  </style>
</head>
<body>
  <div class="card">${bodyHtml}</div>
</body>
</html>`;

  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';",
    },
  });
}

export async function handleAuthGoogleCallback(req: Request, env: any) {
  if (!isCloudSyncEnabled(env)) {
    return renderFallbackHtml('Unavailable', '<h1>Cloud Sync Disabled</h1><p>Please try again later.</p>', 503);
  }
  if (!(await checkEdgeRateLimit(env?.AUTH_IP_LIMITER, `cb:${getClientIp(req)}`))) {
    return renderFallbackHtml('Rate Limited', '<h1>Too Many Requests</h1><p>Please wait a minute and try signing in again.</p>', 429);
  }

  try {
    const url = new URL(req.url);
    const error = url.searchParams.get('error');
    const code = url.searchParams.get('code');
    const stateId = url.searchParams.get('state');

    if (error) {
      return renderFallbackHtml(
        'Sign-In Cancelled',
        `<h1>Sign-In Cancelled</h1><p>Google returned: ${escapeHtml(error)}. You can close this tab.</p>`,
        400
      );
    }

    if (!code || !stateId) {
      return renderFallbackHtml(
        'Invalid Callback',
        '<h1>Invalid OAuth Response</h1><p>Missing authorization code or state. Please start sign-in again from Nexus Settings.</p>',
        400
      );
    }

    const now = Date.now();
    const pending: any = await env.DB.prepare(
      `SELECT state_id, code_verifier, expires_at, used_at, login_code
       FROM nexus_oauth_pending
       WHERE state_id = ? AND mode = 'fallback'`
    )
      .bind(stateId)
      .first();

    if (!pending || pending.used_at !== null || pending.login_code !== null || pending.expires_at <= now) {
      return renderFallbackHtml(
        'Session Expired',
        '<h1>Sign-In Session Expired</h1><p>This sign-in link has expired or was already used. Please click Sign in with Google again in Nexus Settings.</p>',
        400
      );
    }

    const clientId = getGoogleClientId(env);
    const clientSecret = getGoogleClientSecret(env);
    const claims = await exchangeGoogleAuthCode({
      code,
      codeVerifier: pending.code_verifier,
      redirectUri: WORKER_CALLBACK_URI,
      clientId,
      clientSecret,
    });

    const pepper = getAuthPepper(env);
    // Keep profile cached until fallback_code exchange determines client version
    const user = await upsertGoogleUser(env.DB, claims, pepper, 'v1', false);
    const loginCode = generateLoginCode();
    const codeExpiresAt = now + FALLBACK_LOGIN_CODE_TTL_MS;

    await env.DB.prepare(
      `UPDATE nexus_oauth_pending
       SET login_code = ?, user_id = ?, expires_at = ?
       WHERE state_id = ? AND login_code IS NULL`
    )
      .bind(loginCode, user.userId, codeExpiresAt, stateId)
      .run();

    const safeEmail = escapeHtml(user.email);
    const safeCode = escapeHtml(loginCode);
    return renderFallbackHtml(
      'Sign-In Code Ready',
      `<h1>Signed in as ${safeEmail}</h1>
       <p>Copy this one-time code and paste it into <strong>OGame Nexus Settings</strong> within 2 minutes:</p>
       <div class="code" id="nexusCode">${safeCode}</div>
       <button id="copyBtn" type="button">Copy Code</button>
       <p class="hint">You can close this tab after pasting the code in Nexus.</p>
       <script>
         document.getElementById('copyBtn').addEventListener('click', function() {
           var txt = document.getElementById('nexusCode').textContent.trim();
           navigator.clipboard.writeText(txt).then(function() {
             document.getElementById('copyBtn').textContent = 'Copied!';
           });
         });
       </script>`
    );
  } catch (err: any) {
    console.error('[CloudAuth] callback error:', err);
    return renderFallbackHtml(
      'Sign-In Error',
      '<h1>Google Sign-In Failed</h1><p>Could not verify Google sign-in. Please close this tab and try again.</p>',
      500
    );
  }
}

const RefreshSchema = z.object({
  refreshToken: z.string().min(20).max(512),
});

export async function handleAuthRefresh(req: Request, env: any) {
  if (!isCloudSyncEnabled(env)) {
    return json({ error: 'Nexus Cloud Sync is currently disabled.' }, { status: 503 });
  }
  if (!(await checkEdgeRateLimit(env?.AUTH_IP_LIMITER, `refresh:${getClientIp(req)}`))) {
    return json({ error: 'Too many token refresh requests. Please wait a minute.' }, { status: 429, headers: { 'Retry-After': '60' } });
  }

  try {
    const body = await req.json().catch(() => null);
    const parsed = RefreshSchema.safeParse(body);
    if (!parsed.success) {
      return json({ error: 'Invalid refresh token payload' }, { status: 400 });
    }

    const pepper = getAuthPepper(env);
    const tokenHash = await hashRefreshToken(parsed.data.refreshToken, pepper);
    const now = Date.now();

    const isE2eeClient = isE2eeClientRequest(req);
    const row: any = await env.DB.prepare(
      `SELECT s.session_id, s.user_id, s.expires_at, s.revoked_at,
              u.email, u.name, u.picture, u.consent_version, u.encryption_version, u.vault_epoch, u.wrapped_vmk
       FROM nexus_sessions s
       JOIN nexus_users u ON u.user_id = s.user_id
       WHERE s.refresh_token_hash = ?`
    )
      .bind(tokenHash)
      .first();

    if (!row) {
      return json({ error: 'Invalid refresh token' }, { status: 401 });
    }
    if (row.revoked_at !== null) {
      return json({ error: 'Session has been revoked' }, { status: 401 });
    }
    if (row.expires_at <= now) {
      return json({ error: 'Refresh token expired' }, { status: 401 });
    }

    // Rotate refresh token atomically (prevents double-spend race)
    const newRefreshToken = generateSecureRandomBase64Url(32);
    const newHash = await hashRefreshToken(newRefreshToken, pepper);
    const newExpiresAt = now + REFRESH_TOKEN_TTL_MS;

    const updateRes = await env.DB.prepare(
      `UPDATE nexus_sessions
       SET refresh_token_hash = ?, last_seen_at = ?, expires_at = ?
       WHERE session_id = ? AND refresh_token_hash = ? AND revoked_at IS NULL`
    )
      .bind(newHash, now, newExpiresAt, row.session_id, tokenHash)
      .run();

    if (!updateRes?.meta?.changes) {
      return json({ error: 'Refresh token already rotated' }, { status: 401 });
    }

    const encVer = Number(row.encryption_version || 0);
    if (isE2eeClient && encVer === 1 && (row.email || row.name || row.picture)) {
      await env.DB.prepare(
        `UPDATE nexus_users SET email = '', name = NULL, picture = NULL, updated_at = ? WHERE user_id = ?`
      )
        .bind(now, row.user_id)
        .run()
        .catch(() => {});
    }

    const legacyEmail = typeof row.email === 'string' ? row.email : '';
    const nowSec = Math.floor(now / 1000);
    const expSec = nowSec + ACCESS_TOKEN_TTL_SEC;
    const accessToken = await signAccessJwt(
      {
        sub: row.user_id,
        sid: row.session_id,
        email: isE2eeClient ? '' : legacyEmail,
        iat: nowSec,
        exp: expSec,
      },
      pepper
    );

    return json({
      accessToken,
      expiresAt: expSec * 1000,
      expiresInSec: ACCESS_TOKEN_TTL_SEC,
      refreshToken: newRefreshToken,
      sessionId: row.session_id,
      user: {
        userId: row.user_id,
        email: isE2eeClient ? '' : legacyEmail,
        name: isE2eeClient ? 'Nexus Cloud' : (row.name || (legacyEmail ? legacyEmail.split('@')[0] : 'Nexus Cloud')),
        picture: isE2eeClient ? '' : (typeof row.picture === 'string' ? row.picture : ''),
        consentVersion: row.consent_version || 'v1',
        encryptionVersion: encVer,
        vaultEpoch: Math.max(1, Number(row.vault_epoch || 1)),
        wrappedVmk: typeof row.wrapped_vmk === 'string' ? row.wrapped_vmk : null,
      } satisfies CloudUserDto,
    });
  } catch (err: any) {
    console.error('[CloudAuth] refresh error:', err);
    return json({ error: 'Token refresh failed' }, { status: 500 });
  }
}

export async function handleAuthMe(req: Request, env: any) {
  const auth = await authenticateCloudRequest(req, env, { bypassSessionCache: true });
  if (!auth) {
    return json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const now = Date.now();
    const isE2eeClient = isE2eeClientRequest(req);
    const userRow: any = await env.DB.prepare(
      `SELECT user_id, email, name, picture, consent_version, encryption_version, vault_epoch, wrapped_vmk, created_at
       FROM nexus_users WHERE user_id = ?`
    )
      .bind(auth.userId)
      .first();

    if (!userRow) {
      return json({ error: 'User not found' }, { status: 401 });
    }

    const encVer = Number(userRow.encryption_version || 0);
    if (isE2eeClient && encVer === 1 && (userRow.email || userRow.name || userRow.picture)) {
      await env.DB.prepare(
        `UPDATE nexus_users SET email = '', name = NULL, picture = NULL, updated_at = ? WHERE user_id = ?`
      )
        .bind(now, auth.userId)
        .run()
        .catch(() => {});
    }

    const sessionsRes = await env.DB.prepare(
      `SELECT session_id, device_label, browser, created_at, last_seen_at, expires_at
       FROM nexus_sessions
       WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
       ORDER BY last_seen_at DESC`
    )
      .bind(auth.userId, now)
      .all();

    const sessions = (sessionsRes?.results || []).map((s: any) => ({
      sessionId: s.session_id,
      deviceLabel: s.device_label,
      browser: s.browser,
      createdAt: s.created_at,
      lastSeenAt: s.last_seen_at,
      expiresAt: s.expires_at,
      isCurrent: timingSafeEqual(String(s.session_id), auth.sessionId),
    }));

    const legacyEmail = typeof userRow.email === 'string' ? userRow.email : '';
    return json({
      user: {
        userId: userRow.user_id,
        email: isE2eeClient ? '' : legacyEmail,
        name: isE2eeClient ? 'Nexus Cloud' : (userRow.name || (legacyEmail ? legacyEmail.split('@')[0] : 'Nexus Cloud')),
        picture: isE2eeClient ? '' : (typeof userRow.picture === 'string' ? userRow.picture : ''),
        consentVersion: userRow.consent_version || 'v1',
        encryptionVersion: encVer,
        vaultEpoch: Math.max(1, Number(userRow.vault_epoch || 1)),
        wrappedVmk: typeof userRow.wrapped_vmk === 'string' ? userRow.wrapped_vmk : null,
      } satisfies CloudUserDto,
      currentSessionId: auth.sessionId,
      sessions,
    });
  } catch (err: any) {
    console.error('[CloudAuth] me error:', err);
    return json({ error: 'Failed to load cloud session info' }, { status: 500 });
  }
}

export async function handleAuthLogout(req: Request, env: any) {
  const auth = await authenticateCloudRequest(req, env, { bypassSessionCache: true });
  if (!auth) {
    return json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body: any = await req.json().catch(() => ({}));
    const targetSessionId =
      typeof body?.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : auth.sessionId;
    const now = Date.now();

    await env.DB.prepare(
      `UPDATE nexus_sessions
       SET revoked_at = ?
       WHERE session_id = ? AND user_id = ? AND revoked_at IS NULL`
    )
      .bind(now, targetSessionId, auth.userId)
      .run();

    purgeCachedSession({ sessionId: targetSessionId });
    return json({ success: true, revokedSessionId: targetSessionId });
  } catch (err: any) {
    console.error('[CloudAuth] logout error:', err);
    return json({ error: 'Failed to sign out session' }, { status: 500 });
  }
}

export async function handleAuthLogoutAll(req: Request, env: any) {
  const auth = await authenticateCloudRequest(req, env, { bypassSessionCache: true });
  if (!auth) {
    return json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const now = Date.now();
    await env.DB.prepare(
      `UPDATE nexus_sessions
       SET revoked_at = ?
       WHERE user_id = ? AND revoked_at IS NULL`
    )
      .bind(now, auth.userId)
      .run();

    purgeCachedSession({ userId: auth.userId });
    return json({ success: true });
  } catch (err: any) {
    console.error('[CloudAuth] logout-all error:', err);
    return json({ error: 'Failed to revoke all sessions' }, { status: 500 });
  }
}

export async function handleAuthDeleteAccount(req: Request, env: any) {
  const auth = await authenticateCloudRequest(req, env, { bypassSessionCache: true });
  if (!auth) {
    return json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body: any = await req.json().catch(() => ({}));
    if (body?.confirmDelete !== true) {
      return json({ error: 'Explicit confirmDelete: true is required' }, { status: 400 });
    }

    purgeCachedSession({ userId: auth.userId });

    // Delete any future R2 cloud-sync blobs scoped to this user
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

    if (env.SYNC_DB) {
      await env.SYNC_DB.batch([
        env.SYNC_DB.prepare(`DELETE FROM cloud_sync_deltas WHERE user_id = ?`).bind(auth.userId),
        env.SYNC_DB.prepare(`DELETE FROM cloud_sync_categories WHERE user_id = ?`).bind(auth.userId),
        env.SYNC_DB.prepare(`DELETE FROM cloud_sync_accounts WHERE user_id = ?`).bind(auth.userId),
        env.SYNC_DB.prepare(`DELETE FROM cloud_sync_usage WHERE user_id = ?`).bind(auth.userId),
      ]);
    }

    await env.DB.batch([
      env.DB.prepare(`DELETE FROM nexus_sessions WHERE user_id = ?`).bind(auth.userId),
      env.DB.prepare(`DELETE FROM nexus_linked_accounts WHERE user_id = ?`).bind(auth.userId),
      env.DB.prepare(`DELETE FROM nexus_users WHERE user_id = ?`).bind(auth.userId),
    ]);

    return json({ success: true, deleted: true });
  } catch (err: any) {
    console.error('[CloudAuth] delete account error:', err);
    return json({ error: 'Failed to delete cloud account' }, { status: 500 });
  }
}
