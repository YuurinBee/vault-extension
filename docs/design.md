# Design

How the extension looks and why. The single stylesheet is `extension/styles.css`, shared by `app.html`, `sidepanel.html` and `popup.html`; screens are Preact components in `src/ui/`, and the shared parts (icons, illustrations, the top row, the passphrase field, warnings) are in `src/ui/shared/ui.tsx`.

## Source

The design follows the **"Vault - [UX" Figma file**: phone frames of 360 x 802, measured at 1x. Colours are the Android app's brand overrides (`vault-kotlin/app/src/main/java/app/zenten/vault/ui/theme/Color.kt`). Where the Figma file has no frame (Settings, Login with QR Code, the popup, the Backups screen), the screen is built from the same parts.

## Principles

- **Same product as the phone.** Every screen is one phone-width column (400px), whether it shows in a tab, the side panel, the toolbar popup or a narrow window. A tab centres the column on the dark background; the side panel fills its width with it.
- **One screen at a time.** Keys, Key Details, Create New Key, Settings and Backups each fill the column and have a blue "Back" link; there is no top bar and no list-beside-details layout.
- **One loud element.** The key creation ID (28px, semibold, in groups of four) is the memorable thing on every key card.
- **Colour carries meaning only.** Green for synced, held or unlocked; red for failures and warnings; blue for the Back and Lock links. Every state is also written in words.
- **Flows and security behaviour are unchanged.** Only layout, styling and some labels changed. Notably the popup still never takes a passphrase, exports still need it, and pasted keys still clear the clipboard.

## Tokens

Defined as CSS variables on `:root`. The Figma file is dark only, so the extension is too (`color-scheme: dark`).

| Group | Tokens |
|---|---|
| Surface | `--bg` #121212, `--card` #232323, `--line` #3A3A3A, `--field` #B2B2B2 |
| Text | `--ink` #FFFFFF, `--soft` #E5E5E5, `--muted` #B6B6B6 |
| Action | `--action` #D9D9D9 with `--action-ink` #121212, `--link` #007AFF, `--focus` |
| Meaning | `--ok` #62F3B6 (with `--ok-container` / `--ok-on-container` for the Unlocked chip), `--bad` #F36262 |

Sizes, in px:

| Part | Size |
|---|---|
| Column | 400 wide, 15 side padding; the main action sits 75 above the bottom |
| Top row | 22 from the top, 44 tall: "Back" 16px blue, title 24/29 bold, centred |
| Main button | 240 x 55, radius 12, 18px, soft shadow; dark variant on `--card` |
| Small button | 240 x 40, radius 10, 16px ("Export Key to Clipboard", "Consolidate Backup") |
| Text field | label 14px above, field 55 tall, radius 10, 1px `--field` border, eye button to show what is typed |
| Card | radius 16, `--card`; key card padding 18, value cards 13/17 |
| Illustration | 160 x 126 line art, `--muted` strokes, #3A3A3A fills |
| Warning | 12px `--bad` with a triangle, centred |

## Fonts

Two variable fonts are bundled in `extension/fonts/` and loaded locally (no network request): **Inter** for the interface, as in the Figma file, and **JetBrains Mono** for pasted key text and the Vault Key fingerprint. Both are licensed under the SIL Open Font License 1.1; the licence texts (`OFL-*.txt`) ship beside them and must stay with the files. Only the Latin subset is included.

Chrome gives extension pages their own body font, so `body` sets `font-family` explicitly.

## Screens

- **Get started.** The Vault mark and "Vault by ZenTen" at the top, and three dark choices at the bottom, just above the copyright, as on Android: Recover VaultKey, Login with VaultKey, Login with QR Code. The extension cannot create a VaultKey, so that choice is not shown.
- **Login with VaultKey.** Laid out as on Android (`SshSetupScreen.kt`), not as an onboarding-style screen: Back and "VaultKey" in the top row, Android's "STEP 1 OF 2" line over a two-part bar (the done part in the button colour), "Copy your VaultKey, then paste it from your clipboard.", and Paste VaultKey at the bottom. There is no text box and no illustration (the clipboard illustration belongs to Confirm Backup). Errors show just above the button. Ctrl+V (⌘V on a Mac) on the screen pastes too.
- **Onboarding-style screens** (unlock, the passphrase steps, Export Key, Confirm Backup): illustration, title, short text, the field, and the main button at the bottom.
- **Login with QR Code.** A square camera preview. When the camera cannot be used, the preview shows a crossed-out camera, a red message that says why (blocked, not found, or busy), and two buttons: Paste VaultKey Instead and Try Again.
- **Recover VaultKey.** The Secret Combinations dial, laid out like the Figma frame: the dial just below the intro text, three rows showing, the middle one lit and the ones above and below fading away; below it only one hint line and "Show numbers". It follows the keyboard (four digits move to the next box, a finished row rolls the next one in, Up and Down change rows), and scrolling it or clicking a dimmed row brings that row in. Rows grow with the window height (56px up to 76px). Values are hidden as typed, as on Android, and "Show numbers" reveals them. On Continue with a value out of range, the dial rolls to the first box to fix, outlines only that box in red, and shows the error just above Continue; as each box is fixed (four digits typed) the outline and the cursor move on to the next one, and the error clears once every box is in range. Entering a box selects its value, so typing replaces it. Every box is a real input in Tab order, and a hidden live line tells screen readers which combination is in focus.
- **Keys.** "Lock" (blue) on the left, "Keys" in the middle, the Settings gear on the right; keys grouped under month separators; a floating Create New Key button over a fade. A note above the list appears only while the backups need attention.
- **Key Details.** The key card, labelled value cards with copy buttons, the two export buttons, then "Backup Status" as a list of sources with "Synced" or what went wrong, and Consolidate Backup. Exports ask for the passphrase in a card below the buttons; the QR code shows in a dialog.
- **Settings.** Backups and Lock Vault, plus what this browser holds. The Android app's other settings (KDF rounds, Secret Combinations) are not in the extension yet.
- **Tab or side panel switch.** A small muted control (13px, icon and text, not blue) moves the app: "Open in Side Panel" in a tab, "Open in Tab" in the side panel. It sits in a 32px strip above the column, which gives up that height; in a tab at least 640px wide it floats in the top-right corner instead, clear of the column.
- **Popup.** 400px wide: the mark, "Vault by ZenTen" and a status chip; while unlocked, key cards with Copy Public Key; Lock and Open Vault at the bottom, and "Open in Side Panel" below them. Locked or not set up, it shows the padlock and one button that opens the tab. It never takes a passphrase.

The toolbar icons (`extension/icons/`) and `extension/vault-mark.svg` are drawn from the Android app's `vault_app_icon` vector.

## Motion and accessibility

No entrance animations; the only motion answers an action (text changes such as "Copied"). `prefers-reduced-motion` turns all transitions off. Focus is always visible, inputs have labels, errors use `role="alert"`, and copy feedback uses `aria-live`. Each screen has one `h1` (its title) and the app has a skip link to the main content; opening Key Details moves focus to its title. Body text is at least 4.5:1 against its background (the blue links 4.6:1, muted text 7:1 or more) and field borders at least 3:1. Brand names and key IDs carry `translate="no"`. The Recover screen's paste handler calls `preventDefault` only to spread 24 pasted numbers over all boxes; any other paste is untouched.

## Review screenshots

`npm run screenshots [outDir]` builds the extension and drives the real UI in headless Chromium (Android golden Vault Key, no network) to capture every screen, a 400px-wide window, the popup and the side panel's page at 360px, into `dist/screenshots/` by default. It is not part of `npm test`.
