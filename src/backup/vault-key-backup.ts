/**
 * One Vault Key backup run across every default source, and the quorum rule.
 *
 * Mirrors `KeyConsolidationEngine.runVaultKeyBackup` and its callers
 * (`SetupService`, `KeyConsolidationWorker`) in `vault-kotlin`:
 * - The clock and network check runs first. Only a proven problem (offline,
 *   clock more than 2 minutes off) stops the run; an unreachable time source
 *   does not (`remote-readiness.ts`).
 * - Every source is tried, in Android's order, even after one fails, so the
 *   caller gets the full picture rather than the first error.
 * - Each source is checked before anything is written, and written only when
 *   it proves it holds no Vault Key record (the two writers), so a run never
 *   replaces the copy Android wrote.
 * - **Quorum** needs at least one Nostr relay *and* at least one Brave Sync
 *   server to hold the record. One type alone is not a usable backup: Recover
 *   VaultKey on another device may only reach one of them.
 *
 * The secrets live only for the run: the seed is decrypted once, the backup
 * identity and the Brave Sync code are derived from it, and the seed and the
 * identity's private key are wiped when the run ends. The Sync code is a
 * JavaScript string, which cannot be wiped; it is dropped with the run.
 *
 * Nothing calls this yet. Callers must not start two runs at once (Android
 * holds `operationMutex`), and must save the result with
 * `recordVaultKeyBackupRun` (`storage/vault-key-backup-status.ts`).
 */
import type { NostrIdentity } from './identities.js';
import { vaultKeyBackupIdentity } from './identities.js';
import { ensureVaultKeyOnBrave, type BraveVaultKeyOutcome } from './brave-vault-key-writer.js';
import { ensureVaultKeyOnRelay, type RelayVaultKeyOutcome } from './nostr-vault-key-writer.js';
import { blocksRemoteWork, type RemoteReadiness } from './remote-readiness.js';
import { braveSyncCode } from '../brave/sync-code.js';
import { parseVaultKey } from '../crypto/ssh-key.js';

export type BackupSourceType = 'nostr-relay' | 'brave-sync';

export interface BackupSource {
  /** Android's source ID, so statuses line up with the app's. */
  id: string;
  /** Short name for the UI. */
  label: string;
  type: BackupSourceType;
  endpoint: string;
}

/** Android's `DefaultBackupSources.all`, in its order. All four count toward quorum. */
export const DEFAULT_BACKUP_SOURCES: readonly BackupSource[] = [
  { id: 'default-nostr-kbckp1', label: 'kbckp1', type: 'nostr-relay', endpoint: 'wss://kbckp1.zentext.me' },
  { id: 'default-nostr-kbckp2', label: 'kbckp2', type: 'nostr-relay', endpoint: 'wss://kbckp2.nostr.box' },
  { id: 'default-brave-zenten', label: 'litesync1', type: 'brave-sync', endpoint: 'https://litesync1.zentext.me/litesync' },
  { id: 'default-brave-nostr-box', label: 'litesync2', type: 'brave-sync', endpoint: 'https://litesync2.nostr.box/litesync' },
];

export type SourceResult =
  | { sourceId: string; status: 'present' | 'written' }
  /** `error` is for display in this run only; it is never stored. */
  | { sourceId: string; status: 'failed'; stage: 'index' | 'write' | 'verify'; error: string };

export type VaultKeyBackupRun =
  /** The clock and network check proved remote work unsafe; nothing was contacted. */
  | { status: 'blocked'; readiness: Extract<RemoteReadiness, 'no-internet' | 'device-time-incorrect'> }
  | {
      status: 'completed';
      /** When the run started (ms since the epoch); the Sync code's date. */
      startedAt: number;
      relayQuorum: boolean;
      braveQuorum: boolean;
      quorumReached: boolean;
      sources: SourceResult[];
    };

export interface VaultKeyBackupDeps {
  now(): number;
  checkReadiness(): Promise<RemoteReadiness>;
  /** Tests replace the writers and bcrypt; production uses the defaults. */
  writeToRelay?(relay: string, container: string, identity: NostrIdentity): Promise<RelayVaultKeyOutcome>;
  writeToBrave?(endpoint: string, container: string, syncCode: string): Promise<BraveVaultKeyOutcome>;
  decryptSeed?(container: string, passphrase: string): Uint8Array;
  /** Called before each source is tried, for a progress display. */
  onProgress?(source: BackupSource, position: number, total: number): void;
}

function defaultDecryptSeed(container: string, passphrase: string): Uint8Array {
  return parseVaultKey(container, passphrase).seed;
}

/** Safe to show: error class and message, which never contain key material. */
function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/**
 * @param container the stored Vault Key, one line of Base64.
 * @param passphrase the unlocked session's passphrase. It must open
 *   `container`; a wrong one throws before any source is contacted.
 */
export async function runVaultKeyBackup(
  container: string,
  passphrase: string,
  deps: VaultKeyBackupDeps,
  sources: readonly BackupSource[] = DEFAULT_BACKUP_SOURCES,
): Promise<VaultKeyBackupRun> {
  const readiness = await deps.checkReadiness();
  if (blocksRemoteWork(readiness)) {
    return { status: 'blocked', readiness: readiness as 'no-internet' | 'device-time-incorrect' };
  }

  const startedAt = deps.now();
  const writeToRelay =
    deps.writeToRelay ?? ((relay, text, identity) => ensureVaultKeyOnRelay(relay, text, identity, { now: deps.now }));
  const writeToBrave = deps.writeToBrave ?? ((endpoint, text, syncCode) => ensureVaultKeyOnBrave(endpoint, text, syncCode));

  // Derive both run secrets from one decryption, then wipe the seed at once.
  const seed = (deps.decryptSeed ?? defaultDecryptSeed)(container, passphrase);
  let identity: NostrIdentity;
  let syncCode: string;
  try {
    identity = vaultKeyBackupIdentity(seed);
    // One Sync code per run, from the run's start time, as Android does: a run
    // that crosses noon UTC never mixes two 25th words.
    syncCode = braveSyncCode(seed, new Date(startedAt));
  } finally {
    seed.fill(0);
  }

  const results: SourceResult[] = [];
  try {
    for (const [position, source] of sources.entries()) {
      deps.onProgress?.(source, position, sources.length);
      let outcome: RelayVaultKeyOutcome | BraveVaultKeyOutcome;
      try {
        outcome =
          source.type === 'nostr-relay'
            ? await writeToRelay(source.endpoint, container, identity)
            : await writeToBrave(source.endpoint, container, syncCode);
      } catch (error) {
        // The writers report failures as outcomes; anything thrown is a bug,
        // and it must not stop the other sources from being tried.
        outcome = { endpoint: source.endpoint, status: 'failed', stage: 'index', error: describe(error) };
      }
      results.push(
        outcome.status === 'failed'
          ? { sourceId: source.id, status: 'failed', stage: outcome.stage, error: outcome.error }
          : { sourceId: source.id, status: outcome.status },
      );
    }
  } finally {
    identity.privateKey.fill(0);
  }

  const held = new Set(results.filter((r) => r.status !== 'failed').map((r) => r.sourceId));
  const holds = (type: BackupSourceType) => sources.some((s) => s.type === type && held.has(s.id));
  const relayQuorum = holds('nostr-relay');
  const braveQuorum = holds('brave-sync');
  return {
    status: 'completed',
    startedAt,
    relayQuorum,
    braveQuorum,
    quorumReached: relayQuorum && braveQuorum,
    sources: results,
  };
}
