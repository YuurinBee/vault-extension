# Browser Extension Plan

Status: approved on 2026-11-27. Decided in a planning session on 2026-11-26. Current milestone: M5 (hardening and pilot). M4 (backups) was built 2026-12-03 and the hands-on checks of M1–M4 passed the same day. M4 adds the associated-key consolidation engine (automatic restore, per-source status, pending writes), wires the Vault Key and key backup runs into the worker, and shows backup status per key and source with a manual retry. The gates of M1–M4 are met: M1's manual check, the Android round trip (both record kinds, both directions), a real webcam, Recover against a real backup, and M4's interoperability and failure cases against the real servers. M0 closed on 2026-11-30.

Paths starting with `vault-kotlin/` refer to the Android app repository, which stays the source of truth for backup record formats, derivation and protocol docs. Link to it rather than copying those docs here.

## 1. Summary

We will build a Chromium (Manifest V3) browser extension as a **companion** to the ZenTen Vault Android app. It logs in to an existing Vault, creates and restores associated keys, and backs them up to the same Nostr relays and Brave Sync servers as Android, so both apps share one vault.

We chose an extension over a web app for three reasons:

1. **Safer code:** an extension is a signed, installed package, so a hacked server can't swap in code that steals users' keys.
2. **Works with our backup servers:** browsers stop web apps from talking to Brave Sync and from reading the HTTPS `Date` header used for the clock check, but extensions are allowed to.
3. **Same safeguards as Android:** background backup, clipboard auto-clear and in-memory passphrases only work properly in an extension.

Version 1 deliberately leaves out creating a Vault Key, Secret Combinations re-display, Vault Key export, the work-factor setting, and sibling-extension sharing. It reuses our own TypeScript packages (`meltify-ts`, `brave-sync-ts`) instead of porting Kotlin code.

## 2. Decisions

Every row was decided in the planning session. Record a change to any of them here first.

