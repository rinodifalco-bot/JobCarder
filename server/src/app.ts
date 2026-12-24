import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyJwt from '@fastify/jwt';
import fastifyStatic from '@fastify/static';
import { z, ZodError } from 'zod';
import { registerAddress } from './address.js';
import { CONTACT_JOINS, CONTACTS, registerUpdates } from './updates.js';
import type { Config } from './config.js';
import { tx, type Db } from './db.js';
import { addEvent, cancelCard, createCard, HttpError, lockCard, markDoneInOffice, notify, onPhone, ragFor, sendCard, updateCard, type Actor } from './jobs.js';
import { hashPassword, verifyPassword } from './passwords.js';
import { handleSync, saveAttachment } from './sync.js';
import { registerOffice } from './office.js';
import { registerSettings } from './settings.js';
import { registerWorkshop } from './workshop.js';
import { registerReports } from './reports.js';
import { registerLists } from './lists.js';
import { registerCosting } from './costing.js';
import { registerBible } from './bible.js';
import { registerBench } from './bench.js';
import { cancelOpenDeliveries, ITEM_PHOTOS, registerDeliveries } from './deliveries.js';
import { registerStock } from './stock.js';
import { registerInvoices } from './invoices.js';
import { registerReader } from './reader.js';
import { registerAudit, writeAudit } from './audit.js';
import { ALL_PERMISSIONS, effective, PERMISSIONS, PRESETS, type Guards, type Permission } from './perms.js';

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: Actor;
    user: Actor;
  }
}

const Role = z.enum(['admin', 'office', 'tech', 'driver']);
const Perms = z.array(z.enum(ALL_PERMISSIONS as [Permission, ...Permission[]])).nullable();

declare module 'fastify' {
  interface FastifyRequest {
    perms?: Permission[];
  }
}

