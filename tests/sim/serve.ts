// Starts Stockwell Cloud on this computer (Wrangler), plays the simulated month into it, and keeps it running, so
// people (or test agents) can use the screens on a month of real-looking books. Never touches a live deployment.
// Run: npm run build:ui && npx tsx tests/sim/serve.ts     (prints the address and the logins; Ctrl+C stops it)
import { execSync } from 'node:child_process';

process.env.STOCKWELL_E2E_TARGET = 'cloud';
const { startServer, CLOUD_OWNER } = await import('../e2e/server');
const srv = await startServer({ name: 'sim-serve', company: 'Shree Jagannath Distributors' });
try {
  execSync('npx vitest run --mode cloud tests/sim', { env: { ...process.env, SIM_BASE: srv.base }, stdio: 'inherit' });
} catch { console.log('(some month checks failed; the books are still there to look at)'); }
console.log(`\nREADY ${srv.base}`);
console.log(`Logins: Owner ${CLOUD_OWNER.name} / ${CLOUD_OWNER.password}; Manager Mina / manager-pass-1; Billing operators Ravi / ravi-pass-1, Sonu / sonu-pass-1, Pinky / pinky-pass-1`);
const stop = async () => { await srv.close(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
