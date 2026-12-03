import { defineConfig } from 'vitest/config';

// `vitest run --mode durable` runs the same tests with every database call going through the Cloudflare driver.
export default defineConfig(({ mode }) => ({
  test: {
    environment: 'node', testTimeout: 30000, hookTimeout: 60000,
    env: mode === 'durable' ? { STOCKWELL_SQL_DRIVER: 'durable-emulator' } : {},
  },
}));
