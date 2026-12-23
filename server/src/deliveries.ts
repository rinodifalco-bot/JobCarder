/**
 * Suppliers, and deliveries: taking an item from the workshop to a supplier, or collecting it again.
 *
 * A delivery is a job card of kind 'delivery' linked to the workshop job (parent_id). It goes to a driver's or
 * technician's phone through the normal sync (docs/SYNC.md), so all its promises hold for deliveries too. Without
 * anyone assigned it stays a paper note, and the office records who signed it.
 *
 * Goods sold from the storeroom go to the customer the same way. That delivery belongs to a stock_outs row (stock_out_id)
 * instead of a workshop job, lists its goods in delivery_lines, and its signature is the proof of delivery (POD).
 *
 * Whoever locks both cards locks the workshop job first, then the delivery. For goods: the stock_outs row first, then the delivery.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { fullAddress, mapAddress, Place, PLACE_COLS, placeValues } from './address.js';
import { addAuditRules } from './audit.js';
import { tx, type Db, type Q } from './db.js';
import { addEvent, cancelCard, HttpError, lockCard, notify, ragFor, sendCard, updateCard, type Actor } from './jobs.js';
import type { Guards, Permission } from './perms.js';
import { changeWorkshopStatus } from './workshop.js';

const delivery = (action: string, summary: string) => ({ entity: 'job_card', table: 'job_cards', labelCol: 'job_no', idParam: 'id', action, summary });
addAuditRules({
  'POST /api/suppliers': { entity: 'supplier', table: 'suppliers', labelCol: 'name', action: 'supplier.create', summary: 'Added supplier' },
  'PATCH /api/suppliers/:id': { entity: 'supplier', table: 'suppliers', labelCol: 'name', idParam: 'id', action: 'supplier.edit', summary: 'Edited supplier' },
  'POST /api/cards/:id/deliveries': delivery('delivery.create', 'Made a delivery or collection'),
  'POST /api/stock/outs/:id/delivery': { entity: 'job_card', table: 'job_cards', labelCol: 'job_no', action: 'delivery.create', summary: 'Made a delivery note for a sale' },
  'PATCH /api/deliveries/:id': delivery('delivery.edit', 'Changed a delivery'),
  'POST /api/deliveries/:id/signed': delivery('delivery.signed', 'Recorded a signed delivery note'),
  'POST /api/deliveries/:id/cancel': delivery('delivery.cancel', 'Cancelled a delivery'),
});

const opt = (max = 500) => z.string().trim().max(max).nullish().transform((v) => v || null);
const Supplier = z.object({
  name: z.string().trim().min(1).max(200),
  contactName: opt(200), phone: opt(50), email: opt(200), notes: opt(5000),
  /** The address in parts, or (from older screens) on one line. */
  place: Place.nullish(), address: opt(),
});
const COLS = { name: 'name', contactName: 'contact_name', phone: 'phone', email: 'email', notes: 'notes', active: 'active' } as const;
/** The whole address on one line. */
const addressOf = (s: { place?: Place | null; address?: string | null }) => (s.place ? fullAddress(s.place) : s.address ?? null);
const dup = (e: any): never => { throw e?.code === '23505' ? new HttpError(409, 'There is already a supplier with that name') : e; };

const DeliveryBody = z.object({
  type: z.enum(['deliver', 'collect']),
  supplier: z.object({ name: z.string().trim().min(1).max(200), contactName: opt(200), phone: opt(50), place: Place.nullish(), address: opt() }),
  /** Driver or technician. Empty = paper note only. */
  assignedTo: z.string().uuid().nullish(),
  requestedBy: z.string().uuid().nullish(),
  dueAt: z.string().datetime({ offset: true }).nullish(),
  /** The fault and what the supplier must do. */
  description: z.string().trim().min(1).max(10000),
  accessories: opt(),
  /** Scratches, cracks and anything else wrong with it before it left. */
  condition: opt(1000),
  vendorRef: opt(100),
  /** When the supplier should be done, and when to ask how it is going. */
  dueBack: z.string().date().nullish(),
  followUp: z.string().date().nullish(),
  note: opt(2000),
});

/** Find the supplier by name, or save a new one. Blanks in the saved details are filled in; what is there already stays.
 * An address saved on one line is replaced once it is given in parts. */