const CardCreate = z.object({
  companyId: z.string(),
  kind: z.enum(['onsite', 'workshop']).optional(),
  customerId: z.string().uuid().nullish(),
  siteId: z.string().uuid().nullish(),
  customerName: z.string().trim().min(1).max(200),
  siteAddress: z.string().max(500).nullish(),
  contactName: z.string().max(200).nullish(),
  contactPhone: z.string().max(50).nullish(),
  contactEmail: z.string().trim().max(200).nullish(),
  jobType: z.string().max(100).nullish(),
  description: z.string().trim().min(1).max(10000),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
  dueAt: z.string().datetime({ offset: true }).nullish(),
  assignedTo: z.string().uuid().nullish(),
  itemDescription: z.string().max(500).nullish(),
  itemSerial: z.string().max(100).nullish(),
  itemMake: z.string().max(100).nullish(),
  itemModel: z.string().max(100).nullish(),
  itemAccessories: z.string().max(500).nullish(),
  itemCondition: z.string().max(1000).nullish(),
  itemPassword: z.string().max(200).nullish(),
  underWarranty: z.boolean().nullish(),
  warrantyNotes: z.string().max(500).nullish(),
  send: z.boolean().default(false),
});
const CardPatch = CardCreate.omit({ companyId: true, send: true, kind: true, customerId: true })
  .extend({ faultFound: z.string().max(5000).nullish(), resolution: z.string().max(5000).nullish(), repairRoute: z.enum(['inhouse', 'outsourced']).nullish(), repairVendor: z.string().max(200).nullish(), vendorRef: z.string().max(100).nullish() })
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
    if (req.user.scope === 'storeroom' && !req.routeOptions.url?.startsWith('/api/stock/')) return reply.status(403).send({ error: 'The storeroom screen can only be used for stock' });
    const u = (await db.query('SELECT active, role, name, permissions FROM users WHERE id = $1', [req.user.id])).rows[0];
    if (!u?.active) return reply.status(401).send({ error: 'Account disabled' });
    // The database, not the token, says what someone is now (an admin may have changed it).
    req.user = { id: req.user.id, name: u.name, role: u.role };
    req.perms = effective(u.role, u.permissions);
    if (roles.length && !roles.includes(u.role)) return reply.status(403).send({ error: 'Not allowed' });
  };
  const office = auth('admin', 'office');
  const anyone = auth();
  const crew = auth('admin', 'office', 'tech');
  const can = (perm: Permission) => async (req: FastifyRequest, reply: FastifyReply) => {
    await office(req, reply);
    if (reply.sent) return;
    if (!req.perms?.includes(perm)) return reply.status(403).send({ error: `You don't have permission to: ${PERMISSIONS[perm].toLowerCase()}` });
  };
  const canAny = (...perms: Permission[]) => async (req: FastifyRequest, reply: FastifyReply) => {
    await office(req, reply);
    if (reply.sent) return;
    if (!perms.some((p) => req.perms?.includes(p))) return reply.status(403).send({ error: 'You don\'t have permission for this' });
  };
  const guards: Guards = { anyone, crew, office, can, canAny };

  registerAudit(app, db);

  // Changes to a deleted card are refused (restore it first). Deliveries have their own routes.
  app.addHook('preHandler', async (req, reply) => {
    const url = req.routeOptions?.url ?? '';
    if (req.method === 'GET' || !url.startsWith('/api/cards/:id') || url === '/api/cards/:id/restore') return;
    const id = (req.params as { id?: string }).id;
    const r = await db.query('SELECT deleted_at, kind FROM job_cards WHERE id::text = $1', [id]);
    if (r.rows[0]?.kind === 'delivery') return reply.status(400).send({ error: 'This is a delivery. Change it on the Deliveries page.' });
    if (r.rows[0]?.deleted_at && req.method !== 'DELETE') return reply.status(400).send({ error: 'This job card was deleted. Restore it first.' });
  });

  // ---------- health and auth ----------
  app.get('/api/health', async () => {
    await db.query('SELECT 1');
    return { ok: true, time: new Date().toISOString() };
  });

  app.post('/api/auth/login', async (req, reply) => {
    const body = z.object({ email: z.string().email(), password: z.string().min(1) }).parse(req.body);
    const u = (await db.query('SELECT * FROM users WHERE lower(email) = lower($1)', [body.email])).rows[0];
    if (!u || !u.active || !(await verifyPassword(body.password, u.password_hash))) {
      await writeAudit(db, {
        userId: u?.id, userName: u?.name, action: 'login.failed', entity: 'user', entityId: u?.id, label: body.email,
        summary: u && !u.active ? 'Sign-in refused: account disabled' : 'Sign-in failed: wrong email or password', ip: req.ip, status: 401,
      });
      return reply.status(401).send({ error: 'Email or password is wrong' });
    }
    const actor: Actor = { id: u.id, name: u.name, role: u.role };
    await writeAudit(db, { userId: u.id, userName: u.name, action: 'login', entity: 'user', entityId: u.id, label: u.email, summary: 'Signed in', ip: req.ip, status: 200 });
    // Phones may be offline for days, so technician sessions last longer.
    const token = app.jwt.sign(actor, { expiresIn: onPhone(u.role) ? '60d' : '12h' });
    return { token, user: actor };
  });

  app.get('/api/me', { preHandler: anyone }, async (req) => {
    const u = (await db.query('SELECT id, name, email, role, title FROM users WHERE id = $1', [req.user.id])).rows[0];
    const cos = (await db.query('SELECT company_id FROM user_companies WHERE user_id = $1', [req.user.id])).rows.map((r) => r.company_id);
    return { ...u, companies: cos, permissions: req.perms ?? [] };
  });

  app.get('/api/permissions', { preHandler: office }, async () => ({ permissions: PERMISSIONS, presets: PRESETS, roleDefaults: { admin: ALL_PERMISSIONS, office: effective('office', null) } }));

  // ---------- reference data ----------

  app.get('/api/users', { preHandler: office }, async () => {
    const r = await db.query(
      `SELECT u.id, u.name, u.email, u.phone, u.role, u.active, u.title, u.permissions, u.labour_rate_id, (u.pin_hash IS NOT NULL) AS has_pin,
         (SELECT array_agg(company_id ORDER BY company_id) FROM user_companies WHERE user_id = u.id) AS companies,
         (SELECT max(last_seen_at) FROM devices WHERE user_id = u.id) AS last_seen_at
       FROM users u ORDER BY u.active DESC, u.name`,
    );
    return r.rows.map((u) => ({ ...u, custom: u.permissions !== null, permissions: effective(u.role, u.permissions) }));
  });

  const UserBody = z.object({
    name: z.string().trim().min(1).max(200),
    email: z.string().email(),
    phone: z.string().max(50).nullish(),
    role: Role,
    title: z.string().max(100).nullish(),
    permissions: Perms.optional(),
    labourRateId: z.string().uuid().nullish(),
    password: z.string().min(8),
    companies: z.array(z.string()).min(1),
  });

  app.post('/api/users', { preHandler: can('users.manage') }, async (req) => {
    const b = UserBody.parse(req.body);
    if (b.role === 'admin' && req.user.role !== 'admin') throw new HttpError(403, 'Only an administrator can add another administrator');
    return tx(db, async (q) => {
      const dup = await q.query('SELECT 1 FROM users WHERE lower(email) = lower($1)', [b.email]);
      if (dup.rowCount) throw new HttpError(409, 'Someone already uses that email address');
      const u = await q.query('INSERT INTO users (name, email, phone, role, title, permissions, labour_rate_id, password_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id', [
        b.name, b.email, b.phone ?? null, b.role, b.title ?? null, b.role === 'office' ? b.permissions ?? null : null, b.labourRateId ?? null, await hashPassword(b.password),
      ]);
      for (const c of b.companies) await q.query('INSERT INTO user_companies (user_id, company_id) VALUES ($1,$2)', [u.rows[0].id, c]);
      return { id: u.rows[0].id };
    });
  });

  app.patch('/api/users/:id', { preHandler: can('users.manage') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = UserBody.omit({ password: true }).partial().extend({ active: z.boolean().optional(), password: z.string().min(8).optional() }).parse(req.body);
    await tx(db, async (q) => {
      const cur = (await q.query('SELECT * FROM users WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!cur) throw new HttpError(404, 'Person not found');
      const touchesAdmin = cur.role === 'admin' || b.role === 'admin';
      if (touchesAdmin && req.user.role !== 'admin' && (b.role !== undefined || b.active !== undefined || b.password || b.email)) {
        throw new HttpError(403, 'Only an administrator can change an administrator');
      }
      if (id === req.user.id && (b.active === false || (b.role && b.role !== cur.role))) {
        throw new HttpError(400, "You can't disable yourself or change your own role");
      }
      if (cur.role === 'admin' && (b.active === false || (b.role && b.role !== 'admin'))) {
        const n = await q.query(`SELECT count(*)::int AS n FROM users WHERE role = 'admin' AND active AND id <> $1`, [id]);
        if (!n.rows[0].n) throw new HttpError(400, 'There must always be at least one active administrator');
      }
      if (b.email && b.email.toLowerCase() !== String(cur.email).toLowerCase()) {
        const dup = await q.query('SELECT 1 FROM users WHERE lower(email) = lower($1) AND id <> $2', [b.email, id]);
        if (dup.rowCount) throw new HttpError(409, 'Someone already uses that email address');
      }
      const role = b.role ?? cur.role;
      const sets: Record<string, unknown> = {};
      for (const k of ['name', 'email', 'phone', 'title', 'active'] as const) if (b[k] !== undefined) sets[k] = b[k] ?? null;
      if (b.role !== undefined) sets.role = b.role;
      if (b.labourRateId !== undefined) sets.labour_rate_id = b.labourRateId ?? null;
      if (b.permissions !== undefined || (b.role && b.role !== 'office')) sets.permissions = role === 'office' ? b.permissions ?? null : null;
      if (b.password) sets.password_hash = await hashPassword(b.password);
      const keys = Object.keys(sets);
      if (keys.length) {
        await q.query(`UPDATE users SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => sets[k])]);
      }
      if (b.companies) {
        await q.query('DELETE FROM user_companies WHERE user_id = $1', [id]);
        for (const c of b.companies) await q.query('INSERT INTO user_companies (user_id, company_id) VALUES ($1,$2)', [id, c]);
        req.auditNote = { changes: { companies: { to: b.companies.join(', ') } } };
      }
    });
    return { ok: true };
  });

  // ---------- audit log ----------
  app.get('/api/audit', { preHandler: can('audit.view') }, async (req) => {
    const p = z
      .object({
        q: z.string().default(''),
        userId: z.string().uuid().optional(),
        entity: z.string().optional(),
        entityId: z.string().optional(),
        action: z.string().optional(),
        from: z.string().optional(),
        to: z.string().optional(),
        before: z.coerce.number().int().optional(),
        limit: z.coerce.number().int().min(1).max(500).default(100),
      })
      .parse(req.query);
    const r = await db.query(
      `SELECT id, at, user_id, user_name, action, entity, entity_id, label, summary, changes, ip, status FROM audit_log
       WHERE ($1 = '' OR lower(COALESCE(user_name,'') || ' ' || summary || ' ' || COALESCE(label,'') || ' ' || action || ' ' || COALESCE(changes::text,'')) LIKE '%' || lower($1) || '%')
         AND ($2::uuid IS NULL OR user_id = $2) AND ($3::text IS NULL OR entity = $3) AND ($4::text IS NULL OR entity_id = $4)
         AND ($5::text IS NULL OR action LIKE $5 || '%') AND ($6::timestamptz IS NULL OR at >= $6) AND ($7::timestamptz IS NULL OR at < $7)
         AND ($8::bigint IS NULL OR id < $8)
       ORDER BY id DESC LIMIT $9`,
      [p.q, p.userId ?? null, p.entity ?? null, p.entityId ?? null, p.action ?? null, p.from || null, p.to || null, p.before ?? null, p.limit],
    );
    return { entries: r.rows, next: r.rows.length === p.limit ? r.rows[r.rows.length - 1].id : null };
  });

  // ---------- job cards (office) ----------
  app.get('/api/cards', { preHandler: office }, async (req) => {
    const { companyId, status = 'open', q = '', kind } = req.query as { companyId?: string; status?: string; q?: string; kind?: string };
    const r = await db.query(
      `SELECT c.id, c.job_no, c.company_id, c.kind, c.customer_name, c.site_address, c.job_type, c.priority, c.status, c.due_at,
              c.sent_at, c.updated_at, c.assigned_to, u.name AS tech_name, c.workshop_status, c.ready_at, c.sent_out_at, c.item_make, c.item_model,
              c.item_description, c.repair_vendor, c.booked_in_at, c.under_warranty,
              c.customer_updated_at, c.vendor_due, c.vendor_followup, c.vendor_status, co.update_after_days,
              (SELECT max(last_seen_at) FROM devices d WHERE d.user_id = c.assigned_to) AS tech_last_seen
       FROM job_cards c JOIN companies co ON co.id = c.company_id LEFT JOIN users u ON u.id = c.assigned_to
       WHERE c.deleted_at IS NULL AND ($1::text IS NULL OR c.company_id = $1)
         AND (CASE WHEN $2 = 'open' THEN c.status NOT IN ('signed', 'cancelled')
                   WHEN $2 = 'all' THEN true ELSE c.status = $2 END)
         AND c.kind <> 'delivery' AND ($4::text IS NULL OR c.kind = $4)
         AND ($3 = '' OR lower(c.job_no || ' ' || c.customer_name || ' ' || c.description || ' ' || COALESCE(u.name, '')) LIKE '%' || lower($3) || '%')
       ORDER BY c.due_at NULLS LAST LIMIT 500`,
      [companyId ?? null, status, q, kind ?? null],
    );
    const now = new Date();
    return r.rows.map((c) => ({ ...c, ...ragFor(c, now) }));
  });

  app.get('/api/cards/:id', { preHandler: office }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const c = (
      await db.query(
        `SELECT c.*, u.name AS tech_name, cr.name AS created_by_name, db.name AS deleted_by_name, ${CONTACTS},
           (SELECT max(last_seen_at) FROM devices d WHERE d.user_id = c.assigned_to) AS tech_last_seen
         FROM job_cards c LEFT JOIN users u ON u.id = c.assigned_to LEFT JOIN users cr ON cr.id = c.created_by
         LEFT JOIN users db ON db.id = c.deleted_by ${CONTACT_JOINS} WHERE c.id = $1`,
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

  app.post('/api/cards', { preHandler: can('cards.create') }, async (req) => {
    const b = CardCreate.parse(req.body);
    const id = await tx(db, (q) => createCard(q, req.user, b, b.send));
    return { id };
  });

  app.patch('/api/cards/:id', { preHandler: can('cards.edit') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = CardPatch.parse(req.body);
    await tx(db, (q) => updateCard(q, req.user, id, b));
    return { ok: true };
  });

  app.post('/api/cards/:id/send', { preHandler: can('cards.send') }, async (req) => {
    const { id } = req.params as { id: string };
    await tx(db, (q) => sendCard(q, req.user, id));
    return { ok: true };
  });

  app.post('/api/cards/:id/done', { preHandler: can('cards.edit') }, async (req) => {
    const { id } = req.params as { id: string };
    const { note = '' } = z.object({ note: z.string().max(500).optional() }).parse(req.body ?? {});
    await tx(db, (q) => markDoneInOffice(q, req.user, id, note.trim()));
    if (note.trim()) req.auditNote = { changes: { note: { to: note.trim() } } };
    return { ok: true };
  });

  app.post('/api/cards/:id/cancel', { preHandler: can('cards.cancel') }, async (req) => {
    const { id } = req.params as { id: string };
    const { reason = '' } = z.object({ reason: z.string().max(500).optional() }).parse(req.body ?? {});
    await tx(db, async (q) => {
      await cancelCard(q, req.user, id, reason);
      await cancelOpenDeliveries(q, req.user, id, 'the job was cancelled');
    });
    if (reason) req.auditNote = { changes: { reason: { to: reason } } };
    return { ok: true };
  });

  // Deleting hides the card everywhere (and takes it off the phone). Nothing is destroyed: an admin can restore it.
  app.delete('/api/cards/:id', { preHandler: can('cards.delete') }, async (req) => {
    const { id } = req.params as { id: string };
    const { reason = '' } = z.object({ reason: z.string().max(500).optional() }).parse(req.body ?? {});
    await tx(db, async (q) => {
      const card = await lockCard(q, id);
      if (card.deleted_at) throw new HttpError(400, 'Already deleted');
      await q.query('UPDATE job_cards SET deleted_at = now(), deleted_by = $2, version = version + 1, updated_at = now() WHERE id = $1', [id, req.user.id]);
      await addEvent(q, { jobId: id, kind: 'deleted', summary: `Deleted by ${req.user.name}${reason ? `: ${reason}` : ''}`, actorId: req.user.id });
      await notify(q, id, [card.assigned_to]);
      await cancelOpenDeliveries(q, req.user, id, 'the job card was deleted');
    });
    if (reason) req.auditNote = { changes: { reason: { to: reason } } };
    return { ok: true };
  });

  app.post('/api/cards/:id/restore', { preHandler: can('cards.delete') }, async (req) => {
    const { id } = req.params as { id: string };
    await tx(db, async (q) => {
      const card = await lockCard(q, id);
      if (!card.deleted_at) throw new HttpError(400, 'This job card is not deleted');
      await q.query('UPDATE job_cards SET deleted_at = NULL, deleted_by = NULL, version = version + 1, updated_at = now() WHERE id = $1', [id]);
      await addEvent(q, { jobId: id, kind: 'restored', summary: `Restored by ${req.user.name}`, actorId: req.user.id });
      if (card.status !== 'draft') await notify(q, id, [card.assigned_to]);
    });
    return { ok: true };
  });

  app.get('/api/cards-deleted', { preHandler: can('cards.delete') }, async () => {
    const r = await db.query(
      `SELECT c.id, c.job_no, c.company_id, c.customer_name, c.description, c.status, c.deleted_at, u.name AS deleted_by_name
       FROM job_cards c LEFT JOIN users u ON u.id = c.deleted_by WHERE c.deleted_at IS NOT NULL ORDER BY c.deleted_at DESC LIMIT 200`,
    );
    return r.rows;
  });

  app.get('/api/attachments/:id', { preHandler: anyone }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const a = (await db.query('SELECT a.*, c.assigned_to, c.kind AS card_kind FROM attachments a JOIN job_cards c ON c.id = a.job_id WHERE a.id = $1', [id])).rows[0];
    if (!a) return reply.status(404).send({ error: 'Not found' });
    // Technicians see their own jobs' photos, and workshop photos (they share the bench).
    // Whoever delivers an item sees the photos of its condition.
    const mine = async () =>
      a.assigned_to === req.user.id || (req.user.role === 'tech' && a.card_kind === 'workshop')
      || !!(await db.query(`SELECT 1 FROM attachments WHERE id = $1 AND ${ITEM_PHOTOS} AND job_id IN (SELECT parent_id FROM job_cards WHERE assigned_to = $2 AND kind = 'delivery')`, [id, req.user.id])).rowCount;
    if (onPhone(req.user.role) && !(await mine())) return reply.status(403).send({ error: 'Not allowed' });
    reply.header('cache-control', 'private, max-age=31536000, immutable').type(a.mime);
    return reply.send(fs.createReadStream(path.join(cfg.dataDir, a.path)));
  });

  // ---------- dashboard ----------
  app.get('/api/dashboard', { preHandler: office }, async (req) => {
    const { companyId } = req.query as { companyId?: string };
    const cards = (
      await db.query(
        `SELECT c.id, c.job_no, c.company_id, c.customer_name, c.status, c.due_at, c.sent_at, c.assigned_to, u.name AS tech_name,
                c.kind, c.parent_id, c.workshop_status, c.ready_at, c.sent_out_at,
                c.booked_in_at, c.customer_updated_at, c.vendor_due, c.vendor_followup, co.update_after_days
         FROM job_cards c JOIN companies co ON co.id = c.company_id LEFT JOIN users u ON u.id = c.assigned_to
         WHERE c.deleted_at IS NULL AND (c.status NOT IN ('draft', 'signed', 'cancelled') OR (c.kind = 'delivery' AND c.status = 'draft')) AND ($1::text IS NULL OR c.company_id = $1)`,
        [companyId ?? null],
      )
    ).rows.map((c) => ({ ...c, ...ragFor(c) }));
    const techs = (
      await db.query(
        `SELECT u.id, u.name, (SELECT max(last_seen_at) FROM devices WHERE user_id = u.id) AS last_seen_at
         FROM users u WHERE u.role IN ('tech', 'driver') AND u.active ORDER BY u.name`,
      )
    ).rows;
    const signedToday = (
      await db.query(`SELECT count(*)::int AS n FROM job_cards WHERE deleted_at IS NULL AND kind <> 'delivery' AND status = 'signed' AND signed_at >= date_trunc('day', now()) AND ($1::text IS NULL OR company_id = $1)`, [
        companyId ?? null,
      ])
    ).rows[0].n;
    return { cards, techs, signedToday };
  });

  await registerOffice(app, db, guards);
  await registerSettings(app, db, guards);
  await registerWorkshop(app, db, guards);
  await registerReports(app, db, guards);
  await registerLists(app, db, guards);
  await registerCosting(app, db, guards);
  await registerBible(app, db, guards);
  await registerBench(app, db, guards);
  await registerDeliveries(app, db, guards);
  await registerStock(app, db, guards);
  registerInvoices(app, db, cfg.dataDir, guards);
  registerReader(app, db, cfg, guards);
  registerUpdates(app, db, guards);
  registerAddress(app, cfg, guards);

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
