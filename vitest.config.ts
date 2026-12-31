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
  // Load packages by the same rules as Node. Otherwise our code gets the development build of
  // graphql while Yoga gets the normal one, and Yoga does not recognise our errors.
  ssr: { resolve: { conditions: ['node', 'module-sync'] } },
  test: {
    include: ['packages/**/*.test.ts', 'apps/**/*.test.{ts,tsx}'],
  },
});
