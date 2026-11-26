# ZenTen Vault Extension

A Chromium (Manifest V3) browser extension that works as a companion to the ZenTen Vault Android app. It logs in to an existing Vault, creates and restores associated SSH keys, and backs them up to the same Nostr relays and Brave Sync servers as the Android app, so both apps share one vault.

> **Plan approved (2026-11-27).** No extension code exists yet. Work is starting on milestone M0 in the plan.

## Documentation

- [Plan](docs/plan.md): decisions, scope, architecture, code reuse, security model, milestones and risks.

## Related repositories

- `vault-kotlin`: the Android app. It stays the source of truth for backup record formats, key derivation and protocol docs.
- `meltify-ts`: OpenSSH parsing, key generation, mnemonic and Nostr derivation.
- `brave-sync-ts`: Brave Sync client and password records.
