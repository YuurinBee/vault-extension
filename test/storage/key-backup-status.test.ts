/**
 * The saved associated-key backup status: strict parsing (anything invalid
 * reads as "nothing known"), the Vault Key it belongs to, and Android's
 * freshness rule.
 */
import { describe, expect, it } from 'vitest';
import { errorCategory, ReadBackMismatchError } from '../../src/backup/error-category.js';
import { RelayAuthError, RelayConnectionError, RelayTimeoutError } from '../../src/nostr/relay-fetch.js';
import { RelayRejectedError } from '../../src/nostr/relay-publish.js';
import { MemoryStorageArea } from '../../src/storage/area.js';
import {
  isKeyBackupDue,
  KEY_BACKUP_FRESHNESS_MS,
  KEY_BACKUP_STATUS_KEY,
  parseKeyBackupStatus,
  readKeyBackupStatus,
  writeKeyBackupStatus,
  type KeyBackupStatus,
} from '../../src/storage/key-backup-status.js';

const FINGERPRINT = 'SHA256:abc';
const NOW = Date.UTC(2026, 11, 3, 6);
const valid: KeyBackupStatus = {
  version: 1,
  fingerprint: FINGERPRINT,
  lastRunAt: NOW,
  keys: {
    '1764000000000001': {
      'default-nostr-kbckp1': { state: 'present', lastCheckedAt: NOW, lastSuccessAt: NOW, lastAttemptAt: null, error: null },
      'default-brave-zenten': { state: 'unknown', lastCheckedAt: NOW, lastSuccessAt: null, lastAttemptAt: null, error: 'timeout' },
    },
  },
  pending: [{ keyId: '1764000000000001', sourceId: 'default-brave-zenten', lastAttemptAt: NOW }],
};

describe('key backup status', () => {
  it('round-trips a valid status for the same Vault Key', async () => {
    const local = new MemoryStorageArea();
    await writeKeyBackupStatus(local, valid);
    expect(await readKeyBackupStatus(local, FINGERPRINT)).toEqual(valid);
  });

  it('reads a status for another Vault Key, or an invalid one, as empty', async () => {
    const local = new MemoryStorageArea();
    await writeKeyBackupStatus(local, valid);
    expect(await readKeyBackupStatus(local, 'SHA256:other')).toEqual({ version: 1, fingerprint: 'SHA256:other', lastRunAt: null, keys: {}, pending: [] });
    for (const broken of [
      { ...valid, version: 2 },
      { ...valid, fingerprint: 'abc' },
      { ...valid, pending: {} },
      { ...valid, keys: { 'not-digits': {} } },
      { ...valid, keys: { '1': { s: { ...valid.keys['1764000000000001']!['default-nostr-kbckp1'], state: 'great' } } } },
      { ...valid, keys: { '1': { s: { ...valid.keys['1764000000000001']!['default-nostr-kbckp1'], error: 'Connection refused by 10.0.0.1' } } } },
    ]) {
      expect(parseKeyBackupStatus(broken)).toBeNull();
      await local.set({ [KEY_BACKUP_STATUS_KEY]: broken });
      expect((await readKeyBackupStatus(local, FINGERPRINT)).keys).toEqual({});
    }
  });

  it('is due before the first run, while a write is pending, and an hour after the last run', () => {
    const fresh = { ...valid, pending: [] };
    expect(isKeyBackupDue({ ...fresh, lastRunAt: null }, NOW)).toBe(true);
    expect(isKeyBackupDue(valid, NOW + 1)).toBe(true);
    expect(isKeyBackupDue(fresh, NOW + KEY_BACKUP_FRESHNESS_MS - 1)).toBe(false);
    expect(isKeyBackupDue(fresh, NOW + KEY_BACKUP_FRESHNESS_MS)).toBe(true);
  });

  it('keeps only a coarse category for each error, never its message', () => {
    expect(errorCategory(new RelayTimeoutError('x'))).toBe('timeout');
    expect(errorCategory(new RelayConnectionError('x'))).toBe('network-unavailable');
    expect(errorCategory(new RelayAuthError('x'))).toBe('authentication-failed');
    expect(errorCategory(new RelayRejectedError('x'))).toBe('remote-rejected');
    expect(errorCategory(new ReadBackMismatchError())).toBe('remote-rejected');
    expect(errorCategory(new TypeError('Failed to fetch'))).toBe('network-unavailable');
    expect(errorCategory(new Error('Failed to fetch'))).toBe('network-unavailable');
    expect(errorCategory(new Error('HTTP error: 503'))).toBe('unknown');
    expect(errorCategory('a string')).toBe('unknown');
  });
});
