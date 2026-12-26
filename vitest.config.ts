import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['tests/setup.ts'],
    coverage: {
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts'],
      // Just below today's level (100%).
      thresholds: { statements: 95, branches: 95, functions: 95, lines: 95 },
    },
  },
});
