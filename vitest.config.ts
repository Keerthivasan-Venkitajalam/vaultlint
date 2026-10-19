import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      reporter: ['text-summary', 'lcov'],
      // Ratchet: raise these when coverage improves; never lower them.
      thresholds: { statements: 84, branches: 75, functions: 90, lines: 84 },
    },
  },
});
