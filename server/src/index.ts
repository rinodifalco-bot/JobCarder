import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { runMigrations } from './migrate.js';

const cfg = loadConfig();
const db = createPool(cfg.databaseUrl);
const applied = await runMigrations(db);
if (applied.length) console.log(`Migrations applied: ${applied.join(', ')}`);
const app = await buildApp(db, cfg);
await app.listen({ port: cfg.port, host: '0.0.0.0' });

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    await app.close();
    await db.end();
    process.exit(0);
  });
}
