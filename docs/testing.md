# Testing

## Running the tests

```bash
npm install
npm test              # everything
npm run test:golden   # only the Android golden-vector gate
npm run test:live     # opt-in, read-only checks against the production relays, litesync servers and clock-check time sources (needs network)
npm run test:e2e      # builds the extension and drives it in Chromium (see "Extension in a browser")
npm run typecheck
```

### CI

`.github/workflows/ci.yml` runs on every pull request and every push to `main`: `node scripts/lint-commits.mjs <range>` (every new commit subject must be a Conventional Commit; run it yourself with a range such as `origin/main..HEAD`), `npm run typecheck` and `npm test`. It does not run the e2e or live tests. It fetches the git dependencies over HTTPS (see [Releasing](architecture.md#releasing)); the golden vectors are committed in the repository, so no Android checkout is needed. `test/release/commit-format.test.ts` covers the subject rules: type, scope and `!` parsing, the release bot's own commit, and the refusals (plain sentences, unknown types, missing space or description), and the all-zero base GitHub sends for a new branch, which the lint treats as nothing to check.

### Prerequisites

- Node.js 20 or newer.
- Optional: a sibling checkout of `vault-kotlin` next to this repository, only to refresh or check the golden-vector copy (see "Golden-vector gate"):

  ```
  ZenTenApps/
    vault-extension/   (this repository)
    vault-kotlin/      (source of the golden vectors)
  ```

  The tests themselves need no checkout.

  `meltify-ts` is installed from its `v1.11.1` git tag (over SSH, so GitHub access to `ZenTenApp/meltify-ts` is needed); no sibling checkout is required. The tag carries the 128–8192 rounds check, and its `prepare` script builds `dist/` during `npm install`.
  `brave-sync-ts` is installed from its `v1.0.5` git tag (over SSH, so GitHub access to `ZenTenApp/brave-sync-ts` is needed); no sibling checkout is required. Its generated protobuf files import siblings without a `.js` extension, which Node's ESM resolver rejects, so `vitest.config.ts` lists the package under `server.deps.inline` to let Vite resolve them. The extension bundle is unaffected because esbuild resolves them. Drop the workaround once a release includes upstream branch `fix/esm-proto-imports`.
- Set `VAULT_KOTLIN_DIR` if `vault-kotlin` is somewhere else (used by `scripts/sync-golden.mjs` and the drift test).
- For `npm run test:e2e` only: Playwright's Chromium build, downloaded once with `npx playwright-core install chromium` (about 125 MB, into `~/.cache/ms-playwright`). Google Chrome cannot be used: its stable builds ignore `--load-extension`.

## Golden-vector gate

`AGENTS.md` requires every piece of shared crypto to pass the Android golden vectors before it writes backups. The vectors are a committed copy of `vault-kotlin/app/src/test/resources/golden/` in `test/golden/android/` (its `README.md` explains the fields; `SOURCE.json` records the Android commit the copy came from). `vault-kotlin` stays the source of truth, so:

- Refresh the copy with `node scripts/sync-golden.mjs` after Android regenerates the vectors, and review the diff. Never edit it by hand. `node scripts/sync-golden.mjs --check` only reports whether the copy differs.
- `test/golden/android-drift.test.ts` compares the copy with a sibling `vault-kotlin` checkout when there is one and fails if they differ. Without a checkout (CI) that test skips, but the vectors are always present and the gate always runs; a missing vector file fails the run.

| Test file | Library under test | What it proves |
| --- | --- | --- |
| `test/golden/ssh-chain.test.ts` | `meltify-ts`, through `src/crypto/ssh-key.ts` | Encrypted OpenSSH key → seed, 128-round work factor read, public key and `SHA256:` fingerprint; unencrypted keys and wrong passphrases rejected; keys declaring 16, 127, 8193 or 2^32−1 rounds rejected before bcrypt runs; seed ↔ 24 words in both directions; NIP-06 keys from the 24 words; marshal at 128 rounds round-trips |
| `test/golden/brave-parity.test.ts` | `brave-sync-ts` | Same entropy, auth keypair, client ID, PBKDF2 and scrypt Nigori keys, key name, unique tag and client tag hash as Android's Kotlin Brave client. Android keeps these values in `bravesync/BraveSyncCryptoParityTest.kt`, not in the golden folder, so they are mirrored here and must be kept in step |
| `test/golden/nip44.test.ts` | `src/crypto/nip44.ts` (wraps `nostr-tools`) | All official NIP-44 v2 vectors (conversation keys, padding, fixed-nonce encryption, long messages, every invalid case); Android's self-encryption smoke vector |

### Not covered yet

- `get_message_keys` is not asserted directly: nostr-tools does not export that step. The fixed-nonce `encrypt_decrypt` payloads depend on it, so a wrong derivation still fails them.
- The `vkbckp` backup seed, the Nostr record contract and Brave Sync records have no Android vectors yet. The `vkbckp` formula is pinned independently in `test/backup/identities.test.ts`. The records are tested against Nostr events built the way Android's `BackupService` builds them and Brave entries shaped as `BraveSyncBackupService` writes them. Real Android output is checked only by the [backup spike](backup-spike.md) run against an Android-created Vault.
- Brave password entities are compared with Android's `PasswordEntityCodec` field by field (both record types, the associated-key note included) through the mirrored reader below, not byte for byte against Android output. The real Android round trip is what closes this (plan, M2–M4 gates).

## Nostr backup reading

| Test file | What it proves |
| --- | --- |
| `test/nostr/backup-records.test.ts` | Record contract from `BackupService.kt`: kinds 37801/37802, exactly one `d` tag, `vaultkey` only under 37801, numeric IDs up to 2^63−1 only under 37802, first non-blank `label` wins; rejects other authors, altered content and content encrypted to another key |
| `test/nostr/relay-fetch.test.ts` | Relay protocol against a scripted fake relay (`test/nostr/fake-relay.ts`, shared with the publish tests): EOSE, filtering of bad or foreign events, NIP-42 with the AUTH `OK` arriving before or after `CLOSED auth-required:`, a relay that challenges but answers a pre-auth REQ with no events (asked again after auth), a late challenge, rejected or repeated auth, other `CLOSED` reasons, socket errors, and a timeout reported as an error rather than as "no backup" |
| `test/backup/nostr-backup-reader.test.ts` | Both read paths over a fake transport, with the golden encrypted key: each kind is queried under its own identity; Vault Key copies are compared with the local key; associated keys must open with the Vault passphrase; Recover rejects a newer copy that decrypts but belongs to other words and falls back to an older valid one; bad Secret Combinations fail before any network call; results contain no key material |
| `test/backup/identities.test.ts` | `vkbckp` = `mnemonic(SHA256(SHA256("vkbckp") ‖ seed))`; key identity equals the golden NIP-06 key |
| `test/crypto/ssh-key-text.test.ts` | `parseVaultKey` accepts PEM, bare Base64, export text with metadata, and JSON, like `SshKeyCodec.decodePem` |
| `test/live/relays.test.ts` | Opt-in (`npm run test:live`). A random identity reads from kbckp1 and kbckp2 with NIP-42 and gets EOSE; kbckp1 without auth gives `RelayAuthError`. Read-only |

## Nostr backup writing

Android has no golden vectors for backup records, so these follow the rule in `AGENTS.md`: the contract mirrored from the Android source, read back by our Android-compatible readers. A real Android round trip is still to do (plan, M2–M4 gates).

| Test file | What it proves |
| --- | --- |
| `test/nostr/vault-key-event.test.ts` | `buildVaultKeyEvent` against `BackupService.buildBackupEvent`: signed kind 37801 by the `vkbckp` identity of the golden key, tags exactly `[["d","vaultkey"]]`, the given `created_at`; content decrypts to the one-line container and equals a standard NIP-44 encryption for a fixed nonce; a fresh nonce each time; read back by `decodeVaultKeyEvent` and accepted by Recover VaultKey's ownership check from the Secret Combinations alone; not readable under the associated-key identity. Refuses PEM, wrapped Base64, unencrypted keys, empty content, bad `created_at` and a mismatched identity |
| `test/nostr/associated-key-event.test.ts` | `buildAssociatedKeyEvent` against `BackupService.buildBackupEvent`: signed kind 37802 by the Vault Key's own identity; tags `[["label",<trimmed name>],["d",<createdAt>]]` in that order, or only the `d` tag for a missing or blank name; content decrypts to the one-line container and equals a standard NIP-44 encryption for a fixed nonce; read back by `decodeAssociatedKeyEvent` with its ID and name, and not under the `vkbckp` identity. Refuses PEM, non-keys, non-integer IDs, bad `created_at` and a mismatched identity |
| `test/nostr/relay-publish.test.ts` | Publish protocol over the shared fake relay (`test/nostr/fake-relay.ts`): `OK true`; an "already exists" duplicate naming the event; AUTH whether challenged on connect or after `auth-required:`, then a resend on the same connection; rejected AUTH and missing key fail with `RelayAuthError`; plain rejections retried to 3 sends, then `RelayRejectedError` with the relay's reason; a later accepted retry succeeds; timeouts resend to 3 then fail; auth that never completes times out; other events' `OK`s ignored; a dropped connection is `RelayConnectionError`; a tampered copy of a verified event is refused before connecting. `isIdempotentDuplicate` matches Android's rule |
| `test/backup/nostr-vault-key-writer.test.ts` | `ensureVaultKeyOnRelay` against a storing fake relay: an existing record (as Android wrote it) means nothing is published; the request is kind 37801 by the backup identity with its key for auth; an absent record is written with `created_at` in seconds and confirmed by a second read; records of another kind, ID or with two `d` tags do not count as present; a failed check never writes; failed write and failed or empty read-back are reported by stage; a non-canonical container is refused before publishing; outcomes hold no key material |

## Brave Sync backup writing

The same `AGENTS.md` rule as Nostr writing. The Android side is mirrored in test helpers that do not use `brave-sync-ts`: `test/brave/android-nigori.ts` (Android's `NigoriCrypto`, `PasswordUniqueTag` and `first24Words` with Node's `crypto`), `test/brave/proto-wire.ts` (a field-by-field protobuf reader like Android's `ProtoWire`) and `test/brave/fake-brave-server.ts` (a litesync fake with `SyncMessages.kt` field numbers that stores commits and records their bytes).

| Test file | What it proves |
| --- | --- |
| `test/brave/android-nigori.test.ts` | The mirrored Android crypto itself: the client tag hash pinned in `PasswordEntityCodecTest.kt`, the same PBKDF2 keys and key name as `brave-sync-ts`, decryption of `brave-sync-ts` ciphertext, MAC tampering refused |
| `test/backup/brave-vault-key-writer.android-parity.test.ts` | The production list and commit paths against the fake server, read the Android way: on a chain with Android's Nigori, one committed entity that Android's keys decrypt to URL and realm `https://vaultkey.zenten/`, username `vaultkey`, the container as password and no note, with version 0, the realm as name, Android's client tag hash and key name, both encrypted copies, HTML scheme and manually-added type; no second Nigori. On a new chain, a Nigori commit matching `NigoriInitializer` (flags, CUSTOM_PASSPHRASE, PBKDF2, a keybag holding Android's user, encryption and MAC keys). A second run writes nothing; an acknowledged but unserved commit fails verification; an unreachable server is never written to. Checked to fail with the wrong keys |
| `test/backup/brave-key-record.android-parity.test.ts` | The associated-key record through the production commit path, read the Android way: URL and realm `https://<createdAt>.zenten/`, username the ID, the container as password, manually-added type, Android's client tag hash and key name; one note with an empty display name, value `label:<trimmed name>` and not hidden, or no note for a nameless key; listed back by the Android-compatible reader with its name and restorable; a key that does not open with the Vault Key passphrase is never committed |
| `test/backup/brave-vault-key-writer.test.ts` | `ensureVaultKeyOnBrave` decisions over fake list and write functions: present means no write; a never-initialized chain is written then confirmed; a record with a note, another URL or username, or an associated-key ID is not present; a failed list never writes; failed write and failed or empty read-back are reported by stage; a non-canonical container is refused before writing; outcomes hold neither key material nor the Sync code |

## Vault Key backup run and status

| Test file | What it proves |
| --- | --- |
| `test/backup/vault-key-backup.test.ts` | `runVaultKeyBackup`: Android's four default sources, IDs and order; every source tried in order with the run's `vkbckp` identity and one Sync code dated from the run's start; progress per source; quorum needs a relay and a Brave server (present and written alike); a failed or throwing source does not stop the run and is reported; offline or a wrong clock blocks before decrypting or contacting anything; unreachable time sources do not block; the seed and the identity's private key are wiped; a wrong passphrase throws before any source. End to end with the real writers over an in-memory relay and two fake litesync servers: an empty set of sources ends holding records the backup identity decrypts, and a second run writes nothing |
| `test/storage/vault-key-backup-status.test.ts` | The saved status: none for a new key, so a run is due; a run records present and failed sources by stage and never error messages; a later failure keeps the source's last success and quorum once reached; a run that missed quorum leaves it due; a blocked run changes nothing; a status for another Vault Key is ignored; due while a source is pending, otherwise after an hour; invalid stored values read as no status |

## Associated-key backups and the backup runner (M4)

The engine and runner run for real over in-memory relays and Brave Sync servers (`test/backup/key-fixtures.ts`: relays keep the newest record per author, kind and `d` tag; failures, lost writes and refused writes can be set per endpoint). bcrypt is replaced: fixture containers are structurally valid at 128 rounds but made at 1 round, and the session-passphrase check is injected.

| Test file | What it proves |
| --- | --- |
| `test/backup/key-consolidation.test.ts` | Android's `KeyConsolidationEngine` rules. Full run: every local key written to every source and confirmed by a read-back, with the label tag and label note; keys found remotely are restored (not owing a local backup) and written to the sources that lack them in the same run; a local key is never overwritten; copies newest first, a broken copy skipped; a Brave copy restores only if it opens with the session passphrase, a relay copy without that check; other authors and Vault Key IDs ignored; an unreadable source is `unknown`, never written, and queues no retry; a failed write and an unserved write are `backup-failed` and pending; a Brave write is refused for a key the passphrase does not open; skipped within the hour unless forced or pending; blocked runs contact nothing; relay records use the Vault Key's own identity; statuses of keys restored by a later source are stated again for earlier ones. Targeted run: one key only, no effect on others or on freshness; unknown without a retry, a lost write pending; a missing key reported |
| `test/backup/backup-runner.test.ts` | Setup runs the Vault Key job to quorum, then the full key cycle; a plain unlock applies freshness; nothing is queued while locked and a lock drops the queue; waiting jobs merge, keeping `force`; a blocked job retries with backoff, says why, and waking early changes nothing; the Vault Key job retries until quorum while key jobs behind it still run; asking again skips the backoff; a resume alarm is armed per job and a new runner (a restarted worker) finishes a stored queue; a job that throws is retried; backoff doubles from 30 s to at most 15 minutes; the overview lists the four sources and public status only |
| `test/storage/key-backup-status.test.ts` | The saved per-key status round-trips; a status for another Vault Key, or an invalid one (unknown state, error text instead of a category, bad IDs), reads as empty; due before the first run, while a write is pending, and after an hour; errors are stored as coarse categories only |

## Brave Sync backup reading

| Test file | What it proves |
| --- | --- |
| `test/brave/sync-code.test.ts` | 25th word as in Android's `SeedifyTest.kt`: last word on day 2047, wrap to "abandon" on days 2048 and 4096, rollover at 2027-12-17T12:00Z, pre-epoch dates rejected; Sync code = `vkbckp` words + 25th word |
| `test/brave/backup-records.test.ts` | `BraveSyncBackupService.keyId` and `notesText`: URL and username must match; Vault Key record has no note; at most one note on associated keys; only `label:<name>` with no surrounding space is a label |
| `test/backup/brave-backup-reader.test.ts` | Both Brave read paths over a fake lister with the golden encrypted key: one Sync code for every endpoint; Vault Key and labelled associated keys read; non-Vault records and undecryptable records counted; a server with no chain is reachable but empty; Recover order is per endpoint, newest first, and never across endpoints |
| `test/live/brave.test.ts` | Opt-in (`npm run test:live`). A random Sync code on litesync1 and litesync2 reads as `chainInitialized: false`; a wrong endpoint path is a failure, not an empty chain. Only GET_UPDATES is sent |

## Extension shell

| Test file | What it proves |
| --- | --- |
| `test/session/session.test.ts` | Session rules over in-memory storage and a fake clock: locked at start; unlock stores the passphrase in session storage only and arms the alarm; wrong, empty and out-of-band work factors refused; a key whose fingerprint differs from the record refused; invalid records read as no vault; unexpected errors propagate; lock wipes the whole session area and the alarm; idle lock exactly at 5 minutes, enforced by `getState` before any alarm; activity moves the deadline but cannot revive an expired session; an early alarm re-arms for the moved deadline; a new manager over the same storage (a worker restart) is still unlocked without the passphrase; browser startup locks; a lock queued behind an unlock sees it finish. Also opens the golden Android key with real bcrypt |
| `test/storage/vault-key-record.test.ts` | Stored Vault Key record validation: round trip, unknown fields dropped, wrong version, empty container and non-`SHA256:` fingerprint rejected on read and on write |
| `test/messages.test.ts` | Worker request validation: known requests (key and backup requests included) accepted, extra fields dropped, malformed ones rejected (a `run-backup` without a valid scope or key ID) |
| `test/manifest.test.ts` | Host permissions cover every clock-check time source (a missing one would silently turn the check off), and name hosts only: no `<all_urls>` and no wildcard host or scheme. API permissions are exactly `storage`, `alarms`, `offscreen`, `clipboardWrite` and `sidePanel` (never `clipboardRead` or `tabs`). The side panel points at a page that exists |

## Clock and network check

| Test file | What it proves |
| --- | --- |
| `test/backup/remote-readiness.test.ts` | Android's `RemoteOperationPrecondition` outcomes over a scripted fetch and clock: offline reports `no-internet` without any request; exactly 2 minutes off either way is ready, 1 ms more is not; half the round trip is added to the server time; a network error, missing `Date` or unparseable `Date` falls through to the second source; no answer is `time-unverifiable`, which does not block; requests are uncached `HEAD`s that refuse redirects and carry a timeout; only RFC 1123 GMT dates are accepted |
| `test/live/time-sources.test.ts` | Opt-in (`npm run test:live`). Both sources answer that `HEAD` with a valid `Date` and no redirect, and this machine reads as ready |
| `test/e2e/time-sources.test.ts` | Opt-in (`VAULT_LIVE_TESTS=1 npm run test:e2e`). The built extension's service worker can read both sources' `Date` headers. Checked by hand (2026-12-03) to fail when the host permissions are removed |

## Onboarding

| Test file | What it proves |
| --- | --- |
| `test/onboarding/passphrase-policy.test.ts` | Android's own policy cases (`ZxcvbnPassphraseStrengthCheckerTest.kt`, `VaultKeyPassphrasePolicyTest.kt`): predictable mutations such as `Password1!` score below 3; multi-word passphrases score 3 or more; `vaultkey1234!` is refused through the product terms; input over 256 characters scores 0; the result holds no passphrase text; length and score floors at their exact edges; an unmeasured passphrase is not strong; the golden fixture passphrase is accepted |
| `test/onboarding/qr-decode.test.ts` | A QR code drawn as Android draws it (`test/onboarding/qr-frame.ts`: the `qrcode` package at error correction M, black on white, 4-module quiet zone) around the golden key's export text decodes to that text, which passes the paste check; also when small in a grey camera-sized frame; no code gives `null`; a light-on-dark code is not read; large frames are scaled to the decode limit |
| `test/onboarding/imported-key.test.ts` | Pre-passphrase key check, mirroring `ImportedKeyValidator`: PEM, bare Base64, VaultKey export text and JSON all normalize to the same one-line Base64; blank text, associated-key exports, unencrypted keys, non-keys, bad Base64, truncated containers, trailing bytes and oversize text refused; declared rounds 127, 8193 and 2^32−1 refused, 128 and 8192 accepted |
| `test/backup/vault-key-recovery.test.ts` | Recover VaultKey's lookup over fake relays and Brave servers with records built as Android writes them: every relay and Brave server asked, with the words' identity (and its key for auth), kind 37801 and the words' Sync code; recovery from a relay, and from Brave alone with a PEM copy stored as one line; Brave entries with a note or another ID ignored; a newer damaged copy skipped for an older good one; a copy that opens but belongs to other words is `backup-not-owned`; a wrong passphrase is `no-usable-copy`; nothing found with one source answering is `backup-not-found`, with every source failing `sources-unreachable`; a relay event with two `d` tags is dropped |
| `test/session/session.test.ts` (`recoverVaultKey`) | Recover VaultKey in the worker: the words are looked up, the copy stored, quorum marked with a run due, and a session started; out-of-range values, zero, a failing checksum, a weak passphrase and an existing Vault Key are refused before any lookup; a failed lookup stores nothing; a Vault Key set up elsewhere during the lookup is not replaced; state requests are answered while a lookup is in progress |
| `test/session/session.test.ts` (`importVaultKey`) | Paste VaultKey in the worker: stores one-line Base64 and starts an unlocked session; weak, wrong, blank-key and unencrypted-key attempts store nothing; the policy runs before decryption; a usable Vault Key is never replaced; an unparseable record is; with real bcrypt, the golden key imports and unlocks again |

## Associated keys

| Test file | What it proves |
| --- | --- |
| `test/keys/keys.test.ts` | Name rules from Android's `KeyServiceTest`: trimmed, 3–128 characters; "vault" refused in Android's spellings (spaced, hyphenated, full-width, no-break space, zero-width space) and allowed in look-alikes; a letter outside the Basic Multilingual Plane is dropped as Kotlin drops it. Creation IDs from `KeyIdTest`: the millisecond kept, a 1–999 tail, not all equal across draws, and always above every stored ID. Public info from the unencrypted header matches the golden key's fingerprint and public key at 128 rounds, from PEM or Base64, and unreadable text gives `null`. Storage: one `keys_<createdAt>` record per key, listed oldest first, never overwritten; damaged or misfiled records are skipped and counted |
| `test/keys/key-service.test.ts` | Listing and creating in the worker over in-memory storage, with bcrypt faked: a created key is stored with its trimmed name and its ID, encrypted with the Vault Key passphrase; locked, no quorum, empty or wrong passphrase, bad names and the 99-key ceiling are refused with nothing generated or stored; the list reports whether creation is allowed. With real bcrypt, a generated container is one line of Base64 at 128 rounds, `aes256-ctr`, with the creation ID as its comment, opens only with its passphrase, and differs every time. Export: Android's six-line text copied with the key's own passphrase, the same text for a QR code without touching the clipboard; wrong, empty and out-of-band-rounds passphrases, an unknown key, a locked session and a refused clipboard are refused with nothing copied. Local backup: owed for a new key; copied without a passphrase only while owed; confirmed only by the same key pasted back (empty, non-key and other-key pastes refused, a PEM rewrap accepted), after which it is no longer owed |
| `test/keys/export-text.test.ts` | Android's export text: the `EEEE, MMM d, yyyy h:mm a` time in en-US/UTC; the PEM block with one unwrapped Base64 line, then `unixTimestamp:`, a trimmed `label:` and `createdAt:`; an unnamed key writes `label:` and still reads as an associated-key export; the text reads back as the same container |
| `test/keys/key-qr.test.ts` | The export's QR path, painted to pixels, decodes with jsQR to the exact text, with nothing drawn in the 4-module quiet zone; text too large for a QR code gives `null` |

### Extension in a browser

`npm run test:e2e` builds `dist/extension` and loads it into Playwright's Chromium in new headless mode, with a fresh temporary profile per file. The M1 session test writes the golden Android key into `chrome.storage.local` directly; the Login with VaultKey (paste) test sets it up through the UI. Some e2e files import constants from modules that reach `brave-sync-ts`, so `vitest.e2e.config.ts` inlines it like the unit config.

**No production traffic.** Since M4, every setup and unlock starts real backup runs. Every browser that sets up or unlocks a vault is launched with `--host-resolver-rules=MAP * ~NOTFOUND` (`test/e2e/offline-args.ts`), so no host name resolves and nothing reaches the production relays, litesync servers or time sources. `navigator.onLine` stays true, so the runs go ahead and fail at every source as network errors, which the keys test checks in the UI. Only the opt-in `test/e2e/time-sources.test.ts` uses the network.

| Test file | What it proves |
| --- | --- |
| `test/e2e/qr-login.test.ts` | Login with QR Code with Chromium's fake camera playing a Y4M video of the QR code (`qrY4m`), one browser per case: the Vault Key code is scanned, the camera released, and the golden passphrase opens the Vault, storing the one-line container; an associated key's code is explained while scanning continues, with nothing stored; a refused camera is explained with Try again. Checked to fail when the decoder cannot read the code |
| `test/e2e/recover-setup.test.ts` | Recover VaultKey through the UI on a fresh profile, up to the first network request only (the suite never contacts production servers): Get started opens the Secret Combinations step of 8 rows of 3 boxes; boxes take digits only; out-of-range values are marked; a failing checksum is refused; 24 pasted numbers fill every box; the worker refuses a weak passphrase with nothing stored; Back keeps the values |
| `test/e2e/paste-setup.test.ts` | Login with VaultKey (paste) through the UI on a fresh profile: Get started leads to it; it shows the Android layout ("VaultKey", Step 1 of 2, no text box, Paste VaultKey); the button, which headless Chrome may not let read the clipboard, then says to press Ctrl+V; pasting with Ctrl+V refuses an unencrypted key before the passphrase step and clears the clipboard (a second paste finds it empty); a weak passphrase is refused and kept for the preview; a strong wrong one is refused and cleared, with nothing stored; the right one opens the Vault, storing only the one-line Base64 container and fingerprint; the stored key then locks and unlocks |
| `test/e2e/keys.test.ts` | Associated keys through the UI after Login with VaultKey with the golden key: an empty list with Create New Key off and explained; the Vault Key backup run that setup started fails at all four unreachable sources, is saved without quorum, arms the retry alarm, and the Backups screen shows each source failed; quorum is then written to storage to continue; a name containing "vault" and a wrong passphrase refused with nothing stored; a created key opens with the Vault Key passphrase and carries its ID as the comment; its local backup is owed and the app shows Export Key, also after a reload; Copy Key puts Android's export text on the clipboard through the offscreen document; Confirm Backup refuses another key and accepts the copy, then shows the details (public key, fingerprint, 128 rounds); Copy puts the public key on the clipboard; Export Key to Clipboard refuses a wrong passphrase, copies with the right one, and the clear alarm (brought forward) empties the clipboard and closes the offscreen document; the key's details show its backup failing to connect at each source (the targeted job Create New Key queued), and Consolidate Backup queues it again; the QR code appears after the passphrase and goes on Close; the key survives lock and unlock; the popup copies its public key |
| `test/e2e/session.test.ts` | The M1 gate. Starts locked with the stored key's fingerprint; a wrong passphrase in the UI is refused and the field cleared; unlocking through the UI puts the passphrase in session storage and nowhere in local storage, and arms the idle alarm; the session survives Chrome stopping the service worker (checked with CDP `ServiceWorker.stopAllWorkers` and a marker that the new instance lacks); locking from the popup updates the open app tab; the side panel's page (loaded in a tab, since Playwright cannot drive Chrome's real side panel) unlocks and the open tab follows, and its Open in Tab brings that tab forward instead of opening another and closes itself; a session idle for over 5 minutes is locked by the next request after a worker restart; after a browser restart it is locked with the key still stored, and unlocks again |

The 5-minute wait is simulated by moving `lastActivityAt` back in session storage. The alarm's own firing is covered by the unit tests, not in the browser.

## Key parsing policy

Extension code must parse OpenSSH keys with `parseVaultKey` from `src/crypto/ssh-key.ts`, never `parseEncryptedOpenSSHKey` directly. It applies Android's bcrypt band of 128–8192 rounds (`SshKeyCodec.kt`, decision D12). Keys outside it throw meltify's `UnsupportedKdfRoundsError`, which carries `declaredRounds` so the UI can explain the refusal. The check reads only the key header, so a key that declares an enormous round count is refused instantly instead of locking up bcrypt.

## NIP-44 message size

nostr-tools 2.23 accepts plaintexts over 65,535 bytes using a non-standard extended format. Android cannot read that format, and the official vectors reject it. Extension code must therefore call `src/crypto/nip44.ts`, which enforces the standard 1–65,535-byte range for both encryption and decryption, and never `nostr-tools/nip44` directly. A test documents the raw library behavior, so an upgrade that changes it is noticed.
