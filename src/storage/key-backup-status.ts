/**
 * What the extension knows about each associated key's remote backup, saved
 * in `chrome.storage.local` under `keyBackup`.
 *
 * Mirrors the associated-key parts of Android's `AppStorageService`
 * (`keySourceStatuses`, `pendingSourceWrites`,
 * `lastConsolidationCompletedAtMillis`) and the way
 * `KeyConsolidationEngine.setStatus` fills them:
 * - one status per key and source, with the state, when the source last
 *   answered conclusively, when the record was last confirmed stored, when a
 *   write was last attempted, and a coarse error category (never a message);
 * - pending writes: key and source pairs whose write failed or could not be
 *   confirmed, retried by the next run;
 * - when the last full run finished, for the one-hour freshness rule.
 *
 * Like the Vault Key status, it names the Vault Key it belongs to by
 * fingerprint: associated-key records live under that key's Nostr identity
 * and Sync chain, so a status for another Vault Key says nothing about this
 * one. An invalid or foreign value reads as "nothing known", which only makes
 * a run due; runs are safe to repeat because every write is preceded by a
 * successful index that proved the record absent.
 *
 * Nothing secret is stored here.
 */
import type { StorageArea } from './area.js';
import { BACKUP_ERROR_CATEGORIES, type BackupErrorCategory } from '../backup/error-category.js';

export const KEY_BACKUP_STATUS_KEY = 'keyBackup';

/** Android's `KeyConsolidationEngine.FRESHNESS_MILLIS`. */
export const KEY_BACKUP_FRESHNESS_MS = 60 * 60 * 1000;

/**
 * Android's `KeySourceBackupState`:
 * - `present`: the source holds the record (observed in an index, or written and read back);
 * - `write-confirmed`: the source acknowledged a write not yet read back;
 * - `missing`: a successful index proved the record absent;
 * - `checking`, `backing-up`: a run is working on it right now;
 * - `backup-failed`: the write failed, or was not served back;
 * - `unknown`: the source could not be read, so absence is unproven.
 */
export type KeySourceState = 'present' | 'write-confirmed' | 'missing' | 'checking' | 'backing-up' | 'backup-failed' | 'unknown';

const STATES = new Set<string>(['present', 'write-confirmed', 'missing', 'checking', 'backing-up', 'backup-failed', 'unknown']);
const CATEGORIES = new Set<string>(BACKUP_ERROR_CATEGORIES);

export interface KeySourceStatus {
  state: KeySourceState;
  lastCheckedAt: number | null;
  lastSuccessAt: number | null;
  lastAttemptAt: number | null;
  error: BackupErrorCategory | null;
}

export interface PendingSourceWrite {
  /** The key's creation ID in decimal. */
  keyId: string;
  sourceId: string;
  lastAttemptAt: number;
}

export interface KeyBackupStatus {
  version: 1;
  /** `SHA256:` fingerprint of the Vault Key whose records these are. */
  fingerprint: string;
  /** When the last full run finished (ms since the epoch); `null` before the first. */
  lastRunAt: number | null;
  /** By key ID (decimal creation ID), then by Android source ID. */
  keys: Record<string, Record<string, KeySourceStatus>>;
  pending: PendingSourceWrite[];
}

const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const isTimeOrNull = (value: unknown): value is number | null => value === null || isTime(value);

function parseSourceStatus(value: unknown): KeySourceStatus | null {
  if (typeof value !== 'object' || value === null) return null;
  const s = value as Record<string, unknown>;
  if (typeof s.state !== 'string' || !STATES.has(s.state)) return null;
  if (!isTimeOrNull(s.lastCheckedAt) || !isTimeOrNull(s.lastSuccessAt) || !isTimeOrNull(s.lastAttemptAt)) return null;
  if (!(s.error === null || (typeof s.error === 'string' && CATEGORIES.has(s.error)))) return null;
  return {
    state: s.state as KeySourceState,
    lastCheckedAt: s.lastCheckedAt,
    lastSuccessAt: s.lastSuccessAt,
    lastAttemptAt: s.lastAttemptAt,
    error: s.error as BackupErrorCategory | null,
  };
}

/** Checks an untrusted stored value; anything invalid reads as `null` ("nothing known"). */
export function parseKeyBackupStatus(value: unknown): KeyBackupStatus | null {
  if (typeof value !== 'object' || value === null) return null;
  const s = value as Record<string, unknown>;
  if (s.version !== 1 || typeof s.fingerprint !== 'string' || !s.fingerprint.startsWith('SHA256:')) return null;
  if (!isTimeOrNull(s.lastRunAt)) return null;
  if (typeof s.keys !== 'object' || s.keys === null || Array.isArray(s.keys) || !Array.isArray(s.pending)) return null;
  const keys: KeyBackupStatus['keys'] = {};
  for (const [keyId, bySource] of Object.entries(s.keys)) {
    if (!/^[0-9]+$/.test(keyId) || typeof bySource !== 'object' || bySource === null || Array.isArray(bySource)) return null;
    keys[keyId] = {};
    for (const [sourceId, entry] of Object.entries(bySource)) {
      const parsed = parseSourceStatus(entry);
      if (parsed === null) return null;
      keys[keyId][sourceId] = parsed;
    }
  }
  const pending: PendingSourceWrite[] = [];
  for (const entry of s.pending as unknown[]) {
    if (typeof entry !== 'object' || entry === null) return null;
    const p = entry as Record<string, unknown>;
    if (typeof p.keyId !== 'string' || typeof p.sourceId !== 'string' || !isTime(p.lastAttemptAt)) return null;
    pending.push({ keyId: p.keyId, sourceId: p.sourceId, lastAttemptAt: p.lastAttemptAt });
  }
  return { version: 1, fingerprint: s.fingerprint, lastRunAt: s.lastRunAt, keys, pending };
}

/** The status for this Vault Key's records; an empty one when nothing is known yet. */
export async function readKeyBackupStatus(local: StorageArea, fingerprint: string): Promise<KeyBackupStatus> {
  const status = parseKeyBackupStatus((await local.get(KEY_BACKUP_STATUS_KEY))[KEY_BACKUP_STATUS_KEY]);
  return status !== null && status.fingerprint === fingerprint ? status : { version: 1, fingerprint, lastRunAt: null, keys: {}, pending: [] };
}

export async function writeKeyBackupStatus(local: StorageArea, status: KeyBackupStatus): Promise<void> {
  await local.set({ [KEY_BACKUP_STATUS_KEY]: status });
}

/**
 * Whether a non-forced full run should start (Android's `isResultStillFresh`,
 * negated): before the first run, while any write is pending, or once the
 * last run is an hour old.
 */
export function isKeyBackupDue(status: KeyBackupStatus, now: number): boolean {
  return status.lastRunAt === null || status.pending.length > 0 || now - status.lastRunAt >= KEY_BACKUP_FRESHNESS_MS;
}
