# Repository instructions for AI assistants

## Compatibility with the Android app

- Backup record formats, key derivation and protocol behavior must stay byte-compatible with the Android app in `vault-kotlin`. Treat its code and `docs/technical/` as the source of truth, and link to them instead of copying them here.
- Shared crypto must pass the Android golden vectors in `vault-kotlin/app/src/test/resources/golden/`. Record code that has no golden vectors must match values mirrored from the Android sources and tests, must be readable by this repository's Android-compatible readers, and must pass a real Android round trip before it writes backups for users. Never change `vault-kotlin` from this repository.

## Code comments

- Add concise explanatory comments for non-obvious code so a beginner can understand what the logic does and why. Cover intent, constraints, invariants, and non-trivial decisions without restating self-evident code. Keep comments accurate and update or remove them when the code changes.

## Documentation maintenance

Whenever a change modifies implemented behavior, user-visible flows, security properties, configuration, architecture, dependencies, tests that establish a contract, or known limitations, update the relevant documentation in the same change.

- Keep `docs/plan.md` accurate while the plan is in use: record changed decisions in its Decisions table, and mark milestones and risks as they are resolved.
- Add a new document under `docs/` and link it from `README.md` when no existing document fits the change.
- Keep source-location references, stated behavior, safeguards, limitations, and implementation status accurate.
- If no documentation update is necessary, explicitly state why in the final response.
