/**
 * Runtime messages between the UI pages (app tab, popup) and the service worker.
 *
 * The service worker owns the session. Pages ask it for the current state and
 * send setup, unlock, lock, activity and key requests; the passphrase travels
 * only in the `import-vault-key`, `recover-vault-key`, `unlock` and
 * `create-key` requests and never comes back in a response.
 */
import type { RecoveryFailure } from './backup/vault-key-recovery.js';
import type { ImportedKeyError } from './onboarding/imported-key.js';
import type { KeySourceStatus } from './storage/key-backup-status.js';
import type { SourceBackupStatus } from './storage/vault-key-backup-status.js';

/** What a page may show. Contains public data only. */
export type VaultState =
  | { status: 'no-vault' }
  | { status: 'locked'; fingerprint: string }
  | {
      status: 'unlocked';
      fingerprint: string;
      /** When the session locks if nothing else happens (ms since the epoch). */
      idleLockAt: number;
    };

export type UnlockFailure =
  | { code: 'no-vault' }
  | { code: 'empty-passphrase' }
  | { code: 'wrong-passphrase' }
  /** The stored key declares a bcrypt work factor outside 128–8192. */
  | { code: 'unsupported-rounds'; declaredRounds: number }
  /** The stored record is invalid, or its key does not match its fingerprint. */
  | { code: 'corrupt-vault-key' };

/** Why setting up a Vault Key from pasted (later: scanned) text was refused. */
export type ImportFailure =
  /** This browser already has a Vault Key; setup never replaces one. */
  | { code: 'vault-exists' }
  | ImportedKeyError
  /** The passphrase fails the length or strength floor (D9). */
  | { code: 'weak-passphrase' }
  | { code: 'wrong-passphrase' };

/** Why Recover VaultKey was refused or found nothing usable. */
export type RecoverFailure =
  /** This browser already has a Vault Key; setup never replaces one. */
  | { code: 'vault-exists' }
  /** A value outside 1–2048, or the 24 values fail the BIP-39 checksum. */
  | { code: 'invalid-combinations' }
  | { code: 'weak-passphrase' }
  | RecoveryFailure;

/**
 * What a page may show about an associated key: public data only, never the
 * container. The public fields are `null` when the stored container's header
 * cannot be read (Android shows "Unavailable").
 */
export interface KeySummary {
  /** Creation ID in microseconds; also the key's ID in every request. */
  createdAt: number;
  keyName: string | null;
  /** `ssh-ed25519 AAAA…`, with no comment. */
  publicKey: string | null;
  fingerprint: string | null;
  rounds: number | null;
}

/** Why a key request was refused. */
export type KeyFailure =
  /** The session is not unlocked; key requests need an unlocked session. */
  | { code: 'locked' }
  /**
   * The Vault Key's backup has not reached quorum, so no associated key may be
   * created yet (Android's `SetupService.addKey` check).
   */
  | { code: 'vault-key-backup-pending' }
  | { code: 'empty-passphrase' }
  | { code: 'wrong-passphrase' }
  | { code: 'invalid-key-name'; reason: 'length' | 'reserved' }
  /** Android's ceiling of 99 user-created keys. */
  | { code: 'key-limit' }
  | { code: 'key-not-found' }
  /** The passphrase does not open this key (export is gated by the key's own passphrase). */
  | { code: 'wrong-key-passphrase' }
  | { code: 'key-unsupported-rounds'; declaredRounds: number }
  /** The browser refused the clipboard write. */
  | { code: 'clipboard-failed' }
  /** No local backup is owed for this key. */
  | { code: 'local-backup-not-pending' }
  /** Confirm Backup: nothing was pasted. */
  | { code: 'backup-empty' }
  /** Confirm Backup: the pasted text is not a supported encrypted key. */
  | { code: 'backup-invalid' }
  /** Confirm Backup: a valid key, but not this one. */
  | { code: 'backup-mismatch' }
  /** Confirm Backup: the stored key cannot be read to compare. */
  | { code: 'backup-unavailable' };

/**
 * What the app shows about backups (`get-backup-status`). Public facts only:
 * states, times and coarse error categories, never key material or server
 * error text.
 */
export interface BackupOverview {
  /** Android's default sources, in order. */
  sources: Array<{ id: string; label: string; type: 'nostr-relay' | 'brave-sync' }>;
  activity: {
    /** The job running now, if any. */
    running: 'vault-key' | 'keys' | 'key' | null;
    /** The key a targeted job is working on. */
    runningKey: number | null;
    /** Jobs waiting behind the running one. */
    waiting: number;
    /** When the next retry starts, while a job waits out its backoff (ms since the epoch). */
    retryAt: number | null;
    /** Why the clock and network check last stopped a job, until a job completes. */
    blocked: 'no-internet' | 'device-time-incorrect' | null;
  };
  vaultKey: {
    quorumReached: boolean;
    lastRunAt: number | null;
    /** By source ID; a source with no entry has not been tried yet. */
    sources: Record<string, SourceBackupStatus>;
  };
  keys: {
    /** When the last full run finished. */
    lastRunAt: number | null;
    /** Key and source pairs waiting for a retry. */
    pending: number;
    /** By key ID (decimal creation ID), then by source ID. */
    statuses: Record<string, Record<string, KeySourceStatus>>;
  };
}

/** Number of Secret Combination values (Android's 8 rows of 3). */
export const SECRET_COMBINATION_COUNT = 24;

