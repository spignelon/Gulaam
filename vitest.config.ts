import { configDefaults, defineConfig } from 'vitest/config';

// fixtures/** contains demo data for `npm run demo`, and runs/** its throwaway copy (with the tests Tirion writes
// there): neither is Gulaam's own test suite or product code.
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, 'fixtures/**', 'runs/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      reportsDirectory: 'coverage',
      include: ['src/**/*.ts'],
      exclude: ['tests/**', 'fixtures/**'],
    },
  },
});
