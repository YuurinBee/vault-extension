/**
 * The "prepare" step of a release, run by `semantic-release` (see
 * `.releaserc.json`) once it has decided the next version:
 *
 *   node scripts/release-package.mjs <version>
 *
 * 1. Writes the version into package.json and package-lock.json, so the build
 *    stamps it into the manifest and the repo records what was released.
 * 2. Builds `dist/vault-extension-<version>.zip` with the normal build.
 * 3. Writes `dist/vault-extension-<version>.zip.sha256` in `sha256sum` format, so
 *    testers can check a download with `sha256sum -c`.
 *
 * `semantic-release` then commits the two JSON files and attaches the zip and the
 * checksum to the GitHub Release.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const version = process.argv[2];

// Chrome accepts only dot-separated integers as a manifest version, so refuse
// anything else (for example a prerelease suffix) before touching any file.
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error('Usage: node scripts/release-package.mjs <MAJOR.MINOR.PATCH>');
  process.exit(2);
}

/** Rewrites a JSON file with `change` applied, keeping two-space indentation. */
async function updateJson(file, change) {
  const path = resolve(root, file);
  const data = JSON.parse(await readFile(path, 'utf8'));
  change(data);
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`);
}

await updateJson('package.json', (pkg) => {
  pkg.version = version;
});
// The lockfile repeats the version at its top and under the root package ("").
await updateJson('package-lock.json', (lock) => {
  lock.version = version;
  lock.packages[''].version = version;
});

// The build reads the version we just wrote and zips the result.
execFileSync(process.execPath, [resolve(root, 'scripts/build.mjs'), '--zip'], {
  cwd: root,
  stdio: 'inherit',
});

const zipName = `vault-extension-${version}.zip`;
const zip = await readFile(resolve(root, 'dist', zipName));
const sha256 = createHash('sha256').update(zip).digest('hex');
// Two spaces and the bare file name: the exact format `sha256sum -c` expects.
await writeFile(resolve(root, 'dist', `${zipName}.sha256`), `${sha256}  ${zipName}\n`);
console.log(`Packaged ${zipName} (sha256 ${sha256}).`);
