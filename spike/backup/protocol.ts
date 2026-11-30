/** Messages and storage keys shared by the spike page and service worker. */

export type SpikeMode = 'vault-key' | 'secret-combinations';

export interface StartRunMessage {
  type: 'start-run';
  mode: SpikeMode;
  /** Vault Key text (PEM or Base64) or the 24 Secret Combinations. */
  secretInput: string;
  passphrase: string;
  /** Seconds to sit idle, with no network traffic, before each relay after the first. */
  idleGapSeconds: number;
}

export interface LogEntry {
  at: number;
  /** Random ID of the service-worker instance that wrote the entry; a change means the worker was restarted. */
  workerId: string;
  message: string;
}

/** `chrome.storage.session` keys. Values never contain secrets. */
export const LOG_KEY = 'spikeLog';
export const RESULT_KEY = 'spikeResult';
