# Architecture

How the extension is built today. The [plan](plan.md) holds the decisions and the target design; this document describes what is implemented and where it lives. Status: M1 (extension shell).

## Building and sideloading

```bash
npm run build     # dist/extension/, ready for "Load unpacked"
npm run package   # same, plus dist/vault-extension-<version>.zip for pilot users
```

To install: open `chrome://extensions` (or `brave://extensions`, `edge://extensions`), turn on developer mode, choose **Load unpacked** and pick `dist/extension/` (or the unzipped package). Chrome shows a developer-mode warning; that is expected until the unlisted store listing (plan, M5).

`scripts/build.mjs` bundles every entry point with esbuild, because MV3 forbids loading remote code. Output is left unminified so the shipped code can be reviewed, and third-party license comments go to `*.LEGAL.txt`. The manifest's `version` is taken from `package.json`. The zip is written by a small built-in writer with fixed timestamps, so the same build produces the same archive.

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
| `src/crypto/`, `src/nostr/`, `src/brave/`, `src/backup/` | Shared crypto and the backup readers from M0, not yet used by the extension |
| `spike/` | The throwaway M0 [backup spike](backup-spike.md), built separately with `npm run build:spike` |

## Manifest

- Permissions: `storage` and `alarms` only. Others from the plan (`offscreen`, `clipboardWrite`, host permissions) are added with the features that need them.
- The toolbar button opens the popup; the popup opens the app tab with `chrome.tabs.create`, which needs no `tabs` permission.
- Content Security Policy for extension pages: `script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`.
- No content scripts, no `web_accessible_resources`, no `externally_connectable`. Only the extension's own pages can message the worker, and the worker checks the sender anyway.

## Storage

| Area | Key | Contents |
| --- | --- | --- |
| `chrome.storage.local` | `vaultKey` | `{ version: 1, container, fingerprint }`: the passphrase-encrypted OpenSSH Vault Key (any text form `toOpenSshPem` accepts) and its `SHA256:` fingerprint. Validated on every read (`src/storage/vault-key-record.ts`) |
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

## Trying it before M2

There is no setup screen until M2, so in M1 a Vault Key can only be stored by hand. Use a test key only. Open the service worker's console (`chrome://extensions` → **Inspect views: service worker**) and run:

```js
await chrome.storage.local.set({ vaultKey: { version: 1, container: `<encrypted OpenSSH key text>`, fingerprint: 'SHA256:<its fingerprint>' } });
```

The golden test key from `vault-kotlin/app/src/test/resources/golden/crypto-vectors.json` works, with the passphrase from `test/golden/vectors.ts`. Then open the app from the toolbar popup. `test/e2e/session.test.ts` does the same thing automatically.
