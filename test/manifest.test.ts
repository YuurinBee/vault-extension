/**
 * Manifest checks that guard security properties.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TIME_SOURCES } from '../src/backup/remote-readiness.js';

const manifest = JSON.parse(readFileSync(resolve(import.meta.dirname, '../extension/manifest.json'), 'utf8')) as {
  host_permissions?: string[];
};

describe('manifest', () => {
  it('grants host permission for every clock-check time source', () => {
    // Without it the worker cannot read the Date header, every source "fails",
    // and the check reports `time-unverifiable`, which lets backups through
    // with the clock unchecked. So a missing permission must fail here.
    expect(manifest.host_permissions).toEqual(expect.arrayContaining([...TIME_SOURCES]));
  });

  it('asks for named hosts only, never all URLs or a wildcard host or scheme', () => {
    for (const pattern of manifest.host_permissions ?? []) {
      expect(pattern).toMatch(/^https:\/\/[a-z0-9.-]+\//);
    }
  });
});
