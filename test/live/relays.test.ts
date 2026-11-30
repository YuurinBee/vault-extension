/**
 * Opt-in, read-only check against Android's production backup relays.
 *
 * Run with `npm run test:live`. It uses a fresh random identity, so it never
 * touches anyone's records and writes nothing: it proves the relays are
 * reachable and that NIP-42 auth works, ending with an empty result (EOSE),
 * not an error. Skipped in `npm test` because it needs the network.
 */
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { describe, expect, it } from 'vitest';
import { DEFAULT_BACKUP_RELAYS } from '../../src/backup/nostr-backup-reader.js';
import { VAULT_KEY_BACKUP_KIND } from '../../src/nostr/backup-records.js';
import { RelayAuthError, fetchEventsFromRelay } from '../../src/nostr/relay-fetch.js';

const live = process.env.VAULT_LIVE_TESTS === '1';

describe.skipIf(!live)('production backup relays (live, read-only)', () => {
  it.each(DEFAULT_BACKUP_RELAYS)('%s answers an authenticated query with EOSE', async (url) => {
    const key = generateSecretKey();
    const events = await fetchEventsFromRelay({
      url,
      authors: [getPublicKey(key)],
      kind: VAULT_KEY_BACKUP_KIND,
      authPrivateKey: key,
    });
    expect(events).toEqual([]);
  });

  it('kbckp1 refuses an unauthenticated query with an auth error, not "no backup"', async () => {
    await expect(
      fetchEventsFromRelay({
        url: 'wss://kbckp1.zentext.me',
        authors: [getPublicKey(generateSecretKey())],
        kind: VAULT_KEY_BACKUP_KIND,
      }),
    ).rejects.toBeInstanceOf(RelayAuthError);
  });
});
