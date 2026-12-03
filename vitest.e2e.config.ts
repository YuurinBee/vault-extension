import { defineConfig } from 'vitest/config';

/**
 * End-to-end tests: load the built extension (`dist/extension`, made by
 * `npm run build`) into Playwright's Chromium and drive it. Run with
 * `npm run test:e2e`; see docs/testing.md for the one-time browser download.
 */
export default defineConfig({
  test: {
    include: ['test/e2e/**/*.test.ts'],
    // Each test launches a browser and some unlock with bcrypt; one file at a time.
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
    // Unlocking runs bcrypt (128 rounds) in the worker, which can take several
    // seconds; the 1 s default would fail before the UI updates.
    expect: { poll: { timeout: 30_000 } },
    server: {
      deps: {
        // Some tests import constants from modules that reach brave-sync-ts;
        // same workaround and removal condition as in vitest.config.ts.
        inline: ['brave-sync-ts'],
      },
    },
  },
});
