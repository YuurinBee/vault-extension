# ZenTen Vault Extension

A Chromium (Manifest V3) browser extension that works as a companion to the ZenTen Vault Android app. It logs in to an existing Vault, creates and restores associated SSH keys, and backs them up to the same Nostr relays and Brave Sync servers as the Android app, so both apps share one vault.

> **Plan approved (2026-11-27). Milestone M0 in progress.** The golden-vector harness passes, and a throwaway spike extension reads backups from the Nostr relays and the Brave Sync servers. There is no real extension yet.

## Documentation

- [Plan](docs/plan.md): decisions, scope, architecture, code reuse, security model, milestones and risks.
- [Testing](docs/testing.md): how to run the tests, the Android golden-vector gate and its prerequisites.
- [Backup spike](docs/backup-spike.md): the M0 spike that reads Android-written backups from the Nostr relays and Brave Sync servers in an MV3 service worker, how to run it, and what it found.

## Related repositories

- `vault-kotlin`: the Android app. It stays the source of truth for backup record formats, key derivation and protocol docs.
- `meltify-ts`: OpenSSH parsing, key generation, mnemonic and Nostr derivation.
- `brave-sync-ts`: Brave Sync client and password records.
