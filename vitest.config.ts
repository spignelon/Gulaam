import { defineConfig } from 'vitest/config';

// fixtures/** contains demo data for `npm run demo`, not product code.
export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      reportsDirectory: 'coverage',
      include: ['src/**/*.ts'],
      exclude: ['tests/**', 'fixtures/**'],
    },
  },
});