| Area | Decision | Note |
| --- | --- | --- |
| Product role | Companion to the Android app | Logs in to an existing Vault; not a standalone vault |
| Browsers | Chromium only (Chrome, Brave, Edge), Manifest V3 | Firefox and Safari later |
| Releases | Automatic from `main` with semantic versioning derived from Conventional Commits, built and published by GitHub Actions | Decided 2026-12-07. Baseline `v0.0.1`; while the major version is 0, breaking changes bump the minor and `feat`/`fix`/`perf` bump the patch; `v1.0.0` is tagged by hand. Plain `X.Y.Z` (Chrome rejects prerelease suffixes), GitHub pre-release flag while 0.x. Each release attaches the zip and a `.sha256`. `semantic-release` is kept in `release/`, apart from the extension's dependencies. See architecture, "Releasing" |
| Golden vectors in CI | A committed copy of `vault-kotlin`'s golden folder in `test/golden/android/`, refreshed by `scripts/sync-golden.mjs` | Decided 2026-12-07 (it was to read them in place from a sibling checkout). CI then needs no Android checkout and the vectors cannot be missing. `vault-kotlin` stays the source of truth: `SOURCE.json` records its commit, and `test/golden/android-drift.test.ts` fails whenever a sibling checkout differs, so a regenerated Android set is noticed. Never edit the copy by hand |
| Distribution | Sideloaded in developer mode through the client pilot; unlisted Chrome Web Store listing after the M5 security review | No store review or automatic updates until then |
| Repository | New `vault-extension` repository | Consumes `meltify-ts` and `brave-sync-ts` as git-tagged dependencies. `brave-sync-ts` is pinned to `v1.0.5` (2026-12-03), which carries the GET_UPDATES error fix (`v1.0.4`) and keeps its Node.js DNS fallback out of browser bundles (`v1.0.5`). `meltify-ts` is pinned to `v1.11.1`, which carries the rounds check (`feat/kdf-rounds-bounds`) and the `prepare` build that lets tags install (`fix/git-install-build`) |
| UI framework | Preact | About 4 KB; keeps the bundle small beside the zxcvbn dictionaries |
| Visual design | The "Vault - [UX" Figma file: one 400px phone-width column per screen, dark only, Inter, Back links instead of a top bar | Changed 2026-12-07 from a desktop layout (top bar, key list beside the details, light and dark themes). Flows and security behaviour are unchanged; see [design](design.md). Get started places its three choices at the bottom, as on Android, rather than under the subtitle as in the Figma frame (2026-12-08) |
| Vault Key setup | Login with QR Code, Login with VaultKey (paste), Recover VaultKey | No Create VaultKey. "Paste VaultKey" was renamed "Login with VaultKey" on 2026-12-07 to match Android's Get Started screen |
| Associated keys | Create, restore, list, view | New keys reach Android on its next sync |
| Backups | Nostr relays and Brave Sync, same quorum rule as Android | One eligible Nostr plus one eligible Brave success for the Vault Key |
| Sync timing | On unlock and on user actions, only while unlocked | No periodic schedule, same as Android |
| Unlock | Vault Key passphrase every browser session | No device biometric or PIN gate |
| App surfaces | The app runs in a full tab and in Chrome's side panel; the toolbar button keeps the popup | Decided 2026-12-07. The same page code serves both (`app.html`, `sidepanel.html`), and each offers to move to the other. Needs the `sidePanel` permission, which has no install warning. Moving closes the page it leaves, so the app is not shown twice in one window |
| Idle lock | 5 minutes without using the extension's tab, side panel or popup | Wipes the in-memory passphrase; system idle is not used |
| Key IDs | Same `createdAt` scheme as Android | Wall-clock microseconds with a random 1–999 tail plus a monotonic guard |
| Local storage | Passphrase-encrypted OpenSSH containers in `chrome.storage.local` | Same model as Android, without the Keystore wrap |
| Key export | Copy to clipboard (cleared after 60 s), show as QR code, show public key and fingerprint | No file download |
| Clipboard clear | Unconditional, 60 s after the copy (up to 30 s later when Chrome delays the alarm), and at browser start if one was pending | Android clears only if its own clip is still there, which it can see only in the foreground. Checking needs `clipboardRead`, whose install warning ("read data you copy and paste") is wrong for this product, so text copied within those 60 s is cleared too. Decided 2026-12-03 |
| Mandatory local backup of a new key | Kept from Android: after Create New Key the app shows Export Key, then Confirm Backup, until the saved copy is pasted back | Android sends the export to a notes app; the extension copies it to the clipboard (no passphrase, only while that key's backup is owed). Decided 2026-12-03 |
| Pasted key on the clipboard | Cleared after a paste when the browser allows it; a failed clear shows a notice instead of blocking | Android refuses to continue when it cannot clear. The pasted text is the encrypted key, never plaintext. Decided 2026-12-02 |
| Reading the Vault Key from the clipboard | Login with VaultKey has a Paste VaultKey button and no text box, as on Android. The button uses `navigator.clipboard.readText()`, which Chrome asks the user to allow once; Ctrl+V on the screen works without any permission | Decided 2026-12-08 (it was a text box). Still no `clipboardRead` permission, so no install warning. In the side panel Chrome may refuse without asking; the error then says to press Ctrl+V. Checked by hand on 2026-12-08 in a visible Chrome for Testing 158 window on a fresh profile: the click shows Chrome's prompt ("ZenTen Vault wants to see text and images copied to the clipboard"), Allow lets the button read the key and open the passphrase step, and a later paste needs no prompt. Headless tests cannot answer the prompt, so they cover only the refusal and Ctrl+V |
| Clock and network check | Before backup writes only | Viewing and exporting stored keys works offline. Same outcomes as Android's `RemoteOperationPrecondition`: offline or a clock more than 2 minutes off blocks; an unreachable time source does not (clarified 2026-12-03) |
| Record compatibility without Android vectors | Mirror values from the Android sources and tests, read our output with our Android-compatible readers, then pass a real Android round trip before writing for users | Android has no golden vectors for backup records, and `vault-kotlin` is not changed from this repository. `AGENTS.md` reworded to match. Decided 2026-12-03 |
| Vault Key backup status | Saved per Vault Key fingerprint; quorum stays reached once reached; failed sources are pending; only the failed stage is stored, never error messages | Mirrors Android's setup completion, pending writes and coarse error categories. A missing or unreadable status only makes a run due, which is safe because the writers check before writing. Decided 2026-12-03 |
| QR decoder | `jsQR` alone, dark-on-light codes only | Changed 2026-12-03 from "`BarcodeDetector` with `jsQR` fallback": Chrome has no `BarcodeDetector` on Windows and Linux desktops, so jsQR would run for most users anyway. One pure-JavaScript decoder behaves the same on every platform and is tested in Node. Adds about 250 KB to the app page's bundle; the worker does not include it. `qrcode` 1.5.4 draws test codes and, since 2026-12-03, the key export's QR code, so it is now a runtime dependency of the app page |
| Passphrase policy | Same length and zxcvbn floors as Android (D9), measured with Dropbox `zxcvbn` 4.4.2 | Applies to Paste and Recover. Changed 2026-12-02 from `zxcvbn-ts`: Android's zxcvbn4j ports 4.4.2, and `zxcvbn-ts` changed the dictionaries and scoring, so a passphrase Android accepted could be refused when the same Vault Key is pasted. Costs about 800 KB per bundle (app page and worker) instead of about 400 KB |
| Work factor | Fixed at 128 for new keys; accept 128–8192 on parse (D12) | Not adjustable: the Settings screen (added 2026-12-07) holds only Backups and Lock Vault |
| Crypto and SSH | `meltify-ts`, extended with Vault options | No Kotlin port |
| Brave Sync | `brave-sync-ts` for transport, auth, Nigori and password entities; the Vault record contract and the 25th word live in the extension (`src/brave/`) | Changed 2026-11-30 from "extended upstream": custom endpoints already work through `serverUrl`, and Android also keeps the record contract in its app layer, not in its Brave client. Upstream gets only general fixes |
| Nostr | `nostr-tools` | NIP-44, NIP-42, event signing |
| Order of hands-on testing | Build M3's basic features first, then do the checks that need the user (M1's manual check, the Android round trip, a real webcam, Recover against a real backup) together | Decided 2026-12-03. Changed the same day: the backup runs are now wired before the round trip (next row) |
| Wiring backup runs before the Android round trip | Wired in M4, ahead of the round trip | Changed 2026-12-03 (it was to wait for the round trip). No user build exists before the M5 pilot, so the only vaults that can write are the developer's test vaults; the round trip is the first item of the manual test session and must pass before any pilot build. `AGENTS.md`'s rule (a round trip before writing backups for users) still holds. The automated suites never reach the production servers (unit tests use fakes; e2e browsers resolve no host names) |
| Create New Key before the Vault Key is backed up | Refused, as on Android: creation needs the Vault Key's backup quorum | Android's `SetupService.addKey` checks `setupComplete`. Since M4 every setup method runs the Vault Key backup, so a pasted or scanned Vault Key can create keys once a relay and a Brave server hold it. Decided 2026-12-03 |
| Backup triggers | Unlock: both cycles if due (Android's startup consolidation). Paste and QR setup: the Vault Key run and a forced key cycle (Android's `performSetup`). Recover: the Vault Key run if due and a forced key cycle (Android's `scheduleConsolidation`). Create New Key: a run for that key (`scheduleKeyConsolidation`). Consolidate Backup (was Back up now): both cycles forced, or one key | Decided 2026-12-03 |
| Backup retries | One job at a time, queued in `chrome.storage.session` (lost on lock and browser restart, like the passphrase). A job blocked by the clock and network check, one that throws, and a Vault Key run without quorum are retried with backoff from 30 s, doubling to at most 15 minutes, each job on its own backoff. Failures at single sources of an associated key are not retried by timer: they stay pending and make the next run due, as on Android | Decided 2026-12-03. Android retries a Vault Key backup during setup, which it does not finish without quorum; the extension's setup finishes at once, so the retry runs in the background instead |
| Relay index for associated keys | Fetches kind 37802 only | Android's index also fetches 37801 and then ignores it for keys. Deviation decided 2026-12-03: the same result with less traffic |
| Associated-key IDs | Safe integers only (up to 2^53−1) on restore and write | IDs are stored as numbers. Current IDs are about 1.8×10^15; Android's own scheme stays far below 2^53. A record with a larger ID is ignored, not mangled. Decided 2026-12-03 |
| DNS fallback | None | `brave-sync-ts` can bypass a blocking OS resolver in Node.js. The extension does not need it: since `v1.0.5` the library's `browser` field swaps that code for a stub in our build, so a DNS failure is reported as a network error. Decided 2026-12-03 |

## 3. Scope

### In version 1

- **Login with QR Code:** scan the Vault Key QR shown by the Android app, using the webcam in an extension tab.
- **Paste VaultKey:** paste the encrypted OpenSSH private key and passphrase.
- **Recover VaultKey:** 24 Secret Combinations plus passphrase, restored from relay or Brave Sync copies, with the same `vkbckp` ownership re-derivation check as Android (a copy is accepted only when it decrypts **and** re-derives to the entered words).
- Unlock with the passphrase on each browser session; lock after 5 idle minutes.
- Automatic restore of every valid associated key found in backups.
- Create a new associated key with an optional label.
- Key list and key details: label, creation ID, public key, fingerprint.
- Passphrase-gated export: clipboard (auto-cleared after 60 s) and QR code. Both carry the same self-describing encrypted-key text as Android; never plaintext.
- Backup status per key and destination, with manual retry.

### Left out of version 1

| Android feature | Why it is cut |
| --- | --- |
| Create VaultKey (generation, Secret Combinations display and verification) | Users set up on Android first |
| Secret Combinations re-display | Recovery material stays on the phone |
| Export VaultKey (notes, clipboard, QR) | Limits Vault Key exposure on desktops |
| bcrypt work-factor setting | Fixed at the default of 128 |
| KeyHive sharing with sibling apps | No sibling extensions exist yet |
| Device biometric or PIN gate | Replaced by the passphrase on every session |
| Export to Notes and file download | Clipboard and QR cover the pilot |
| Custom backup-source management | Not in the Android UI either |

## 4. Architecture

```mermaid
flowchart TD
    Tab[App UI in a tab or the side panel: onboarding, key list, details, export, QR scan] -->|runtime messages| SW
    Popup[Popup: lock state, quick copy, open app] -->|runtime messages| SW
    SW[Service worker: session, idle lock, consolidation engine]
    SW --> Session[chrome.storage.session: passphrase, memory only]
    SW --> Local[chrome.storage.local: encrypted containers, status, settings]
    SW --> Offscreen[Offscreen document: clipboard write and clear]
    SW --> Gate[Clock and network check]
    Gate --> Nostr[Nostr relays: wss kbckp1 / kbckp2]
    Gate --> Brave[Brave Sync: litesync1 / litesync2]
```

| Component | Responsibility |
| --- | --- |
| App (`app.html` in a tab, `sidepanel.html` in the side panel) | All main screens. Camera access for QR login needs the app, not the popup; in the side panel Chrome may refuse the camera, and the scan step then offers a tab. |
| Popup | Shows locked/unlocked state, opens the app in a tab or the side panel, copies a key's public key. |
| Service worker | Owns the unlocked session, the idle timer, and every backup run. UI pages never hold the passphrase longer than the unlock call. |
| `chrome.storage.session` | Holds the passphrase while unlocked. Memory only, cleared on browser exit, restricted to trusted extension contexts. Survives the service worker restarting. |
| `chrome.storage.local` | One record per key (`keys_<createdAt>`), the Vault Key container, backup status, pending writes. Same rule as Android: no passphrases, mnemonics, tokens or decrypted material. |
| Offscreen document | Writes the clipboard and clears it after 60 s via `chrome.alarms`, even if the app tab is closed (built 2026-12-03: `src/clipboard/`). |
| Clock and network check | `fetch` `HEAD` to `https://www.google.com/generate_204`, then `https://www.cloudflare.com/` (Android asks `https://cloudflare.com`, which redirects there); reads `Date` with half-RTT correction; blocks signing when skew exceeds 2 minutes or the browser is offline. If no source answers, the time is unverifiable and work goes ahead, as on Android. Requires host permissions for both. |

### Session and lock rules

- Browser start: locked. Unlock = decrypt the stored Vault Key container with the entered passphrase (verification by decryption, as on Android).
- After unlock: enqueue one Vault Key run and one associated-key run, matching Android's post-unlock consolidation.
- Idle lock after 5 minutes without extension use: the app (tab or side panel) and popup send an activity ping to the service worker on user input (throttled), and the worker stores the last-activity time in `chrome.storage.session` and checks it with a `chrome.alarms` alarm. The deadline is also checked at the start of every request, so a late alarm (Chrome may hold a packed extension's alarm for up to 30 s) cannot extend a session. Background backup runs do not count as activity. The time is persisted rather than kept in a variable because the service worker can be stopped and restarted at any moment.
- On lock: clear `chrome.storage.session` and any in-memory copies. A run already in progress finishes with its own copy and zeroes it, as on Android.
- Locked: no remote work starts; queued work stays pending until the next unlock.

### Manifest permissions

`storage`, `alarms`, `offscreen`, `clipboardWrite`, `sidePanel` (added 2026-12-07), and host permissions for the two litesync endpoints and the two clock-check hosts. Relays use `wss://` and need no host permission. No `<all_urls>`, no content scripts, no `tabs` permission, no `clipboardRead`. All are in the manifest (`extension/manifest.json`) as of 2026-12-03, and `test/manifest.test.ts` pins the API permissions to exactly these.

## 5. Code reuse

`meltify-ts` and `brave-sync-ts` already cover most of the crypto. New code is mainly Nostr records, the consolidation engine and the UI.

| Android component | Extension source | Work needed |
| --- | --- | --- |
| `SshKeyCodec` parse (bcrypt_pbkdf, AES-256-CTR) | `meltify-ts` `parseEncryptedOpenSSHKey`, wrapped by `src/crypto/ssh-key.ts` `parseVaultKey` | Optional `rounds` range added upstream (`meltify-ts` `v1.11.0`); `parseVaultKey` applies 128–8192. Still to confirm: the seed/public-key binding check matches Android |
| `SshKeyCodec.generateEncrypted` | `meltify-ts` `marshalOpenSSHEd25519Key`, called by `src/keys/key-service.ts` | Done (2026-12-03): 128 rounds and the `createdAt` comment through the existing `rounds` and `comment` options, no upstream change. Same layout as Android (random check ints, 1, 2, 3… padding). One difference: Android adds a full 16-byte block when the private section is already aligned and meltify adds none, but a new key's section is 131 bytes plus its 16-digit ID comment (147), never aligned, so both pad identically. Still to confirm by the M3 gate's Android round trip |
| `Seedify.toMnemonic` | `meltify-ts` `mnemonic24FromSeed` | None expected; verify with golden vectors |
| NIP-06 Nostr identity | `meltify-ts` `nostrKeysFromMnemonic` | None expected |
| `vkbckp` backup seed | `meltify-ts` `deriveSubaccountSeed(seed, 'vkbckp')` | None; same `SHA256(SHA256(label) \|\| seed)` |
| NIP-44, NIP-42, event signing | `nostr-tools` | Reading is done (M0 spike): kind 37801/37802 decoding in `src/nostr/backup-records.ts`, a one-shot relay reader with NIP-42 in `src/nostr/relay-fetch.ts` (raw WebSocket, not nostr-tools' `Relay`; see [backup spike](backup-spike.md#design-notes)). Writing the Vault Key record and publishing with NIP-42 are done (2026-12-03, `buildVaultKeyEvent`, `src/nostr/relay-publish.ts`); associated-key records are still to do. NIP-44 goes through `src/crypto/nip44.ts`, which blocks nostr-tools' non-standard >65,535-byte format ([testing](testing.md#nip-44-message-size)) |
| Brave Sync client, Nigori, password records | `brave-sync-ts` | Reading is done (M0 spike): `src/brave/list-passwords.ts` (read-only list; a chain with no Nigori is reported, never initialized), `src/brave/backup-records.ts` (URL/username/`label:` note contract), `src/brave/sync-code.ts` (25th word with noon-UTC rounding and modulo-2048 wrap). Parity with Android's Kotlin Brave client is pinned in `test/golden/brave-parity.test.ts`. Upstream fix needed and made: GET_UPDATES failures used to read as an empty chain ([backup spike](backup-spike.md#brave-sync-findings)). Writing the Vault Key record uses `pushPassword` unchanged (`src/backup/brave-vault-key-writer.ts`); associated-key records are still to do |
| `VaultKeyPassphrasePolicy`, `PassphraseStrengthChecker` | `zxcvbn` 4.4.2, wrapped by `src/onboarding/passphrase-policy.ts` | Done (2026-12-02): 12-character floor, score 3, product terms, inputs over 256 characters score 0. Android's own test cases pass. The preview shows score, crack time and zxcvbn's advice, but not Android's per-match details sheet |
| `KeyConsolidationEngine` | New TypeScript module | Port the serial index → restore → backup → verify loop, one mutex, quorum rule |
| `RemoteOperationPrecondition` | New module | See Architecture |
| `newKeyCreatedAt`, `KeyService.nextCreatedAt` | `src/keys/key-id.ts` | Done (2026-12-03): microseconds plus random 1–999 tail, monotonic guard against stored IDs |
| `KeyService` (list, create, name rules, 99-key ceiling) | `src/keys/key-service.ts`, `src/keys/key-name.ts`, `src/storage/associated-keys.ts` | List and create done (2026-12-03); Android's own name cases pass |
| QR intake (`ImportedKeyValidation`) | `jsQR` 1.4.0 (`src/onboarding/qr-decode.ts`; see Decisions) | Parse the Android export text: OpenSSH PEM block, then `unixTimestamp:`, `label:` and `createdAt:` lines (about 500–600 characters, ZXing error correction M). Same parser as Paste: `src/onboarding/imported-key.ts` (done 2026-12-02 for Paste, 2026-12-03 for QR) |
| Compose UI | Preact | App (tab and side panel) plus popup |

Every shared piece must pass the Android golden vectors in `vault-kotlin/app/src/test/resources/golden/` (kept as a committed copy in `test/golden/android/`, see Decisions) before the extension writes a single backup. Records written by the extension must be byte-compatible with what Android reads, and the reverse.

## 6. Security model

### Protected assets

Same as Android (`vault-kotlin/docs/technical/security-model.md`), minus Secret Combinations display: the Vault Key container and passphrase, associated-key containers, derived Nostr identities and Brave Sync codes (derived per run, never stored), and backup status.

### Carried over from Android

- Passphrase never persisted; held in memory-only session storage; verified by decryption.
- Passphrase strength floors on Paste and Recover (D9).
- Work-factor band 128–8192 on every parse (D12), checked before the KDF runs.
- Exports are passphrase-gated and never contain plaintext keys.
- Clipboard cleared after 60 s.
- Clock and network check before any timestamped signing.
- Storage, status and logs hold no secrets; restore decrypts a remote payload only when the key is missing locally.
- Recover VaultKey's ownership re-derivation check.

### Weaker than Android

| Android safeguard | Extension reality | Mitigation |
| --- | --- | --- |
| Keystore-wrapped AES-GCM storage | Containers sit in the browser profile, protected only by the passphrase and bcrypt (128 rounds) | Passphrase floors; consider a WebCrypto non-extractable wrap later |
| Device biometric/PIN gate | None | Passphrase every session, 5-minute idle lock |
| `FLAG_SECURE` screenshot block | No equivalent | Never render plaintext keys; QR shows encrypted text only |
| Store-signed updates | Sideloaded build: no signing review, no automatic security updates | Pilot only; move to an unlisted store listing before wider use |

### Browser-specific threats

- **Other extensions:** cannot read our storage, but an extension with broad host access or debugger permission on the same profile is out of scope, like a compromised Android device.
- **Remote code:** MV3 forbids loading remote scripts; keep a strict extension CSP and pin all dependencies with a lockfile.
- **Supply chain:** `nostr-tools`, `zxcvbn-ts` and the `@noble` libraries enter the trust boundary. Audit and pin versions.
- **Shared computers:** desktop profiles are more often shared than phones. Lock on browser exit is mandatory.

## 7. Milestones

No dates yet. Each milestone ends with its gate.

1. **M0 – Library work and spike**
    - [x] Add the 128–8192 rounds range check to `meltify-ts` parsing (2026-11-27): opt-in `rounds` option on branch `feat/kdf-rounds-bounds`, checked before bcrypt; enforced in the extension by `parseVaultKey`. Released in `meltify-ts` `v1.11.0`.
    - [x] Make `meltify-ts` installable as a git-tagged dependency (2026-11-30): branch `fix/git-install-build` adds a `prepare` build script and a `files` list; installing the branch from git gives a working package. `brave-sync-ts` tags already ship `dist/`, so it needs no such change.
    - [x] Merge and release `meltify-ts` `feat/kdf-rounds-bounds` and `fix/git-install-build`, then replace the `file:../meltify-ts` link with the new `v*` tag (2026-12-04): released as `v1.11.1`; the extension pins it.
    - [x] Brave Sync library work (2026-11-30). Endpoints need no change (`serverUrl`); the 25th word and record contract went into the extension instead (see Decisions). One real upstream bug found and fixed on `brave-sync-ts` branch `fix/get-updates-errors`: `fetchNigoriSettings` swallowed every error and no reader checked the server `errorCode`, so an unreachable or throttled server looked like an empty chain.
    - [x] Release `brave-sync-ts` `fix/get-updates-errors` and pin the extension to it (2026-11-30): merged as PR #11, released as `v1.0.4`; unit and live tests pass against the tag. Installing the tag exposed another upstream bug: the generated protobuf files import siblings without `.js`, so Node cannot load `dist/` without a bundler. Fixed on branch `fix/esm-proto-imports`; until it is released, `vitest.config.ts` inlines the package ([testing](testing.md#prerequisites)).
    - [x] Golden-vector test harness against `vault-kotlin/app/src/test/resources/golden/` (2026-11-27): all 109 checks pass; see [testing](testing.md).
    - [x] Spike: from an MV3 service worker, read a Vault Key backup written by Android from one relay and one litesync server (2026-11-30: all four servers, both paths).
        - [x] Nostr half built (2026-11-27): the spike reads both record kinds from kbckp1 and kbckp2 in the service worker, with NIP-42 auth, for both the Vault Key and the Secret Combinations paths.
        - [x] Brave half built (2026-11-30): the same spike lists litesync1 and litesync2 with the run's Sync code, by both paths. Both halves were checked in headless Chromium with the golden test key and test words, which have no records. See [backup spike](backup-spike.md).
        - [x] Vault Key path against a real Android Vault (2026-11-30): Vault Key and associated key read and verified on all four servers ([results](backup-spike.md#run-against-a-real-android-vault-2026-11-30-vault-key-path)). kbckp2 needed the relay client to resend its REQ after NIP-42 auth.
        - [x] Recover path against the same Vault (2026-11-30): every server's copy passed the ownership check, and the backup identity derived from the words equals the one derived from the key.
    - Gate: vectors pass; the spike reads Android-written records. **Met 2026-11-30; M0 closed.**
2. **M1 – Extension shell**
    - [x] MV3 + Preact scaffold, build and sideload packaging (2026-11-30): `npm run build` and `npm run package`; see [architecture](architecture.md).
    - [x] Storage layer, session, idle lock, unlock screen and popup (2026-11-30).
    - [x] Manual check of the gate in Chrome or Brave (2026-12-03, passed). Set up the golden test key with Paste VaultKey ([architecture](architecture.md#setup-paste-vaultkey)); the devtools snippet it replaced is no longer needed.
    - Gate: locks and unlocks correctly across browser restarts and service-worker restarts. **Met in automated tests on 2026-11-30** (`test/e2e/session.test.ts`, Playwright Chromium 1255, headless).
3. **M2 – Onboarding**
    - [x] Paste VaultKey (2026-12-02): two-step setup screen, key checked before the passphrase, the worker re-checks everything, stores the container and starts an unlocked session. Not yet backed up remotely: Android backs up during setup, and the extension will once the backup writer lands (below).
    - [x] Recover VaultKey (2026-12-03): Get started offers it next to Paste VaultKey. 8 rows of 3 values, checked for range and checksum; the passphrase policy; then every relay and Brave server is read and the first copy that decrypts **and** re-derives the entered words is stored and unlocked, with Android's outcomes and messages. Tested over fakes and in the browser up to the first network request; not yet run against a real Android backup. Adds the two litesync host permissions.
    - [x] Login with QR Code (2026-12-03): camera step in the app tab, decoded with jsQR, the paste check on every code (an invalid one is explained while scanning continues), then Paste VaultKey's passphrase step. Tested with Chromium's fake camera playing a QR video; not yet tried with a real webcam and phone screen (see Risks).
    - [x] Passphrase policy and strength preview (2026-12-02).
    - [ ] Vault Key backup with quorum and clock check, including for a Vault Key pasted before the writer existed.
        - [x] Clock and network check (2026-12-03): `src/backup/remote-readiness.ts` and the time-source host permissions. Runs before every backup run.
        - [x] Nostr Vault Key record writer (2026-12-03): `buildVaultKeyEvent` in `src/nostr/backup-records.ts`, `src/nostr/relay-publish.ts` and `src/backup/nostr-vault-key-writer.ts`. Per relay it follows Android's `ensureVaultKeyAtSource`: check, write only if the relay proves it holds no Vault Key record, then read back. Tested against fake relays only; nothing has been written to a real relay yet, and nothing calls it until the quorum step.
        - [x] Brave Sync Vault Key record writer (2026-12-03): `src/backup/brave-vault-key-writer.ts`, committing through `brave-sync-ts`'s `pushPassword`. Per endpoint: list, write only if the chain proves it holds no Vault Key record, then list again. A chain with no Nigori gets one first, as on Android. Tested against a fake litesync server, with the committed bytes decrypted and parsed by Android's crypto and field numbers mirrored in the tests; nothing has been written to a real server yet, and nothing calls it until the quorum step.
        - [x] Quorum run and saved status (2026-12-03): `src/backup/vault-key-backup.ts` runs the clock check, then all four sources in Android's order, and reports quorum (a relay and a Brave server); `src/storage/vault-key-backup-status.ts` saves per-source results by fingerprint and decides when a run is due (pending sources, no quorum, or an hour since the last run). Each source is checked first and written only when it proves it holds no Vault Key record, as on Android, so the extension never replaces Android's copy. Tested over fakes only; not called yet.
        - [x] Wire the runs into the worker (2026-12-03, in M4): after every setup method, on unlock (which covers a key pasted before the backup existed), and retried by alarm until quorum; one run at a time; the Backups screen shows each source and Back up now. Wired before the round trip (see Decisions).
        - [x] Real Android round trip, passed by hand 2026-12-03 (`AGENTS.md`): Android restores a Vault Key backup the extension wrote.
    - [x] Keep `brave-sync-ts`'s Node-only DNS fallback out of the worker (2026-12-03, [backup spike](backup-spike.md#still-open)). Fixed upstream in PR #12, released as `v1.0.5`: the Node.js tier moved to its own module, which the package's `browser` field swaps for a stub, so an esbuild browser bundle of the Brave reader has no dynamic imports left. The extension is pinned to `v1.0.5`; unit, live and browser tests pass against it. `npm run build` also fails if `service-worker.js` ever contains a dynamic `import()`, which MV3 workers reject.
    - Gate: a Vault set up on Android opens in the extension by all three paths.
4. **M3 – Keys**
    - [x] Key list, details, public key and fingerprint (2026-12-03): one `keys_<createdAt>` record per key; public key, fingerprint and rounds read from the container header without the passphrase; Copy for the public key and fingerprint. Checked in automated browser tests ([architecture](architecture.md#associated-keys)).
    - [x] Create associated key (2026-12-03): Android's ID scheme, name rules and 99-key ceiling, encrypted with the re-entered Vault Key passphrase, refused until the Vault Key's backup has quorum. Backed up to every source right after creation (M4).
    - [x] Clipboard and QR export (2026-12-03): Android's export text, gated by the key's own passphrase; the worker copies through an offscreen document and clears after 60 s by alarm; the QR code (error correction M, 4-module quiet zone) is drawn in the page and decodes back to the text. Checked in automated browser tests, the clear included.
    - [x] Android's mandatory local backup after creating a key (2026-12-03): Export Key, then Confirm Backup with the saved copy pasted back; the app shows nothing else until it is done, across reloads.
    - [x] Popup: copy a key's public key (2026-12-03).
    - [x] Gate check, passed by hand 2026-12-03.
    - Gate: a key created in the extension restores on Android, and the reverse.
5. **M4 – Backups** (built 2026-12-03; [architecture](architecture.md#backups))
    - [x] Associated-key records (2026-12-03): kind 37802 events signed and self-encrypted by the Vault Key's own identity, label tag before the `d` tag (`buildAssociatedKeyEvent`); Brave entries at `https://<id>.zenten/` with username `<id>` and a `label:<name>` note. Mirrored from `BackupService` and `BraveSyncBackupService` and read back by the Android-compatible readers; the Brave entity is checked field by field the Android way.
    - [x] Consolidation engine (2026-12-03): `src/backup/key-consolidation.ts` follows Android's `KeyConsolidationEngine`: index every source, restore keys found remotely (never overwriting a local key; Brave copies must open with the session passphrase), state each key's status, then write each key to every source that proved it absent and confirm by reading back. Unknown is not missing: a source that cannot be read is never written. A targeted run for one key after Create New Key.
    - [x] Status and pending retry (2026-12-03): per key and source in `chrome.storage.local` (`keyBackup`), Android's states and coarse error categories, never error text; due after an hour or while a write is pending.
    - [x] Runner (2026-12-03): `src/backup/backup-runner.ts` queues the Vault Key and key jobs, runs one at a time, retries with backoff by alarm, and resumes after the worker stops (see Decisions for triggers and retries).
    - [x] UI (2026-12-03): a summary on the key list, a Backups screen (Vault Key and keys per source, Back up now), and each key's status per source in its details, with Back up now for that key.
    - [x] Gate check, by hand (passed 2026-12-03): end-to-end interoperability with both relays and both litesync servers (a key created in the extension restores on Android and the reverse; the Vault Key backup restores on Android); failure and offline cases behave like Android.
    - Gate: end-to-end interoperability with both relays and both litesync servers; failure and offline cases behave like Android.
6. **M5 – Hardening and pilot**
    - Security review of the extension, dependency audit, client pilot build (sideloaded).
    - Once review findings are closed, publish as an unlisted Chrome Web Store listing so pilot users get automatic security fixes.
    - Gate: review findings closed; unlisted listing live; pilot users moved to it.

## 8. Risks

No product questions are open. These technical risks are checked during the build:

- **Service-worker lifetime:** MV3 stops an idle worker after about 30 s. Partly checked by the M0 spike (2026-11-27, Chromium 1208 headless): a run with 45 s of silence was stopped mid-run, while the same 45 s gap with an extension API call (a `chrome.storage.session` write) every 10 s completed. M4 (2026-12-03): the runner calls `chrome.runtime.getPlatformInfo` every 20 s while a job runs, keeps its queue in session storage and arms a resume alarm a minute ahead before each job, so a worker stopped mid-run picks the job up again (tested with a new runner over the stored queue). Every step is idempotent (check, write only if absent, read back), so repeating a job is safe. Still to check by hand: a long run against the real servers. Offscreen document remains the fallback.
- **QR scan reliability:** the payload is small enough for a laptop webcam, but test low-resolution cameras in M2; Paste VaultKey is the fallback. Decoding a camera-sized frame with a small code is covered by unit tests, and the whole flow by a fake-camera browser test (2026-12-03); a real webcam pointed at a phone screen (glare, focus, tilt) is still to check by hand.
- **Sideloaded pilot:** Chrome shows a developer-mode warning and fixes need manual reinstalls until the unlisted listing after M5.

### Resolved

| Question | Resolution |
| --- | --- |
| What the idle lock measures | Extension inactivity, not system idle |
| UI framework | Preact |
| Repository | New `vault-extension` repository |
| When to leave sideloading | Unlisted Chrome Web Store listing after the M5 security review |
| `createdAt` collisions between devices | Not a practical risk: IDs are microseconds with a random 1–999 tail (`vault-kotlin/app/src/main/java/app/zenten/vault/domain/KeyId.kt`), so a clash needs the same millisecond and the same 1-in-999 tail. The extension copies the scheme |
| nostr-tools NIP-44 accepts oversize messages | Found by the harness: nostr-tools 2.23 has a non-standard extended format above 65,535 bytes that Android cannot read. All NIP-44 calls go through `src/crypto/nip44.ts`, which enforces the standard range |
| Brave Sync 25th word across noon UTC | Not a risk: Android and `brave-sync-ts` derive the auth key and Nigori keys from the first 24 words only, so the 25th word never changes the chain. The extension still derives the code once per run, as Android does |
| QR login payload | The same self-describing export text as Notes and clipboard (`vault-kotlin/app/src/main/java/app/zenten/vault/ui/keys/LocalKeyBackupShare.kt`), parsed by the same code as Paste |

### Follow-up after approval

- [x] Add the extension to `vault-kotlin/docs/stakeholder/scope-and-roadmap.md` as Planned (2026-11-27).
- [x] Start this repository's own technical docs under `docs/` as code lands (2026-11-30: [architecture](architecture.md)).
