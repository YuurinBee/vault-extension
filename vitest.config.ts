import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Browser tests need a build and Chromium; they run with `npm run test:e2e`.
    exclude: ['test/e2e/**', 'node_modules/**'],
    // bcrypt_pbkdf at 128 rounds is deliberately slow; give it room on CI machines.
    testTimeout: 30_000,
    server: {
      deps: {
        // brave-sync-ts v1.0.5's generated protobuf files import siblings without a
        // `.js` extension, which Node's ESM resolver rejects. Letting Vite transform
        // the package resolves them, as esbuild does for the extension bundle.
        // Remove once the extension pins a release with upstream branch
        // fix/esm-proto-imports (see docs/testing.md).
        inline: ['brave-sync-ts'],
      },
    },
  },
});
