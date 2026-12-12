/**
 * Create the first admin account (and, with --demo, a few made-up technicians and customers for trying it out).
 *   ADMIN_EMAIL=... ADMIN_PASSWORD=... ADMIN_NAME=... npm run seed [-- --demo]
 */
import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { runMigrations } from './migrate.js';
import { hashPassword } from './passwords.js';

const cfg = loadConfig();
const db = createPool(cfg.databaseUrl);
await runMigrations(db);

async function user(name: string, email: string, role: string, password: string, companies: string[]) {
  const r = await db.query(
    `INSERT INTO users (name, email, role, password_hash) VALUES ($1,$2,$3,$4) ON CONFLICT (email) DO NOTHING RETURNING id`,
    [name, email, role, await hashPassword(password)],
  );
  if (!r.rowCount) return console.log(`exists: ${email}`);
  for (const c of companies) await db.query('INSERT INTO user_companies VALUES ($1,$2) ON CONFLICT DO NOTHING', [r.rows[0].id, c]);
  console.log(`created ${role}: ${email}`);
}

const email = process.env.ADMIN_EMAIL;
const password = process.env.ADMIN_PASSWORD;
if (!email || !password || password.length < 10) {
  console.error('Set ADMIN_EMAIL and ADMIN_PASSWORD (at least 10 characters).');
  process.exit(1);
}
await user(process.env.ADMIN_NAME ?? 'Administrator', email, 'admin', password, ['lanlink', 'goconnect']);

if (process.argv.includes('--demo')) {
  const pw = 'demo-password-1';
  await user('Demo Office', 'office@demo.local', 'office', pw, ['lanlink', 'goconnect']);
  await user('Sipho Dlamini (demo)', 'sipho@demo.local', 'tech', pw, ['lanlink']);
  await user('Thabo Mokoena (demo)', 'thabo@demo.local', 'tech', pw, ['lanlink', 'goconnect']);
  await user('Ruan van Wyk (demo)', 'ruan@demo.local', 'tech', pw, ['goconnect']);
  for (const [co, name, addr] of [
    ['lanlink', 'Bayside Dental (demo)', '14 Marine Dr, Table View'],
    ['lanlink', 'Karoo Freight (demo)', 'Unit 7, Montague Gardens'],
    ['goconnect', 'Vineyard Guesthouse (demo)', 'Helshoogte Rd, Stellenbosch'],
  ]) {
    await db.query('INSERT INTO customers (company_id, name, address) VALUES ($1,$2,$3)', [co, name, addr]);
  }
  console.log(`demo users use password: ${pw}`);
}
await db.end();
