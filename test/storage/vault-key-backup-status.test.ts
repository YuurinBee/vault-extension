/**
 * The saved Vault Key backup status: what counts as pending, when a run is
 * due (Android's freshness rule), and how a run's result is merged in.
 */
import { describe, expect, it } from 'vitest';
import type { VaultKeyBackupRun } from '../../src/backup/vault-key-backup.js';
import { MemoryStorageArea } from '../../src/storage/area.js';
import {
  isVaultKeyBackupDue,
  markVaultKeyRecovered,
  parseVaultKeyBackupStatus,
  pendingSourceIds,
  readVaultKeyBackupStatus,
  recordVaultKeyBackupRun,
  VAULT_KEY_BACKUP_FRESHNESS_MS,
  VAULT_KEY_BACKUP_STATUS_KEY,
} from '../../src/storage/vault-key-backup-status.js';

const FP = 'SHA256:abc';
const HOUR = VAULT_KEY_BACKUP_FRESHNESS_MS;

const completed = (startedAt: number, failed: string[] = [], quorumReached = true): VaultKeyBackupRun => ({
  status: 'completed',
  startedAt,
  relayQuorum: quorumReached,
  braveQuorum: quorumReached,
  quorumReached,
  sources: ['r1', 'r2', 'b1', 'b2'].map((sourceId) =>
    failed.includes(sourceId)
      ? { sourceId, status: 'failed', stage: 'write', error: 'RelayRejectedError: secret detail' }
      : { sourceId, status: 'written' },
  ),
});

describe('Vault Key backup status', () => {
  it('has no status for a Vault Key that never completed a run, so its backup is due', async () => {
    const local = new MemoryStorageArea();
    expect(await readVaultKeyBackupStatus(local, FP)).toBeNull();
    expect(isVaultKeyBackupDue(null, 0)).toBe(true);
  });

  it('records a run: present and failed sources, never error messages', async () => {
    const local = new MemoryStorageArea();
    const status = await recordVaultKeyBackupRun(local, FP, completed(1000, ['r2']));
    expect(status).toEqual({
      version: 1,
      fingerprint: FP,
      quorumReached: true,
      lastRunAt: 1000,
      sources: {
        r1: { state: 'present', lastCheckedAt: 1000, lastSuccessAt: 1000 },
        r2: { state: 'failed', stage: 'write', lastCheckedAt: 1000, lastSuccessAt: null },
        b1: { state: 'present', lastCheckedAt: 1000, lastSuccessAt: 1000 },
        b2: { state: 'present', lastCheckedAt: 1000, lastSuccessAt: 1000 },
      },
    });
    expect(JSON.stringify(local.data.get(VAULT_KEY_BACKUP_STATUS_KEY))).not.toContain('secret detail');
    expect(pendingSourceIds(status!)).toEqual(['r2']);
    expect(await readVaultKeyBackupStatus(local, FP)).toEqual(status);
  });

  it('keeps a source’s last success when it later fails, and quorum once reached', async () => {
    const local = new MemoryStorageArea();
    await recordVaultKeyBackupRun(local, FP, completed(1000));
    const status = await recordVaultKeyBackupRun(local, FP, completed(5000, ['r1', 'r2', 'b1', 'b2'], false));
    expect(status!.quorumReached).toBe(true);
    expect(status!.sources.r1).toEqual({ state: 'failed', stage: 'write', lastCheckedAt: 5000, lastSuccessAt: 1000 });
  });

  it('does not reach quorum from a run that missed it', async () => {
    const local = new MemoryStorageArea();
    const status = await recordVaultKeyBackupRun(local, FP, completed(1000, ['b1', 'b2'], false));
    expect(status!.quorumReached).toBe(false);
    expect(isVaultKeyBackupDue(status, 1000)).toBe(true);
  });

  it('changes nothing for a blocked run', async () => {
    const local = new MemoryStorageArea();
    expect(await recordVaultKeyBackupRun(local, FP, { status: 'blocked', readiness: 'no-internet' })).toBeNull();
    expect(local.data.size).toBe(0);
  });

  it('ignores a status that describes another Vault Key', async () => {
    const local = new MemoryStorageArea();
    await recordVaultKeyBackupRun(local, 'SHA256:other', completed(1000));
    expect(await readVaultKeyBackupStatus(local, FP)).toBeNull();
    // and a run for this key starts from nothing
    const status = await recordVaultKeyBackupRun(local, FP, completed(2000, ['b1', 'b2'], false));
    expect(status!.quorumReached).toBe(false);
  });

  it('is due while a source is pending, otherwise an hour after the last run', async () => {
    const local = new MemoryStorageArea();
    const pending = await recordVaultKeyBackupRun(local, FP, completed(0, ['r1']));
    expect(isVaultKeyBackupDue(pending, 1)).toBe(true);
    const clean = await recordVaultKeyBackupRun(local, FP, completed(0));
    expect(isVaultKeyBackupDue(clean, HOUR - 1)).toBe(false);
    expect(isVaultKeyBackupDue(clean, HOUR)).toBe(true);
  });

  it('marks a recovered Vault Key as at quorum with a run due at once', async () => {
    const local = new MemoryStorageArea();
    const status = await markVaultKeyRecovered(local, FP);
    expect(status).toEqual({ version: 1, fingerprint: FP, quorumReached: true, lastRunAt: null, sources: {} });
    expect(await readVaultKeyBackupStatus(local, FP)).toEqual(status);
    expect(isVaultKeyBackupDue(status, 0)).toBe(true);
    // The first run after recovery keeps quorum even if it reaches no source.
    const after = await recordVaultKeyBackupRun(local, FP, completed(1000, ['r1', 'r2', 'b1', 'b2'], false));
    expect(after!.quorumReached).toBe(true);
  });

  it.each([
    ['a missing version', { fingerprint: FP, quorumReached: true, lastRunAt: 0, sources: {} }],
    ['a non-SHA256 fingerprint', { version: 1, fingerprint: 'MD5:x', quorumReached: true, lastRunAt: 0, sources: {} }],
    ['a non-boolean quorum', { version: 1, fingerprint: FP, quorumReached: 'yes', lastRunAt: 0, sources: {} }],
    ['an unknown source state', { version: 1, fingerprint: FP, quorumReached: true, lastRunAt: 0, sources: { r1: { state: 'ok', lastCheckedAt: 0 } } }],
    ['an unknown stage', { version: 1, fingerprint: FP, quorumReached: true, lastRunAt: 0, sources: { r1: { state: 'failed', stage: 'x', lastCheckedAt: 0, lastSuccessAt: null } } }],
    ['a negative time', { version: 1, fingerprint: FP, quorumReached: true, lastRunAt: -1, sources: {} }],
  ])('reads a stored value with %s as no status (backup due again)', (_name, value) => {
    expect(parseVaultKeyBackupStatus(value)).toBeNull();
  });
});
