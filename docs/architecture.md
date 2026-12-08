# Architecture

How the extension is built today. The [plan](plan.md) holds the decisions and the target design; this document describes what is implemented and where it lives. Status: M1 (extension shell), M2's setup paths and Vault Key backup, M3's features (key list, details, Create New Key with its mandatory local backup, clipboard and QR export, the popup's public-key copy), and M4's backups: associated-key records, the consolidation engine, the backup runner and the backup status screens. Everything is tested over fakes and in a browser that reaches no server; the hands-on checks against Android and the real servers passed on 2026-12-03 (plan, milestones).

## Building and sideloading

```bash
npm run build     # dist/extension/, ready for "Load unpacked"
npm run package   # same, plus dist/vault-extension-<version>.zip for pilot users
```

To install: open `chrome://extensions` (or `brave://extensions`, `edge://extensions`), turn on developer mode, choose **Load unpacked** and pick `dist/extension/` (or the unzipped package). Chrome shows a developer-mode warning; that is expected until the unlisted store listing (plan, M5).

`scripts/build.mjs` bundles every entry point with esbuild, because MV3 forbids loading remote code. Output is left unminified so the shipped code can be reviewed, and third-party license comments go to `*.LEGAL.txt`. The build fails if `service-worker.js` contains a dynamic `import()`: MV3 workers reject it at runtime, and a dependency's Node.js-only code can survive bundling as one (`brave-sync-ts` 1.0.4's DNS fallback did). The manifest's `version` is taken from `package.json`. The zip is written by a small built-in writer with fixed timestamps, so the same build produces the same archive.

## Releasing

Releases are cut by GitHub Actions from commit subjects; nobody runs a release locally.

- **Versioning.** Semantic versioning from Conventional Commits (`type(scope): description`, `!` for breaking). While the major version is 0: a breaking change bumps the minor, and `feat`, `fix` and `perf` bump the patch (the rules are `releaseRules` in `.releaserc.json`). `docs`, `chore`, `test`, `refactor`, `ci`, `build` and `style` never release. `1.0.0` is cut by hand by pushing the tag `v1.0.0`; the rules switch to standard semver then. Versions are plain `X.Y.Z` because Chrome rejects prerelease suffixes in a manifest, so GitHub's "pre-release" flag marks 0.x releases instead. Tags are `vX.Y.Z`; the baseline is `v0.0.1`.
- **Workflows.** `.github/workflows/ci.yml` runs on pull requests and pushes to `main`: the commit-subject lint (`scripts/lint-commits.mjs`, rules in `scripts/commit-format.mjs`, only over the commits the change adds, so history from before the convention is never checked), `npm run typecheck` and `npm test`. `.github/workflows/release.yml` runs on every push to `main`: the same typecheck and tests, then `semantic-release`. `.github/actions/setup` is the shared setup: Node 24, `npm ci` with git dependencies fetched over HTTPS (the lockfile resolves `meltify-ts` and `brave-sync-ts` as `git+ssh` URLs, and a runner has no SSH key; both repositories are public). The golden vectors are committed in `test/golden/android/`, so no Android checkout is needed. No secrets are needed beyond the built-in `GITHUB_TOKEN`.
- **What a release does.** `semantic-release` (config: `.releaserc.json`) reads the commits since the last tag. If none is releasable it stops. Otherwise `scripts/release-package.mjs` writes the version into `package.json` and `package-lock.json`, builds the zip and writes `vault-extension-<version>.zip.sha256` (`sha256sum -c` format); the bot commits those two files as `chore(release): <version> [skip ci]`, tags it, and creates the GitHub Release with grouped notes, the zip and the checksum attached, and a footer with the sideloading steps. A 0.x release is then marked as a pre-release. There is no `CHANGELOG.md`.
- **Tooling.** `semantic-release` and its plugins live in `release/` with their own `package.json` and lockfile, pinned exactly, so they stay out of the extension's dependencies. They need Node 26.13 or newer, so the release job switches to Node 26 after the checks (the extension is built and tested on Node 24).
- **Limits.** The workflows have not run on GitHub yet: they were checked only by loading the config with Node 26 and running the analyzer over sample commits. If `main` gets branch protection, the Actions bot needs a bypass so it can push the version commit and tag. Actions are referenced by major-version tag (`@v4`), not pinned to commit SHAs.

## Source layout

