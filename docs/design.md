# Design

How the extension looks and why. The single stylesheet is `extension/styles.css`, shared by `app.html` and `popup.html`; screens are Preact components in `src/ui/`.

## Principles

- **Same product as the Android app.** The palette is the Android app's monochrome Material 3 scheme (`vault-kotlin/app/src/main/java/app/zenten/vault/ui/theme/Color.kt`). Colour is kept for meaning only: green for held or unlocked, amber for waiting, red for failed.
- **One loud element.** The key creation ID (monospace, large, in groups of four, as Android's key card shows it) is the memorable thing. Everything else is quiet.
- **State is never colour alone.** Every status is a dot plus words (`.status[data-tone]`).
- **Flows and security behaviour are unchanged.** Only layout, styling and descriptive text changed; button and heading names that tests and Android parity rely on were kept.

## Tokens

Defined as CSS variables on `:root`, with a dark set under `prefers-color-scheme: dark`. There is no manual toggle.

| Group | Tokens |
|---|---|
| Surface and ink | `--bg`, `--surface`, `--sunken`, `--ink`, `--muted`, `--line`, `--line-strong` |
| Action | `--action`, `--action-ink`, `--focus` |
| Meaning | `--ok`, `--warn`, `--bad` and their `-tint` backgrounds |
| Type | `--font-sans`, `--font-mono`, `--text-sm` 13px, `--text-base` 15px, `--text-lg` 18px, `--text-xl` 24px |
| Shape | `--radius` 10px, `--radius-sm` 6px |

## Fonts

Two variable fonts are bundled in `extension/fonts/` and loaded locally (no network request): **Instrument Sans** for the interface and **JetBrains Mono** for key IDs, fingerprints, public keys and pasted key text. Both are licensed under the SIL Open Font License 1.1; the licence texts (`OFL-*.txt`) ship beside them and must stay with the files. Only the Latin subset is included.

Chrome gives extension pages their own body font, so `body` sets `font-family` explicitly.

## Layouts

- **App tab.** A top bar (name, lock state, Lock while unlocked) over a content column up to 64rem. Setup and unlock use a 30rem column. Unlocked, the key list (22rem) sits beside the key details from 56rem up; below that one pane shows at a time and the details have a Back button. Forms and the Backups screen use a 40rem column.
- **Backup strip.** Above the key list: Vault Key backup state, what is running, and the way to the Backups screen.
- **Backups.** One row per source (name, kind, status, last confirmed) instead of a table, so rows fit narrow panes.
- **Popup.** 20rem wide: status, one-tap public-key copy per key, and a pinned main action (Set up Vault, Unlock in Vault or Open Vault) with Lock while unlocked. It never takes a passphrase.

## Motion and accessibility

No entrance animations; the only motion answers an action (the status dot colour, and text changes such as "Copied"). `prefers-reduced-motion` turns all transitions off. Focus is always visible, inputs have labels, errors use `role="alert"`, and the backup strip and copy buttons use `aria-live`. Each page has an `h1` (the brand) and a skip link to the main content; on narrow windows, opening a key moves focus to its details heading. Text contrast is at least 5.5:1 and input borders at least 3:1 in both themes. Brand names and key IDs carry `translate="no"`. The Recover screen's paste handler calls `preventDefault` only to spread 24 pasted numbers over all boxes; any other paste is untouched.

## Review screenshots

`npm run screenshots [outDir]` builds the extension and drives the real UI in headless Chromium (Android golden Vault Key, no network) to capture every screen in light and dark, the narrow layout and the popup, into `dist/screenshots/` by default. It is not part of `npm test`.
