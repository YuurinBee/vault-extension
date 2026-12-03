/**
 * What the extension knows about the Vault Key's remote backup, saved in
 * `chrome.storage.local` under `vaultKeyBackup`.
 *
 * Mirrors the Vault Key parts of Android's `AppStorageService`:
 * `vaultKeyQuorumReached` and setup completion, `keySourceStatuses`,
 * `pendingSourceWrites` and `lastVaultKeyConsolidationCompletedAtMillis`.
 *
 * - The status names the Vault Key it describes by fingerprint. A status for
 *   another key, or none at all, means this key's backup is pending. That
 *   covers a Vault Key pasted before the backup existed, and a run cut short
 *   by the worker stopping, with no migration.
 * - `quorumReached` stays true once a run reached quorum, as Android's setup
 *   completion does. A later run that fails is a source problem to retry,
 *   not a reason to treat the Vault Key as never backed up.
 * - Failed sources are pending and retried by the next run. Like Android,
 *   only coarse facts are stored (the failed stage), never error messages,
 *   which may name servers' internal details.
 * - Nothing secret is stored here.
 */
import type { StorageArea } from './area.js';
import type { VaultKeyBackupRun } from '../backup/vault-key-backup.js';

export const VAULT_KEY_BACKUP_STATUS_KEY = 'vaultKeyBackup';

/** Android's `FRESHNESS_MILLIS`: a scheduled run is skipped this soon after the last one, unless something is pending. */
export const VAULT_KEY_BACKUP_FRESHNESS_MS = 60 * 60 * 1000;

export type SourceBackupStatus =
  | { state: 'present'; lastCheckedAt: number; lastSuccessAt: number }
  | { state: 'failed'; stage: 'index' | 'write' | 'verify'; lastCheckedAt: number; lastSuccessAt: number | null };

export interface VaultKeyBackupStatus {
  version: 1;
  /** `SHA256:` fingerprint of the Vault Key this status describes. */
  fingerprint: string;
  quorumReached: boolean;
  /** Start of the last completed run (ms since the epoch); `null` before the first run. */
  lastRunAt: number | null;
  /** By Android source ID. */
  sources: Record<string, SourceBackupStatus>;
}

const STAGES = new Set(['index', 'write', 'verify']);
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

function parseSourceStatus(value: unknown): SourceBackupStatus | null {
  if (typeof value !== 'object' || value === null) return null;
  const s = value as Record<string, unknown>;
  if (!isTime(s.lastCheckedAt)) return null;
  if (s.state === 'present' && isTime(s.lastSuccessAt)) {
    return { state: 'present', lastCheckedAt: s.lastCheckedAt, lastSuccessAt: s.lastSuccessAt };
  }
  if (s.state === 'failed' && typeof s.stage === 'string' && STAGES.has(s.stage) && (s.lastSuccessAt === null || isTime(s.lastSuccessAt))) {
    return {
      state: 'failed',
      stage: s.stage as 'index' | 'write' | 'verify',
      lastCheckedAt: s.lastCheckedAt,
      lastSuccessAt: s.lastSuccessAt,
    };
  }
  return null;
}

/**
 * Checks an untrusted stored value. Anything invalid reads as "no status",
 * which only makes the backup pending again: a backup run is always safe to
 * repeat, because the writers check each source before writing.
 */
export function parseVaultKeyBackupStatus(value: unknown): VaultKeyBackupStatus | null {
  if (typeof value !== 'object' || value === null) return null;
  const s = value as Record<string, unknown>;
  if (s.version !== 1 || typeof s.fingerprint !== 'string' || !s.fingerprint.startsWith('SHA256:')) return null;
  if (typeof s.quorumReached !== 'boolean' || !(s.lastRunAt === null || isTime(s.lastRunAt))) return null;
  if (typeof s.sources !== 'object' || s.sources === null || Array.isArray(s.sources)) return null;
  const sources: Record<string, SourceBackupStatus> = {};
  for (const [id, entry] of Object.entries(s.sources)) {
    const parsed = parseSourceStatus(entry);
    if (parsed === null) return null;
    sources[id] = parsed;
  }
  return { version: 1, fingerprint: s.fingerprint, quorumReached: s.quorumReached, lastRunAt: s.lastRunAt, sources };
}

/** The status for this Vault Key, or `null` when its backup has never completed a run. */
export async function readVaultKeyBackupStatus(local: StorageArea, fingerprint: string): Promise<VaultKeyBackupStatus | null> {
  const status = parseVaultKeyBackupStatus((await local.get(VAULT_KEY_BACKUP_STATUS_KEY))[VAULT_KEY_BACKUP_STATUS_KEY]);
  return status !== null && status.fingerprint === fingerprint ? status : null;
}

/** Sources whose last attempt failed and must be retried (Android's pending writes). */
export function pendingSourceIds(status: VaultKeyBackupStatus): string[] {
  return Object.entries(status.sources)
    .filter(([, source]) => source.state === 'failed')
    .map(([id]) => id);
}

/**
 * Whether a backup run should start now. Always while quorum is not reached
 * or a source is pending; otherwise once the last run is an hour old, as
 * Android's scheduled Vault Key cycle does.
 */
export function isVaultKeyBackupDue(status: VaultKeyBackupStatus | null, now: number): boolean {
  if (status === null || !status.quorumReached || pendingSourceIds(status).length > 0) return true;
  return status.lastRunAt === null || now - status.lastRunAt >= VAULT_KEY_BACKUP_FRESHNESS_MS;
}

/**
 * Saves the status of a Vault Key that Recover VaultKey just read from a
 * backup. As on Android (`VaultKeyRecoveryService.recover`), quorum counts as
 * reached: the copy was just read from a source. No run has happened, so a
 * run is due at once, the way Android schedules consolidation after recovery
 * to check every source.
 */
export async function markVaultKeyRecovered(local: StorageArea, fingerprint: string): Promise<VaultKeyBackupStatus> {
  const status: VaultKeyBackupStatus = { version: 1, fingerprint, quorumReached: true, lastRunAt: null, sources: {} };
  await local.set({ [VAULT_KEY_BACKUP_STATUS_KEY]: status });
  return status;
}

/**
 * Saves a completed run. A blocked run contacted nothing and changes nothing.
 * Returns the saved status.
 */
export async function recordVaultKeyBackupRun(
  local: StorageArea,
  fingerprint: string,
  run: VaultKeyBackupRun,
): Promise<VaultKeyBackupStatus | null> {
  const previous = await readVaultKeyBackupStatus(local, fingerprint);
  if (run.status === 'blocked') return previous;

  const sources: Record<string, SourceBackupStatus> = { ...previous?.sources };
  for (const result of run.sources) {
    const lastSuccessAt = previous?.sources[result.sourceId]?.lastSuccessAt ?? null;
    sources[result.sourceId] =
      result.status === 'failed'
        ? { state: 'failed', stage: result.stage, lastCheckedAt: run.startedAt, lastSuccessAt }
        : { state: 'present', lastCheckedAt: run.startedAt, lastSuccessAt: run.startedAt };
  }
  const status: VaultKeyBackupStatus = {
    version: 1,
    fingerprint,
    quorumReached: (previous?.quorumReached ?? false) || run.quorumReached,
    lastRunAt: run.startedAt,
    sources,
  };
  await local.set({ [VAULT_KEY_BACKUP_STATUS_KEY]: status });
  return status;
}
