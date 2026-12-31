import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // Test against the metrics source, so a stale dist/ can never hide a change.
    alias: {
      '@deadlock-tracker/metrics': fileURLToPath(
        new URL('./packages/metrics/src/index.ts', import.meta.url),
      ),
    },
  },
  test: {
    include: ['packages/**/*.test.ts', 'apps/**/*.test.{ts,tsx}'],
  },
});
