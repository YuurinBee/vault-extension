# ZenTen Vault Extension

A Chromium (Manifest V3) browser extension that works as a companion to the ZenTen Vault Android app. It logs in to an existing Vault, creates and restores associated SSH keys, and backs them up to the same Nostr relays and Brave Sync servers as the Android app, so both apps share one vault.

> **Plan approved (2026-11-27). M0 closed (2026-11-30). M1–M4 built and their gates passed by hand against Android and the real servers (2026-12-03).** A Vault Key can be set up with Login with QR Code (scanning the code the Android app shows), Paste VaultKey, or Recover VaultKey (restored from its relay or Brave Sync backup with the Secret Combinations). The extension unlocks it and locks on request, after 5 idle minutes and on browser restart. It backs up the Vault Key and every associated key to the same two Nostr relays and two Brave Sync servers as Android, restores keys it finds there, retries failed backups, and shows the status per key and server. Once unlocked it lists associated keys with their public key and fingerprint, creates new ones once the Vault Key's backup has quorum (with Android's mandatory local backup), and exports a key to the clipboard (cleared after 60 s) or as a QR code.

## Documentation

- [Plan](docs/plan.md): decisions, scope, architecture, code reuse, security model, milestones and risks.
- [Architecture](docs/architecture.md): what is implemented: build and sideloading, source layout, manifest, storage, the session and idle lock, keys, and backups.
- [Design](docs/design.md): the visual system from the "Vault - [UX" Figma file (tokens, type, components), every screen and the popup, the bundled fonts and their licences, and how to take review screenshots.
- [Testing](docs/testing.md): how to run the tests, the Android golden-vector gate and its prerequisites, and the CI checks.
- [Backup spike](docs/backup-spike.md): the M0 spike that reads Android-written backups from the Nostr relays and Brave Sync servers in an MV3 service worker, how to run it, and what it found.

## Building

```bash
npm install
npm run build     # dist/extension/: load it at chrome://extensions → Load unpacked (developer mode)
npm run package   # also writes dist/vault-extension-<version>.zip
```

See [Testing](docs/testing.md) for the sibling checkouts the build and tests need.

## Releasing

Releases are automatic. Every push to `main` runs the checks, and if the new commits include a `feat`, `fix`, `perf` or breaking change, the release workflow picks the next version (semantic versioning, derived from Conventional Commit subjects), tags it, and publishes a GitHub Release with `vault-extension-<version>.zip` and its `.sha256`. Testers install it from the release page (the steps are in each release's notes). Commit subjects must follow the format in [`AGENTS.md`](AGENTS.md); details are in [Architecture](docs/architecture.md#releasing).

## Related repositories

- `vault-kotlin`: the Android app. It stays the source of truth for backup record formats, key derivation and protocol docs.
- `meltify-ts`: OpenSSH parsing, key generation, mnemonic and Nostr derivation.
- `brave-sync-ts`: Brave Sync client and password records.
