# Repository instructions for AI assistants

## Compatibility with the Android app

- Backup record formats, key derivation and protocol behavior must stay byte-compatible with the Android app in `vault-kotlin`. Treat its code and `docs/technical/` as the source of truth, and link to them instead of copying them here. The one exception is the golden vectors: a committed copy lives in `test/golden/android/` so CI needs no Android checkout.
- Shared crypto must pass the Android golden vectors (`vault-kotlin/app/src/test/resources/golden/`, copied to `test/golden/android/`). Refresh the copy only with `node scripts/sync-golden.mjs`, never by hand; `test/golden/android/SOURCE.json` records the Android commit it came from. Record code that has no golden vectors must match values mirrored from the Android sources and tests, must be readable by this repository's Android-compatible readers, and must pass a real Android round trip before it writes backups for users. Never change `vault-kotlin` from this repository.

## Commit messages and releases

- Write every commit subject as a Conventional Commit: `type(scope): description`, with `!` before the colon for a breaking change. Types: `feat`, `fix`, `perf`, `docs`, `chore`, `test`, `refactor`, `ci`, `build`, `style`, `revert`. A push to `main` releases automatically from these subjects, so the type decides the version; see [Releasing](docs/architecture.md#releasing).
- Never edit the version in `package.json` or `package-lock.json` by hand, and never create `v*` tags by hand (the baseline `v0.0.1` and a later `v1.0.0` are the only exceptions): the release workflow owns them.

## Code comments

- Add concise explanatory comments for non-obvious code so a beginner can understand what the logic does and why. Cover intent, constraints, invariants, and non-trivial decisions without restating self-evident code. Keep comments accurate and update or remove them when the code changes.

## Documentation maintenance

Whenever a change modifies implemented behavior, user-visible flows, security properties, configuration, architecture, dependencies, tests that establish a contract, or known limitations, update the relevant documentation in the same change.

- Keep `docs/plan.md` accurate while the plan is in use: record changed decisions in its Decisions table, and mark milestones and risks as they are resolved.
- Add a new document under `docs/` and link it from `README.md` when no existing document fits the change.
- Keep source-location references, stated behavior, safeguards, limitations, and implementation status accurate.
- If no documentation update is necessary, explicitly state why in the final response.
