/**
 * On-device cryptographic protection module (Web Crypto API).
 *
 * - Device-local AES-256-GCM encryption for IndexedDB metadata at rest using
 *   a non-extractable CryptoKey (extractable: false).
 * - PBKDF2-HMAC-SHA256 (210,000 iterations + 128-bit random salt) for local PIN
 *   verification and passphrase-encrypted portable backups.
 * - Constant-time byte comparison to prevent timing side-channels.
 */

export const PBKDF2_ITERATIONS = 210_000;

export interface EncryptedEnvelope {
  v: 1;
  alg: 'AES-256-GCM';
  iv: string; // base64 (96-bit IV)
  ct: string; // base64 ciphertext + 128-bit GCM auth tag
}

export interface PassphraseEncryptedEnvelope extends EncryptedEnvelope {
  kdf: 'PBKDF2-HMAC-SHA256';
  iterations: number;
  salt: string; // base64 (128-bit salt)
}

export interface PinDigestRecord {
  kdf: 'PBKDF2-HMAC-SHA256';
  iterations: number;
  salt: string; // base64
  hash: string; // base64
}

export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x4000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.length));
    parts.push(String.fromCharCode.apply(null, Array.from(slice)));
  }
  return btoa(parts.join(''));
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/**
 * Generates a non-extractable AES-256-GCM key bound to this browser profile.
 * Even JavaScript running later cannot export the raw key bytes.
 */
export async function generateDeviceMasterKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false, // non-extractable
    ['encrypt', 'decrypt']
  );
}

export async function encryptJsonWithKey(
  key: CryptoKey,
  data: unknown
): Promise<EncryptedEnvelope> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(data));
  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoded
  );
  return {
    v: 1,
    alg: 'AES-256-GCM',
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(cipherBuf)),
  };
}

export async function decryptJsonWithKey<T>(
  key: CryptoKey,
  envelope: EncryptedEnvelope
): Promise<T> {
  const iv = base64ToBytes(envelope.iv);
  const ct = base64ToBytes(envelope.ct);
  const plainBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: new Uint8Array(iv) },
    key,
    new Uint8Array(ct)
  );
  return JSON.parse(new TextDecoder().decode(plainBuf)) as T;
}

export function isEncryptedEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<EncryptedEnvelope>;
  return v.v === 1 && v.alg === 'AES-256-GCM' && typeof v.iv === 'string' && typeof v.ct === 'string';
}

export function isPassphraseEncryptedEnvelope(
  value: unknown
): value is PassphraseEncryptedEnvelope {
  if (!isEncryptedEnvelope(value)) return false;
  const v = value as Partial<PassphraseEncryptedEnvelope>;
  return (
    v.kdf === 'PBKDF2-HMAC-SHA256' &&
    typeof v.iterations === 'number' &&
    typeof v.salt === 'string'
  );
}

/**
 * Derives a hardened PBKDF2-HMAC-SHA256 digest for local PIN lock verification.
 */
export async function derivePinDigest(
  pin: string,
  existingSalt?: Uint8Array,
  iterations = PBKDF2_ITERATIONS
): Promise<PinDigestRecord> {
  const salt = existingSalt ? new Uint8Array(existingSalt) : crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(pin),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return {
    kdf: 'PBKDF2-HMAC-SHA256',
    iterations,
    salt: bytesToBase64(salt),
    hash: bytesToBase64(new Uint8Array(derivedBits)),
  };
}

export async function verifyPinDigest(
  pin: string,
  record: PinDigestRecord
): Promise<boolean> {
  const salt = base64ToBytes(record.salt);
  const candidate = await derivePinDigest(pin, salt, record.iterations);
  return constantTimeEqual(
    base64ToBytes(candidate.hash),
    base64ToBytes(record.hash)
  );
}

async function deriveAesKeyFromPassphrase(
  passphrase: string,
  salt: Uint8Array,
  iterations = PBKDF2_ITERATIONS
): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: new Uint8Array(salt),
      iterations,
      hash: 'SHA-256',
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptWithPassphrase(
  passphrase: string,
  data: unknown,
  iterations = PBKDF2_ITERATIONS
): Promise<PassphraseEncryptedEnvelope> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveAesKeyFromPassphrase(passphrase, salt, iterations);
  const env = await encryptJsonWithKey(key, data);
  return {
    ...env,
    kdf: 'PBKDF2-HMAC-SHA256',
    iterations,
    salt: bytesToBase64(salt),
  };
}

export async function decryptWithPassphrase<T>(
  passphrase: string,
  envelope: PassphraseEncryptedEnvelope
): Promise<T> {
  const salt = base64ToBytes(envelope.salt);
  const key = await deriveAesKeyFromPassphrase(passphrase, salt, envelope.iterations);
  return decryptJsonWithKey<T>(key, envelope);
}

/**
 * Normalizes and validates relative file paths to prevent path traversal (".."),
 * null-byte injection, or absolute root escapes.
 */
export function sanitizeRelativePath(rawPath: string): string {
  const replaced = rawPath.replace(/\\/g, '/').replace(/\0/g, '').trim();
  const segments = replaced.split('/').filter((seg) => seg.length > 0 && seg !== '.');
  if (segments.some((seg) => seg === '..' || seg.includes(':'))) {
    throw new Error(`Unsafe file path rejected: "${rawPath}"`);
  }
  return segments.join('/');
}
