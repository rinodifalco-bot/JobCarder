/** Office back end: customers, sites, contacts, parts catalogue, job kits, job types, office edits to cards. */
import type { FastifyInstance } from 'fastify';
import type { Guards } from './perms.js';
import { z } from 'zod';
import { tx, type Db } from './db.js';
import { addOfficeNote, addOfficeParts, HttpError, removeOfficePart } from './jobs.js';

const opt = (max = 500) => z.string().trim().max(max).nullish().transform((v) => (v ? v : null));
const money = z.number().min(0).max(10_000_000).nullish();

const Customer = z.object({
  companyId: z.string(),
  name: z.string().trim().min(1).max(200),
  contactName: opt(200), phone: opt(50), email: opt(200), address: opt(), vatNumber: opt(50), notes: opt(5000),
});
const Site = z.object({ name: z.string().trim().min(1).max(200), address: opt(), contactName: opt(200), contactPhone: opt(50), notes: opt(2000) });
const Contact = z.object({ name: z.string().trim().min(1).max(200), role: opt(100), phone: opt(50), email: opt(200) });
const Part = z.object({
  companyId: z.string().nullish(), code: opt(60), name: z.string().trim().min(1).max(200), category: opt(100), unit: opt(20),
  costPrice: money, sellPrice: money,
});
const Kit = z.object({
  name: z.string().trim().min(1).max(200), description: opt(1000),
  items: z.array(z.object({ partId: z.string().uuid(), qty: z.number().positive().max(100000) })).min(1).max(100),
});

/** Build "col = $n" updates from a patch, only for keys present. */
function sets(patch: Record<string, unknown>, cols: Record<string, string>) {
  const parts: string[] = [];
  const vals: unknown[] = [];
  for (const [k, col] of Object.entries(cols)) {
    if (k in patch) {
      vals.push(patch[k] ?? null);
      parts.push(`${col} = $${vals.length}`);
    }
  }
  return { parts, vals };
}

async function update(db: Db, table: string, id: string, patch: Record<string, unknown>, cols: Record<string, string>, extra = '') {
  const { parts, vals } = sets(patch, cols);
  if (!parts.length) return;
  const r = await db.query(`UPDATE ${table} SET ${parts.join(', ')}${extra} WHERE id = $${vals.length + 1}`, [...vals, id]);
  if (!r.rowCount) throw new HttpError(404, 'Not found');
}

