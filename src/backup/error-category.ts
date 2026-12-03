/**
 * Coarse failure categories, the only error detail kept in stored backup
 * status. Mirrors Android's `BackupErrorCategory` and `Throwable.toCategory()`
 * (`data/kv/AppStorageService.kt`, `domain/KeyConsolidationEngine.kt` in
 * `vault-kotlin`): error messages are never stored, because they can name
 * servers' internals, and they are not needed to decide what to retry.
 */
import { RelayAuthError, RelayClosedError, RelayConnectionError, RelayTimeoutError } from '../nostr/relay-fetch.js';
import { RelayRejectedError } from '../nostr/relay-publish.js';

export type BackupErrorCategory =
  | 'timeout'
  | 'network-unavailable'
  | 'authentication-failed'
  | 'remote-protocol-error'
  | 'remote-rejected'
  | 'unknown';

export const BACKUP_ERROR_CATEGORIES: readonly BackupErrorCategory[] = [
  'timeout',
  'network-unavailable',
  'authentication-failed',
  'remote-protocol-error',
  'remote-rejected',
  'unknown',
];

/** The source accepted a write but does not serve it back (Android's `readBackMismatch`). */
export class ReadBackMismatchError extends Error {
  override name = 'ReadBackMismatchError';
  constructor() {
    super('Source read-back did not confirm the acknowledged write');
  }
}

/**
 * Maps an error to its category. Nostr errors keep their classes. Brave Sync
 * errors arrive as plain `Error`s or `TypeError`s from `fetch` (brave-sync-ts
 * reports failures as text), so a browser network failure is recognized by
 * its class or message; anything else from Brave Sync is `unknown`.
 */
export function errorCategory(error: unknown): BackupErrorCategory {
  if (error instanceof RelayTimeoutError) return 'timeout';
  if (error instanceof RelayConnectionError) return 'network-unavailable';
  if (error instanceof RelayAuthError) return 'authentication-failed';
  if (error instanceof RelayRejectedError || error instanceof RelayClosedError || error instanceof ReadBackMismatchError) {
    return 'remote-rejected';
  }
  if (error instanceof TypeError) return 'network-unavailable';
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'timeout';
    if (/failed to fetch|network ?error|networkerror/i.test(error.message)) return 'network-unavailable';
  }
  return 'unknown';
}
