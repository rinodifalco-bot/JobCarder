import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { createPool, type Db } from '../src/db.js';
import { runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/passwords.js';

process.env.NODE_ENV = 'test';
const BASE = process.env.TEST_DATABASE_BASE ?? 'postgres://postgres:postgres@localhost:5432';

/** A fresh database + app per test file. */
export async function setup(cfg: { googleMapsKey?: string; anthropicKey?: string } = {}) {
  const name = `jobcarder_t_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const admin = new pg.Client({ connectionString: `${BASE}/postgres` });
  await admin.connect();
  // Test files run in parallel; CREATE DATABASE fails if another one is copying template1 at the same moment.
  for (let i = 0; ; i++) {
    try {
      await admin.query(`CREATE DATABASE ${name}`);
      break;
    } catch (err: any) {
      if (i >= 10 || err?.code !== '55006') throw err;
      await new Promise((r) => setTimeout(r, 100 + Math.random() * 300));
    }
  }
  await admin.end();
  const db: Db = createPool(`${BASE}/${name}`);
  await runMigrations(db);
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jobcarder-'));
  const app = await buildApp(db, { port: 0, databaseUrl: '', jwtSecret: 'test-secret-test-secret-test-secret', dataDir, webDir: null, publicUrl: '', ...cfg });

  const users: Record<string, { id: string; token: string }> = {};
  async function addUser(key: string, role: 'admin' | 'office' | 'tech', companies = ['lanlink', 'goconnect']) {
    const email = `${key}@test.local`;
    const r = await db.query('INSERT INTO users (name, email, role, password_hash) VALUES ($1,$2,$3,$4) RETURNING id', [
      key[0].toUpperCase() + key.slice(1), email, role, await hashPassword('password123'),
    ]);
    for (const c of companies) await db.query('INSERT INTO user_companies VALUES ($1,$2)', [r.rows[0].id, c]);
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'password123' } });
    users[key] = { id: r.rows[0].id, token: login.json().token };
    return users[key];
  }

  async function call(who: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}) {
    const res = await app.inject({ method, url, payload: payload as any, headers: { authorization: `Bearer ${users[who].token}`, ...headers } });
    return { status: res.statusCode, body: res.body ? safeJson(res.body) : null };
  }

  async function teardown() {
    await app.close();
    await db.end();
    const a = new pg.Client({ connectionString: `${BASE}/postgres` });
    await a.connect();
    await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await a.end();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
  return { app, db, users, addUser, call, teardown, dataDir };
}

function safeJson(s: string) {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

/** A simulated technician phone: holds cards, an outbox, and a cursor, like the real PWA will. */
export class FakePhone {
  deviceId = randomUUID();
  cursor = 0;
  cards = new Map<string, any>();
  outbox: any[] = [];
  pendingReceipts: { jobId: string; version: number }[] = [];
  constructor(private call: (w: string, m: any, u: string, p?: unknown) => Promise<any>, private who: string) {}

  queue(jobId: string, op: any, clientTime = new Date()) {
    const env = { opId: randomUUID(), jobId, clientTime: clientTime.toISOString(), op };
    this.outbox.push(env);
    return env;
  }

  async sync() {
    const res = await this.call(this.who, 'POST', '/api/sync', {
      deviceId: this.deviceId, cursor: this.cursor, ops: this.outbox, receipts: this.pendingReceipts,
    });
    if (res.status !== 200) throw new Error(`sync failed ${res.status}: ${JSON.stringify(res.body)}`);
    const b = res.body;
    const keep = new Set(b.results.filter((r: any) => r.outcome === 'retry').map((r: any) => r.opId));
    this.outbox = this.outbox.filter((o) => keep.has(o.opId));
    this.pendingReceipts = [];
    for (const c of b.cards) {
      this.cards.set(c.id, c);
      this.pendingReceipts.push({ jobId: c.id, version: c.version });
    }
    for (const id of b.removed) this.cards.delete(id);
    this.cursor = b.cursor;
    return b;
  }

  /** Sync until the server has nothing more and receipts are delivered. */
  async syncAll() {
    let last;
    for (let i = 0; i < 20; i++) {
      last = await this.sync();
      if (!last.hasMore && !this.pendingReceipts.length && !this.outbox.length) break;
    }
    return last;
  }
}
