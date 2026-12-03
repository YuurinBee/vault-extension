# Backup spike (M0)

A throwaway MV3 extension that reads the Vault backups Android wrote, from inside a service worker, on both backends:

- the Nostr relays kbckp1 and kbckp2;
- the Brave Sync (litesync) servers litesync1 and litesync2.

It is read-only: it never publishes or commits anything. It answers two questions from the [plan](plan.md#7-milestones):

1. Can the extension read Android's records? On Nostr: the `vkbckp` identity, kinds 37801/37802, NIP-44 self-encryption and NIP-42 auth. On Brave Sync: the Sync code, Nigori keys and the password-record contract.
2. Does an MV3 service worker live long enough for a backup run?

The spike itself (`spike/backup/`) is throwaway. The shared code it runs (`src/backup/`, `src/nostr/`, `src/brave/`) is the start of the real implementation and is unit-tested.

## Running it

```bash
npm run build:spike    # writes dist/backup-spike/
```

1. Open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and select `dist/backup-spike/`. The spike page opens on install. Click the toolbar icon to open it again.
2. Choose a path:
   - **Vault Key + passphrase**: paste the Vault Key text (a PEM block, Android's self-describing export, or bare Base64).
   - **24 Secret Combinations + passphrase**: the numbers (1–2048) or the words.
3. Optionally set an idle gap before the second relay to probe the worker's lifetime.
4. Press **Run**. The log and result come from `chrome.storage.session`. A log line in red means the worker ID changed, which shows Chrome restarted the worker.

The result has a `nostr` part (one entry per relay) and a `brave` part (both endpoints). It shows only public data: fingerprints, Nostr public keys, labels, counts and errors.

### What a good run against a real Android Vault looks like

**Vault Key path**

| Part | Expected |
| --- | --- |
| `nostr` | Each relay reports `ok: true` for both kinds. `vaultKeyCopies` has one entry per relay with `matches: true`. |
| `brave` | Each endpoint reports `ok: true` and `chainInitialized: true`. `vaultKeyCopies` has `matches: true`. |
| Both | Each associated key on the phone appears in `associatedKeys` with `opens: true`, its label and `rounds: 128`. |

**Recover path:** `recoveredFingerprint` equals the Vault Key fingerprint from the Vault Key path, in both parts.

Any of these on records Android wrote is a compatibility bug to investigate before M1:

- an `invalid`, `notVault` or `decryptionFailures` count above zero;
- `matches: false` or `opens: false`;
- `chainInitialized: false`.

## What the shared code does

| Module | Role | Android counterpart |
| --- | --- | --- |
| `src/backup/identities.ts` | `vkbckp` words, Vault Key backup identity (owns kind 37801), key identity (owns kind 37802), Secret Combinations parsing | `Seedify.kt`, `NostrKeyDerivation.kt`, `VaultKeyRecoveryService.mnemonicWords` |
| `src/backup/key-copies.ts` | Shared checks on a remote copy: opens with the passphrase, same seed, Recover ownership check and order | `NostrBackupSource`/`BraveBackupSource` restore, `VaultKeyRecoveryService.normalizeAndParse` |
| `src/nostr/backup-records.ts` | Record contract: kinds, single `d` tag, ID rules, `label` tag, NIP-44 self-decryption | `BackupService.kt`, `NostrBackupSource`, `decodeVaultKeyEvent` |
| `src/nostr/relay-fetch.ts` | One-shot read from one relay with NIP-42 | `NostrRelayService.fetchByRelay` |
| `src/backup/nostr-backup-reader.ts` | Both Nostr read paths | `NostrBackupSource.index`, `VaultKeyRecoveryService.lookupNostrSources` |
| `src/brave/sync-code.ts` | Sync code = `vkbckp` words + date-derived 25th word | `Seedify.toBraveSyncCode`, `braveSync25thWord` |
| `src/brave/backup-records.ts` | URL/username/note contract, `label:` note | `BraveSyncBackupService.keyId`, `notesText` |
| `src/brave/list-passwords.ts` | Read-only list of one chain through `brave-sync-ts` | `BravePasswordService.list` (minus Nigori initialization) |
| `src/backup/brave-backup-reader.ts` | Both Brave read paths | `BraveBackupSource.index`, `VaultKeyRecoveryService.lookupBraveSources` |
| `src/crypto/ssh-key.ts` `toOpenSshPem` | Accepts bare Base64 (the form inside records), PEM, export text and JSON | `SshKeyCodec.decodePem` |

### Design notes

**Nostr**

- **Raw WebSocket, not nostr-tools' `Relay`.**
  - nostr-tools treats an EOSE timeout as a normal EOSE, which would turn an unreachable relay into "no backup". Recovery must tell the two apart.
  - It rethrows a rejected AUTH as an unhandled promise rejection.
  - It runs reconnect and ping timers that a short-lived worker does not want.
  - Our client is about 150 lines and covers both observed auth orderings.
- **Auth like Android.** Every challenge is answered when a key is supplied, and each kind is fetched and authenticated under its own identity. A REQ is resent once, after the AUTH `OK`, on the same connection, in two cases:
  - the relay refused it with `CLOSED auth-required:` (kbckp1);
  - the relay challenged us but answered a REQ sent before auth finished (kbckp2), because such an answer can hide the owner's events.

  A relay that challenges but never acknowledges the AUTH now times out ("could not check") instead of returning its unauthenticated answer.
- **Errors stay distinct.** An empty list means the relay answered with nothing. Timeouts, connection failures, auth failures and other `CLOSED` reasons throw typed errors.
- **Relay URL in the AUTH event** is the configured URL (`wss://kbckp1.zentext.me`, no trailing slash). kbckp1 accepts it.

**Brave Sync**

- **Readers never write.** When a chain has no Nigori record, Android's `list` commits one first. The spike reports `chainInitialized: false` instead, meaning nothing is stored for this Sync code.
- **One Sync code per run** for both endpoints, as Android does. Only the first 24 words feed the auth key and Nigori keys, so the 25th word cannot change the chain; it is kept for format parity.
- **Recover order matches Android:** sources in order (relays, then Brave servers), newest first within each source. Versions are never compared across sources.
- **Host permissions:** the manifest grants only the two litesync origins. The service worker's `fetch` then works without CORS headers from the server.

### Brave Sync findings

`brave-sync-ts` v1.0.3 treated failed reads as empty chains, in two ways:

- `fetchNigoriSettings` caught every error and returned `null`, the same value as "this chain has no Nigori".
- No GET_UPDATES reader checked the server's `errorCode`, so an HTTP 200 carrying THROTTLED or TRANSIENT_ERROR read as "no records".

For recovery this means "server down" becomes "no backup". On the write path, `pushPassword` and `BraveSyncClient.connect` would answer such a failure by trying to initialize a second Nigori on an existing chain.

**Fix:** branch `fix/get-updates-errors` in `brave-sync-ts`, merged as PR #11 and released in `v1.0.4`.

- `fetchNigoriSettings` now throws on transport, HTTP and server errors and returns `null` only for an answered request with no Nigori.
- Every reader checks `errorCode` through the new `assertGetUpdatesSucceeded`.
- Tests fail without the fix and pass with it.

The extension pinned `v1.0.4`, and `test/live/brave.test.ts` passed against it. It now pins `v1.0.5` (below), and the test still passes.

## Findings so far

Checked with the golden test key and the all-`abandon…art` test words, which have no Vault records, in Playwright's Chromium 1208 running headless:

| Check | Result |
| --- | --- |
| kbckp1 (`wss://kbckp1.zentext.me`) | Sends AUTH on connect and refuses the first REQ with `auth-required:`. Our NIP-42 auth is accepted and the retried REQ ends in EOSE. Without a key, the spike reports an auth error, not "no backup". |
| kbckp2 (`wss://kbckp2.nostr.box`) | Sends AUTH on connect and never refuses a REQ, but answers a REQ sent before auth completes with EOSE and **no** events, even when the owner has records there. The client asks again once authenticated. |
| litesync1 and litesync2 | Accept our auth token from the worker. An unknown Sync code reads as `chainInitialized: false`; a wrong path is reported as a failure. litesync2 already has a chain (no records) for the public test words, which exercised Nigori key derivation in the worker. |
| Brave parity with Android (`test/golden/brave-parity.test.ts`) | `brave-sync-ts` gives the same entropy, auth keypair, client ID, PBKDF2 and scrypt Nigori keys, key name, unique tag and client tag hash as Android's `BraveSyncCryptoParityTest.kt`. |
| Inside an MV3 service worker | Both paths complete on all four backends. A relay or litesync round trip takes about 1 s; bcrypt at 128 rounds takes about 1.3 s. The worker bundle is 751 KB unminified. |
| Worker lifetime: 45 s gap with a storage write every 10 s | Run completed. Extension API calls reset the idle timer. |
| Worker lifetime: 45 s gap with nothing happening | Worker stopped partway; no result was ever written. |

### Run against a real Android Vault (2026-11-30)

#### Vault Key path

The first check against records Android wrote. One Vault Key and one associated key, read from all four servers:

| Server | Vault Key copy | Associated key | Notes |
| --- | --- | --- | --- |
| kbckp1 | `matches: true` | opens, label "Nov 10 18:41", 128 rounds | Both records republished by Android today |
| kbckp2 | `matches: true` | opens, label "Nov 10 18:41", 128 rounds | First run: zero events. kbckp2 hides events from a REQ answered before NIP-42 auth completes. After the client was changed to ask again once authenticated, the rerun found both records |
| litesync1 | `matches: true` | opens, label "Nov 10 18:41" | Chain written 2026-11-23 |
| litesync2 | `matches: true` | opens, **no label** | Chain written 2026-11-10. The note is not in the `label:<name>` form, so Android would also restore no name; presence is ID-only, so Android never rewrites it |

No record was invalid, not a Vault record, or undecryptable. This confirms against real Android output:

- the `vkbckp` Nostr identity;
- NIP-44 self-decryption;
- the Brave Sync code, auth and Nigori keys;
- both record contracts.

#### Recover path

Run with the 24 Secret Combinations and the passphrase against the same Vault:

- Every server returned one Vault Key copy, and each copy passed the ownership check: it decrypted with the passphrase and re-derived the entered words. `recoveredFingerprint` is the Vault Key's fingerprint on every server.
- The backup identity derived from the words (`d91325ea…`) equals the one the Vault Key path derived from the key. That proves directly that the `vkbckp` derivation matches Android's.

**Consequence for M4:** the consolidation engine must not sit silent for 30 s, for example in a retry back-off. It should persist progress so a restarted worker can resume.

### Still open

- Whether WebSocket traffic alone keeps a long run alive (Chrome 116+ should allow this).
- `brave-sync-ts` bundles a Node-only DNS fallback (`dns/promises`, `https`) behind dynamic imports. It runs only after a DNS failure and fails closed in a worker, but it should be made tree-shakable or browser-guarded. Needed before M2 bundles `brave-sync-ts` into the worker (see [plan](plan.md#7-milestones)). **Resolved 2026-12-03:** fixed upstream in PR #12 and released in `v1.0.5`, which the extension pins. A browser bundle now gets a stub with no `dns` or `https` imports. The extension does not need a DNS fallback in any case.