async function saveSupplier(q: Q, s: z.infer<typeof DeliveryBody>['supplier']): Promise<{ id: string; name: string }> {
  const r = await q.query(
    `INSERT INTO suppliers (name, contact_name, phone, address, ${PLACE_COLS.join(', ')}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (lower(name)) DO UPDATE SET active = true, updated_at = now(), contact_name = COALESCE(suppliers.contact_name, EXCLUDED.contact_name),
       phone = COALESCE(suppliers.phone, EXCLUDED.phone),
       ${['address', ...PLACE_COLS].map((c) => `${c} = CASE WHEN suppliers.address IS NULL OR (suppliers.town IS NULL AND EXCLUDED.town IS NOT NULL) THEN EXCLUDED.${c} ELSE suppliers.${c} END`).join(', ')}
     RETURNING id, name`,
    [s.name, s.contactName, s.phone, addressOf(s), ...placeValues(s.place)],
  );
  return r.rows[0];
}

async function createDelivery(q: Q, actor: Actor, jobId: string, b: z.infer<typeof DeliveryBody>) {
  const job = await lockCard(q, jobId);
  if (job.kind !== 'workshop') throw new HttpError(400, 'Only workshop items can be delivered to a supplier');
  if (job.status === 'cancelled') throw new HttpError(400, 'This job card is cancelled');
  if (b.type === 'deliver' && ['ready', 'collected'].includes(job.workshop_status)) throw new HttpError(400, 'This item is finished. Move it back to "In repair" first.');
  if (b.type === 'collect' && job.workshop_status !== 'sent_out') throw new HttpError(400, 'This item is not at a supplier');
  const others = (await q.query(`SELECT job_no, delivery_type, status FROM job_cards WHERE parent_id = $1`, [jobId])).rows.filter((o) => o.delivery_type === b.type);
  const open = others.find((o) => !['signed', 'cancelled'].includes(o.status));
  if (open) throw new HttpError(409, `${open.job_no} is still open. Give it to someone else, or cancel it first.`);
  if (b.requestedBy && !(await q.query('SELECT 1 FROM users WHERE id = $1', [b.requestedBy])).rowCount) throw new HttpError(400, 'Unknown person');

  const supplier = await saveSupplier(q, b.supplier);
  const before = job.workshop_status === 'sent_out' ? null : job.workshop_status;
  if (before) {
    await changeWorkshopStatus(q, actor, jobId, { status: 'sent_out', vendor: supplier.name, dueBack: b.dueBack, followUp: b.followUp, ...(b.vendorRef ? { vendorRef: b.vendorRef } : {}), ...(b.note ? { note: b.note } : {}) });
  } else if (b.vendorRef || b.type === 'deliver') {
    await q.query('UPDATE job_cards SET vendor_ref = COALESCE($2, vendor_ref), repair_vendor = $3 WHERE id = $1', [jobId, b.vendorRef, b.type === 'deliver' ? supplier.name : job.repair_vendor]);
  }
  if (b.type === 'deliver') {
    await q.query('UPDATE job_cards SET supplier_id = $2, vendor_due = COALESCE($3, vendor_due), vendor_followup = COALESCE($4, vendor_followup) WHERE id = $1', [jobId, supplier.id, b.dueBack ?? null, b.followUp ?? null]);
  }

  const no = `${job.job_no}-${b.type === 'deliver' ? 'D' : 'C'}${others.length + 1}`;
  const id = (
    await q.query(
      `INSERT INTO job_cards (company_id, job_no, kind, parent_id, delivery_type, supplier_id, requested_by, status_before, customer_name, contact_name, contact_phone,
         site_address, job_type, description, due_at, item_description, item_make, item_model, item_serial, item_accessories, item_condition,
         under_warranty, warranty_notes, vendor_ref, created_by, map_address)
       VALUES ($1,$2,'delivery',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25) RETURNING id`,
      [
        job.company_id, no, jobId, b.type, supplier.id, b.requestedBy ?? actor.id, before, supplier.name, b.supplier.contactName, b.supplier.phone,
        addressOf(b.supplier), b.type === 'deliver' ? 'Delivery' : 'Collection', b.description, b.dueAt ?? null, job.item_description, job.item_make, job.item_model,
        job.item_serial, b.accessories, b.condition, job.under_warranty, job.warranty_notes, b.vendorRef ?? job.vendor_ref, actor.id, b.supplier.place ? mapAddress(b.supplier.place) : null,
      ],
    )
  ).rows[0].id as string;
  await addEvent(q, { jobId: id, kind: 'created', summary: `Created by ${actor.name}`, actorId: actor.id });
  if (b.assignedTo) await assign(q, actor, id, b.assignedTo);
  const who = b.assignedTo ? (await q.query('SELECT name FROM users WHERE id = $1', [b.assignedTo])).rows[0]?.name : null;
  await tellJob(q, jobId, `${b.type === 'deliver' ? 'Delivery note' : 'Collection'} ${no} made by ${actor.name}, ${who ? `given to ${who}` : 'on paper'}`, actor.id);
  return id;
}