export async function registerOffice(app: FastifyInstance, db: Db, { office, can }: Guards) {
  // ---------- customers ----------
  app.get('/api/customers', { preHandler: office }, async (req) => {
    const { q = '', companyId, inactive } = req.query as { q?: string; companyId?: string; inactive?: string };
    const r = await db.query(
      `SELECT c.*, (SELECT count(*)::int FROM customer_sites s WHERE s.customer_id = c.id AND s.active) AS site_count,
         (SELECT count(*)::int FROM job_cards j WHERE j.customer_id = c.id AND j.deleted_at IS NULL AND j.status NOT IN ('signed', 'cancelled')) AS open_jobs
       FROM customers c
       WHERE ($1 = '' OR lower(c.name) LIKE '%' || lower($1) || '%' OR lower(COALESCE(c.contact_name, '')) LIKE '%' || lower($1) || '%')
         AND ($2::text IS NULL OR c.company_id = $2) AND ($3 OR c.active)
       ORDER BY c.name LIMIT 200`,
      [q, companyId ?? null, inactive === '1'],
    );
    return r.rows;
  });

  app.get('/api/customers/:id', { preHandler: office }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const c = (await db.query('SELECT * FROM customers WHERE id = $1', [id])).rows[0];
    if (!c) return reply.status(404).send({ error: 'Customer not found' });
    const [sites, contacts, jobs] = await Promise.all([
      db.query('SELECT * FROM customer_sites WHERE customer_id = $1 ORDER BY active DESC, name', [id]),
      db.query('SELECT * FROM customer_contacts WHERE customer_id = $1 ORDER BY active DESC, name', [id]),
      db.query(
        `SELECT j.id, j.job_no, j.status, j.job_type, j.due_at, j.created_at, j.site_address, u.name AS tech_name
         FROM job_cards j LEFT JOIN users u ON u.id = j.assigned_to WHERE j.customer_id = $1 AND j.deleted_at IS NULL ORDER BY j.created_at DESC LIMIT 50`,
        [id],
      ),
    ]);
    return { ...c, sites: sites.rows, contacts: contacts.rows, jobs: jobs.rows };
  });

  app.post('/api/customers', { preHandler: can('customers.edit') }, async (req) => {
    const b = Customer.parse(req.body);
    return tx(db, async (q) => {
      const c = (
        await q.query(
          'INSERT INTO customers (company_id, name, contact_name, phone, email, address, vat_number, notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',
          [b.companyId, b.name, b.contactName, b.phone, b.email, b.address, b.vatNumber, b.notes],
        )
      ).rows[0];
      // Most customers have one site: create it from the address so it can be picked on job cards.
      if (b.address) {
        await q.query('INSERT INTO customer_sites (customer_id, name, address, contact_name, contact_phone) VALUES ($1,$2,$3,$4,$5)', [
          c.id, 'Main site', b.address, b.contactName, b.phone,
        ]);
      }
      return c;
    });
  });

  app.patch('/api/customers/:id', { preHandler: can('customers.edit') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = Customer.omit({ companyId: true }).extend({ active: z.boolean() }).partial().parse(req.body);
    await update(db, 'customers', id, b, {
      name: 'name', contactName: 'contact_name', phone: 'phone', email: 'email', address: 'address', vatNumber: 'vat_number', notes: 'notes', active: 'active',
    }, ', updated_at = now()');
    return { ok: true };
  });

  app.post('/api/customers/:id/sites', { preHandler: can('customers.edit') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = Site.parse(req.body);
    const r = await db.query(
      'INSERT INTO customer_sites (customer_id, name, address, contact_name, contact_phone, notes) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
      [id, b.name, b.address, b.contactName, b.contactPhone, b.notes],
    );
    return r.rows[0];
  });

  app.patch('/api/sites/:id', { preHandler: can('customers.edit') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = Site.extend({ active: z.boolean() }).partial().parse(req.body);
    await update(db, 'customer_sites', id, b, { name: 'name', address: 'address', contactName: 'contact_name', contactPhone: 'contact_phone', notes: 'notes', active: 'active' });
    return { ok: true };
  });

  app.post('/api/customers/:id/contacts', { preHandler: can('customers.edit') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = Contact.parse(req.body);
    const r = await db.query('INSERT INTO customer_contacts (customer_id, name, role, phone, email) VALUES ($1,$2,$3,$4,$5) RETURNING *', [
      id, b.name, b.role, b.phone, b.email,
    ]);
    return r.rows[0];
  });

  app.patch('/api/contacts/:id', { preHandler: can('customers.edit') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = Contact.extend({ active: z.boolean() }).partial().parse(req.body);
    await update(db, 'customer_contacts', id, b, { name: 'name', role: 'role', phone: 'phone', email: 'email', active: 'active' });
    return { ok: true };
  });

  // ---------- parts catalogue and kits ----------
  app.get('/api/parts', { preHandler: office }, async (req) => {
    const { q = '', inactive } = req.query as { q?: string; inactive?: string };
    const r = await db.query(
      `SELECT *, cost_price::float AS cost_price, sell_price::float AS sell_price FROM parts
       WHERE ($1 = '' OR lower(name || ' ' || COALESCE(code, '') || ' ' || COALESCE(category, '')) LIKE '%' || lower($1) || '%') AND ($2 OR active)
       ORDER BY category NULLS LAST, name LIMIT 1000`,
      [q, inactive === '1'],
    );
    return r.rows;
  });

  app.post('/api/parts', { preHandler: can('parts.edit') }, async (req) => {
    const b = Part.parse(req.body);
    try {
      const r = await db.query(
        'INSERT INTO parts (company_id, code, name, category, unit, cost_price, sell_price) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
        [b.companyId ?? null, b.code, b.name, b.category, b.unit, b.costPrice ?? null, b.sellPrice ?? null],
      );
      return r.rows[0];
    } catch (e: any) {
      if (e.code === '23505') throw new HttpError(409, 'A part with that code already exists');
      throw e;
    }
  });

  app.patch('/api/parts/:id', { preHandler: can('parts.edit') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = Part.extend({ active: z.boolean() }).partial().parse(req.body);
    try {
      await update(db, 'parts', id, b, {
        companyId: 'company_id', code: 'code', name: 'name', category: 'category', unit: 'unit', costPrice: 'cost_price', sellPrice: 'sell_price', active: 'active',
      }, ', updated_at = now()');
    } catch (e: any) {
      if (e.code === '23505') throw new HttpError(409, 'A part with that code already exists');
      throw e;
    }
    return { ok: true };
  });

  app.get('/api/kits', { preHandler: office }, async () => {
    const r = await db.query(
      `SELECT k.*, COALESCE(json_agg(json_build_object('partId', p.id, 'name', p.name, 'unit', p.unit, 'code', p.code, 'qty', i.qty::float) ORDER BY p.name)
         FILTER (WHERE p.id IS NOT NULL), '[]') AS items
       FROM job_kits k LEFT JOIN job_kit_items i ON i.kit_id = k.id LEFT JOIN parts p ON p.id = i.part_id
       GROUP BY k.id ORDER BY k.active DESC, k.name`,
    );
    return r.rows;
  });

  const saveKitItems = async (q: any, kitId: string, items: { partId: string; qty: number }[]) => {
    await q.query('DELETE FROM job_kit_items WHERE kit_id = $1', [kitId]);
    for (const it of items) {
      await q.query('INSERT INTO job_kit_items (kit_id, part_id, qty) VALUES ($1,$2,$3) ON CONFLICT (kit_id, part_id) DO UPDATE SET qty = job_kit_items.qty + EXCLUDED.qty', [
        kitId, it.partId, it.qty,
      ]);
    }
  };

  app.post('/api/kits', { preHandler: can('parts.edit') }, async (req) => {
    const b = Kit.parse(req.body);
    return tx(db, async (q) => {
      const k = (await q.query('INSERT INTO job_kits (name, description) VALUES ($1,$2) RETURNING id', [b.name, b.description])).rows[0];
      await saveKitItems(q, k.id, b.items);
      return k;
    });
  });

  app.patch('/api/kits/:id', { preHandler: can('parts.edit') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = Kit.extend({ active: z.boolean() }).partial().parse(req.body);
    await tx(db, async (q) => {
      const { parts, vals } = sets(b, { name: 'name', description: 'description', active: 'active' });
      if (parts.length) await q.query(`UPDATE job_kits SET ${parts.join(', ')} WHERE id = $${vals.length + 1}`, [...vals, id]);
      if (b.items) await saveKitItems(q, id, b.items);
    });
    return { ok: true };
  });

  // ---------- job types ----------
  app.get('/api/job-types', { preHandler: office }, async () => (await db.query('SELECT * FROM job_types ORDER BY active DESC, sort, name')).rows);

  app.post('/api/job-types', { preHandler: can('settings.manage') }, async (req) => {
    const b = z.object({ name: z.string().trim().min(1).max(100) }).parse(req.body);
    const r = await db.query('INSERT INTO job_types (name, sort) VALUES ($1, (SELECT COALESCE(max(sort), 0) + 10 FROM job_types)) ON CONFLICT (name) DO UPDATE SET active = true RETURNING *', [b.name]);
    return r.rows[0];
  });

  app.patch('/api/job-types/:id', { preHandler: can('settings.manage') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = z.object({ name: z.string().trim().min(1).max(100), sort: z.number().int(), active: z.boolean() }).partial().parse(req.body);
    await update(db, 'job_types', id, b, { name: 'name', sort: 'sort', active: 'active' });
    return { ok: true };
  });

  // ---------- office additions to job cards ----------
  app.post('/api/cards/:id/notes', { preHandler: can('cards.edit') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = z.object({ body: z.string().trim().min(1).max(5000), internal: z.boolean().default(false) }).parse(req.body);
    await tx(db, (q) => addOfficeNote(q, req.user, id, b.body, b.internal));
    return { ok: true };
  });

  app.post('/api/cards/:id/parts', { preHandler: can('cards.edit') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = z
      .object({
        partId: z.string().uuid().nullish(), name: z.string().trim().max(200).optional(), qty: z.number().positive().max(100000).optional(),
        unit: z.string().max(20).nullish(), kitId: z.string().uuid().optional(),
      })
      .parse(req.body);
    let items: { partId?: string | null; name: string; qty: number; unit?: string | null; partCode?: string | null }[];
    if (b.kitId) {
      items = (
        await db.query('SELECT p.id AS "partId", p.name, p.unit, p.code AS "partCode", i.qty::float AS qty FROM job_kit_items i JOIN parts p ON p.id = i.part_id WHERE i.kit_id = $1', [b.kitId])
      ).rows;
      if (!items.length) throw new HttpError(400, 'That kit has no parts');
    } else if (b.partId) {
      const p = (await db.query('SELECT id, name, unit, code FROM parts WHERE id = $1', [b.partId])).rows[0];
      if (!p) throw new HttpError(400, 'Unknown part');
      items = [{ partId: p.id, name: p.name, unit: p.unit, partCode: p.code, qty: b.qty ?? 1 }];
    } else {
      if (!b.name) throw new HttpError(400, 'Choose a part or type a name');
      items = [{ name: b.name, qty: b.qty ?? 1, unit: b.unit ?? null }];
    }
    await tx(db, (q) => addOfficeParts(q, req.user, id, items));
    return { ok: true, added: items.length };
  });

  app.delete('/api/cards/:id/parts/:partRowId', { preHandler: can('cards.edit') }, async (req) => {
    const { id, partRowId } = req.params as { id: string; partRowId: string };
    await tx(db, (q) => removeOfficePart(q, req.user, id, partRowId));
    return { ok: true };
  });
}
