import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.js', '{shared,server}/**/*.test.js'],
    exclude: ['**/node_modules/**', 'tests/e2e/**', 'tests/load/**'],
    environment: 'node',
    testTimeout: 20000,
    // Integration tests share one PostgreSQL test database, so files run one at a time.
    fileParallelism: false,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['shared/**/*.js', 'server/src/**/*.js'],
    },
  },
});
