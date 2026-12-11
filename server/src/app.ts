import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyJwt from '@fastify/jwt';
import fastifyStatic from '@fastify/static';
import { z, ZodError } from 'zod';
import type { Config } from './config.js';
import { tx, type Db } from './db.js';
import { cancelCard, createCard, HttpError, ragFor, sendCard, updateCard, type Actor } from './jobs.js';
import { hashPassword, verifyPassword } from './passwords.js';
import { handleSync, saveAttachment } from './sync.js';

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: Actor;
    user: Actor;
  }
}

const Role = z.enum(['admin', 'office', 'tech']);

const CardCreate = z.object({
  companyId: z.string(),
  kind: z.enum(['onsite', 'workshop']).optional(),
  customerId: z.string().uuid().nullish(),
  customerName: z.string().trim().min(1).max(200),
  siteAddress: z.string().max(500).nullish(),
  contactName: z.string().max(200).nullish(),
  contactPhone: z.string().max(50).nullish(),
  jobType: z.string().max(100).nullish(),
  description: z.string().trim().min(1).max(10000),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
  dueAt: z.string().datetime({ offset: true }).nullish(),
  assignedTo: z.string().uuid().nullish(),
  itemDescription: z.string().max(500).nullish(),
  itemSerial: z.string().max(100).nullish(),
  send: z.boolean().default(false),
});
const CardPatch = CardCreate.omit({ companyId: true, send: true, kind: true, customerId: true })
  .extend({ repairRoute: z.enum(['inhouse', 'outsourced']).nullish(), repairVendor: z.string().max(200).nullish() })
  .partial();

