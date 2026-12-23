import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { tx, type Db, type Q } from './db.js';
import { addAuditRules, writeAudit } from './audit.js';
import { addEvent, addOfficeNote, addOfficeParts, HttpError, lockCard, type Actor, notify } from './jobs.js';
import { hashPassword, verifyPassword } from './passwords.js';
import { effective, type Guards } from './perms.js';
import { activeLists } from './lists.js';
import { changeWorkshopStatus } from './workshop.js';

/**
 * Workshop bench: a shared computer in the workshop. The office sets it up once (it gets a bench token).
 * Staff then tap their name and type a PIN, and can work on workshop job cards without a phone:
 * status, what was wrong and what fixed it, notes, parts, photos and time on the job.
 */

const PIN_TRIES = 5;
const PIN_LOCK_MIN = 10;
/** What workshop staff may move a job to from the bench. Sending out and handing over stay with the office. */
const BENCH_STATUSES = ['diagnosing', 'awaiting_parts', 'in_repair', 'ready'] as const;

const job = (action: string, summary: string) => ({ entity: 'job_card', table: 'job_cards', labelCol: 'job_no', idParam: 'id', action, summary });
addAuditRules({
  'POST /api/benches': { entity: 'bench', table: 'benches', labelCol: 'name', action: 'bench.create', summary: 'Set up a workshop bench' },
  'PATCH /api/benches/:id': { entity: 'bench', table: 'benches', labelCol: 'name', idParam: 'id', action: 'bench.edit', summary: 'Changed a workshop bench' },
  'PUT /api/users/:id/pin': { entity: 'user', table: 'users', labelCol: 'name', idParam: 'id', action: 'user.pin', summary: 'Set bench PIN' },
  'DELETE /api/users/:id/pin': { entity: 'user', table: 'users', labelCol: 'name', idParam: 'id', action: 'user.pin', summary: 'Removed bench PIN' },
  'POST /api/bench/jobs/:id/take': job('bench.take', 'Took the job at the bench'),
  'POST /api/bench/jobs/:id/status': job('workshop.status', 'Changed workshop status at the bench'),
  'POST /api/bench/jobs/:id/notes': job('card.note', 'Added a note at the bench'),
  'POST /api/bench/jobs/:id/parts': job('card.parts_added', 'Added parts at the bench'),
  'PATCH /api/bench/jobs/:id/fix': job('card.edit', 'Recorded diagnosis and fix at the bench'),
  'POST /api/bench/jobs/:id/time/start': job('time.start', 'Started the timer'),
  'POST /api/bench/jobs/:id/time/stop': job('time.stop', 'Stopped the timer'),
  'POST /api/bench/jobs/:id/time': job('time.add', 'Logged time'),
});

async function workshopCard(q: Q | Db, id: string, lock = false) {
  const c = lock ? await lockCard(q, id) : (await q.query('SELECT * FROM job_cards WHERE id::text = $1', [id])).rows[0];
  if (!c || c.deleted_at) throw new HttpError(404, 'Job card not found');
  if (c.kind !== 'workshop') throw new HttpError(400, 'Only workshop jobs can be worked on at the bench');
  if (c.status === 'cancelled') throw new HttpError(400, 'This job card is cancelled');
  return c;
}

/** Put the job in this person's name (without sending it to a phone), so their photos and notes count as theirs. */
async function take(q: Q, actor: Actor, card: any) {
  if (card.assigned_to === actor.id) return;
  if (actor.role !== 'tech') return; // office staff at the bench don't take jobs over
  await q.query('UPDATE job_cards SET assigned_to = $2, updated_at = now() WHERE id = $1', [card.id, actor.id]);
  await addEvent(q, { jobId: card.id, kind: 'bench_take', summary: `${actor.name} took the job at the workshop bench`, actorId: actor.id, data: { to: actor.id, from: card.assigned_to } });
  if (card.sent_at) await notify(q, card.id, [card.assigned_to]); // it leaves the previous technician's phone
}

async function stopTimer(q: Q, userId: string) {
  const r = await q.query('UPDATE job_time SET ended_at = now() WHERE user_id = $1 AND ended_at IS NULL RETURNING job_id', [userId]);
  return r.rows[0]?.job_id as string | undefined;
}