const GoodsBody = z.object({
  address: z.string().trim().min(1, 'Fill in the address').max(500),
  contactName: opt(200), contactPhone: opt(50),
  assignedTo: z.string().uuid().nullish(),
  dueAt: z.string().datetime({ offset: true }).nullish(),
  note: opt(2000),
});

/** Delivery note for what a sale took out of the storeroom and has not brought back. */
async function deliverGoods(q: Q, actor: Actor, outId: string, b: z.infer<typeof GoodsBody>) {
  const o = (await q.query('SELECT * FROM stock_outs WHERE id = $1 FOR UPDATE', [outId])).rows[0];
  if (!o) throw new HttpError(404, 'Not found');
  if (o.destination !== 'sale') throw new HttpError(400, 'Only a sale gets a delivery note here');
  const others = (await q.query('SELECT job_no, status FROM job_cards WHERE stock_out_id = $1', [outId])).rows;
  const live = others.find((d) => d.status !== 'cancelled');
  if (live) throw new HttpError(409, live.status === 'signed' ? `Already delivered and signed on ${live.job_no}` : `${live.job_no} is still open. Give it to someone else, or cancel it first.`);
  const id = (
    await q.query(
      `INSERT INTO job_cards (company_id, job_no, kind, stock_out_id, delivery_type, requested_by, customer_name, contact_name, contact_phone, site_address, job_type, description, due_at, created_by)
       VALUES ($1,$2,'delivery',$3,'deliver',$4,$5,$6,$7,$8,'Delivery',$9,$10,$4) RETURNING id`,
      [o.company_id, `${o.ref_no}-D${others.length + 1}`, outId, actor.id, o.customer_name, b.contactName, b.contactPhone, b.address, b.note ?? 'Deliver the goods and get a signature.', b.dueAt ?? null],
    )
  ).rows[0].id as string;
  const lines = await q.query(
    `INSERT INTO delivery_lines (delivery_id, out_line_id, name, unit, qty, serials)
     SELECT $1, l.id, l.name, l.unit, l.qty - l.returned_qty, ARRAY(SELECT s.serial FROM stock_serials s WHERE s.out_line_id = l.id AND s.status = 'out' ORDER BY s.serial)
     FROM stock_out_lines l WHERE l.out_id = $2 AND l.qty > l.returned_qty`,
    [id, outId],
  );
  if (!lines.rowCount) throw new HttpError(400, 'Everything on this sale came back');
  await addEvent(q, { jobId: id, kind: 'created', summary: `Created by ${actor.name}`, actorId: actor.id });
  if (b.assignedTo) await assign(q, actor, id, b.assignedTo);
  return id;
}

/**
 * Goods came back to the storeroom. A delivery note nobody signed yet no longer lists them, so the customer can't sign for something
 * they didn't get; with nothing left on it, it is cancelled. A signed note stays as it was signed.
 */
export async function takeOffNote(q: Q, actor: Actor, outId: string, back: { lineId: string; qty: number; serials: string[] }[]) {
  const d = (await q.query(`SELECT id, job_no, assigned_to FROM job_cards WHERE stock_out_id = $1 AND status NOT IN ('signed', 'cancelled') FOR UPDATE`, [outId])).rows[0];
  if (!d) return null;
  for (const b of back) {
    await q.query('DELETE FROM delivery_lines WHERE delivery_id = $1 AND out_line_id = $2 AND qty <= $3', [d.id, b.lineId, b.qty]);
    await q.query('UPDATE delivery_lines SET qty = qty - $3, serials = ARRAY(SELECT s FROM unnest(serials) s WHERE s <> ALL($4) ORDER BY s) WHERE delivery_id = $1 AND out_line_id = $2', [d.id, b.lineId, b.qty, b.serials]);
  }
  if (!(await q.query('SELECT 1 FROM delivery_lines WHERE delivery_id = $1', [d.id])).rowCount) {
    await cancelCard(q, actor, d.id, 'everything came back to the storeroom');
    return `${d.job_no} was cancelled, because nothing is left to deliver.`;
  }
  await q.query('UPDATE job_cards SET version = version + 1, updated_at = now() WHERE id = $1', [d.id]);
  await addEvent(q, { jobId: d.id, kind: 'edited', summary: `Some goods came back to the storeroom (${actor.name}), so they are off this note`, actorId: actor.id });
  await notify(q, d.id, [d.assigned_to]);
  return `Delivery note ${d.job_no} was changed. If it is on paper, print it again.`;
}