export async function buildApp(db: Db, cfg: Config) {
  const app = Fastify({ logger: process.env.NODE_ENV === 'test' ? false : { level: 'info' }, bodyLimit: 2 * 1024 * 1024 });
  await app.register(fastifyJwt, { secret: cfg.jwtSecret });
  app.addContentTypeParser(['image/jpeg', 'image/png', 'image/webp'], { parseAs: 'buffer', bodyLimit: 10 * 1024 * 1024 }, (_req, body, done) =>
    done(null, body),
  );

  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.message });
    if (err instanceof ZodError) return reply.status(400).send({ error: 'Invalid request', issues: err.issues });
    if ((err as any).statusCode && (err as any).statusCode < 500) return reply.status((err as any).statusCode).send({ error: err.message });
    app.log.error(err);
    return reply.status(500).send({ error: 'Server error' });
  });

  const auth = (...roles: Actor['role'][]) => async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      await req.jwtVerify();
    } catch {
      return reply.status(401).send({ error: 'Please sign in' });
    }
    const u = await db.query('SELECT active, role FROM users WHERE id = $1', [req.user.id]);
    if (!u.rows[0]?.active) return reply.status(401).send({ error: 'Account disabled' });
    if (roles.length && !roles.includes(u.rows[0].role)) return reply.status(403).send({ error: 'Not allowed' });
  };
  const office = auth('admin', 'office');
  const anyone = auth();

  // ---------- health and auth ----------
  app.get('/api/health', async () => {
    await db.query('SELECT 1');
    return { ok: true, time: new Date().toISOString() };
  });

  app.post('/api/auth/login', async (req, reply) => {
    const body = z.object({ email: z.string().email(), password: z.string().min(1) }).parse(req.body);
    const u = (await db.query('SELECT * FROM users WHERE lower(email) = lower($1)', [body.email])).rows[0];
    if (!u || !u.active || !(await verifyPassword(body.password, u.password_hash))) {
      return reply.status(401).send({ error: 'Email or password is wrong' });
    }
    const actor: Actor = { id: u.id, name: u.name, role: u.role };
    // Phones may be offline for days, so technician sessions last longer.
    const token = app.jwt.sign(actor, { expiresIn: u.role === 'tech' ? '60d' : '12h' });
    return { token, user: actor };
  });

  app.get('/api/me', { preHandler: anyone }, async (req) => {
    const u = (await db.query('SELECT id, name, email, role FROM users WHERE id = $1', [req.user.id])).rows[0];
    const cos = (await db.query('SELECT company_id FROM user_companies WHERE user_id = $1', [req.user.id])).rows.map((r) => r.company_id);
    return { ...u, companies: cos };
  });

  // ---------- reference data ----------
  app.get('/api/companies', { preHandler: anyone }, async () => (await db.query('SELECT id, name, job_prefix, brand_color FROM companies ORDER BY name')).rows);

  app.get('/api/users', { preHandler: office }, async () => {
    const r = await db.query(
      `SELECT u.id, u.name, u.email, u.phone, u.role, u.active,
         (SELECT array_agg(company_id ORDER BY company_id) FROM user_companies WHERE user_id = u.id) AS companies,
         (SELECT max(last_seen_at) FROM devices WHERE user_id = u.id) AS last_seen_at
       FROM users u ORDER BY u.active DESC, u.name`,
    );
    return r.rows;
  });

  app.post('/api/users', { preHandler: auth('admin') }, async (req) => {
    const b = z
      .object({ name: z.string().trim().min(1), email: z.string().email(), phone: z.string().optional(), role: Role, password: z.string().min(8), companies: z.array(z.string()).min(1) })
      .parse(req.body);
    return tx(db, async (q) => {
      const u = await q.query('INSERT INTO users (name, email, phone, role, password_hash) VALUES ($1,$2,$3,$4,$5) RETURNING id', [
        b.name, b.email, b.phone ?? null, b.role, await hashPassword(b.password),
      ]);
      for (const c of b.companies) await q.query('INSERT INTO user_companies (user_id, company_id) VALUES ($1,$2)', [u.rows[0].id, c]);
      return { id: u.rows[0].id };
    });
  });

  app.patch('/api/users/:id', { preHandler: auth('admin') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = z.object({ active: z.boolean().optional(), password: z.string().min(8).optional(), phone: z.string().optional() }).parse(req.body);
    if (b.active !== undefined) await db.query('UPDATE users SET active = $2 WHERE id = $1', [id, b.active]);
    if (b.password) await db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [id, await hashPassword(b.password)]);
    if (b.phone !== undefined) await db.query('UPDATE users SET phone = $2 WHERE id = $1', [id, b.phone]);
    return { ok: true };
  });

  app.get('/api/customers', { preHandler: office }, async (req) => {
    const { q = '', companyId } = req.query as { q?: string; companyId?: string };
    const r = await db.query(
      `SELECT * FROM customers WHERE ($1 = '' OR lower(name) LIKE '%' || lower($1) || '%') AND ($2::text IS NULL OR company_id = $2)
       ORDER BY name LIMIT 50`,
      [q, companyId ?? null],
    );
    return r.rows;
  });

  app.post('/api/customers', { preHandler: office }, async (req) => {
    const b = z
      .object({ companyId: z.string(), name: z.string().trim().min(1), contactName: z.string().nullish(), phone: z.string().nullish(), email: z.string().nullish(), address: z.string().nullish() })
      .parse(req.body);
    const r = await db.query('INSERT INTO customers (company_id, name, contact_name, phone, email, address) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', [
      b.companyId, b.name, b.contactName ?? null, b.phone ?? null, b.email ?? null, b.address ?? null,
    ]);
    return r.rows[0];
  });

  // ---------- job cards (office) ----------
  app.get('/api/cards', { preHandler: office }, async (req) => {
    const { companyId, status = 'open', q = '' } = req.query as { companyId?: string; status?: string; q?: string };
    const r = await db.query(
      `SELECT c.id, c.job_no, c.company_id, c.kind, c.customer_name, c.site_address, c.job_type, c.priority, c.status, c.due_at,
              c.sent_at, c.updated_at, c.assigned_to, u.name AS tech_name,
              (SELECT max(last_seen_at) FROM devices d WHERE d.user_id = c.assigned_to) AS tech_last_seen
       FROM job_cards c LEFT JOIN users u ON u.id = c.assigned_to
       WHERE ($1::text IS NULL OR c.company_id = $1)
         AND (CASE WHEN $2 = 'open' THEN c.status NOT IN ('signed', 'cancelled')
                   WHEN $2 = 'all' THEN true ELSE c.status = $2 END)
         AND ($3 = '' OR lower(c.job_no || ' ' || c.customer_name || ' ' || c.description || ' ' || COALESCE(u.name, '')) LIKE '%' || lower($3) || '%')
       ORDER BY c.due_at NULLS LAST LIMIT 500`,
      [companyId ?? null, status, q],
    );
    const now = new Date();
    return r.rows.map((c) => ({ ...c, ...ragFor(c, now) }));
  });

  app.get('/api/cards/:id', { preHandler: office }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const c = (
      await db.query(
        `SELECT c.*, u.name AS tech_name, cr.name AS created_by_name,
           (SELECT max(last_seen_at) FROM devices d WHERE d.user_id = c.assigned_to) AS tech_last_seen
         FROM job_cards c LEFT JOIN users u ON u.id = c.assigned_to LEFT JOIN users cr ON cr.id = c.created_by WHERE c.id = $1`,
        [id],
      )
    ).rows[0];
    if (!c) return reply.status(404).send({ error: 'Job card not found' });
    const [events, parts, notes, atts, receipts] = await Promise.all([
      db.query('SELECT e.id, e.kind, e.summary, e.client_time, e.server_time, u.name AS actor FROM job_events e LEFT JOIN users u ON u.id = e.actor_id WHERE job_id = $1 ORDER BY e.client_time DESC, e.id DESC', [id]),
      db.query('SELECT p.*, p.qty::float AS qty, u.name AS added_by_name FROM job_parts p LEFT JOIN users u ON u.id = p.added_by WHERE job_id = $1 AND removed_at IS NULL ORDER BY added_at', [id]),
      db.query('SELECT n.*, u.name AS author FROM job_notes n LEFT JOIN users u ON u.id = n.author_id WHERE job_id = $1 ORDER BY written_at', [id]),
      db.query('SELECT id, kind, tag, taken_at, received_at, size_bytes FROM attachments WHERE job_id = $1 ORDER BY taken_at', [id]),
      db.query('SELECT r.*, d.label, d.last_seen_at FROM card_receipts r JOIN devices d ON d.id = r.device_id WHERE r.job_id = $1', [id]),
    ]);
    return { ...c, ...ragFor(c), events: events.rows, parts: parts.rows, notes: notes.rows, attachments: atts.rows, receipts: receipts.rows };
  });

  app.post('/api/cards', { preHandler: office }, async (req) => {
    const b = CardCreate.parse(req.body);
    const id = await tx(db, (q) => createCard(q, req.user, b, b.send));
    return { id };
  });

  app.patch('/api/cards/:id', { preHandler: office }, async (req) => {
    const { id } = req.params as { id: string };
    const b = CardPatch.parse(req.body);
    await tx(db, (q) => updateCard(q, req.user, id, b));
    return { ok: true };
  });

  app.post('/api/cards/:id/send', { preHandler: office }, async (req) => {
    const { id } = req.params as { id: string };
    await tx(db, (q) => sendCard(q, req.user, id));
    return { ok: true };
  });

  app.post('/api/cards/:id/cancel', { preHandler: office }, async (req) => {
    const { id } = req.params as { id: string };
    const { reason = '' } = z.object({ reason: z.string().max(500).optional() }).parse(req.body ?? {});
    await tx(db, (q) => cancelCard(q, req.user, id, reason));
    return { ok: true };
  });

  app.get('/api/attachments/:id', { preHandler: anyone }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const a = (await db.query('SELECT a.*, c.assigned_to FROM attachments a JOIN job_cards c ON c.id = a.job_id WHERE a.id = $1', [id])).rows[0];
    if (!a) return reply.status(404).send({ error: 'Not found' });
    if (req.user.role === 'tech' && a.assigned_to !== req.user.id) return reply.status(403).send({ error: 'Not allowed' });
    reply.header('cache-control', 'private, max-age=31536000, immutable').type(a.mime);
    return reply.send(fs.createReadStream(path.join(cfg.dataDir, a.path)));
  });

  // ---------- dashboard ----------
  app.get('/api/dashboard', { preHandler: office }, async (req) => {
    const { companyId } = req.query as { companyId?: string };
    const cards = (
      await db.query(
        `SELECT c.id, c.job_no, c.company_id, c.customer_name, c.status, c.due_at, c.sent_at, c.assigned_to, u.name AS tech_name
         FROM job_cards c LEFT JOIN users u ON u.id = c.assigned_to
         WHERE c.status NOT IN ('draft', 'signed', 'cancelled') AND ($1::text IS NULL OR c.company_id = $1)`,
        [companyId ?? null],
      )
    ).rows.map((c) => ({ ...c, ...ragFor(c) }));
    const techs = (
      await db.query(
        `SELECT u.id, u.name, (SELECT max(last_seen_at) FROM devices WHERE user_id = u.id) AS last_seen_at
         FROM users u WHERE u.role = 'tech' AND u.active ORDER BY u.name`,
      )
    ).rows;
    const signedToday = (
      await db.query(`SELECT count(*)::int AS n FROM job_cards WHERE status = 'signed' AND signed_at >= date_trunc('day', now()) AND ($1::text IS NULL OR company_id = $1)`, [
        companyId ?? null,
      ])
    ).rows[0].n;
    return { cards, techs, signedToday };
  });

  // ---------- technician sync ----------
  app.post('/api/sync', { preHandler: anyone }, async (req) => handleSync(db, req.user, req.body, req.headers['user-agent']));

  app.put('/api/sync/attachments/:id', { preHandler: anyone }, async (req) => {
    const { id } = req.params as { id: string };
    const h = req.headers;
    const result = await saveAttachment(db, cfg.dataDir, req.user, (h['x-device-id'] as string) ?? null, id, String(h['content-type']).split(';')[0], req.body as Buffer, {
      jobId: h['x-job-id'],
      kind: h['x-kind'],
      tag: h['x-tag'] ? decodeURIComponent(String(h['x-tag'])) : undefined,
      takenAt: h['x-taken-at'],
    });
    return { result };
  });

  // ---------- web app ----------
  if (cfg.webDir && fs.existsSync(cfg.webDir)) {
    await app.register(fastifyStatic, { root: cfg.webDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.status(404).send({ error: 'Not found' });
      return reply.sendFile('index.html');
    });
  }

  return app;
}
