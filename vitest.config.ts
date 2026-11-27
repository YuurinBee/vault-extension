import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // bcrypt_pbkdf at 128 rounds is deliberately slow; give it room on CI machines.
    testTimeout: 30_000,
  },
});