export type Request =
  | { type: 'get-state' }
  /** Paste VaultKey: store this encrypted key and unlock with its passphrase. */
  | { type: 'import-vault-key'; keyText: string; passphrase: string }
  /** Recover VaultKey: find the Vault Key's backup from the Secret Combinations and unlock it. */
  | { type: 'recover-vault-key'; combinations: number[]; passphrase: string }
  | { type: 'unlock'; passphrase: string }
  | { type: 'lock' }
  /** Sent by pages on user input while unlocked, throttled; resets the idle timer. */
  | { type: 'activity' }
  /** The associated keys, oldest first, and whether a new one may be created. */
  | { type: 'list-keys' }
  /** Create an associated key, protected by the Vault Key passphrase (re-entered, as on Android). */
  | { type: 'create-key'; keyName: string; passphrase: string }
  /** Export a key, gated by its passphrase: copy it (cleared after 60 s) or get its text for a QR code. */
  | { type: 'export-key'; createdAt: number; passphrase: string; destination: 'clipboard' | 'qr' }
  /** Mandatory local backup, step 1: copy the export of a key whose backup is owed. */
  | { type: 'copy-key-for-local-backup'; createdAt: number }
  /** Mandatory local backup, step 2: the saved copy, pasted back. */
  | { type: 'confirm-local-backup'; createdAt: number; keyText: string }
  /** The backup state of the Vault Key and every key. */
  | { type: 'get-backup-status' }
  /** Consolidate Backup (the UI's run-now button): everything (the Vault Key, then every key), or one key. */
  | { type: 'run-backup'; scope: 'all' } | { type: 'run-backup'; scope: 'key'; createdAt: number };

/** `list-keys` answer. */
export interface KeyList {
  keys: KeySummary[];
  /** Stored records that could not be read and are left out. */
  unreadable: number;
  /** False until the Vault Key's backup reaches quorum (see `vault-key-backup-pending`). */
  canCreate: boolean;
  /** Keys whose mandatory local backup is owed, oldest first. The app shows that flow until it is done. */
  pendingLocalBackup: number[];
}

export type Response =
  | { ok: true; state: VaultState }
  | { ok: true; state: VaultState; keyList: KeyList }
  | { ok: true; state: VaultState; key: KeySummary }
  /** `export-key` to `qr`: the encrypted export text to draw. */
  | { ok: true; state: VaultState; exportText: string }
  /** A clipboard copy: when the worker clears it (ms since the epoch). */
  | { ok: true; state: VaultState; clipboardClearsAt: number }
  | { ok: true; state: VaultState; backup: BackupOverview }
  | { ok: false; failure: UnlockFailure | ImportFailure | RecoverFailure | KeyFailure; state: VaultState }
  | { ok: false; error: 'bad-request' | 'internal' };

/** Broadcast by the service worker to every open page after a setup, lock or unlock. */
export interface StateChangedMessage {
  type: 'state-changed';
  state: VaultState;
}

/**
 * Broadcast when backup progress, the backup queue or the stored keys change
 * (a restore adds keys). Carries nothing: pages ask for what they show.
 */
export interface BackupChangedMessage {
  type: 'backup-changed';
}

function isKeyId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/**
 * Validates an incoming message. Messages are untrusted input, so the worker
 * checks the shape instead of trusting the TypeScript type.
 */
export function parseRequest(message: unknown): Request | null {
  if (typeof message !== 'object' || message === null) return null;
  const { type } = message as { type?: unknown };
  switch (type) {
    case 'get-state':
    case 'lock':
    case 'activity':
    case 'list-keys':
    case 'get-backup-status':
      return { type };
    case 'run-backup': {
      const { scope, createdAt } = message as { scope?: unknown; createdAt?: unknown };
      if (scope === 'all') return { type, scope };
      return scope === 'key' && isKeyId(createdAt) ? { type, scope, createdAt } : null;
    }
    case 'export-key': {
      const { createdAt, passphrase, destination } = message as { createdAt?: unknown; passphrase?: unknown; destination?: unknown };
      if (!isKeyId(createdAt) || typeof passphrase !== 'string') return null;
      if (destination !== 'clipboard' && destination !== 'qr') return null;
      return { type, createdAt, passphrase, destination };
    }
    case 'copy-key-for-local-backup': {
      const { createdAt } = message as { createdAt?: unknown };
      return isKeyId(createdAt) ? { type, createdAt } : null;
    }
    case 'confirm-local-backup': {
      const { createdAt, keyText } = message as { createdAt?: unknown; keyText?: unknown };
      return isKeyId(createdAt) && typeof keyText === 'string' ? { type, createdAt, keyText } : null;
    }
    case 'create-key': {
      const { keyName, passphrase } = message as { keyName?: unknown; passphrase?: unknown };
      return typeof keyName === 'string' && typeof passphrase === 'string' ? { type, keyName, passphrase } : null;
    }
    case 'unlock': {
      const { passphrase } = message as { passphrase?: unknown };
      return typeof passphrase === 'string' ? { type, passphrase } : null;
    }
    case 'import-vault-key': {
      const { keyText, passphrase } = message as { keyText?: unknown; passphrase?: unknown };
      return typeof keyText === 'string' && typeof passphrase === 'string' ? { type, keyText, passphrase } : null;
    }
    case 'recover-vault-key': {
      // Only the shape is checked here; the range and checksum are the
      // worker's check, which reports them as `invalid-combinations`.
      const { combinations, passphrase } = message as { combinations?: unknown; passphrase?: unknown };
      if (typeof passphrase !== 'string' || !Array.isArray(combinations)) return null;
      if (combinations.length !== SECRET_COMBINATION_COUNT || !combinations.every(Number.isSafeInteger)) return null;
      return { type, combinations: [...(combinations as number[])], passphrase };
    }
    default:
      return null;
  }
}
