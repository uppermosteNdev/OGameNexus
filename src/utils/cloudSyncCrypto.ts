import { EFF_WORDLIST } from './effWordlist';
import { gzipJson, gunzipJsonWithLimit } from './cloudSyncMerge';

const MAX_SNAPSHOT_UNCOMPRESSED_BYTES = 128 * 1024 * 1024;

export const E2EE_VERSION = 1;
export const PBKDF2_ITERATIONS = 600_000;
export const RECOVERY_KEY_WORD_COUNT = 6;
export const RECOVERY_KEY_FILENAME = 'nexus-recovery-key.txt';

const KEYSTORE_DB_NAME = 'nexus_e2ee_keystore';
const KEYSTORE_STORE_NAME = 'vmk_keys';
const KEYSTORE_DB_VERSION = 1;

export interface WrappedVmkDto {
  v: 1;
  kdf: 'PBKDF2-SHA256';
  alg: 'AES-256-GCM';
  iterations: number;
  salt: string; // base64url (16 bytes)
  iv: string; // base64url (12 bytes)
  ct: string; // base64url (wrapped 32-byte VMK + 16-byte GCM tag)
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlToBytes(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function secureRandomIndex(maxExclusive: number): number {
  const range = 0x100000000;
  const limit = range - (range % maxExclusive);
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % maxExclusive;
  }
}

export function generateRecoveryKey(): string {
  const words: string[] = [];
  for (let i = 0; i < RECOVERY_KEY_WORD_COUNT; i++) {
    words.push(EFF_WORDLIST[secureRandomIndex(EFF_WORDLIST.length)]);
  }
  return `NX-${words.join('-')}`;
}

export function normalizeRecoveryKey(raw: string): string {
  if (!raw || typeof raw !== 'string') return '';
  // Support pasting the entire contents of nexus-recovery-key.txt
  const lineMatch = raw.match(/\bNX[-_\s]+([a-zA-Z]+(?:[-_\s]+[a-zA-Z]+){5})\b/i);
  const candidate = lineMatch ? lineMatch[1] : raw.trim().replace(/^nx[-_\s]+/i, '');
  const words = candidate
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
  if (words.length !== RECOVERY_KEY_WORD_COUNT) return '';
  return `NX-${words.join('-')}`;
}

export function isValidRecoveryKeyFormat(raw: string): boolean {
  const normalized = normalizeRecoveryKey(raw);
  if (!normalized) return false;
  const words = normalized.slice(3).split('-');
  return words.length === RECOVERY_KEY_WORD_COUNT && words.every((w) => w.length >= 2);
}

export function buildRecoveryKeyFileText(key: string): string {
  const ts = new Date().toISOString();
  return [
    'OGame Nexus — Cloud Sync Recovery Key',
    '======================================',
    '',
    `Recovery Key: ${key}`,
    `Created (UTC): ${ts}`,
    '',
    'IMPORTANT:',
    '- Keep this file somewhere safe and private.',
    '- Even OGame Nexus developers cannot read your encrypted cloud data',
    '  and CANNOT recover this key if you lose it.',
    '- Use this key to unlock Cloud Sync on new browsers or after signing out.',
    '',
  ].join('\n');
}

async function deriveKek(
  normalizedKey: string,
  salt: Uint8Array,
  iterations: number,
  usages: KeyUsage[]
): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(normalizedKey),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    usages
  );
}

export async function generateAndWrapVmk(recoveryKey: string): Promise<{
  vmk: CryptoKey;
  wrappedVmk: WrappedVmkDto;
}> {
  const normalized = normalizeRecoveryKey(recoveryKey);
  if (!normalized) throw new Error('Invalid recovery key format.');

  const rawVmk = crypto.getRandomValues(new Uint8Array(32));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const kek = await deriveKek(normalized, salt, PBKDF2_ITERATIONS, ['encrypt']);
  const ctBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    kek,
    rawVmk as BufferSource
  );
  const vmk = await crypto.subtle.importKey(
    'raw',
    rawVmk as BufferSource,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  rawVmk.fill(0);

  return {
    vmk,
    wrappedVmk: {
      v: 1,
      kdf: 'PBKDF2-SHA256',
      alg: 'AES-256-GCM',
      iterations: PBKDF2_ITERATIONS,
      salt: bytesToBase64Url(salt),
      iv: bytesToBase64Url(iv),
      ct: bytesToBase64Url(new Uint8Array(ctBuf)),
    },
  };
}

