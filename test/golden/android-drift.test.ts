import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The golden vectors in `test/golden/android/` are a copy of `vault-kotlin`'s.
 * When a `vault-kotlin` checkout is available, they must still be identical to it,
 * so a regenerated Android set is noticed instead of silently testing a stale copy.
 * Without a checkout (CI) there is nothing to compare, so the test skips; the
 * vectors themselves are always present and always run.
 */
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const kotlinGolden = resolve(
  process.env.VAULT_KOTLIN_DIR ?? resolve(repoRoot, '../vault-kotlin'),
  'app/src/test/resources/golden',
);
const copyDir = resolve(repoRoot, 'test/golden/android');

describe.skipIf(!existsSync(kotlinGolden))('golden vectors copy', () => {
  it.each(['crypto-vectors.json', 'nip44.vectors.json', 'README.md'])(
    '%s matches vault-kotlin (run `node scripts/sync-golden.mjs` if not)',
    (name) => {
      expect(readFileSync(resolve(copyDir, name), 'utf8')).toBe(readFileSync(resolve(kotlinGolden, name), 'utf8'));
    },
  );
});
