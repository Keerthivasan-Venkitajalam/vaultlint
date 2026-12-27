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
      thresholds: { statements: 88, branches: 78, functions: 93, lines: 89 },
    },
  },
});