/** Give a delivery to a driver or technician and send it to their phone. */
async function assign(q: Q, actor: Actor, id: string, to: string | null) {
  await updateCard(q, actor, id, { assignedTo: to });
  const card = await lockCard(q, id);
  if (to && card.status === 'draft') await sendCard(q, actor, id);
}

/** Show what happens to a delivery in the workshop job's own history. */
async function tellJob(q: Q, jobId: string, summary: string, actorId: string, clientTime?: string) {
  await addEvent(q, { jobId, kind: 'delivery', summary, actorId, clientTime });
}

/** The history line for something done on the phone, for the delivery and for the workshop job. */
export async function deliveryProgress(q: Q, actor: Actor, card: any, what: 'start' | 'sign', at: string, name = '') {
  const deliver = card.delivery_type === 'deliver';
  if (!card.parent_id) return what === 'start' ? `${actor.name} has the goods and is on the way` : `Delivered by ${actor.name}, signed for by ${name}`;
  const summary = what === 'start'
    ? deliver ? `${actor.name} has the item and is taking it to ${card.customer_name}` : `${actor.name} is on the way to collect it from ${card.customer_name}`
    : deliver ? `Delivered to ${card.customer_name} by ${actor.name}, signed for by ${name}` : `Collected from ${card.customer_name} by ${actor.name}, handed over and signed by ${name}`;
  await tellJob(q, card.parent_id, `${card.job_no}: ${summary}`, actor.id, at);
  return summary;
}

/** When a workshop job is cancelled or deleted, deliveries nobody has started on are called off too. */
export async function cancelOpenDeliveries(q: Q, actor: Actor, jobId: string, why: string) {
  const open = await q.query(`SELECT id FROM job_cards WHERE parent_id = $1 AND status IN ('draft', 'sent', 'received', 'opened') ORDER BY id`, [jobId]);
  for (const d of open.rows) await cancelCard(q, actor, d.id, why);
}

/** Lock the workshop job, if there is one, and then the delivery. Goods for a customer have no job; the other kind needs the workshop permission. */
async function lockBoth(q: Q, id: string, perms: Permission[] = []) {
  const d = (await q.query(`SELECT parent_id FROM job_cards WHERE id::text = $1 AND kind = 'delivery'`, [id])).rows[0];
  if (!d) throw new HttpError(404, 'Delivery not found');
  if (d.parent_id && !perms.includes('workshop.manage')) throw new HttpError(403, "You don't have permission for this");
  const job = d.parent_id ? await lockCard(q, d.parent_id) : null;
  return { job, card: await lockCard(q, id) };
}

/** Photos of the workshop item that whoever delivers it may see. */
export const ITEM_PHOTOS = `kind = 'photo' AND tag IN ('Booked in', 'Damage found')`;

