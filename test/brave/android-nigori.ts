/**
 * Android's Brave Sync crypto, mirrored with Node's `crypto` for tests:
 * `bravesync/crypto/NigoriCrypto.kt`, `bravesync/password/PasswordUniqueTag.kt`
 * and `BraveSyncAuth.first24Words` in `vault-kotlin`. It does not use
 * brave-sync-ts, so decrypting brave-sync-ts output with it is an
 * independent check that Android can read what the extension writes.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, pbkdf2Sync, timingSafeEqual } from 'node:crypto';

/** `NigoriCrypto.pbkdf2Salt` (signed bytes in Kotlin). */
const PBKDF2_SALT = Buffer.from([-57, -54, -5, 35, -20, 42, -99, 76, 3, 90, -112, -82, -19, -117, -92, -104].map((b) => b & 0xff));
const BLOCK = 16;
const MAC = 32;

export interface AndroidKeys {
  encryptionKey: Buffer;
  macKey: Buffer;
}

export function first24Words(syncCode: string): string {
  const words = syncCode.trim().split(/\s+/).filter(Boolean);
  if (words.length !== 24 && words.length !== 25) throw new Error(`Expected 24 or 25 words, got ${words.length}`);
  return words.slice(0, 24).join(' ');
}

export function derivePbkdf2Keys(syncCode: string): AndroidKeys {
  const password = Buffer.from(first24Words(syncCode), 'utf8');
  return {
    encryptionKey: pbkdf2Sync(password, PBKDF2_SALT, 1003, 16, 'sha1'),
    macKey: pbkdf2Sync(password, PBKDF2_SALT, 1004, 16, 'sha1'),
  };
}

export function derivePbkdf2UserKey(syncCode: string): Buffer {
  return pbkdf2Sync(Buffer.from(first24Words(syncCode), 'utf8'), PBKDF2_SALT, 1002, 16, 'sha1');
}

/** `NigoriCrypto.decrypt`: IV ‖ AES-128-CBC/PKCS#7 ciphertext ‖ HMAC-SHA256(ciphertext). */
export function decrypt(encrypted: Uint8Array, keys: AndroidKeys): Buffer {
  if (encrypted.length < BLOCK + MAC) throw new Error('Nigori ciphertext is too short');
  const data = Buffer.from(encrypted);
  const iv = data.subarray(0, BLOCK);
  const ciphertext = data.subarray(BLOCK, data.length - MAC);
  const mac = data.subarray(data.length - MAC);
  if (!timingSafeEqual(mac, createHmac('sha256', keys.macKey).update(ciphertext).digest())) {
    throw new Error('Nigori MAC verification failed');
  }
  const decipher = createDecipheriv('aes-128-cbc', keys.encryptionKey, iv);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/** `NigoriCrypto.encryptWithIv`. */
export function encrypt(plaintext: Uint8Array, keys: AndroidKeys, iv: Uint8Array = Buffer.alloc(BLOCK, 9)): Buffer {
  const cipher = createCipheriv('aes-128-cbc', keys.encryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([Buffer.from(iv), ciphertext, createHmac('sha256', keys.macKey).update(ciphertext).digest()]);
}

/** `NigoriCrypto.computeKeyName`. */
export function computeKeyName(keys: AndroidKeys): string {
  const stream = Buffer.concat([Buffer.from([0, 0, 0, 4, 0, 0, 0, 1, 0, 0, 0, 10]), Buffer.from('nigori-key')]);
  const cipher = createCipheriv('aes-128-cbc', keys.encryptionKey, Buffer.alloc(BLOCK));
  const ciphertext = Buffer.concat([cipher.update(stream), cipher.final()]);
  return Buffer.concat([ciphertext, createHmac('sha256', keys.macKey).update(ciphertext).digest()]).toString('base64');
}

const ESCAPED = new Set([' ', '"', '#', '%', ':', '<', '>', '?', '[', '\\', ']', '^', '`', '{', '|', '}']);

/** `PasswordUniqueTag.escapePath`. */
function escapePath(value: string): string {
  let out = '';
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (ESCAPED.has(char) || code < 0x20 || code >= 0x7f) {
      for (const byte of Buffer.from(char, 'utf8')) out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    } else {
      out += char;
    }
  }
  return out;
}

/** `PasswordUniqueTag.clientTagHash(compute(origin, "", username, "", realm))`. */
export function clientTagHash(origin: string, username: string, realm: string): string {
  const uniqueTag = [origin, '', username, '', realm].map(escapePath).join('|');
  return createHash('sha1')
    .update(Buffer.concat([Buffer.from([0x8a, 0xb3, 0x16, 0x00]), Buffer.from(uniqueTag, 'utf8')]))
    .digest('base64');
}
