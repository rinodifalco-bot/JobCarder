import { dayOf, showDay, workdaysSince } from './dates.js';
import type { Q } from './db.js';

export const STATUSES = ['draft', 'sent', 'received', 'opened', 'started', 'done', 'signed', 'cancelled'] as const;
export type Status = (typeof STATUSES)[number];
const RANK: Record<Status, number> = { draft: 0, sent: 1, received: 2, opened: 3, started: 4, done: 5, signed: 6, cancelled: 99 };

/** Status only ever moves forward from technician activity, so late or replayed ops can't undo progress. */
export function forward(current: Status, target: Status): Status {
  if (current === 'cancelled') return current;
  return RANK[target] > RANK[current] ? target : current;
}
export const rank = (s: Status) => RANK[s];

export type Role = 'admin' | 'office' | 'tech' | 'driver';
/** People who work from the phone app and only see what is assigned to them. */
export const onPhone = (role: Role) => role === 'tech' || role === 'driver';

export interface Actor {
  id: string;
  name: string;
  role: Role;
  /** Signed in with a PIN on the storeroom computer: only the stock pages work. */
  scope?: 'storeroom';
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/**
 * Tell a user's phones that a card changed.
 *
 * The lock makes change_log numbers for one user become visible in order. Without it, change 11 could be committed while
 * change 10 is still in progress; a phone that syncs in between would move its cursor to 11 and never hear about 10.
 */
export async function notify(q: Q, jobId: string, userIds: (string | null | undefined)[]) {
  const ids = [...new Set(userIds.filter((x): x is string => !!x))].sort(); // same lock order everywhere
  for (const u of ids) await q.query(`SELECT pg_advisory_xact_lock(hashtext('change_log'), hashtext($1))`, [u]);
  for (const u of ids) await q.query('INSERT INTO change_log (job_id, user_id) VALUES ($1, $2)', [jobId, u]);
}

export async function addEvent(
  q: Q,
  e: { jobId: string; kind: string; summary: string; actorId?: string | null; deviceId?: string | null; clientTime?: Date | string; data?: unknown },
) {
  await q.query(
    `INSERT INTO job_events (job_id, kind, summary, actor_id, device_id, client_time, data)
     VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, now()), $7)`,
    [e.jobId, e.kind, e.summary, e.actorId ?? null, e.deviceId ?? null, e.clientTime ?? null, e.data === undefined ? null : JSON.stringify(e.data)],
  );
}

async function userName(q: Q, id: string | null): Promise<string> {
  if (!id) return 'nobody';
  const r = await q.query('SELECT name FROM users WHERE id = $1', [id]);
  return r.rows[0]?.name ?? 'unknown user';
}

/** Jobs go to technicians. Deliveries may also go to a driver. */
async function assertTech(q: Q, userId: string, companyId: string, kind?: string) {
  const r = await q.query(
    `SELECT 1 FROM users u JOIN user_companies uc ON uc.user_id = u.id
     WHERE u.id = $1 AND u.active AND u.role = ANY($3) AND uc.company_id = $2`,
    [userId, companyId, kind === 'delivery' ? ['tech', 'driver'] : ['tech']],
  );
  if (!r.rowCount) throw new HttpError(400, kind === 'delivery' ? 'That person does not work for this company, is inactive, or is not a driver or technician' : 'That technician does not work for this company or is inactive');
}

export interface CardInput {
  companyId: string;
  kind?: 'onsite' | 'workshop';
  customerId?: string | null;
  siteId?: string | null;
  customerName: string;
  siteAddress?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
  jobType?: string | null;
  description: string;
  priority?: 'low' | 'normal' | 'high' | 'urgent';
  dueAt?: string | null;
  assignedTo?: string | null;
  itemDescription?: string | null;
  itemSerial?: string | null;
  itemMake?: string | null;
  itemModel?: string | null;
  itemAccessories?: string | null;
  itemCondition?: string | null;
  itemPassword?: string | null;
  underWarranty?: boolean | null;
  warrantyNotes?: string | null;
}

export async function createCard(q: Q, actor: Actor, input: CardInput, send: boolean): Promise<string> {
  const co = await q.query(
    `UPDATE companies SET next_job_no = next_job_no + 1 WHERE id = $1 RETURNING job_prefix, next_job_no - 1 AS no`,
    [input.companyId],
  );
  if (!co.rowCount) throw new HttpError(400, 'Unknown company');
  if (input.assignedTo) await assertTech(q, input.assignedTo, input.companyId);
  const jobNo = `${co.rows[0].job_prefix}-${co.rows[0].no}`;
  const r = await q.query(
    `INSERT INTO job_cards (company_id, job_no, kind, customer_id, customer_name, site_address, contact_name, contact_phone,
       job_type, description, priority, due_at, assigned_to, item_description, item_serial, created_by, site_id, contact_email)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`,
    [
      input.companyId, jobNo, input.kind ?? 'onsite', input.customerId ?? null, input.customerName, input.siteAddress ?? null,
      input.contactName ?? null, input.contactPhone ?? null, input.jobType ?? null, input.description, input.priority ?? 'normal',
      input.dueAt ?? null, input.assignedTo ?? null, input.itemDescription ?? null, input.itemSerial ?? null, actor.id, input.siteId ?? null, input.contactEmail ?? null,
    ],
  );
  const id = r.rows[0].id as string;
  await addEvent(q, { jobId: id, kind: 'created', summary: `Created by ${actor.name}`, actorId: actor.id });
  if (input.underWarranty != null || input.warrantyNotes) {
    await q.query('UPDATE job_cards SET under_warranty = $2, warranty_notes = $3 WHERE id = $1', [id, input.underWarranty ?? null, input.warrantyNotes ?? null]);
  }
  if (input.kind === 'workshop') {
    await q.query(
      'UPDATE job_cards SET item_make = $2, item_model = $3, item_accessories = $4, item_condition = $5, item_password = $6 WHERE id = $1',
      [id, input.itemMake ?? null, input.itemModel ?? null, input.itemAccessories ?? null, input.itemCondition ?? null, input.itemPassword ?? null],
    );
    const { bookIn } = await import('./workshop.js');
    await bookIn(q, actor, id);
  }
  if (send) await sendCard(q, actor, id);
  return id;
}

export async function lockCard(q: Q, id: string) {
  const r = await q.query('SELECT * FROM job_cards WHERE id = $1 FOR UPDATE', [id]);
  if (!r.rowCount) throw new HttpError(404, 'Job card not found');
  return r.rows[0];
}

/** Send (or resend) a card to its technician's phone. */
export async function sendCard(q: Q, actor: Actor, id: string) {
  const card = await lockCard(q, id);
  if (!card.assigned_to) throw new HttpError(400, 'Assign a technician before sending');
  if (card.status === 'cancelled') throw new HttpError(400, 'This job card is cancelled');
  const tech = await userName(q, card.assigned_to);
  const resend = card.status !== 'draft';
  await q.query(
    `UPDATE job_cards SET status = CASE WHEN status = 'draft' THEN 'sent' ELSE status END,
       sent_at = COALESCE(sent_at, now()), version = version + 1, updated_at = now() WHERE id = $1`,
    [id],
  );
  await addEvent(q, {
    jobId: id, kind: resend ? 'resent' : 'sent', summary: `${resend ? 'Resent' : 'Sent'} to ${tech}'s phone`,
    actorId: actor.id, data: { to: card.assigned_to },
  });
  await notify(q, id, [card.assigned_to]);
}

const EDITABLE: Record<string, string> = {
  customerName: 'customer_name', siteId: 'site_id', siteAddress: 'site_address', contactName: 'contact_name', contactPhone: 'contact_phone', contactEmail: 'contact_email',
  jobType: 'job_type', description: 'description', priority: 'priority', dueAt: 'due_at',
  itemDescription: 'item_description', itemSerial: 'item_serial', repairRoute: 'repair_route', repairVendor: 'repair_vendor',
  itemMake: 'item_make', itemModel: 'item_model', itemAccessories: 'item_accessories', itemCondition: 'item_condition', itemPassword: 'item_password',
  vendorRef: 'vendor_ref', underWarranty: 'under_warranty', warrantyNotes: 'warranty_notes',
  faultFound: 'fault_found', resolution: 'resolution',
};

export async function updateCard(q: Q, actor: Actor, id: string, patch: Record<string, unknown>) {
  const card = await lockCard(q, id);
  if (card.status === 'cancelled') throw new HttpError(400, 'This job card is cancelled');
  const sets: string[] = [];
  const vals: unknown[] = [];
  const changed: string[] = [];
  for (const [k, col] of Object.entries(EDITABLE)) {
    if (k in patch) {
      vals.push(patch[k] ?? null);
      sets.push(`${col} = $${vals.length}`);
      changed.push(k);
    }
  }
  let reassigned: { from: string | null; to: string | null } | null = null;
  if ('assignedTo' in patch && (patch.assignedTo ?? null) !== card.assigned_to) {
    const to = (patch.assignedTo as string | null) ?? null;
    if (to) await assertTech(q, to, card.company_id, card.kind);
    reassigned = { from: card.assigned_to, to };
    vals.push(to);
    sets.push(`assigned_to = $${vals.length}`);
    // The new phone has not got it yet: drop back to "sent" (or stay draft).
    if (rank(card.status) >= rank('sent') && rank(card.status) < rank('done')) {
      sets.push(`status = '${to ? 'sent' : 'draft'}'`, 'received_at = NULL');
    }
  }
  if (!sets.length) return;
  sets.push('version = version + 1', 'updated_at = now()');
  await q.query(`UPDATE job_cards SET ${sets.join(', ')} WHERE id = $${vals.length + 1}`, [...vals, id]);
  if (changed.length) {
    await addEvent(q, { jobId: id, kind: 'edited', summary: `Edited by ${actor.name}: ${changed.join(', ')}`, actorId: actor.id });
  }
  if (reassigned) {
    const [a, b] = [await userName(q, reassigned.from), await userName(q, reassigned.to)];
    await addEvent(q, { jobId: id, kind: 'reassigned', summary: `Reassigned from ${a} to ${b}`, actorId: actor.id, data: reassigned });
  }
  if (card.status !== 'draft') await notify(q, id, [card.assigned_to, reassigned?.to]);
}

export async function cancelCard(q: Q, actor: Actor, id: string, reason: string) {
  const card = await lockCard(q, id);
  await q.query(`UPDATE job_cards SET status = 'cancelled', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
  await addEvent(q, { jobId: id, kind: 'cancelled', summary: `Cancelled by ${actor.name}${reason ? ': ' + reason : ''}`, actorId: actor.id });
  await notify(q, id, [card.assigned_to]);
}

/** The office marks an on-site job done, for work finished without the phone app (e.g. phoned in by the technician). */
export async function markDoneInOffice(q: Q, actor: Actor, id: string, note: string) {
  const card = await lockCard(q, id);
  if (card.kind === 'workshop') throw new HttpError(400, 'Workshop items are finished with "Ready for collection"');
  if (['done', 'signed', 'cancelled'].includes(card.status)) throw new HttpError(400, `This job is already ${card.status}`);
  await q.query(
    `UPDATE job_cards SET status = 'done', done_at = COALESCE(done_at, now()),
       accounting_status = CASE WHEN accounting_status = 'none' THEN 'ready' ELSE accounting_status END,
       version = version + 1, updated_at = now() WHERE id = $1`,
    [id],
  );
  await addEvent(q, { jobId: id, kind: 'done', summary: `Marked done in the office by ${actor.name}${note ? ': ' + note : ''}`, actorId: actor.id });
  await notify(q, id, [card.assigned_to]);
}

// ---------- read models ----------

export type Rag = 'red' | 'amber' | 'green' | 'grey';
export const NOT_PICKED_UP_MINUTES = 15;

export interface WorkshopTimes {
  workshop_status?: string | null; ready_at?: Date | null; sent_out_at?: Date | null; booked_in_at?: Date | null;
  customer_updated_at?: Date | null; update_after_days?: number; vendor_due?: string | null; vendor_followup?: string | null;
}

/** Why someone should ask the supplier about this item today, or null. */
export function supplierDue(c: WorkshopTimes, now = new Date()): string | null {
  if (c.workshop_status !== 'sent_out') return null;
  const today = dayOf(now);
  const late = c.vendor_due && c.vendor_due < today ? `Supplier is late, expected back ${showDay(c.vendor_due)}` : null;
  if (c.vendor_followup) return c.vendor_followup <= today ? late ?? 'Time to ask the supplier for an update' : null;
  return c.vendor_due ? late : 'No date from the supplier yet';
}

/** Why the customer should hear from us today, or null. */
export function customerDue(c: WorkshopTimes, now = new Date()): string | null {
  if (!c.workshop_status || c.workshop_status === 'collected') return null;
  if (c.workshop_status === 'ready') return c.ready_at && !(c.customer_updated_at && c.customer_updated_at >= c.ready_at) ? 'Ready, but the customer has not been told' : null;
  const last = c.customer_updated_at ?? c.booked_in_at;
  const days = last ? workdaysSince(dayOf(last), dayOf(now)) : 0;
  return days >= (c.update_after_days ?? 3) ? `Customer has not heard from us for ${days} working days` : null;
}

/** Traffic light for the office list and dashboard. Pure, so it is easy to test and to tune with Rino. */
export function ragFor(
  c: { status: Status; due_at: Date | null; sent_at: Date | null; kind?: string } & WorkshopTimes,
  now = new Date(),
): { rag: Rag; reason: string } {
  const min = (ms: number) => Math.round(ms / 60000);
  const days = (d: Date) => Math.floor((now.getTime() - d.getTime()) / 86400000);
  if (c.kind === 'workshop' && c.status !== 'cancelled' && c.status !== 'signed') {
    if (c.due_at && c.due_at < now && rank(c.status) < rank('done')) return { rag: 'red', reason: `Overdue by ${min(now.getTime() - c.due_at.getTime())} min` };
    if (c.workshop_status === 'ready') {
      const d = c.ready_at ? days(c.ready_at) : 0;
      return d >= 7 ? { rag: 'red', reason: `Ready for collection for ${d} days` } : { rag: 'amber', reason: customerDue(c, now) ?? 'Ready, waiting for the customer to collect' };
    }
    if (c.workshop_status === 'sent_out' && c.sent_out_at && days(c.sent_out_at) >= 14) return { rag: 'amber', reason: `At the supplier for ${days(c.sent_out_at)} days` };
    if (c.workshop_status === 'sent_out' && c.vendor_due && c.vendor_due < dayOf(now)) return { rag: 'amber', reason: `Supplier is late, expected back ${showDay(c.vendor_due)}` };
    const due = supplierDue(c, now) ?? customerDue(c, now);
    if (due) return { rag: 'amber', reason: due };
    return { rag: 'green', reason: 'In the workshop' };
  }
  if (c.kind === 'delivery' && c.status === 'draft') return { rag: 'amber', reason: 'On paper, waiting for the signed copy' };
  if (c.status === 'draft') return { rag: 'grey', reason: 'Draft, not sent' };
  if (c.status === 'cancelled') return { rag: 'grey', reason: 'Cancelled' };
  if (c.status === 'signed') return { rag: 'green', reason: 'Signed off' };
  if (c.status === 'sent' && c.sent_at && now.getTime() - c.sent_at.getTime() > NOT_PICKED_UP_MINUTES * 60000) {
    return { rag: 'red', reason: `Not on the ${c.kind === 'delivery' ? 'driver' : 'technician'}'s phone after ${min(now.getTime() - c.sent_at.getTime())} min` };
  }
  if (c.due_at && c.due_at < now && rank(c.status) < rank('done')) {
    return { rag: 'red', reason: `Overdue by ${min(now.getTime() - c.due_at.getTime())} min` };
  }
  if (c.status === 'done') return { rag: 'amber', reason: 'Done, waiting for customer signature' };
  if (c.due_at && c.due_at.getTime() - now.getTime() < 2 * 3600000 && rank(c.status) < rank('started')) {
    return { rag: 'amber', reason: `Due in ${min(c.due_at.getTime() - now.getTime())} min, not started` };
  }
  if (c.status === 'sent') return { rag: 'amber', reason: 'Waiting for the phone to pick it up' };
  return { rag: 'green', reason: 'On track' };
}

/** What a technician's phone stores for one card. */
export async function cardForPhone(q: Q, id: string) {
  const c = (await q.query('SELECT * FROM job_cards WHERE id = $1', [id])).rows[0];
  if (!c) return null;
  const [parts, notes, atts, co] = await Promise.all([
    q.query('SELECT id, name, part_code, qty::float AS qty, unit, added_at FROM job_parts WHERE job_id = $1 AND removed_at IS NULL ORDER BY added_at', [id]),
    q.query('SELECT n.id, n.body, n.written_at, n.internal, u.name AS author FROM job_notes n LEFT JOIN users u ON u.id = n.author_id WHERE job_id = $1 ORDER BY written_at', [id]),
    q.query('SELECT id, kind, tag, taken_at FROM attachments WHERE job_id = $1 ORDER BY taken_at', [id]),
    q.query('SELECT name, brand_color FROM companies WHERE id = $1', [c.company_id]),
  ]);
  const goods = c.stock_out_id && (
    await q.query(
      `SELECT o.ref_no AS "parentNo", o.quote_no AS "quoteNo", o.file_no AS "fileNo", r.name AS "requestedBy", r.phone AS "requestedByPhone", '[]'::json AS "itemPhotos",
         (SELECT COALESCE(json_agg(json_build_object('name', l.name, 'unit', l.unit, 'qty', l.qty::float, 'serials', l.serials) ORDER BY l.name), '[]') FROM delivery_lines l WHERE l.delivery_id = $3) AS goods
       FROM stock_outs o LEFT JOIN users r ON r.id = $2 WHERE o.id = $1`,
      [c.stock_out_id, c.requested_by, id],
    )
  ).rows[0];
  const d = goods || c.parent_id && (
    await q.query(
      `SELECT j.job_no AS "parentNo", r.name AS "requestedBy", r.phone AS "requestedByPhone",
         (SELECT COALESCE(json_agg(json_build_object('id', a.id, 'tag', a.tag, 'taken_at', a.taken_at) ORDER BY a.taken_at), '[]')
            FROM attachments a WHERE a.job_id = j.id AND a.kind = 'photo' AND a.tag IN ('Booked in', 'Damage found')) AS "itemPhotos"
       FROM job_cards j LEFT JOIN users r ON r.id = $2 WHERE j.id = $1`,
      [c.parent_id, c.requested_by],
    )
  ).rows[0];
  return {
    delivery: d ? { ...d, type: c.delivery_type, make: c.item_make, model: c.item_model, accessories: c.item_accessories, condition: c.item_condition, vendorRef: c.vendor_ref,
      // Left out if the address was changed since.
      mapAddress: c.map_address && c.site_address?.endsWith(c.map_address) ? c.map_address : null } : null,
    id: c.id, version: c.version, jobNo: c.job_no, companyId: c.company_id, companyName: co.rows[0]?.name, brandColor: co.rows[0]?.brand_color,
    kind: c.kind, status: c.status, customerName: c.customer_name, siteAddress: c.site_address, contactName: c.contact_name,
    contactPhone: c.contact_phone, jobType: c.job_type, description: c.description, priority: c.priority, dueAt: c.due_at,
    itemDescription: c.item_description, itemSerial: c.item_serial, signedByName: c.signed_by_name, signedAt: c.signed_at, underWarranty: c.under_warranty,
    parts: parts.rows, notes: notes.rows, attachments: atts.rows,
  };
}

// ---------- office additions to a card (they reach the phone like any other change) ----------

export async function touch(q: Q, card: any) {
  await q.query('UPDATE job_cards SET version = version + 1, updated_at = now() WHERE id = $1', [card.id]);
  if (card.status !== 'draft') await notify(q, card.id, [card.assigned_to]);
}

export async function addOfficeNote(q: Q, actor: Actor, id: string, body: string, internal: boolean) {
  const card = await lockCard(q, id);
  await q.query('INSERT INTO job_notes (job_id, body, author_id, written_at, internal) VALUES ($1,$2,$3,now(),$4)', [id, body, actor.id, internal]);
  await addEvent(q, { jobId: id, kind: 'note', summary: `${internal ? 'Internal note' : 'Note'} from ${actor.name}`, actorId: actor.id, data: { text: body } });
  await touch(q, card);
}

export async function addOfficeParts(q: Q, actor: Actor, id: string, items: { partId?: string | null; name: string; qty: number; unit?: string | null; partCode?: string | null }[], how = ''): Promise<string[]> {
  const card = await lockCard(q, id);
  const ids: string[] = [];
  for (const it of items) {
    // The catalogue price at the time is kept on the job, so a later price change doesn't alter it.
    const r = await q.query(
      `INSERT INTO job_parts (job_id, part_id, name, part_code, qty, unit, added_by, added_at, unit_price)
       VALUES ($1,$2,$3,$4,$5,$6,$7,now(), (SELECT sell_price FROM parts WHERE id = $2)) RETURNING id`,
      [id, it.partId ?? null, it.name, it.partCode ?? null, it.qty, it.unit ?? null, actor.id],
    );
    ids.push(r.rows[0].id);
  }
  await addEvent(q, { jobId: id, kind: 'part', summary: `Parts added by ${actor.name}${how && ` ${how}`}: ${items.map((i) => `${i.name} x${i.qty}`).join(', ')}`, actorId: actor.id });
  await touch(q, card);
  return ids;
}

export async function removeOfficePart(q: Q, actor: Actor, id: string, partRowId: string) {
  const card = await lockCard(q, id);
  const st = (await q.query('SELECT o.ref_no FROM stock_out_lines l JOIN stock_outs o ON o.id = l.out_id WHERE l.job_part_id = $1 AND l.returned_qty < l.qty', [partRowId])).rows[0];
  if (st) throw new HttpError(400, `This came from the storeroom (${st.ref_no}). Bring it back there and it leaves the job card.`);
  const r = await q.query('UPDATE job_parts SET removed_at = now() WHERE id = $1 AND job_id = $2 AND removed_at IS NULL RETURNING name', [partRowId, id]);
  if (!r.rowCount) throw new HttpError(404, 'Part not found on this job card');
  await addEvent(q, { jobId: id, kind: 'part_removed', summary: `Part removed by ${actor.name}: ${r.rows[0].name}`, actorId: actor.id });
  await touch(q, card);
}
