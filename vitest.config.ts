import { defineConfig } from 'vitest/config';

// `vitest run --mode durable` runs the same tests with every database call going through the Cloudflare driver;
// `--mode cloud` runs the screen tests against Stockwell Cloud on this computer (Wrangler).
export default defineConfig(({ mode }) => ({
  test: {
    environment: 'node', testTimeout: 30000, hookTimeout: 60000,
    env: mode === 'durable' ? { STOCKWELL_SQL_DRIVER: 'durable-emulator' } : mode === 'cloud' ? { STOCKWELL_E2E_TARGET: 'cloud' } : {},
  },
}));
