import test from 'node:test';
import assert from 'node:assert/strict';
import {
  constantTimeEqual,
  decryptJsonWithKey,
  decryptWithPassphrase,
  derivePinDigest,
  encryptJsonWithKey,
  encryptWithPassphrase,
  generateDeviceMasterKey,
  sanitizeRelativePath,
  verifyPinDigest,
} from './crypto';

test('device master key encrypts and decrypts JSON payloads and detects tampering', async () => {
  const key = await generateDeviceMasterKey();
  assert.equal(key.extractable, false);

  const payload = { pairId: 'p1', remotePath: '/Backup', files: 42 };
  const encrypted = await encryptJsonWithKey(key, payload);
  assert.equal(encrypted.alg, 'AES-256-GCM');
  assert.notEqual(encrypted.ct, JSON.stringify(payload));

  const decrypted = await decryptJsonWithKey<typeof payload>(key, encrypted);
  assert.deepEqual(decrypted, payload);

  // Tamper with ciphertext -> GCM tag verification must reject
  const tampered = { ...encrypted, ct: encrypted.ct.slice(0, -4) + 'AAAA' };
  await assert.rejects(() => decryptJsonWithKey(key, tampered));
});

test('PBKDF2-HMAC-SHA256 PIN derivation verifies correct PIN and rejects wrong PIN', async () => {
  const record = await derivePinDigest('246810', undefined, 10_000);
  assert.equal(record.kdf, 'PBKDF2-HMAC-SHA256');
  assert.equal(await verifyPinDigest('246810', record), true);
  assert.equal(await verifyPinDigest('246811', record), false);
});

test('passphrase-encrypted backup round-trips cleanly and rejects wrong passphrase', async () => {
  const backup = { version: '1.0.0', pairs: [{ id: '1', name: 'Camera' }] };
  const envelope = await encryptWithPassphrase('strong-passphrase-2026', backup, 10_000);
  assert.equal(envelope.kdf, 'PBKDF2-HMAC-SHA256');

  const restored = await decryptWithPassphrase<typeof backup>('strong-passphrase-2026', envelope);
  assert.deepEqual(restored, backup);

  await assert.rejects(() => decryptWithPassphrase('wrong-passphrase', envelope));
});

test('sanitizeRelativePath blocks path traversal and normalizes slashes', () => {
  assert.equal(sanitizeRelativePath('/DCIM\\Camera/IMG_01.jpg'), 'DCIM/Camera/IMG_01.jpg');
  assert.equal(sanitizeRelativePath('./docs/./plan.pdf'), 'docs/plan.pdf');
  assert.throws(() => sanitizeRelativePath('../etc/passwd'));
  assert.throws(() => sanitizeRelativePath('folder/../../secret.txt'));
  assert.throws(() => sanitizeRelativePath('C:/Windows/system.ini'));
});

test('constantTimeEqual compares byte arrays safely', () => {
  assert.equal(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3])), true);
  assert.equal(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4])), false);
  assert.equal(constantTimeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3])), false);
});