const SELECT = `SELECT d.id, d.job_no, d.company_id, d.parent_id, d.kind, d.delivery_type, d.status, d.customer_name AS supplier_name, d.contact_name, d.contact_phone,
    d.site_address AS address, d.stock_out_id, o.quote_no, o.file_no, o.invoice_no,
    (SELECT COALESCE(json_agg(json_build_object('name', x.name, 'unit', x.unit, 'qty', x.qty::float, 'serials', x.serials) ORDER BY x.name), '[]') FROM delivery_lines x WHERE x.delivery_id = d.id) AS goods, d.description, d.due_at, d.sent_at, d.started_at, d.signed_at, d.signed_by_name, d.item_description, d.item_make, d.item_model,
    d.item_serial, d.item_accessories, d.item_condition, d.under_warranty, d.warranty_notes, d.vendor_ref, d.created_at, d.assigned_to,
    COALESCE(j.job_no, o.ref_no) AS parent_no, j.workshop_status, u.name AS person_name, u.phone AS person_phone, r.name AS requested_by_name, r.phone AS requested_by_phone,
    (SELECT max(last_seen_at) FROM devices x WHERE x.user_id = d.assigned_to) AS person_last_seen,
    (SELECT COALESCE(json_agg(json_build_object('id', a.id, 'kind', a.kind, 'tag', a.tag, 'taken_at', a.taken_at) ORDER BY a.taken_at), '[]') FROM attachments a WHERE a.job_id = d.id) AS attachments,
    (SELECT COALESCE(json_agg(json_build_object('id', n.id, 'body', n.body, 'written_at', n.written_at, 'author', nu.name) ORDER BY n.written_at), '[]')
       FROM job_notes n LEFT JOIN users nu ON nu.id = n.author_id WHERE n.job_id = d.id) AS notes
  FROM job_cards d LEFT JOIN job_cards j ON j.id = d.parent_id LEFT JOIN stock_outs o ON o.id = d.stock_out_id LEFT JOIN users u ON u.id = d.assigned_to LEFT JOIN users r ON r.id = d.requested_by
  WHERE d.kind = 'delivery' AND j.deleted_at IS NULL`;