export async function unwrapVmk(recoveryKey: string, wrapped: WrappedVmkDto): Promise<CryptoKey> {
  const normalized = normalizeRecoveryKey(recoveryKey);
  if (!normalized) {
    throw new Error('Incorrect recovery key format. Enter the 6 words starting with NX-.');
  }
  if (!wrapped || wrapped.v !== 1 || !wrapped.salt || !wrapped.iv || !wrapped.ct) {
    throw new Error('Invalid vault key metadata on server.');
  }

  const salt = base64UrlToBytes(wrapped.salt);
  const iv = base64UrlToBytes(wrapped.iv);
  const ct = base64UrlToBytes(wrapped.ct);
  const iterations = Math.max(100_000, Number(wrapped.iterations || PBKDF2_ITERATIONS));
  const kek = await deriveKek(normalized, salt, iterations, ['decrypt']);

  let rawVmkBuf: ArrayBuffer;
  try {
    rawVmkBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      kek,
      ct as BufferSource
    );
  } catch {
    throw new Error('Incorrect recovery key. Double-check the 6 words and try again.');
  }

  const rawVmk = new Uint8Array(rawVmkBuf);
  try {
    return await crypto.subtle.importKey(
      'raw',
      rawVmk as BufferSource,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  } finally {
    rawVmk.fill(0);
  }
}

export async function rewrapVmkWithNewKey(
  currentRecoveryKey: string,
  newRecoveryKey: string,
  currentWrapped: WrappedVmkDto
): Promise<{ vmk: CryptoKey; wrappedVmk: WrappedVmkDto }> {
  const normalizedOld = normalizeRecoveryKey(currentRecoveryKey);
  const normalizedNew = normalizeRecoveryKey(newRecoveryKey);
  if (!normalizedOld || !normalizedNew) {
    throw new Error('Invalid recovery key format.');
  }

  const oldSalt = base64UrlToBytes(currentWrapped.salt);
  const oldIv = base64UrlToBytes(currentWrapped.iv);
  const oldCt = base64UrlToBytes(currentWrapped.ct);
  const oldKek = await deriveKek(
    normalizedOld,
    oldSalt,
    Math.max(100_000, Number(currentWrapped.iterations || PBKDF2_ITERATIONS)),
    ['decrypt']
  );

  let rawVmkBuf: ArrayBuffer;
  try {
    rawVmkBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: oldIv as BufferSource },
      oldKek,
      oldCt as BufferSource
    );
  } catch {
    throw new Error('Current recovery key is incorrect.');
  }

  const rawVmk = new Uint8Array(rawVmkBuf);
  try {
    const newSalt = crypto.getRandomValues(new Uint8Array(16));
    const newIv = crypto.getRandomValues(new Uint8Array(12));
    const newKek = await deriveKek(normalizedNew, newSalt, PBKDF2_ITERATIONS, ['encrypt']);
    const newCtBuf = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: newIv as BufferSource },
      newKek,
      rawVmk as BufferSource
    );
    const vmk = await crypto.subtle.importKey(
      'raw',
      rawVmk as BufferSource,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
    return {
      vmk,
      wrappedVmk: {
        v: 1,
        kdf: 'PBKDF2-SHA256',
        alg: 'AES-256-GCM',
        iterations: PBKDF2_ITERATIONS,
        salt: bytesToBase64Url(newSalt),
        iv: bytesToBase64Url(newIv),
        ct: bytesToBase64Url(new Uint8Array(newCtBuf)),
      },
    };
  } finally {
    rawVmk.fill(0);
  }
}

// ============================================================================
// PAYLOAD ENCRYPTION / DECRYPTION (gzip JSON <-> AES-256-GCM w/ AAD)
// ============================================================================

export function buildDeltaAad(
  userId: string,
  universeId: string,
  playerId: string,
  category: string,
  vaultEpoch: number
): string {
  return `v1|delta|${vaultEpoch}|${userId}|${universeId}|${playerId}|${category}`;
}

export function buildSnapshotAad(
  userId: string,
  universeId: string,
  playerId: string,
  category: string,
  vaultEpoch: number
): string {
  return `v1|snapshot|${vaultEpoch}|${userId}|${universeId}|${playerId}|${category}`;
}

