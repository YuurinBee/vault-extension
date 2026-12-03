/**
 * Recover VaultKey's lookup (`recoverVaultKeyFromBackups`) over fake relays
 * and Brave Sync servers holding records built as Android writes them,
 * mirroring `VaultKeyRecoveryService.recover`.
 */
import type { PasswordEntry } from 'brave-sync-ts';
import { decodeOpenSSHPem } from 'meltify-ts';
import { encrypt, getConversationKey } from 'nostr-tools/nip44';
import { finalizeEvent, type Event } from 'nostr-tools/pure';
import { describe, expect, it } from 'vitest';
import { identityFromMnemonic, vaultKeyBackupMnemonic } from '../../src/backup/identities.js';
import { recoverVaultKeyFromBackups, type VaultKeyRecoveryDeps } from '../../src/backup/vault-key-recovery.js';
import type { BraveListResult } from '../../src/brave/list-passwords.js';
import { braveSyncCodeFromMnemonic } from '../../src/brave/sync-code.js';
import { parseVaultKey } from '../../src/crypto/ssh-key.js';
import { buildVaultKeyEvent } from '../../src/nostr/backup-records.js';
import { cryptoVectors, ENCRYPTED_FIXTURE_PASSPHRASE } from '../golden/vectors.js';

const NOW = Date.UTC(2026, 11, 3, 6);
const goldenPem = cryptoVectors.keys.encryptedEd25519Pem;
const container = decodeOpenSSHPem(goldenPem).b64;
const fingerprint = cryptoVectors.vectors[0]!.sshFingerprint;
/** The golden key's own Secret Combinations, as words. */
const MNEMONIC = (() => {
  const seed = parseVaultKey(container, ENCRYPTED_FIXTURE_PASSPHRASE).seed;
  try {
    return vaultKeyBackupMnemonic(seed);
  } finally {
    seed.fill(0);
  }
})();
/** Valid words that are not the golden key's. */
const OTHER_MNEMONIC = `${'abandon '.repeat(23)}art`;

const R1 = 'wss://r1.test';
const R2 = 'wss://r2.test';
const B1 = 'https://b1.test/litesync';
const B2 = 'https://b2.test/litesync';

/** A Vault Key relay record as Android writes it, signed by the identity of `words`. */
function relayRecord(words: string, keyText: string, createdAt: number): Event {
  return buildVaultKeyEvent(keyText, identityFromMnemonic(words), createdAt);
}

/** A correctly signed Vault Key record whose content is not a key (a damaged copy). */
function damagedRelayRecord(words: string, content: string, createdAt: number): Event {
  const { privateKey, pubkey } = identityFromMnemonic(words);
  return finalizeEvent(
    { kind: 37801, tags: [['d', 'vaultkey']], created_at: createdAt, content: encrypt(content, getConversationKey(privateKey, pubkey)) },
    privateKey,
  );
}

/** A Vault Key Brave entry as brave-sync-ts lists it. */
function braveEntry(password: string, version: bigint, overrides: Partial<PasswordEntry> = {}): PasswordEntry {
  return {
    id: `e${version}`,
    version,
    clientTagHash: '',
    name: 'https://vaultkey.zenten/',
    signonRealm: 'https://vaultkey.zenten/',
    origin: 'https://vaultkey.zenten/',
    username: 'vaultkey',
    password,
    usernameElement: '',
    passwordElement: '',
    scheme: 0,
    type: 3,
    timesUsed: 0,
    blacklisted: false,
    notes: [],
    ...overrides,
  };
}

type Source<T> = T | Error;

function fakes(options: { relays?: Record<string, Source<Event[]>>; brave?: Record<string, Source<PasswordEntry[]>> }) {
  const relayCalls: Array<{ url: string; authors: string[]; kind: number; hasAuthKey: boolean }> = [];
  const braveCalls: Array<{ endpoint: string; syncCode: string }> = [];
  const deps: VaultKeyRecoveryDeps = {
    now: () => NOW,
    relays: [R1, R2],
    braveEndpoints: [B1, B2],
    fetchRelay: async (o) => {
      relayCalls.push({ url: o.url, authors: o.authors, kind: o.kind, hasAuthKey: o.authPrivateKey instanceof Uint8Array });
      const answer = options.relays?.[o.url] ?? [];
      if (answer instanceof Error) throw answer;
      // A relay serves only the requested author's events.
      return answer.filter((e) => o.authors.includes(e.pubkey));
    },
    listBrave: async (endpoint, syncCode) => {
      braveCalls.push({ endpoint, syncCode });
      const answer = options.brave?.[endpoint] ?? [];
      if (answer instanceof Error) throw answer;
      // A Sync code reaches only its own chain: entries are listed for the golden words only.
      const chain = syncCode.startsWith(MNEMONIC) ? answer : [];
      return { chainInitialized: chain.length > 0, passwords: chain, decryptionFailures: 0 } satisfies BraveListResult;
    },
  };
  return { deps, relayCalls, braveCalls };
}