export async function registerDeliveries(app: FastifyInstance, db: Db, { office, can, canAny }: Guards) {
  // ---------- suppliers ----------
  app.get('/api/suppliers', { preHandler: office }, async (req) => {
    const { inactive } = req.query as { inactive?: string };
    return (
      await db.query(
        `SELECT s.*, (SELECT count(*)::int FROM job_cards j WHERE j.supplier_id = s.id AND j.workshop_status = 'sent_out' AND j.deleted_at IS NULL AND j.status <> 'cancelled') AS items_there
         FROM suppliers s WHERE $1 OR s.active ORDER BY s.active DESC, lower(s.name)`,
        [inactive === '1'],
      )
    ).rows;
  });
  const editSuppliers = canAny('customers.edit', 'workshop.manage');
  app.post('/api/suppliers', { preHandler: editSuppliers }, async (req) => {
    const b = Supplier.parse(req.body);
    const r = await db.query(`INSERT INTO suppliers (name, contact_name, phone, email, notes, address, ${PLACE_COLS.join(', ')}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`, [
      b.name, b.contactName, b.phone, b.email, b.notes, addressOf(b), ...placeValues(b.place),
    ]).catch(dup);
    return { id: r.rows[0].id };
  });
  app.patch('/api/suppliers/:id', { preHandler: editSuppliers }, async (req) => {
    const { id } = req.params as { id: string };
    const b = Supplier.extend({ active: z.boolean() }).partial().parse(req.body);
    // Only what was sent: the schema turns a missing field into null.
    const keys = (Object.keys(COLS) as (keyof typeof COLS)[]).filter((k) => k in (req.body as object));
    const set: [string, unknown][] = keys.map((k) => [COLS[k], b[k]]);
    if (b.place || 'address' in (req.body as object)) {
      const parts = placeValues(b.place);
      set.push(['address', addressOf(b)], ...PLACE_COLS.map((c, i): [string, unknown] => [c, parts[i]]));
    }
    if (!set.length) return { ok: true };
    const r = await db.query(`UPDATE suppliers SET ${set.map(([c], i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id::text = $1`, [id, ...set.map(([, v]) => v)]).catch(dup);
    if (!r.rowCount) throw new HttpError(404, 'Supplier not found');
    return { ok: true };
  });

  // ---------- deliveries and collections ----------
  app.post('/api/cards/:id/deliveries', { preHandler: can('workshop.manage') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = DeliveryBody.parse(req.body);
    return { id: await tx(db, (q) => createDelivery(q, req.user, id, b)) };
  });

  /** Sales people send goods to customers without being able to run the workshop. */
  const sendGoods = canAny('cards.send', 'workshop.manage', 'stock.manage');
  app.post('/api/stock/outs/:id/delivery', { preHandler: sendGoods }, async (req) => {
    const { id } = req.params as { id: string };
    const b = GoodsBody.parse(req.body);
    return { id: await tx(db, (q) => deliverGoods(q, req.user, id, b)) };
  });

  app.get('/api/deliveries', { preHandler: office }, async (req) => {
    const p = z.object({ jobId: z.string().uuid().optional(), companyId: z.string().optional(), show: z.enum(['open', 'all']).default('open') }).parse(req.query);
    const r = await db.query(
      `${SELECT} AND ($1::uuid IS NULL OR d.parent_id = $1) AND ($2::text IS NULL OR d.company_id = $2) AND ($3 OR d.status NOT IN ('signed', 'cancelled'))
       ORDER BY d.created_at DESC LIMIT 300`,
      [p.jobId ?? null, p.companyId ?? null, p.show === 'all' || !!p.jobId],
    );
    return r.rows.map((d) => ({ ...d, ...ragFor(d) }));
  });

  app.get('/api/deliveries/:id', { preHandler: office }, async (req) => {
    const d = (await db.query(`${SELECT} AND d.id::text = $1`, [(req.params as { id: string }).id])).rows[0];
    if (!d) throw new HttpError(404, 'Delivery not found');
    const photos = (await db.query(`SELECT id, tag, taken_at FROM attachments WHERE job_id = $1 AND ${ITEM_PHOTOS} ORDER BY taken_at`, [d.parent_id])).rows;
    return { ...d, ...ragFor(d), item_photos: photos };
  });

  app.patch('/api/deliveries/:id', { preHandler: sendGoods }, async (req) => {
    const { id } = req.params as { id: string };
    const b = z.object({ assignedTo: z.string().uuid().nullable() }).parse(req.body);
    await tx(db, async (q) => {
      const { job, card } = await lockBoth(q, id, req.perms);
      if (['signed', 'cancelled'].includes(card.status)) throw new HttpError(400, 'This delivery is finished');
      if (b.assignedTo === card.assigned_to) return;
      await assign(q, req.user, id, b.assignedTo);
      const who = b.assignedTo ? (await q.query('SELECT name FROM users WHERE id = $1', [b.assignedTo])).rows[0].name : null;
      if (job) await tellJob(q, job.id, `${card.job_no} ${who ? `given to ${who}` : 'taken off the phone, on paper now'} by ${req.user.name}`, req.user.id);
    });
    return { ok: true };
  });

  /** A paper note came back signed (or the driver's phone couldn't be used). */
  app.post('/api/deliveries/:id/signed', { preHandler: sendGoods }, async (req) => {
    const { id } = req.params as { id: string };
    const { name } = z.object({ name: z.string().trim().min(1).max(200) }).parse(req.body);
    await tx(db, async (q) => {
      const { job, card } = await lockBoth(q, id, req.perms);
      if (['signed', 'cancelled'].includes(card.status)) throw new HttpError(400, 'This delivery is already finished');
      await q.query(
        `UPDATE job_cards SET status = 'signed', signed_by_name = $2, signed_at = now(), done_at = COALESCE(done_at, now()), version = version + 1, updated_at = now() WHERE id = $1`,
        [id, name],
      );
      const summary = `Paper note signed by ${name}, recorded by ${req.user.name}`;
      await addEvent(q, { jobId: id, kind: 'signed', summary, actorId: req.user.id });
      if (job) await tellJob(q, job.id, `${card.job_no}: ${summary}`, req.user.id);
      await notify(q, id, [card.assigned_to]);
    });
    return { ok: true };
  });

  app.post('/api/deliveries/:id/cancel', { preHandler: sendGoods }, async (req) => {
    const { id } = req.params as { id: string };
    await tx(db, async (q) => {
      const { job, card } = await lockBoth(q, id, req.perms);
      if (['signed', 'cancelled'].includes(card.status)) throw new HttpError(400, 'This delivery is already finished');
      await cancelCard(q, req.user, id, '');
      // It never left, so the item goes back to where it was in the workshop.
      const stillHere = job && card.delivery_type === 'deliver' && card.status_before && !card.started_at && job.workshop_status === 'sent_out';
      if (stillHere) {
        await q.query('UPDATE job_cards SET workshop_status = $2, sent_out_at = NULL, version = version + 1, updated_at = now() WHERE id = $1', [job.id, card.status_before]);
        if (job.assigned_to && job.sent_at) await notify(q, job.id, [job.assigned_to]);
      }
      if (job) await tellJob(q, job.id, `${card.job_no} cancelled by ${req.user.name}${stillHere ? '. The item is still in the workshop' : ''}`, req.user.id);
    });
    return { ok: true };
  });
}