export async function encryptSyncPayloadBytes(
  vmk: CryptoKey,
  plainObj: any,
  aad: string
): Promise<{ ctBytes: Uint8Array; ivB64: string }> {
  const gz = await gzipJson(plainObj);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aadBytes = new TextEncoder().encode(aad);
  const ctBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aadBytes as BufferSource },
    vmk,
    gz as BufferSource
  );
  return {
    ctBytes: new Uint8Array(ctBuf),
    ivB64: bytesToBase64Url(iv),
  };
}

export async function encryptSyncPayloadB64(
  vmk: CryptoKey,
  plainObj: any,
  aad: string
): Promise<{ ctB64: string; ivB64: string; byteSize: number }> {
  const { ctBytes, ivB64 } = await encryptSyncPayloadBytes(vmk, plainObj, aad);
  return {
    ctB64: bytesToBase64(ctBytes),
    ivB64,
    byteSize: ctBytes.byteLength,
  };
}

export async function decryptSyncPayloadBytes(
  vmk: CryptoKey,
  ctBytes: Uint8Array,
  ivB64: string,
  aad: string,
  maxUncompressedBytes = MAX_SNAPSHOT_UNCOMPRESSED_BYTES
): Promise<any> {
  const iv = base64UrlToBytes(ivB64);
  const aadBytes = new TextEncoder().encode(aad);
  const gzBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aadBytes as BufferSource },
    vmk,
    ctBytes as BufferSource
  );
  return gunzipJsonWithLimit(new Uint8Array(gzBuf), maxUncompressedBytes);
}

export async function decryptSyncPayloadB64(
  vmk: CryptoKey,
  ctB64: string,
  ivB64: string,
  aad: string,
  maxUncompressedBytes = MAX_SNAPSHOT_UNCOMPRESSED_BYTES
): Promise<any> {
  return decryptSyncPayloadBytes(vmk, base64ToBytes(ctB64), ivB64, aad, maxUncompressedBytes);
}

// ============================================================================
// LOCAL NON-EXTRACTABLE CryptoKey STORE (IndexedDB — shared across UI & SW)
// ============================================================================

interface StoredVmkRecord {
  userId: string;
  vmk: CryptoKey;
  vaultEpoch: number;
  updatedAt: number;
}

function openKeystore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(KEYSTORE_DB_NAME, KEYSTORE_DB_VERSION);
    req.onupgradeneeded = () => {
      const idb = req.result;
      if (!idb.objectStoreNames.contains(KEYSTORE_STORE_NAME)) {
        idb.createObjectStore(KEYSTORE_STORE_NAME, { keyPath: 'userId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open local keystore'));
  });
}

export async function storeLocalVmk(userId: string, vaultEpoch: number, vmk: CryptoKey): Promise<void> {
  const idb = await openKeystore();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = idb.transaction(KEYSTORE_STORE_NAME, 'readwrite');
      tx.objectStore(KEYSTORE_STORE_NAME).put({
        userId,
        vmk,
        vaultEpoch,
        updatedAt: Date.now(),
      } satisfies StoredVmkRecord);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to save local key'));
    });
  } finally {
    idb.close();
  }
}

export async function loadLocalVmk(userId: string): Promise<{ vmk: CryptoKey; vaultEpoch: number } | null> {
  if (!userId || typeof indexedDB === 'undefined') return null;
  const idb = await openKeystore();
  try {
    const rec = await new Promise<StoredVmkRecord | undefined>((resolve, reject) => {
      const tx = idb.transaction(KEYSTORE_STORE_NAME, 'readonly');
      const req = tx.objectStore(KEYSTORE_STORE_NAME).get(userId);
      req.onsuccess = () => resolve(req.result as StoredVmkRecord | undefined);
      req.onerror = () => reject(req.error || new Error('Failed to read local key'));
    });
    if (!rec?.vmk) return null;
    return { vmk: rec.vmk, vaultEpoch: Number(rec.vaultEpoch || 1) };
  } catch {
    return null;
  } finally {
    idb.close();
  }
}

export async function clearLocalVmk(userId?: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const idb = await openKeystore();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = idb.transaction(KEYSTORE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(KEYSTORE_STORE_NAME);
      if (userId) {
        store.delete(userId);
      } else {
        store.clear();
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to clear local key'));
    });
  } catch {
    // Ignore cleanup errors
  } finally {
    idb.close();
  }
}