| Path | Role |
| --- | --- |
| `extension/` | Static files copied as-is: `manifest.json`, `app.html` (the app in a tab), `sidepanel.html` (the same app in the side panel), `popup.html`, `offscreen.html`, `styles.css` (the one shared stylesheet, see [Design](design.md)), and `fonts/` (two bundled OFL variable fonts and their licences; the build copies the folder recursively) |
| `src/background/service-worker.ts` | Wires the session and the backup runner to Chrome: message handling, the idle and backup alarms, browser startup |
| `src/session/session.ts` | `SessionManager`: unlock, lock, idle lock. Plain logic with injected storage, clock and alarm, so it is unit tested in Node |
| `src/storage/` | `StorageArea` (the subset of `chrome.storage` used, plus an in-memory version for tests), the stored Vault Key record, and the Vault Key and associated-key backup statuses |
| `src/messages.ts` | Request, response and broadcast types between pages and the worker, and request validation |
| `src/ui/app/`, `src/ui/popup/` | Preact pages: the app (one bundle for the tab and the side panel) and the toolbar popup |
| `src/ui/shared/surface.ts` | Tab or side panel: tells which one a page is, and moves the app between them (see "Manifest") |
| `src/ui/app/keys.tsx`, `src/ui/app/key-qr.tsx` | The unlocked app: key list, key details, export, Create New Key and the mandatory local backup; the export QR code (see "Associated keys") |
| `src/ui/app/backups.tsx` | The backup summary on the key list, the Backups screen and a key's status per source (see "Backups") |
| `src/clipboard/` | Sensitive clipboard: the worker side (`sensitive-clipboard.ts`, the 60 s clear) and the offscreen document that writes (`offscreen.ts`, page `extension/offscreen.html`) |
| `src/keys/` | Associated keys in the worker: `key-service.ts` (list, create, export, local backup), `export-text.ts` (Android's export text), `key-id.ts` (creation IDs), `key-name.ts` (name rules), `public-info.ts` (public key, fingerprint and rounds read without the passphrase) |
| `src/storage/associated-keys.ts` | The stored associated-key records |
| `src/ui/shared/client.ts` | Page helpers: send a request, follow the vault state, report activity |
| `src/backup/remote-readiness.ts` | The clock and network check that runs before every backup run (see below) |
| `src/backup/nostr-vault-key-writer.ts`, `src/nostr/relay-publish.ts` | Writing the Vault Key record to one relay (see below) |
| `src/backup/brave-vault-key-writer.ts` | Writing the Vault Key record to one Brave Sync endpoint; also the Brave commit used for associated keys (see below) |
| `src/backup/vault-key-backup.ts`, `src/storage/vault-key-backup-status.ts` | One Vault Key backup run over the four default sources, the quorum rule, and the saved backup status (see below) |
| `src/backup/key-backup-sources.ts`, `src/backup/key-consolidation.ts`, `src/storage/key-backup-status.ts` | Associated-key backups: each source's index, restore and write; the consolidation engine; the saved status per key and source (see "Backups") |
| `src/backup/backup-runner.ts`, `src/backup/error-category.ts` | The queue that runs backup jobs one at a time with retries; coarse error categories for the status (see "Backups") |
| `src/backup/vault-key-recovery.ts` | Recover VaultKey's lookup and ownership check (see below) |
| `src/onboarding/` | Setup checks shared by the page and the worker: the passphrase policy (`passphrase-policy.ts`) and the pre-passphrase key-text check (`imported-key.ts`); and the page's QR decoder (`qr-decode.ts`, jsQR) |
| `src/ui/app/setup.tsx`, `src/ui/app/qr-scan.tsx`, `src/ui/app/recover.tsx`, `src/ui/app/passphrase-preview.tsx` | Setup when there is no Vault Key: Get started, Login with QR Code's camera step, Login with VaultKey (paste), Recover VaultKey, and the shared passphrase strength preview |
| `src/crypto/`, `src/nostr/`, `src/brave/` | Shared crypto, and the Nostr and Brave record contracts, readers and transports used by the backups |
| `scripts/commit-format.mjs`, `scripts/lint-commits.mjs`, `scripts/release-package.mjs`, `.releaserc.json`, `release/` | The release pipeline (see "Releasing") |
| `spike/` | The throwaway M0 [backup spike](backup-spike.md), built separately with `npm run build:spike` |

## Manifest

- Permissions: `storage`, `alarms`, and `offscreen` with `clipboardWrite` for the key export's clipboard copy and clear (added 2026-12-03), and `sidePanel` for the side panel (added 2026-12-07; no install warning). No `clipboardRead`: see "Clipboard export". `test/manifest.test.ts` pins this exact list.
- Host permissions: `https://www.google.com/generate_204` and `https://www.cloudflare.com/`, the clock check's time sources. Without them the worker cannot read the `Date` header, the check would see every source fail and let backups through as `time-unverifiable`, so `test/manifest.test.ts` fails if either is missing.
- Host permissions `https://litesync1.zentext.me/litesync/*` and `https://litesync2.nostr.box/litesync/*`, for Recover VaultKey's Brave Sync reads (added 2026-12-03). The servers send no CORS headers, so the worker's `fetch` works only with these; `test/manifest.test.ts` checks both.
- The toolbar button opens the popup. Chrome also lists "Open side panel" in the toolbar icon's menu, because the manifest declares `side_panel` (`sidepanel.html`).
- The app runs in two places with the same bundle (`app.js`): `app.html` in a tab and `sidepanel.html` in the side panel, told apart by the `panel` class on `<body>`. A control above the screen moves it: "Open in Side Panel" in a tab, "Open in Tab" in the panel; the popup offers both. Moving closes the page it leaves. The session lives in the worker, so it carries over; an unfinished form on the current screen does not. `src/ui/shared/surface.ts` does this without the `tabs` permission: "Open in Tab" first looks for an open app tab with `chrome.runtime.getContexts` (which lists only this extension's pages) and brings it forward, else opens one with `chrome.tabs.create`. `chrome.sidePanel.open` is accepted only during a user gesture, so the page looks up its window ID when it loads and the click opens the panel at once.
- In the side panel Chrome may refuse the camera without showing its prompt. When Login with QR Code's camera is refused there, the step also offers "Scan in a Tab Instead".
- Content Security Policy for extension pages: `script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`.
- No content scripts, no `web_accessible_resources`, no `externally_connectable`. Only the extension's own pages can message the worker, and the worker checks the sender anyway.

## Storage

| Area | Key | Contents |
| --- | --- | --- |
| `chrome.storage.local` | `vaultKey` | `{ version: 1, container, fingerprint }`: the passphrase-encrypted OpenSSH Vault Key and its `SHA256:` fingerprint. Setup stores the container as one line of standard Base64, the form Android stores; reading accepts any text form `toOpenSshPem` accepts. Validated on every read (`src/storage/vault-key-record.ts`) |
| `chrome.storage.local` | `vaultKeyBackup` | Written by every Vault Key backup run, and by Recover VaultKey (quorum reached, a run still due). `{ version: 1, fingerprint, quorumReached, lastRunAt, sources }`: the Vault Key's backup status, per Android source ID `present` or `failed` with the failed stage and times, never error messages (`src/storage/vault-key-backup-status.ts`) |
| `chrome.storage.local` | `keys_<createdAt>` | One per associated key: `{ version: 1, createdAt, container, keyName }`, Android's `Key` model. The container is one line of Base64; the name is `null` only for a restored key without one. Nothing derived from the seed is stored. Validated on every read; a damaged record is left out of the list and counted (`src/storage/associated-keys.ts`) |
| `chrome.storage.local` | `keyBackup` | `{ version: 1, fingerprint, lastRunAt, keys, pending }`: associated-key backup status for this Vault Key. `keys` maps each key ID to each source ID's `{ state, lastCheckedAt, lastSuccessAt, lastAttemptAt, error }`, with Android's states and an error category (`timeout`, `network-unavailable`, …), never error text; `pending` lists writes still owed. `lastRunAt` is set by full runs only (`src/storage/key-backup-status.ts`) |
| `chrome.storage.local` | `keysPendingLocalBackup` | IDs of keys whose mandatory local backup is not confirmed yet (Android's `pendingLocalBackupKeyIds`). Written in the same `set` call as a new key, removed when empty |
| `chrome.storage.session` | `session` | `{ passphrase, unlockedAt, lastActivityAt }` while unlocked. Memory only; cleared when the browser exits or the extension reloads; kept across service-worker restarts |
| `chrome.storage.session` | `backupQueue` | `{ entries: [{ job, attempts, retryAt }], blocked }`: backup jobs still to run, so a restarted worker carries on. Holds no secrets. Wiped with the rest of the session area on lock |

Nothing else is stored. `chrome.storage.session` uses Chrome's default access level, so only extension pages and the worker can read it; the pages never do.

## Session and idle lock

The service worker owns the session. Its rules come from the plan ("Session and lock rules"):

- **Unlock:** the app tab sends `{ type: 'unlock', passphrase }`. The worker decrypts the stored container with `parseVaultKey` (Android's 128–8192 work-factor band applies), zeroes the decrypted seed, and compares the key's fingerprint with the stored one. A key that decrypts but has a different fingerprint is refused as `corrupt-vault-key`. On success the passphrase goes to `chrome.storage.session`, never to `chrome.storage.local`.
- **Failures** come back as codes: `wrong-passphrase`, `empty-passphrase`, `unsupported-rounds` (with the declared count), `corrupt-vault-key`, `no-vault`. meltify reports a wrong passphrase and a damaged container the same way, so both read as `wrong-passphrase`. Any other error is a bug: the worker logs only its type, never its message, and answers `internal`.
- **Idle lock:** pages send `activity` on pointer, key and wheel input while unlocked, at most every 15 s. The worker stores the time in the session. The deadline is 5 minutes after the last activity and is enforced in two places:
  - A single `idle-lock` alarm. Activity does not move the alarm; when it fires early, the worker re-arms it for the new deadline. This keeps alarm writes low.
  - A check at the start of every request. Chrome may delay a packed extension's alarm to 30 s after it was set, and the worker may be asleep, so this check is what guarantees an expired session never answers as unlocked.
- **Lock** (button, idle or browser start) clears the whole `chrome.storage.session` area, not just the passphrase, so anything later milestones put there is wiped too. It also clears the alarm.
- **Broadcasts:** after a lock or unlock the worker sends `state-changed` to every open page, so the app tab and popup follow without polling. Pages also re-read the state when they become visible.
- **Serialization:** inside one worker instance, state changes run one at a time, so an idle lock cannot interleave with an unlock that is still decrypting.

The page keeps the passphrase only for the unlock call and clears the field whatever the outcome. JavaScript strings cannot be zeroed, so the passphrase in the request and in session storage is released to the garbage collector rather than wiped. This is an inherent limit of the platform.

## Associated keys

The unlocked app opens on **Keys** (`src/ui/app/keys.tsx`), following Android's `KeysListScreen`, `KeyCard`, `KeyDetailScreen` and `NewKeyScreen`. Pages send `list-keys`, `create-key`, `export-key`, `copy-key-for-local-backup` and `confirm-local-backup`. The worker answers only while unlocked, inside the session's serialized queue (`SessionManager.whileUnlocked`), so a lock cannot land halfway through a request. Pages receive public data only (`KeySummary`), except the encrypted export text for drawing a QR code after its passphrase check.

**List and details.** Newest first, as on Android. Each card shows the name (nothing for a restored key without one, never an identifier in its place), the creation ID in groups of four digits, and the creation date. Details add the SSH public key line (`ssh-ed25519 …`, no comment) and the `SHA256:` fingerprint, each with a Copy button, and the KDF rounds. These are read from the container's unencrypted header (`src/keys/public-info.ts`, mirroring `SshKeyCodec.publicKeyFromEncryptedPrivateKey`), without the passphrase, and are never stored. A header that cannot be read shows "Unavailable", as on Android. Copying public values uses the page's clipboard directly and is not cleared.

**Create New Key** (`KeyService.createKey`), Android's `KeyService.createAssociatedKey` and `SetupService.addKey`:

1. The Vault Key's backup must have reached quorum (`vaultKeyBackup` for this fingerprint). Otherwise the button is off with an explanation, and the worker refuses `vault-key-backup-pending`. This keeps Android's rule that no key is created on a device whose Vault Key is not backed up. Every setup method starts the Vault Key backup run, which sets quorum once a relay and a Brave server hold the key. Android checks this last, after generating the key; the extension checks it first, to skip bcrypt work it would throw away.
2. The Vault Key passphrase, entered again as on Android, must decrypt the stored Vault Key to the recorded fingerprint.
3. The name is trimmed and must be 3–128 characters and not contain "vault" in any spelling (`src/keys/key-name.ts`, Android's `containsReservedKeyNameTerm`: NFKC, letters only, lowercase, walked per UTF-16 unit as Kotlin does).
4. At most 99 keys (restored keys will be exempt, as on Android).
5. The creation ID is wall-clock microseconds with a random 1–999 tail (Android's `newKeyCreatedAt`), and always above every stored ID. Android guards with a per-process counter; the worker restarts too often for that, so stored IDs are the guard.
6. A fresh seed from `crypto.getRandomValues` is marshalled by `meltify-ts` as Android's `generateEncrypted` does: `aes256-ctr`, bcrypt at 128 rounds, the creation ID in decimal as the comment, encrypted with the Vault Key passphrase. The seed is wiped. The record is stored, never over an existing ID.

The key's ID joins `keysPendingLocalBackup` in the same storage write.

**Mandatory local backup** (Android's `LocalKeyBackupExportScreen` and `LocalKeyBackupConfirmScreen`). While a key's backup is owed, the app shows only this flow, across reloads and unlocks, as Android's `RootScreen` does:

1. **Export Key.** Copy Key asks the worker (`copy-key-for-local-backup`) to copy the key's export to the clipboard, with no passphrase, as Android sends it to a notes app without one. The worker allows this only for a key whose backup is owed, so it is never a way around the export passphrase. Android shows a share sheet instead.
2. **Confirm Backup.** The user pastes the saved copy back. The page tries to clear the clipboard after the paste. The worker (`confirm-local-backup`) accepts any text form of a supported encrypted key (`validateEncryptedKeyText`, Android's `validateAndNormalizeEncryptedPrivateKey`) whose container equals the stored one, compared without stopping at the first difference, and then removes the ID. The page opens the key's details.

**Remote backup.** After a key is stored, the worker queues a backup run for that key (Android's `scheduleKeyConsolidation`); see "Backups".

**Export** (Android's `KeyDetailScreen` export actions). Export Key to Clipboard and Show Key as QR Code both ask for the passphrase that protects this key (Android's `verifyKeyPassphrase`: a restored key keeps the passphrase it was made with). The worker decrypts the key to prove it, wipes the seed, and builds Android's export text (`src/keys/export-text.ts`): the PEM block with the container as one unwrapped Base64 line, then `unixTimestamp:`, `label:` and `createdAt:` lines, the last in Android's `EEEE, MMM d, yyyy h:mm a` pattern. The text is always the encrypted key.

- **QR code:** the worker returns the text; the page draws it with `qrcode` (error correction M, a 4-module quiet zone, black on white in both themes) as one SVG path, and drops it on Close. Too-long text shows Android's "too large" message.
- **Clipboard:** see below. The page never receives the text.

**Popup.** It never takes a passphrase; it opens the app in a tab or the side panel. While unlocked, the popup lists keys with a Copy public key button. Public keys are not cleared from the clipboard.

## Clipboard export

The service worker has no clipboard, so `src/clipboard/sensitive-clipboard.ts` creates an offscreen document (`offscreen.html`, reason `CLIPBOARD`) and sends it the text. The document writes it with `document.execCommand('copy')`, supplying the text in the `copy` event, because it cannot take focus for `navigator.clipboard`. It answers only messages marked for it and sent by this extension. The worker then sets the `clipboard-clear` alarm for 60 s later (Android's `CLEAR_DELAY_SECONDS`); a newer copy replaces it. When it fires, the offscreen document writes an empty string and is closed. A clear still pending at browser start runs at once, because the OS clipboard outlives the browser. Chrome may run the alarm up to 30 s late.

Unlike Android, the clear is unconditional. Android checks a token on its own clip and leaves a newer one alone, but it can only see the clipboard in the foreground. Reading the clipboard here would need `clipboardRead`, whose install warning says the extension reads everything copied. So text the user copies within those 60 s is cleared too (plan, Decisions). Browsers also have no equivalent of Android 13's sensitive-clip flag.

## Clock and network check

`checkRemoteReadiness` (`src/backup/remote-readiness.ts`) follows Android's `RemoteOperationPrecondition` (`ui/availability/AppAccessGuard.kt` in `vault-kotlin`) and the way setup and background backups act on it:

| Result | When | Remote work |
| --- | --- | --- |
| `no-internet` | `navigator.onLine` is false | Blocked |
| `device-time-incorrect` | The clock differs from the server time by more than 2 minutes | Blocked |
| `time-unverifiable` | No time source answered with a valid `Date` | Allowed: an outage is not evidence of a wrong clock |
| `ready` | Otherwise | Allowed |

The server time is the `Date` header of an uncached `HEAD` to `https://www.google.com/generate_204`, then `https://www.cloudflare.com/`, each with a 10 s limit, plus half the round trip. Android asks `https://cloudflare.com`, which redirects to `www.cloudflare.com`; asking that host directly reads the same server and needs one host permission instead of two. Redirects are refused, so the read stays on a permitted host.

`navigator.onLine` is weaker than Android's "validated internet": `true` only means a network is attached. When it is `true` and no source answers, the result is `time-unverifiable`, the same outcome Android gives for a working network whose time sources are down.

## Nostr Vault Key writer

Called by the Vault Key backup run for each relay after the clock check. Tested against fake relays; not yet checked against Android (plan, M2).

**The record** (`buildVaultKeyEvent` in `src/nostr/backup-records.ts`) follows `BackupService.buildBackupEvent` in `vault-kotlin`: kind 37801, tags exactly `[["d","vaultkey"]]`, content the stored one-line Base64 container NIP-44 encrypted by the identity to itself, `created_at` in whole seconds, signed by the `vkbckp` backup identity. It refuses any other container text form, and an identity whose public key does not match its private key, before encrypting anything.

**One relay** (`ensureVaultKeyOnRelay`) follows `KeyConsolidationEngine.ensureVaultKeyAtSource`:

1. Ask the relay for the identity's kind-37801 records. If one carries the `vaultkey` ID, the relay already holds the Vault Key: `present`, nothing written. Presence is judged by the record contract, without decrypting, as on Android; only the Vault Key's holder can sign as its backup identity. Because relays keep only the newest record per author and `d` tag, this is what stops a pasted Vault Key from replacing Android's copy.
2. Only if that check succeeded and found nothing: build and publish the record. A failed check never leads to a write.
3. Read the relay again. Only a record it serves back counts (`written`); an acknowledged write the relay does not serve is a `verify` failure.

Failures carry the stage (`index`, `write`, `verify`) and the error's class and message, never key material.

**Publishing** (`src/nostr/relay-publish.ts`) follows `NostrRelayService.publishToRelay`: one connection; up to 3 sends of the same event, 8 s each; `OK true` or an `OK false` "already exists" message naming the event's ID is success; an AUTH challenge or `auth-required:` answer is met with a signed kind-22242 event, and the event is resent after the AUTH `OK`; a rejected AUTH fails at once. Unlike Android's Nostr library it does not reconnect a dropped connection; the run marks the relay pending and retries later instead. The event is verified from a fresh JSON copy before sending, because nostr-tools caches its verdict on the object and a spread copy of a verified event keeps the cached `true` even after its fields change.

## Brave Sync Vault Key writer

Called by the Vault Key backup run for each endpoint after the clock check, with one Sync code per run (the `vkbckp` words plus the 25th word for the run's date).

**One endpoint** (`ensureVaultKeyOnBrave`) follows the same three steps as the Nostr writer, as `KeyConsolidationEngine.ensureVaultKeyAtSource` does with `BraveSyncBackupService`:

1. List the chain's passwords (`listBravePasswords`). A record with URL `https://vaultkey.zenten/`, username `vaultkey` and no note (`backupIdOf`, Android's `keyId`) means the endpoint already holds the Vault Key: `present`, nothing written. A chain with no Nigori record holds nothing. A failed list never leads to a write.
2. Only then commit one password entry: that URL and username, the stored one-line container as the password, no note. Any other container text form is refused first.
3. List again. Only a record the endpoint serves back counts (`written`).

**The commit** is `brave-sync-ts`'s `pushPassword`, the same entity Android's `PasswordEntityCodec.create` builds: a new entity (version 0) named after the realm, the Chromium client tag hash, and `PasswordSpecificsData` (HTML scheme, manually added, empty form elements) encrypted with the chain's Nigori keys into both `encrypted` and `encrypted_notes_backup`. Every entry in the commit response must be `SUCCESS`. Like Android's `BravePasswordService.resolveKeys`, `pushPassword` first commits a Nigori record when the chain has none (PBKDF2, custom passphrase, the keybag Android's `NigoriInitializer` writes). That initialization is safe only because `brave-sync-ts` 1.0.5's `fetchNigoriSettings` throws on failed requests, so an unreachable server is never mistaken for an empty chain.

## Vault Key backup run and quorum

Started by the backup runner (see "Backups"). Tested over fakes.

**One run** (`runVaultKeyBackup` in `src/backup/vault-key-backup.ts`) follows `KeyConsolidationEngine.runVaultKeyBackup`:

1. The clock and network check. Offline or a clock more than 2 minutes off ends the run as `blocked` before anything is decrypted or contacted; an unreachable time source does not.
2. Decrypt the stored Vault Key once with the session passphrase, derive the `vkbckp` backup identity and the run's Brave Sync code (dated from the run's start), and wipe the seed. A wrong passphrase throws here, before any source.
3. Try Android's four default sources in Android's order (`DEFAULT_BACKUP_SOURCES`: kbckp1, kbckp2, litesync1, litesync2, with Android's source IDs), each through its writer, and keep going after a failure. A writer that throws counts as an `index` failure of that source. The identity's private key is wiped when the run ends.
4. **Quorum** is at least one relay *and* at least one Brave Sync server holding the record, written or already present. One type alone is not a usable backup, because Recover VaultKey elsewhere may reach only one of them.

**The saved status** (`src/storage/vault-key-backup-status.ts`) mirrors Android's Vault Key quorum flag, per-source statuses, pending writes and last-run time:

- It names the Vault Key it describes by fingerprint. No status for the stored key means the backup is pending. That covers a key pasted before the backup existed and a run cut short by the worker stopping, with no migration.
- `quorumReached` stays true once reached, as Android's setup completion does; later failures are pending sources, not a lost backup.
- Failed sources are pending. A run is due while quorum is missing or a source is pending, otherwise an hour after the last run (Android's `FRESHNESS_MILLIS`).
- A blocked run changes nothing. An invalid stored value reads as "no status", which only makes a run due again: repeating a run is always safe, because the writers check before writing.

## Backups

Since M4 the worker backs up the Vault Key and every associated key to Android's four default sources, restores keys it finds there, and shows the status. Nothing here has been checked against Android yet; `AGENTS.md` requires that round trip before any build reaches users (plan, Decisions).

**Associated-key records**, mirrored from `vault-kotlin`'s `BackupService` and `BraveSyncBackupService`:

- Relay: kind 37802, tags `[["label",<trimmed name>],["d",<createdAt>]]` (no label tag for a nameless key), content the one-line container NIP-44 encrypted to itself, signed by the Vault Key's own NIP-06 identity (`buildAssociatedKeyEvent` in `src/nostr/backup-records.ts`), not the `vkbckp` identity.
- Brave Sync: URL and realm `https://<createdAt>.zenten/`, username `<createdAt>`, the container as password, and one note `label:<trimmed name>` (none for a nameless key), committed like the Vault Key entry. As Android's `canonicalKey` does, the extension writes a key to Brave only if it opens with the session passphrase.

**Sources** (`src/backup/key-backup-sources.ts`). Each has an *index* (which key IDs it holds, with every copy newest first), a *restore* per copy, and a *write*. A relay index asks for the identity's kind-37802 records (Android also asks for 37801 and ignores it) and keeps those that pass the record contract and signature. A Brave index lists the chain and skips the Vault Key entry. A relay copy restores if it decrypts to a valid encrypted key; a Brave copy must also open with the session passphrase, as on Android. Key IDs must be safe integers, since they are stored as numbers.

**The engine** (`src/backup/key-consolidation.ts`) follows `KeyConsolidationEngine`:

1. Skip unless forced or due (an hour after the last full run, or while a write is pending), then run the clock and network check. Blocked means nothing is decrypted or contacted.
2. Decrypt the Vault Key once for the relay identity and the run's Sync code; wipe the seed, and the private key when the run ends.
3. **Phase 1**, per source in order: index it. Keys found that are not stored locally are restored from the newest copy that works (never over a local key; a restored key owes no local backup). A source that cannot be indexed is `unknown` for every key, and is never written: *unknown is not missing*.
4. Statuses are stated again from every index, so a key restored from a later source gets its status at earlier ones.
5. **Phase 2**, per source: write each key the index proved absent, then index again. Only a key served back counts (`write-confirmed`); a failed or unserved write is `backup-failed` and stays pending.

A **targeted run** (`consolidateKey`, after Create New Key or Consolidate Backup on one key) does the same for one key, does not restore others and does not move the hourly clock. The status is saved after every source, so a stopped worker loses at most one source's progress.

**The runner** (`src/backup/backup-runner.ts`) owns when runs happen:

- **Triggers:** unlock queues both cycles if due; Paste and QR setup queue the Vault Key run and a forced key cycle; Recover queues the Vault Key run (if due) and a forced key cycle; Create New Key queues that key; Consolidate Backup queues both cycles forced, or one key.
- **One job at a time**, in order, in `backupQueue` (session storage). A repeated job waiting in the queue merges with the earlier one, keeping `force`. Nothing is queued while locked; a lock wipes the queue, and a job running at that moment saves nothing more to the queue.
- **Retries:** a job blocked by the clock check, a job that throws, and a Vault Key run without quorum wait with backoff (30 s, doubling, at most 15 minutes), each job on its own backoff so others behind it still run. Failed writes of single associated keys are not retried by timer: they are pending, and the next unlock or Consolidate Backup runs them, as on Android.
- **Worker lifetime:** before each job the runner arms the `backup-run` alarm a minute ahead, and calls `chrome.runtime.getPlatformInfo` every 20 s while a job runs, since MV3 stops an idle worker after about 30 s. If the worker is stopped anyway, the alarm starts it and the job runs again; every step is check, write if absent, read back, so repeating is safe. Waiting on a backoff, the same alarm is set for the retry time.
- The worker broadcasts `backup-changed` when progress or the queue changes; pages ask `get-backup-status` for a `BackupOverview` (sources, activity, the Vault Key's and each key's status per source, no key material).

**The UI** (`src/ui/app/backups.tsx`). While the backups need attention (the Vault Key without quorum, a run going, or keys waiting for a retry), the key list shows a note saying so, with a Backups link. The **Backups** screen (also reached from Settings) lists the Vault Key's status at each source and whether it has quorum, totals for keys, and Consolidate Backup. A key's details list its state at each source ("Synced" or what failed) with the last confirmed time, and Consolidate Backup for that key. Consolidate Backup is the Android app's name for what was called Back up now.

## Setup: Paste VaultKey

With no Vault Key stored, the app tab shows **Get started**: Recover VaultKey, Login with VaultKey (paste the key) or Login with QR Code. Login with VaultKey (called Paste VaultKey before 2026-12-07) follows Android's two steps (`ui/onboarding/SshSetupScreen.kt` and `OnboardingViewModel.kt` in `vault-kotlin`):

1. **Key.** The user pastes the Vault Key copied from the Android app, as on Android with a **Paste VaultKey** button and no text box. The button reads the clipboard with `navigator.clipboard.readText()`, which Chrome lets the user allow once for the extension; the extension still has no `clipboardRead` permission. Where Chrome refuses without asking (in the side panel it can), the page says to press Ctrl+V (⌘V on a Mac): a keyboard paste on the screen delivers the text in the `paste` event and needs no permission, so it works everywhere. The page checks the text at once with `validateImportedVaultKey`, without the passphrase. It accepts a PEM block, bare Base64, JSON, or Android's export text with metadata lines. It refuses blank text, an associated key's export (a `label:` line other than `VaultKey`), anything that is not an encrypted Ed25519 `openssh-key-v1` key passing Android's structural checks, and declared work factors outside 128–8192. After a paste, and before the check as on Android, the page tries to clear the clipboard; if the browser refuses, a notice says so (on the passphrase step when the key was accepted).
2. **Passphrase.** A preview, debounced by 250 ms and skipped below 12 characters, shows the two rules (12 characters, zxcvbn score 3 or more), the score, the offline crack time and zxcvbn's advice. The preview never decides anything. **Login** sends `{ type: 'import-vault-key', keyText, passphrase }`.

The worker (`SessionManager.importVaultKey`) repeats every check, because it is the one that stores the key:

- It refuses with `vault-exists` if a valid Vault Key is already stored, so a second tab cannot replace it. A stored record that does not parse is replaced, since the state already shows it as `no-vault`.
- It checks the key text, then the passphrase policy (`weak-passphrase`), before any bcrypt work.
- It decrypts with `parseVaultKey`. A failure is `wrong-passphrase`.
- Only then does it store `{ version: 1, container, fingerprint }` and start an unlocked session, exactly as an unlock does.

A weak-passphrase refusal keeps the field filled so the preview can explain it. Any other refusal clears it, as on the unlock screen.

**Backup.** Like Android's setup, a successful Paste VaultKey or Login with QR Code queues the Vault Key backup run and a forced associated-key run (see "Backups"). Unlike Android, setup does not wait for quorum: the app opens at once and the run is retried in the background until it reaches quorum; Create New Key stays off until then.

## Setup: Login with QR Code

The same two steps as Paste VaultKey, with the key read from the QR code the Android app shows (VaultKey → Show VaultKey as QR Code: the export text, error correction M, black on white). It follows `QrScanner.kt` and the QR branch of `SshSetupScreen.kt` in `vault-kotlin`.

**Step 1** (`src/ui/app/qr-scan.tsx`) asks for the camera as soon as it opens, because the user just chose to scan; Chrome asks for permission once per extension, and no manifest permission is needed. The preview is mirrored like a selfie view. Every 200 ms one frame is drawn, scaled to at most 960 px on its longest side, to an offscreen canvas and decoded with jsQR (`src/onboarding/qr-decode.ts`). Only dark-on-light codes are tried, as ZXing does on Android. A decoded text gets the paste check (`validateImportedVaultKey`), at most once a second (Android's result throttle). An invalid code shows why, for example an associated key's code, while the camera keeps looking. A valid one releases the camera and moves to step 2. A refused camera, or one that cannot be opened, shows Android's explanation with Try again and Back. Frames stay in memory, and the camera is released whenever the step goes away.

**Step 2** is the paste flow's passphrase step (titled Enter Passphrase), and the worker handles it with the same `import-vault-key` request: nothing in the worker is QR-specific.

## Setup: Recover VaultKey

Restores the Vault Key from its backup with the 8 Secret Combinations (24 values) and the passphrase, following `VaultKeyRecoveryService` and `RecoverVaultKeyViewModel` in `vault-kotlin`.

**The page** (`src/ui/app/recover.tsx`) asks for the values as 8 rows of 3 masked number boxes, as written down. Boxes take digits only, at most four, and move on after four. Continue checks every value is 1–2048 (marking the bad boxes) and that the 24 pass the BIP-39 checksum. Not on Android: pasting all 24 numbers into any box fills every box, since desktop users may keep them in a note. Step 2 asks for the passphrase with the strength preview. The values stay in the page's memory while moving between the steps and are dropped on success or on leaving Recover.

**The worker** (`SessionManager.recoverVaultKey`) checks again, in Android's order, before any network request: no usable Vault Key stored (`vault-exists`), the combinations (`invalid-combinations`), the passphrase policy (`weak-passphrase`). The policy applies because the passphrase protects copies that leave the device. The lookup runs outside the session's serialized queue, so state requests and the idle lock are never held up by a slow network. Storing runs serialized and checks again that no Vault Key appeared meanwhile.

**The lookup** (`recoverVaultKeyFromBackups` in `src/backup/vault-key-recovery.ts`):

1. The 24 words give the `vkbckp` identity, which owns the relay records, and with Brave's date word the Brave Sync code. No passphrase is needed to find copies, and no clock check runs: nothing is signed for a server to timestamp, and only the first 24 words reach the Sync chain.
2. Each relay is asked for the identity's kind-37801 records, then each litesync server is listed. Relay records must pass the record contract and signature before they are decrypted. Brave entries count only with the Vault Key URL, username and no note. Within a source, copies are newest first.
3. A copy is accepted only when it passes the pasted-key structure and work-factor checks, the passphrase decrypts it, **and** its seed re-derives the same 24 words. A damaged or foreign copy never stops the next one.
4. Outcomes, with Android's messages: `backup-not-found` when at least one source answered and none holds a copy; `sources-unreachable` when every source failed, so an outage never reads as "no backup"; `backup-not-owned` when a copy opened but belongs to other words; `no-usable-copy` otherwise (most likely the wrong passphrase).

On success the worker stores the copy as one line of Base64 with its fingerprint, saves the backup status with quorum reached and no run yet (as Android does: the copy was just read from a source, and a run is due to check every source), and starts an unlocked session.

To try it, use a test key only: the golden key in `test/golden/android/crypto-vectors.json` (`keys.encryptedEd25519Pem`) with the passphrase in `test/golden/vectors.ts`. `test/e2e/paste-setup.test.ts` runs the same flow automatically.
