# ZenTen Vault Extension

A Chromium (Manifest V3) browser extension that works as a companion to the ZenTen Vault Android app. It logs in to an existing Vault, creates and restores associated SSH keys, and backs them up to the same Nostr relays and Brave Sync servers as the Android app, so both apps share one vault.

> **Plan approved (2026-11-27). M0 closed (2026-11-30). M1 (extension shell) built; its gate passes in automated browser tests. M2 (onboarding) built except wiring the Vault Key backup runs. M3 (keys) built; its gate waits for M4's key backups.** A Vault Key can be set up with Login with QR Code (scanning the code the Android app shows), Paste VaultKey (both stored locally; the remote backup is built but not yet run), or Recover VaultKey (restored from its relay or Brave Sync backup with the Secret Combinations). The extension unlocks it and locks on request, after 5 idle minutes and on browser restart. Once unlocked it lists associated keys with their public key and fingerprint, creates new ones once the Vault Key's backup has quorum (with Android's mandatory local backup), and exports a key to the clipboard (cleared after 60 s) or as a QR code. New keys are not backed up to the relays and Brave Sync yet (M4).

## Documentation

- [Plan](docs/plan.md): decisions, scope, architecture, code reuse, security model, milestones and risks.
- [Architecture](docs/architecture.md): what is implemented: build and sideloading, source layout, manifest, storage, and the session and idle lock.
- [Testing](docs/testing.md): how to run the tests, the Android golden-vector gate and its prerequisites.
- [Backup spike](docs/backup-spike.md): the M0 spike that reads Android-written backups from the Nostr relays and Brave Sync servers in an MV3 service worker, how to run it, and what it found.

## Building

```bash
npm install
npm run build     # dist/extension/: load it at chrome://extensions → Load unpacked (developer mode)
npm run package   # also writes dist/vault-extension-<version>.zip
```

See [Testing](docs/testing.md) for the sibling checkouts the build and tests need.

## Related repositories

- `vault-kotlin`: the Android app. It stays the source of truth for backup record formats, key derivation and protocol docs.
- `meltify-ts`: OpenSSH parsing, key generation, mnemonic and Nostr derivation.
- `brave-sync-ts`: Brave Sync client and password records.
