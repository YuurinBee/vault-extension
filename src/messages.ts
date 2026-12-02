/**
 * Runtime messages between the UI pages (app tab, popup) and the service worker.
 *
 * The service worker owns the session. Pages ask it for the current state and
 * send setup, unlock, lock and activity requests; the passphrase travels only
 * in the `import-vault-key` and `unlock` requests and never comes back in a
 * response.
 */
import type { ImportedKeyError } from './onboarding/imported-key.js';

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

export type Request =
  | { type: 'get-state' }
  /** Paste VaultKey: store this encrypted key and unlock with its passphrase. */
  | { type: 'import-vault-key'; keyText: string; passphrase: string }
  | { type: 'unlock'; passphrase: string }
  | { type: 'lock' }
  /** Sent by pages on user input while unlocked, throttled; resets the idle timer. */
  | { type: 'activity' };

export type Response =
  | { ok: true; state: VaultState }
  | { ok: false; failure: UnlockFailure | ImportFailure; state: VaultState }
  | { ok: false; error: 'bad-request' | 'internal' };

/** Broadcast by the service worker to every open page after a setup, lock or unlock. */
export interface StateChangedMessage {
  type: 'state-changed';
  state: VaultState;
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
      return { type };
    case 'unlock': {
      const { passphrase } = message as { passphrase?: unknown };
      return typeof passphrase === 'string' ? { type, passphrase } : null;
    }
    case 'import-vault-key': {
      const { keyText, passphrase } = message as { keyText?: unknown; passphrase?: unknown };
      return typeof keyText === 'string' && typeof passphrase === 'string' ? { type, keyText, passphrase } : null;
    }
    default:
      return null;
  }
}
