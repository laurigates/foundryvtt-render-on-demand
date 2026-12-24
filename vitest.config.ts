import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['tests/setup.ts'],
    coverage: {
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts'],
      // Just below today's level; raise them as tests are added.
      thresholds: { statements: 10, branches: 5, functions: 15, lines: 10 },
    },
  },
});
