# Nostr spike (M0)

A throwaway MV3 extension that reads the Vault backups Android wrote to the Nostr relays, from inside a service worker. It is read-only: it never publishes. It answers two questions from the [plan](plan.md#7-milestones):

1. Can the extension read Android's relay records (`vkbckp` identity, kinds 37801/37802, NIP-44 self-encryption, NIP-42 auth)?
2. Does an MV3 service worker live long enough for a backup run?

The spike page in `spike/nostr/` is throwaway. The shared code it runs (`src/backup/`, `src/nostr/`) is the start of the real implementation and is unit-tested.

## Running it

```bash
npm run build:spike    # writes dist/nostr-spike/
```

1. Open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and select `dist/nostr-spike/`. The spike page opens on install. Click the toolbar icon to open it again.
2. Choose a path:
   - **Vault Key + passphrase**: paste the Vault Key text (a PEM block, Android's self-describing export, or bare Base64).
   - **24 Secret Combinations + passphrase**: the numbers (1–2048) or the words.
3. Optionally set an idle gap before the second relay to probe the worker's lifetime.
4. Press **Run**. The log and result come from `chrome.storage.session`. A log line in red means the worker ID changed, which shows Chrome restarted the worker.

The result shows only public data: fingerprints, Nostr public keys, labels, counts and errors.

### What a good run against a real Android Vault looks like

- **Vault Key path:** each relay reports `ok: true` for both kinds, `vaultKeyCopies` has one entry per relay with `matches: true`, and each associated key on the phone appears in `associatedKeys` with `opens: true`, its label and `rounds: 128`.
- **Recover path:** `recoveredFingerprint` equals the Vault Key fingerprint from the Vault Key path.

Any `invalid` count above zero, `matches: false` or `opens: false` on records Android wrote is a compatibility bug to investigate before M1.

## What the shared code does

| Module | Role | Android counterpart |
| --- | --- | --- |
| `src/backup/identities.ts` | `vkbckp` words, Vault Key backup identity (owns kind 37801), key identity (owns kind 37802), Secret Combinations parsing | `Seedify.kt`, `NostrKeyDerivation.kt`, `VaultKeyRecoveryService.mnemonicWords` |
| `src/nostr/backup-records.ts` | Record contract: kinds, single `d` tag, ID rules, `label` tag, NIP-44 self-decryption | `BackupService.kt`, `NostrBackupSource`, `decodeVaultKeyEvent` |
| `src/nostr/relay-fetch.ts` | One-shot read from one relay with NIP-42 | `NostrRelayService.fetchByRelay` |
| `src/backup/nostr-backup-reader.ts` | Both read paths, including the Recover ownership check | `NostrBackupSource.index`/`restoreCandidate`, `VaultKeyRecoveryService` |
| `src/crypto/ssh-key.ts` `toOpenSshPem` | Accepts bare Base64 (the form inside records), PEM, export text and JSON | `SshKeyCodec.decodePem` |

### Design notes

- **Raw WebSocket, not nostr-tools' `Relay`.** nostr-tools treats an EOSE timeout as a normal EOSE, which would turn an unreachable relay into "no backup". Recovery must tell the two apart. It also rethrows a rejected AUTH as an unhandled promise rejection, and it runs reconnect and ping timers that a short-lived worker does not want. The client is about 150 lines and covers both observed auth orderings.
- **Auth like Android.** Every challenge is answered when a key is supplied. A `CLOSED auth-required:` is retried once, after the AUTH `OK`, on the same connection. Each kind is fetched and authenticated under its own identity.
- **Errors stay distinct.** An empty list means the relay answered with nothing. Timeouts, connection failures, auth failures and other `CLOSED` reasons throw typed errors.
- **Relay URL in the AUTH event** is the configured URL (`wss://kbckp1.zentext.me`, no trailing slash). kbckp1 accepts it.

## Findings so far (2026-11-27)

Checked with the golden test key, which has no records on the relays, in Playwright's Chromium 1208 running headless:

| Check | Result |
| --- | --- |
| kbckp1 (`wss://kbckp1.zentext.me`) | Sends AUTH on connect and refuses the first REQ with `auth-required:`. Our NIP-42 auth is accepted and the retried REQ ends in EOSE. Without a key, the spike reports an auth error, not "no backup". |
| kbckp2 (`wss://kbckp2.nostr.box`) | Sends AUTH but answers without needing it. |
| Inside an MV3 service worker | Both paths complete. A relay round trip takes about 1 s; bcrypt at 128 rounds takes about 1.3 s. |
| Worker lifetime: 45 s gap with a storage write every 10 s | Run completed. Extension API calls reset the idle timer. |
| Worker lifetime: 45 s gap with nothing happening | Worker stopped partway; no result was ever written. |
| `kbckp1` live test (`npm run test:live`) | Passes: authenticated read gives EOSE, and an unauthenticated read gives `RelayAuthError`. |

**Consequence for M4:** the consolidation engine must not sit silent for 30 s, for example in a retry back-off. It should persist progress so a restarted worker can resume.

### Still open

- **Main gate:** run both paths against a Vault created on Android that has backups on both relays. Until then, `vkbckp` and the record decoding are checked only against Android's code and our own encoder, not against Android output.
- Whether WebSocket traffic alone keeps a long run alive (Chrome 116+ should allow this).
- The Brave Sync half of the spike, which waits on `brave-sync-ts`.