export async function timeByPerson(q: Q | Db, jobId: string) {
  return (
    await q.query(
      `SELECT t.user_id, u.name, u.labour_rate_id,
              round(sum(EXTRACT(EPOCH FROM (COALESCE(t.ended_at, now()) - t.started_at))) / 3600.0, 2)::float AS hours,
              bool_or(t.ended_at IS NULL) AS running
       FROM job_time t JOIN users u ON u.id = t.user_id WHERE t.job_id = $1 GROUP BY t.user_id, u.name, u.labour_rate_id ORDER BY u.name`,
      [jobId],
    )
  ).rows;
}

export async function registerBench(app: FastifyInstance, db: Db, { anyone, can }: Guards) {
  // Workshop staff (technicians) and office people who may run the workshop.
  const benchUser = async (req: FastifyRequest, reply: FastifyReply) => {
    await (anyone as any)(req, reply);
    if (reply.sent) return;
    if (req.user.role !== 'tech' && !req.perms?.includes('workshop.manage')) return reply.status(403).send({ error: 'Not allowed' });
  };

  /** The bench token is sent by the bench computer in x-bench-token. */
  async function bench(req: FastifyRequest) {
    const raw = String(req.headers['x-bench-token'] ?? '');
    let p: any;
    try {
      p = app.jwt.verify(raw);
    } catch {
      throw new HttpError(401, 'This computer is not set up as a workshop bench');
    }
    const b = (await db.query('SELECT * FROM benches WHERE id::text = $1', [String(p?.bench ?? '')])).rows[0];
    if (!b || b.revoked_at) throw new HttpError(401, 'This workshop bench has been switched off. Ask the office to set it up again.');
    await db.query('UPDATE benches SET last_seen_at = now() WHERE id = $1', [b.id]);
    return b;
  }

  // ---------- setting up benches and PINs (office) ----------
  app.get('/api/benches', { preHandler: can('settings.manage') }, async () =>
    (await db.query('SELECT b.*, u.name AS created_by_name FROM benches b LEFT JOIN users u ON u.id = b.created_by ORDER BY b.revoked_at NULLS FIRST, b.created_at DESC')).rows);

  app.post('/api/benches', { preHandler: can('settings.manage') }, async (req) => {
    const { name, kind } = z.object({ name: z.string().trim().min(1).max(100), kind: z.enum(['workshop', 'storeroom']).default('workshop') }).parse(req.body);
    const id = (await db.query('INSERT INTO benches (name, created_by, kind) VALUES ($1, $2, $3) RETURNING id', [name, req.user.id, kind])).rows[0].id;
    // Long-lived: the bench stays set up until the office switches it off here.
    const benchToken = app.jwt.sign({ bench: id } as any, { expiresIn: '3650d' });
    return { id, benchToken };
  });

  app.patch('/api/benches/:id', { preHandler: can('settings.manage') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = z.object({ name: z.string().trim().min(1).max(100).optional(), revoked: z.boolean().optional() }).parse(req.body);
    await db.query(
      `UPDATE benches SET name = COALESCE($2, name), revoked_at = CASE WHEN $3::boolean IS NULL THEN revoked_at WHEN $3 THEN now() ELSE NULL END WHERE id = $1`,
      [id, b.name ?? null, b.revoked ?? null],
    );
    return { ok: true };
  });

  app.put('/api/users/:id/pin', { preHandler: can('users.manage') }, async (req) => {
    const { id } = req.params as { id: string };
    const { pin } = z.object({ pin: z.string().regex(/^\d{4,8}$/, 'The PIN must be 4 to 8 digits') }).parse(req.body);
    if (/^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) throw new HttpError(400, 'Choose a PIN that is harder to guess');
    const r = await db.query('UPDATE users SET pin_hash = $2, pin_failures = 0, pin_locked_until = NULL WHERE id = $1 AND role <> \'driver\'', [id, await hashPassword(pin)]);
    if (!r.rowCount) throw new HttpError(404, 'Person not found');
    return { ok: true };
  });

  app.delete('/api/users/:id/pin', { preHandler: can('users.manage') }, async (req) => {
    await db.query('UPDATE users SET pin_hash = NULL WHERE id = $1', [(req.params as { id: string }).id]);
    return { ok: true };
  });

  // ---------- signing in at the bench ----------
  app.get('/api/bench/people', async (req) => {
    const b = await bench(req);
    const people = (
      // Anyone with a PIN may take stock (sales do too); the workshop bench is for workshop people.
      await db.query(`SELECT id, name, role FROM users WHERE active AND pin_hash IS NOT NULL AND (role IN ('tech', 'admin') OR (role = 'office' AND ($1 = 'storeroom' OR 'workshop.manage' = ANY(COALESCE(permissions, ARRAY['workshop.manage']))))) ORDER BY name`, [b.kind])
    ).rows;
    return { bench: { id: b.id, name: b.name, kind: b.kind }, people };
  });

  app.post('/api/bench/login', async (req, reply) => {
    const b = await bench(req);
    const { userId, pin } = z.object({ userId: z.string().uuid(), pin: z.string().max(20) }).parse(req.body);
    const u = (await db.query('SELECT * FROM users WHERE id = $1', [userId])).rows[0];
    const mayBench = b.kind === 'storeroom' || u?.role !== 'office' || effective(u.role, u.permissions).includes('workshop.manage');
    if (!u || !u.active || !u.pin_hash || u.role === 'driver' || !mayBench) return reply.status(401).send({ error: 'PIN sign-in is not set up for this person' });
    if (u.pin_locked_until && new Date(u.pin_locked_until) > new Date()) {
      return reply.status(429).send({ error: `Too many wrong PINs. Try again after ${new Date(u.pin_locked_until).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Johannesburg' })}, or ask the office.` });
    }
    if (!(await verifyPassword(pin, u.pin_hash))) {
      const fails = u.pin_failures + 1;
      const lock = fails >= PIN_TRIES;
      await db.query(`UPDATE users SET pin_failures = $2, pin_locked_until = CASE WHEN $3 THEN now() + interval '${PIN_LOCK_MIN} minutes' ELSE pin_locked_until END WHERE id = $1`, [u.id, lock ? 0 : fails, lock]);
      await writeAudit(db, { userId: u.id, userName: u.name, action: 'login.failed', entity: 'bench', entityId: b.id, label: b.name, summary: lock ? `Wrong bench PIN ${PIN_TRIES} times: locked for ${PIN_LOCK_MIN} minutes` : 'Wrong bench PIN', ip: req.ip, status: 401 });
      return reply.status(401).send({ error: lock ? `Wrong PIN ${PIN_TRIES} times. PIN sign-in is locked for ${PIN_LOCK_MIN} minutes.` : 'Wrong PIN' });
    }
    await db.query('UPDATE users SET pin_failures = 0, pin_locked_until = NULL WHERE id = $1', [u.id]);
    await writeAudit(db, { userId: u.id, userName: u.name, action: 'login', entity: 'bench', entityId: b.id, label: b.name, summary: b.kind === 'storeroom' ? 'Signed in at the storeroom' : 'Signed in at the workshop bench', ip: req.ip, status: 200 });
    const actor: Actor = { id: u.id, name: u.name, role: u.role };
    if (b.kind === 'storeroom') {
      const permissions = effective(u.role, u.permissions);
      return { token: app.jwt.sign({ ...actor, scope: 'storeroom' }, { expiresIn: '10h' }), user: { ...actor, manage: permissions.includes('stock.manage') } };
    }
    // A short session: the bench also signs people out after a few idle minutes.
    return { token: app.jwt.sign(actor, { expiresIn: '10h' }), user: actor };
  });

  // ---------- working on jobs ----------
  app.get('/api/bench/jobs', { preHandler: benchUser }, async (req) => {
    const { q = '' } = req.query as { q?: string };
    const r = await db.query(
      `SELECT c.id, c.job_no, c.company_id, c.customer_name, c.item_description, c.item_make, c.item_model, c.workshop_status, c.due_at, c.booked_in_at,
              c.assigned_to, u.name AS tech_name, c.under_warranty,
              EXISTS (SELECT 1 FROM job_time t WHERE t.job_id = c.id AND t.ended_at IS NULL AND t.user_id = $2) AS my_timer
       FROM job_cards c LEFT JOIN users u ON u.id = c.assigned_to
       WHERE c.kind = 'workshop' AND c.deleted_at IS NULL AND c.status NOT IN ('cancelled', 'signed') AND COALESCE(c.workshop_status, '') <> 'collected'
         AND c.company_id IN (SELECT company_id FROM user_companies WHERE user_id = $2)
         AND ($1 = '' OR lower(c.job_no || ' ' || c.customer_name || ' ' || COALESCE(c.item_description, '') || ' ' || COALESCE(c.item_make, '') || ' ' || COALESCE(c.item_model, '')) LIKE '%' || lower($1) || '%')
       ORDER BY (c.assigned_to = $2) DESC NULLS LAST, c.due_at NULLS LAST, c.booked_in_at LIMIT 200`,
      [q.trim(), req.user.id],
    );
    return r.rows;
  });

  app.get('/api/bench/jobs/:id', { preHandler: benchUser }, async (req) => {
    const { id } = req.params as { id: string };
    const c = await workshopCard(db, id);
    const [notes, parts, atts, tech] = await Promise.all([
      db.query('SELECT n.id, n.body, n.written_at, u.name AS author FROM job_notes n LEFT JOIN users u ON u.id = n.author_id WHERE n.job_id = $1 ORDER BY n.written_at', [id]),
      db.query('SELECT id, name, qty::float AS qty, unit FROM job_parts WHERE job_id = $1 AND removed_at IS NULL ORDER BY added_at', [id]),
      db.query(`SELECT id, tag, taken_at FROM attachments WHERE job_id = $1 AND kind = 'photo' ORDER BY taken_at`, [id]),
      c.assigned_to ? db.query('SELECT name FROM users WHERE id = $1', [c.assigned_to]) : Promise.resolve({ rows: [] as any[] }),
    ]);
    const running = (await db.query('SELECT job_id, started_at, EXTRACT(EPOCH FROM now() - started_at)::float AS elapsed_s FROM job_time WHERE user_id = $1 AND ended_at IS NULL', [req.user.id])).rows[0] ?? null;
    return {
      id: c.id, job_no: c.job_no, company_id: c.company_id, customer_name: c.customer_name, contact_name: c.contact_name, description: c.description,
      item_description: c.item_description, item_make: c.item_make, item_model: c.item_model, item_serial: c.item_serial, item_accessories: c.item_accessories,
      item_condition: c.item_condition, item_password: c.item_password, under_warranty: c.under_warranty, warranty_notes: c.warranty_notes,
      workshop_status: c.workshop_status, status: c.status, due_at: c.due_at, booked_in_at: c.booked_in_at, repair_vendor: c.repair_vendor,
      fault_found: c.fault_found, resolution: c.resolution, assigned_to: c.assigned_to, tech_name: tech.rows[0]?.name ?? null,
      notes: notes.rows, parts: parts.rows, photos: atts.rows, time: await timeByPerson(db, id), myTimer: running,
    };
  });

  app.post('/api/bench/jobs/:id/take', { preHandler: benchUser }, async (req) => {
    const { id } = req.params as { id: string };
    await tx(db, async (q) => take(q, req.user, await workshopCard(q, id, true)));
    return { ok: true };
  });

  app.post('/api/bench/jobs/:id/status', { preHandler: benchUser }, async (req) => {
    const { id } = req.params as { id: string };
    const b = z.object({
      status: z.enum(BENCH_STATUSES),
      faultFound: z.string().trim().max(5000).optional(),
      resolution: z.string().trim().max(5000).optional(),
      note: z.string().trim().max(2000).optional(),
    }).parse(req.body);
    await tx(db, async (q) => {
      const card = await workshopCard(q, id, true);
      if (card.workshop_status === 'sent_out') throw new HttpError(400, 'This item is at a supplier. The office books it back in.');
      if (b.status === 'ready' && !b.resolution && !card.resolution) throw new HttpError(400, 'Say what fixed it before marking it ready');
      await take(q, req.user, card);
      if (b.status === 'ready') await stopTimer(q, req.user.id);
      await changeWorkshopStatus(q, req.user, id, b);
    });
    return { ok: true };
  });

  app.patch('/api/bench/jobs/:id/fix', { preHandler: benchUser }, async (req) => {
    const { id } = req.params as { id: string };
    const b = z.object({ faultFound: z.string().trim().max(5000).nullish(), resolution: z.string().trim().max(5000).nullish() }).parse(req.body);
    await tx(db, async (q) => {
      const card = await workshopCard(q, id, true);
      await take(q, req.user, card);
      await q.query('UPDATE job_cards SET fault_found = COALESCE($2, fault_found), resolution = COALESCE($3, resolution), version = version + 1, updated_at = now() WHERE id = $1', [
        id, b.faultFound || null, b.resolution || null,
      ]);
      await addEvent(q, { jobId: id, kind: 'edited', summary: `Diagnosis and fix recorded by ${req.user.name}`, actorId: req.user.id });
    });
    return { ok: true };
  });

  app.post('/api/bench/jobs/:id/notes', { preHandler: benchUser }, async (req) => {
    const { id } = req.params as { id: string };
    const { body } = z.object({ body: z.string().trim().min(1).max(5000) }).parse(req.body);
    await tx(db, async (q) => {
      const card = await workshopCard(q, id, true);
      await take(q, req.user, card);
      await addOfficeNote(q, req.user, id, body, true);
    });
    return { ok: true };
  });

  app.post('/api/bench/jobs/:id/parts', { preHandler: benchUser }, async (req) => {
    const { id } = req.params as { id: string };
    const b = z.object({ partId: z.string().uuid().nullish(), name: z.string().trim().max(200).optional(), qty: z.number().positive().max(100000) }).parse(req.body);
    await tx(db, async (q) => {
      const card = await workshopCard(q, id, true);
      await take(q, req.user, card);
      let item = { partId: null as string | null, name: b.name ?? '', partCode: null as string | null, unit: null as string | null, qty: b.qty };
      if (b.partId) {
        const p = (await q.query('SELECT id, name, code, unit FROM parts WHERE id = $1', [b.partId])).rows[0];
        if (!p) throw new HttpError(400, 'Unknown part');
        item = { partId: p.id, name: p.name, partCode: p.code, unit: p.unit, qty: b.qty };
      }
      if (!item.name) throw new HttpError(400, 'Choose a part or type its name');
      await addOfficeParts(q, req.user, id, [item]);
    });
    return { ok: true };
  });

  // ---------- time on the job ----------
  app.post('/api/bench/jobs/:id/time/start', { preHandler: benchUser }, async (req) => {
    const { id } = req.params as { id: string };
    let stoppedOn: string | undefined;
    await tx(db, async (q) => {
      const card = await workshopCard(q, id, true);
      await take(q, req.user, card);
      stoppedOn = await stopTimer(q, req.user.id); // one job at a time
      await q.query('INSERT INTO job_time (job_id, user_id, started_at) VALUES ($1, $2, now())', [id, req.user.id]);
    });
    const other = stoppedOn && stoppedOn !== id ? (await db.query('SELECT job_no FROM job_cards WHERE id = $1', [stoppedOn])).rows[0]?.job_no : null;
    return { ok: true, stoppedOn: other };
  });

  app.post('/api/bench/jobs/:id/time/stop', { preHandler: benchUser }, async (req) => {
    await stopTimer(db as unknown as Q, req.user.id);
    return { ok: true };
  });

  app.post('/api/bench/jobs/:id/time', { preHandler: benchUser }, async (req) => {
    const { id } = req.params as { id: string };
    const b = z.object({ hours: z.number().positive().max(24), note: z.string().trim().max(300).optional() }).parse(req.body);
    await tx(db, async (q) => {
      const card = await workshopCard(q, id, true);
      await take(q, req.user, card);
      await q.query(
        `INSERT INTO job_time (job_id, user_id, started_at, ended_at, note, source) VALUES ($1, $2, now() - make_interval(secs => $3::float8 * 3600), now(), $4, 'manual')`,
        [id, req.user.id, b.hours, b.note ?? null],
      );
    });
    return { ok: true };
  });

  /** Signing out can stop a running timer too (the bench asks). Idle sign-out leaves it running: hands may be busy. */
  app.post('/api/bench/signout', { preHandler: benchUser }, async (req) => {
    const { stopTimer: stop = false } = z.object({ stopTimer: z.boolean().optional() }).parse(req.body ?? {});
    if (stop) await stopTimer(db as unknown as Q, req.user.id);
    return { ok: true };
  });

  /** Common causes and fixes for the bench's dropdowns. */
  app.get('/api/bench/lists', { preHandler: benchUser }, async () => {
    const { finding, fix } = await activeLists(db);
    return { finding, fix };
  });

  /** Parts catalogue search for the bench (technicians can't use the office parts page). */
  app.get('/api/bench/parts', { preHandler: benchUser }, async (req) => {
    const { q = '' } = req.query as { q?: string };
    return (
      await db.query(
        `SELECT id, name, code, unit FROM parts WHERE active AND ($1 = '' OR lower(name || ' ' || COALESCE(code, '')) LIKE '%' || lower($1) || '%') ORDER BY name LIMIT 200`,
        [q.trim()],
      )
    ).rows;
  });
}
