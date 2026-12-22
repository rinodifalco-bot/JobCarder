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
  await user('Piet Jacobs (demo)', 'driver@demo.local', 'driver', pw, ['lanlink', 'goconnect']);
  for (const [co, name, addr] of [
    ['lanlink', 'Bayside Dental (demo)', '14 Marine Dr, Table View'],
    ['lanlink', 'Karoo Freight (demo)', 'Unit 7, Montague Gardens'],
    ['goconnect', 'Vineyard Guesthouse (demo)', 'Helshoogte Rd, Stellenbosch'],
  ]) {
    const c = await db.query('INSERT INTO customers (company_id, name, address) VALUES ($1,$2,$3) RETURNING id', [co, name, addr]);
    await db.query(`INSERT INTO customer_sites (customer_id, name, address) VALUES ($1, 'Main site', $2)`, [c.rows[0].id, addr]);
  }
  const parts: [string, string, string, string, number][] = [
    ['CAT6-UTP', 'Cat6 UTP cable (demo)', 'Cable', 'm', 9.5], ['KJ-CAT6', 'Cat6 keystone jack (demo)', 'Connectors', 'each', 38],
    ['RJ45-6', 'RJ45 plug Cat6 (demo)', 'Connectors', 'each', 6], ['FP-1', 'Faceplate single (demo)', 'Faceplates', 'each', 25],
    ['SB-1', 'Surface box (demo)', 'Faceplates', 'each', 22], ['PL-1M', 'Patch lead 1 m (demo)', 'Cable', 'each', 35],
  ];
  const ids: Record<string, string> = {};
  for (const [code, name, cat, unit, price] of parts) {
    const r = await db.query('INSERT INTO parts (code, name, category, unit, sell_price) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id', [code, name, cat, unit, price]);
    if (r.rowCount) ids[code] = r.rows[0].id;
  }
  if (Object.keys(ids).length === parts.length) {
    const k = await db.query(`INSERT INTO job_kits (name) VALUES ('Network point, Cat6 (demo)') RETURNING id`);
    for (const [code, qty] of [['CAT6-UTP', 30], ['KJ-CAT6', 2], ['FP-1', 1], ['SB-1', 1], ['PL-1M', 1]] as const) {
      await db.query('INSERT INTO job_kit_items (kit_id, part_id, qty) VALUES ($1,$2,$3)', [k.rows[0].id, ids[code], qty]);
    }
  }
  console.log(`demo users use password: ${pw}`);
}
await db.end();
