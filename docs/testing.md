# Testing

## Running the tests

```bash
npm install
npm test              # everything
npm run test:golden   # only the Android golden-vector gate
npm run typecheck
```

### Prerequisites

- Node.js 20 or newer.
- Sibling checkouts of `vault-kotlin` and `meltify-ts` next to this repository:

  ```
  ZenTenApps/
    vault-extension/   (this repository)
    vault-kotlin/      (golden vectors)
    meltify-ts/        (run `npm ci && npm run build` once)
  ```

  `meltify-ts` is a `file:../meltify-ts` dependency for now, and the rounds check needs its `feat/kdf-rounds-bounds` branch checked out (until that is released), so its `dist/` must be built before `npm install` here. Its release tags can't be installed yet because they contain no built `dist/`. This changes to a git-tagged dependency once `meltify-ts` gains a `prepare` build script (see [plan](plan.md#7-milestones), M0).
- Set `VAULT_KOTLIN_DIR` if `vault-kotlin` is somewhere else.

## Golden-vector gate

`AGENTS.md` requires every piece of shared crypto to pass the Android golden vectors before it writes backups. The vectors are read **in place** from `vault-kotlin/app/src/test/resources/golden/` (see its `README.md` for field meanings), never copied, so a regenerated vector set is picked up on the next run. A missing checkout fails the run; it never skips.

| Test file | Library under test | What it proves |
| --- | --- | --- |
| `test/golden/ssh-chain.test.ts` | `meltify-ts`, through `src/crypto/ssh-key.ts` | Encrypted OpenSSH key → seed, 128-round work factor read, public key and `SHA256:` fingerprint; unencrypted keys and wrong passphrases rejected; keys declaring 16, 127, 8193 or 2^32−1 rounds rejected before bcrypt runs; seed ↔ 24 words in both directions; NIP-06 keys from the 24 words; marshal at 128 rounds round-trips |
| `test/golden/nip44.test.ts` | `src/crypto/nip44.ts` (wraps `nostr-tools`) | All official NIP-44 v2 vectors (conversation keys, padding, fixed-nonce encryption, long messages, every invalid case); Android's self-encryption smoke vector |

### Not covered yet

- `get_message_keys` is not asserted directly: nostr-tools does not export that step. The fixed-nonce `encrypt_decrypt` payloads depend on it, so a wrong derivation still fails them.
- The `vkbckp` backup seed and Brave Sync records have no Android vectors yet. They are M0 library work; see the [plan](plan.md#5-code-reuse).

## Key parsing policy

Extension code must parse OpenSSH keys with `parseVaultKey` from `src/crypto/ssh-key.ts`, never `parseEncryptedOpenSSHKey` directly. It applies Android's bcrypt band of 128–8192 rounds (`SshKeyCodec.kt`, decision D12). Keys outside it throw meltify's `UnsupportedKdfRoundsError`, which carries `declaredRounds` so the UI can explain the refusal. The check reads only the key header, so a key that declares an enormous round count is refused instantly instead of locking up bcrypt.

## NIP-44 message size

nostr-tools 2.23 accepts plaintexts over 65,535 bytes using a non-standard extended format. Android cannot read that format, and the official vectors reject it. Extension code must therefore call `src/crypto/nip44.ts`, which enforces the standard 1–65,535-byte range for both encryption and decryption, and never `nostr-tools/nip44` directly. A test documents the raw library behavior, so an upgrade that changes it is noticed.
