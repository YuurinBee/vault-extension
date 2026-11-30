/**
 * Opt-in, read-only check against Android's Brave Sync (litesync) servers.
 *
 * Uses a fresh random Sync code, so it addresses an empty chain and never
 * touches anyone's records. It only sends GET_UPDATES: it proves the servers
 * accept our auth token and that "no chain" and "request failed" stay
 * distinct. Skipped in `npm test` because it needs the network.
 */
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { describe, expect, it } from 'vitest';
import { DEFAULT_BRAVE_ENDPOINTS, listBravePasswords } from '../../src/brave/list-passwords.js';
import { braveSyncCodeFromMnemonic } from '../../src/brave/sync-code.js';

const live = process.env.VAULT_LIVE_TESTS === '1';

describe.skipIf(!live)('production litesync servers (live, read-only)', () => {
  it.each(DEFAULT_BRAVE_ENDPOINTS)('%s reports an unknown Sync code as an empty chain', async (endpoint) => {
    const syncCode = braveSyncCodeFromMnemonic(generateMnemonic(wordlist, 256));
    await expect(listBravePasswords(endpoint, syncCode)).resolves.toEqual({
      chainInitialized: false,
      passwords: [],
      decryptionFailures: 0,
    });
  });

  it('reports a wrong endpoint path as a failure, not as an empty chain', async () => {
    const syncCode = braveSyncCodeFromMnemonic(generateMnemonic(wordlist, 256));
    await expect(listBravePasswords('https://litesync1.zentext.me/not-litesync', syncCode)).rejects.toThrow();
  });
});
