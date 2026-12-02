# Architecture

How the extension is built today. The [plan](plan.md) holds the decisions and the target design; this document describes what is implemented and where it lives. Status: M1 (extension shell) plus M2's Paste VaultKey.

## Building and sideloading

```bash
npm run build     # dist/extension/, ready for "Load unpacked"
npm run package   # same, plus dist/vault-extension-<version>.zip for pilot users
```

To install: open `chrome://extensions` (or `brave://extensions`, `edge://extensions`), turn on developer mode, choose **Load unpacked** and pick `dist/extension/` (or the unzipped package). Chrome shows a developer-mode warning; that is expected until the unlisted store listing (plan, M5).

`scripts/build.mjs` bundles every entry point with esbuild, because MV3 forbids loading remote code. Output is left unminified so the shipped code can be reviewed, and third-party license comments go to `*.LEGAL.txt`. The build fails if `service-worker.js` contains a dynamic `import()`: MV3 workers reject it at runtime, and a dependency's Node.js-only code can survive bundling as one (`brave-sync-ts` 1.0.4's DNS fallback did). The manifest's `version` is taken from `package.json`. The zip is written by a small built-in writer with fixed timestamps, so the same build produces the same archive.

## Source layout

| Path | Role |
| --- | --- |
| `extension/` | Static files copied as-is: `manifest.json`, `app.html`, `popup.html`, `styles.css` |
| `src/background/service-worker.ts` | Wires the session to Chrome: message handling, the idle alarm, browser startup |
| `src/session/session.ts` | `SessionManager`: unlock, lock, idle lock. Plain logic with injected storage, clock and alarm, so it is unit tested in Node |
| `src/storage/` | `StorageArea` (the subset of `chrome.storage` used, plus an in-memory version for tests) and the stored Vault Key record |
| `src/messages.ts` | Request, response and broadcast types between pages and the worker, and request validation |
| `src/ui/app/`, `src/ui/popup/` | Preact pages: the full-tab app and the toolbar popup |
| `src/ui/shared/client.ts` | Page helpers: send a request, follow the vault state, report activity |
| `src/onboarding/` | Setup checks shared by the page and the worker: the passphrase policy (`passphrase-policy.ts`) and the pre-passphrase key-text check (`imported-key.ts`) |
| `src/ui/app/setup.tsx` | The setup screen shown when there is no Vault Key |
| `src/crypto/`, `src/nostr/`, `src/brave/`, `src/backup/` | Shared crypto and the backup readers from M0. Only `src/crypto/ssh-key.ts` is used by the extension so far |
| `spike/` | The throwaway M0 [backup spike](backup-spike.md), built separately with `npm run build:spike` |

## Manifest

- Permissions: `storage` and `alarms` only. Others from the plan (`offscreen`, `clipboardWrite`, host permissions) are added with the features that need them.
- The toolbar button opens the popup; the popup opens the app tab with `chrome.tabs.create`, which needs no `tabs` permission.
- Content Security Policy for extension pages: `script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`.
- No content scripts, no `web_accessible_resources`, no `externally_connectable`. Only the extension's own pages can message the worker, and the worker checks the sender anyway.

## Storage

| Area | Key | Contents |
| --- | --- | --- |
| `chrome.storage.local` | `vaultKey` | `{ version: 1, container, fingerprint }`: the passphrase-encrypted OpenSSH Vault Key and its `SHA256:` fingerprint. Setup stores the container as one line of standard Base64, the form Android stores; reading accepts any text form `toOpenSshPem` accepts. Validated on every read (`src/storage/vault-key-record.ts`) |
| `chrome.storage.session` | `session` | `{ passphrase, unlockedAt, lastActivityAt }` while unlocked. Memory only; cleared when the browser exits or the extension reloads; kept across service-worker restarts |

Nothing else is stored yet. `chrome.storage.session` uses Chrome's default access level, so only extension pages and the worker can read it; the pages never do.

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

## Setup: Paste VaultKey

With no Vault Key stored, the app tab shows setup. It follows Android's two steps (`ui/onboarding/SshSetupScreen.kt` and `OnboardingViewModel.kt` in `vault-kotlin`):

1. **Key.** The user pastes the Vault Key copied from the Android app. The page checks the text at once with `validateImportedVaultKey`, without the passphrase. It accepts a PEM block, bare Base64, JSON, or Android's export text with metadata lines. It refuses blank text, an associated key's export (a `label:` line other than `VaultKey`), anything that is not an encrypted Ed25519 `openssh-key-v1` key passing Android's structural checks, and declared work factors outside 128–8192. After a paste the page tries to clear the clipboard and shows a notice if the browser refuses.
2. **Passphrase.** A preview, debounced by 250 ms and skipped below 12 characters, shows the two rules (12 characters, zxcvbn score 3 or more), the score, the offline crack time and zxcvbn's advice. The preview never decides anything. **Log in** sends `{ type: 'import-vault-key', keyText, passphrase }`.

The worker (`SessionManager.importVaultKey`) repeats every check, because it is the one that stores the key:

- It refuses with `vault-exists` if a valid Vault Key is already stored, so a second tab cannot replace it. A stored record that does not parse is replaced, since the state already shows it as `no-vault`.
- It checks the key text, then the passphrase policy (`weak-passphrase`), before any bcrypt work.
- It decrypts with `parseVaultKey`. A failure is `wrong-passphrase`.
- Only then does it store `{ version: 1, container, fingerprint }` and start an unlocked session, exactly as an unlock does.

A weak-passphrase refusal keeps the field filled so the preview can explain it. Any other refusal clears it, as on the unlock screen.

**Not done yet, unlike Android:** the pasted Vault Key is not backed up to the relays and Brave Sync. Android backs it up during setup. The extension will once the backup writer lands later in M2 (plan, milestones).

To try it, use a test key only: the golden key in `vault-kotlin/app/src/test/resources/golden/crypto-vectors.json` (`keys.encryptedEd25519Pem`) with the passphrase in `test/golden/vectors.ts`. `test/e2e/paste-setup.test.ts` runs the same flow automatically.
