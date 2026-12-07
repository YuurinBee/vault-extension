/**
 * Copies the Android golden vectors from a `vault-kotlin` checkout into
 * `test/golden/android/`, and records which Android commit they came from.
 *
 *   node scripts/sync-golden.mjs           copy the files and write SOURCE.json
 *   node scripts/sync-golden.mjs --check   change nothing; exit 1 if the copy differs
 *
 * The checkout is `$VAULT_KOTLIN_DIR`, or the sibling folder `../vault-kotlin`.
 * `vault-kotlin` stays the source of truth: never edit the copy by hand, and never
 * change `vault-kotlin` from this repository (this script only reads it).
 */
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const kotlinDir = resolve(process.env.VAULT_KOTLIN_DIR ?? resolve(root, '../vault-kotlin'));
const sourceRel = 'app/src/test/resources/golden';
const sourceDir = join(kotlinDir, sourceRel);
const targetDir = resolve(root, 'test/golden/android');
const files = ['crypto-vectors.json', 'nip44.vectors.json', 'README.md'];
const check = process.argv.includes('--check');

let differs = false;
for (const name of files) {
  const source = await readFile(join(sourceDir, name)).catch(() => {
    console.error(`Not found: ${join(sourceDir, name)}. Clone vault-kotlin next to this repository or set VAULT_KOTLIN_DIR.`);
    process.exit(2);
  });
  const copy = await readFile(join(targetDir, name)).catch(() => null);
  if (copy === null || !source.equals(copy)) {
    differs = true;
    console.log(`${check ? 'differs' : 'updated'}: ${name}`);
    if (!check) {
      await mkdir(targetDir, { recursive: true });
      await copyFile(join(sourceDir, name), join(targetDir, name));
    }
  }
}

if (check) {
  if (differs) {
    console.error('test/golden/android differs from vault-kotlin. Run: node scripts/sync-golden.mjs');
    process.exit(1);
  }
  console.log('test/golden/android matches vault-kotlin.');
} else {
  // The last Android commit that touched the golden folder says which version of
  // the vectors this is, so a reviewer can find it in vault-kotlin's history.
  const [commit, date] = execFileSync('git', ['-C', kotlinDir, 'log', '-1', '--format=%H %cs', '--', sourceRel], {
    encoding: 'utf8',
  })
    .trim()
    .split(' ');
  const record = { source: `vault-kotlin/${sourceRel}`, commit, commitDate: date, files };
  await writeFile(join(targetDir, 'SOURCE.json'), `${JSON.stringify(record, null, 2)}\n`);
  console.log(differs ? `Synced from vault-kotlin ${commit.slice(0, 7)} (${date}).` : 'Already up to date.');
}