const down = () => new Error('unreachable');

describe('recoverVaultKeyFromBackups', () => {
  it('recovers from a relay, asking every source with the identity and Sync code of the words', async () => {
    const f = fakes({ relays: { [R2]: [relayRecord(MNEMONIC, container, 100)] } });
    expect(await recoverVaultKeyFromBackups(MNEMONIC, ENCRYPTED_FIXTURE_PASSPHRASE, f.deps)).toEqual({ ok: true, container, fingerprint });
    const pubkey = identityFromMnemonic(MNEMONIC).pubkey;
    expect(f.relayCalls).toEqual([
      { url: R1, authors: [pubkey], kind: 37801, hasAuthKey: true },
      { url: R2, authors: [pubkey], kind: 37801, hasAuthKey: true },
    ]);
    const syncCode = braveSyncCodeFromMnemonic(MNEMONIC, new Date(NOW));
    expect(f.braveCalls).toEqual([
      { endpoint: B1, syncCode },
      { endpoint: B2, syncCode },
    ]);
  });

  it('recovers from Brave Sync alone, storing the one-line form of a PEM copy', async () => {
    const f = fakes({ relays: { [R1]: down(), [R2]: [] }, brave: { [B2]: [braveEntry(goldenPem, 3n)] } });
    expect(await recoverVaultKeyFromBackups(MNEMONIC, ENCRYPTED_FIXTURE_PASSPHRASE, f.deps)).toEqual({ ok: true, container, fingerprint });
  });

  it('ignores Brave entries that are not the Vault Key record', async () => {
    const f = fakes({
      brave: {
        [B1]: [
          braveEntry(container, 9n, { notes: [{ uniqueDisplayName: '', value: 'label:VaultKey', hideByDefault: false }] }),
          braveEntry(container, 8n, { origin: 'https://1764504000000123.zenten/', username: '1764504000000123' }),
        ],
      },
    });
    expect(await recoverVaultKeyFromBackups(MNEMONIC, ENCRYPTED_FIXTURE_PASSPHRASE, f.deps)).toEqual({
      ok: false,
      failure: { code: 'backup-not-found' },
    });
  });

  it('skips a newer unusable copy and takes the older good one', async () => {
    const f = fakes({
      relays: { [R1]: [relayRecord(MNEMONIC, container, 100), damagedRelayRecord(MNEMONIC, 'bm90IGEga2V5', 200)] },
    });
    expect((await recoverVaultKeyFromBackups(MNEMONIC, ENCRYPTED_FIXTURE_PASSPHRASE, f.deps)).ok).toBe(true);
  });

  it('reports backup-not-owned for a copy that opens but belongs to other words', async () => {
    // The golden key stored under other words' identity: those words find it,
    // the passphrase opens it, but its vkbckp words are not the entered ones.
    const f = fakes({ relays: { [R1]: [relayRecord(OTHER_MNEMONIC, container, 100)] } });
    expect(await recoverVaultKeyFromBackups(OTHER_MNEMONIC, ENCRYPTED_FIXTURE_PASSPHRASE, f.deps)).toEqual({
      ok: false,
      failure: { code: 'backup-not-owned' },
    });
  });

  it('reports no-usable-copy for the wrong passphrase', async () => {
    const f = fakes({ relays: { [R1]: [relayRecord(MNEMONIC, container, 100)] } });
    expect(await recoverVaultKeyFromBackups(MNEMONIC, 'Correct1 horse! battery', f.deps)).toEqual({
      ok: false,
      failure: { code: 'no-usable-copy' },
    });
  });

  it('reports backup-not-found when a source answered and none holds a copy', async () => {
    const f = fakes({ relays: { [R1]: down(), [R2]: down() }, brave: { [B1]: down() } });
    expect(await recoverVaultKeyFromBackups(MNEMONIC, ENCRYPTED_FIXTURE_PASSPHRASE, f.deps)).toEqual({
      ok: false,
      failure: { code: 'backup-not-found' },
    });
  });

  it('reports sources-unreachable only when every source failed', async () => {
    const f = fakes({ relays: { [R1]: down(), [R2]: down() }, brave: { [B1]: down(), [B2]: down() } });
    expect(await recoverVaultKeyFromBackups(MNEMONIC, ENCRYPTED_FIXTURE_PASSPHRASE, f.deps)).toEqual({
      ok: false,
      failure: { code: 'sources-unreachable' },
    });
  });

  it('drops relay events that fail the record contract', async () => {
    const tampered = { ...relayRecord(MNEMONIC, container, 100), tags: [['d', 'vaultkey'], ['d', 'other']] };
    const f = fakes({ relays: { [R1]: [tampered] } });
    expect(await recoverVaultKeyFromBackups(MNEMONIC, ENCRYPTED_FIXTURE_PASSPHRASE, f.deps)).toEqual({
      ok: false,
      failure: { code: 'backup-not-found' },
    });
  });
});
