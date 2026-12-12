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

export interface Actor {
  id: string;
  name: string;
  role: 'admin' | 'office' | 'tech';
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** Tell a user's phones that a card changed. */
export async function notify(q: Q, jobId: string, userIds: (string | null | undefined)[]) {
  const ids = [...new Set(userIds.filter((x): x is string => !!x))];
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

async function assertTech(q: Q, userId: string, companyId: string) {
  const r = await q.query(
    `SELECT 1 FROM users u JOIN user_companies uc ON uc.user_id = u.id
     WHERE u.id = $1 AND u.active AND u.role = 'tech' AND uc.company_id = $2`,
    [userId, companyId],
  );
  if (!r.rowCount) throw new HttpError(400, 'That technician does not work for this company or is inactive');
}

export interface CardInput {
  companyId: string;
  kind?: 'onsite' | 'workshop';
  customerId?: string | null;
  customerName: string;
  siteAddress?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  jobType?: string | null;
  description: string;
  priority?: 'low' | 'normal' | 'high' | 'urgent';
  dueAt?: string | null;
  assignedTo?: string | null;
  itemDescription?: string | null;
  itemSerial?: string | null;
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
       job_type, description, priority, due_at, assigned_to, item_description, item_serial, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
    [
      input.companyId, jobNo, input.kind ?? 'onsite', input.customerId ?? null, input.customerName, input.siteAddress ?? null,
      input.contactName ?? null, input.contactPhone ?? null, input.jobType ?? null, input.description, input.priority ?? 'normal',
      input.dueAt ?? null, input.assignedTo ?? null, input.itemDescription ?? null, input.itemSerial ?? null, actor.id,
    ],
  );
  const id = r.rows[0].id as string;
  await addEvent(q, { jobId: id, kind: 'created', summary: `Created by ${actor.name}`, actorId: actor.id });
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
  customerName: 'customer_name', siteAddress: 'site_address', contactName: 'contact_name', contactPhone: 'contact_phone',
  jobType: 'job_type', description: 'description', priority: 'priority', dueAt: 'due_at',
  itemDescription: 'item_description', itemSerial: 'item_serial', repairRoute: 'repair_route', repairVendor: 'repair_vendor',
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
    if (to) await assertTech(q, to, card.company_id);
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

// ---------- read models ----------

export type Rag = 'red' | 'amber' | 'green' | 'grey';
export const NOT_PICKED_UP_MINUTES = 15;

/** Traffic light for the office list and dashboard. Pure, so it is easy to test and to tune with Rino. */
export function ragFor(c: { status: Status; due_at: Date | null; sent_at: Date | null }, now = new Date()): { rag: Rag; reason: string } {
  const min = (ms: number) => Math.round(ms / 60000);
  if (c.status === 'draft') return { rag: 'grey', reason: 'Draft, not sent' };
  if (c.status === 'cancelled') return { rag: 'grey', reason: 'Cancelled' };
  if (c.status === 'signed') return { rag: 'green', reason: 'Signed off' };
  if (c.status === 'sent' && c.sent_at && now.getTime() - c.sent_at.getTime() > NOT_PICKED_UP_MINUTES * 60000) {
    return { rag: 'red', reason: `Not on the technician's phone after ${min(now.getTime() - c.sent_at.getTime())} min` };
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
    q.query('SELECT n.id, n.body, n.written_at, u.name AS author FROM job_notes n LEFT JOIN users u ON u.id = n.author_id WHERE job_id = $1 ORDER BY written_at', [id]),
    q.query('SELECT id, kind, tag, taken_at FROM attachments WHERE job_id = $1 ORDER BY taken_at', [id]),
    q.query('SELECT name, brand_color FROM companies WHERE id = $1', [c.company_id]),
  ]);
  return {
    id: c.id, version: c.version, jobNo: c.job_no, companyId: c.company_id, companyName: co.rows[0]?.name, brandColor: co.rows[0]?.brand_color,
    kind: c.kind, status: c.status, customerName: c.customer_name, siteAddress: c.site_address, contactName: c.contact_name,
    contactPhone: c.contact_phone, jobType: c.job_type, description: c.description, priority: c.priority, dueAt: c.due_at,
    itemDescription: c.item_description, itemSerial: c.item_serial, signedByName: c.signed_by_name,
    parts: parts.rows, notes: notes.rows, attachments: atts.rows,
  };
}
