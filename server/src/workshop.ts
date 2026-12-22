/** Workshop booking-in: status changes, labels for Zebra printers. */
import type { FastifyInstance } from 'fastify';
import type { Guards } from './perms.js';
import { z } from 'zod';
import { tx, type Db, type Q } from './db.js';
import { addWorkdays, dayOf } from './dates.js';
import { addEvent, forward, HttpError, lockCard, notify, type Actor, type Status } from './jobs.js';

export const WORKSHOP_STATUSES = ['booked_in', 'diagnosing', 'awaiting_parts', 'in_repair', 'sent_out', 'back_from_vendor', 'ready', 'collected'] as const;
export type WorkshopStatus = (typeof WORKSHOP_STATUSES)[number];
export const WORKSHOP_LABEL: Record<WorkshopStatus, string> = {
  booked_in: 'Booked in', diagnosing: 'Diagnosing', awaiting_parts: 'Waiting for parts', in_repair: 'In repair',
  sent_out: 'Sent out for repair', back_from_vendor: 'Back from supplier', ready: 'Ready for collection', collected: 'Collected',
};
/** The card's main status follows the workshop status, so lists, dashboard and reports treat both kinds of job alike. */
const MAIN: Record<WorkshopStatus, Status> = {
  booked_in: 'received', diagnosing: 'started', awaiting_parts: 'started', in_repair: 'started', sent_out: 'started',
  back_from_vendor: 'started', ready: 'done', collected: 'signed',
};

/** Called right after a workshop card is created. */
export async function bookIn(q: Q, actor: Actor, id: string) {
  await q.query(
    `UPDATE job_cards SET status = 'received', workshop_status = 'booked_in', booked_in_at = now(), received_at = now() WHERE id = $1`,
    [id],
  );
  await addEvent(q, { jobId: id, kind: 'booked_in', summary: `Booked into the workshop by ${actor.name}`, actorId: actor.id });
}

export const WorkshopChange = z.object({
  status: z.enum(WORKSHOP_STATUSES),
  vendor: z.string().trim().max(200).optional(),
  vendorRef: z.string().trim().max(100).optional(),
  collectedBy: z.string().trim().max(200).optional(),
  /** For an item going to a supplier: when it should be back, and when to ask how it is going. */
  dueBack: z.string().date().nullish(),
  followUp: z.string().date().nullish(),
  note: z.string().trim().max(2000).optional(),
  faultFound: z.string().trim().max(5000).optional(),
  resolution: z.string().trim().max(5000).optional(),
});

export async function changeWorkshopStatus(q: Q, actor: Actor, id: string, b: z.infer<typeof WorkshopChange>) {
  const card = await lockCard(q, id);
  if (card.kind !== 'workshop') throw new HttpError(400, 'This is not a workshop job');
  if (card.status === 'cancelled') throw new HttpError(400, 'This job card is cancelled');
  if (b.status === 'sent_out' && !b.vendor && !card.repair_vendor) throw new HttpError(400, 'Say which supplier it is going to');
  if (b.status === 'collected' && !b.collectedBy) throw new HttpError(400, 'Enter the name of the person collecting it');

  const stamp: Partial<Record<WorkshopStatus, string>> = { sent_out: 'sent_out_at', back_from_vendor: 'returned_at', ready: 'ready_at', collected: 'collected_at' };
  const sets = ['workshop_status = $2', 'status = $3', 'version = version + 1', 'updated_at = now()'];
  const vals: unknown[] = [id, b.status, forward(card.status, MAIN[b.status])];
  if (stamp[b.status]) sets.push(`${stamp[b.status]} = now()`);
  if (MAIN[b.status] === 'started') sets.push('started_at = COALESCE(started_at, now())');
  if (b.status === 'ready') sets.push('done_at = COALESCE(done_at, now())', "accounting_status = CASE WHEN accounting_status = 'none' THEN 'ready' ELSE accounting_status END");
  if (b.status === 'sent_out') {
    sets.push("repair_route = 'outsourced'");
    vals.push(b.dueBack ?? null, b.followUp ?? addWorkdays(dayOf(new Date()), 3));
    sets.push(`vendor_due = $${vals.length - 1}`, `vendor_followup = $${vals.length}`, 'vendor_status = NULL', 'vendor_replied_at = NULL');
    if (b.vendor) { vals.push(b.vendor); sets.push(`repair_vendor = $${vals.length}`); }
  }
  if (b.vendorRef) { vals.push(b.vendorRef); sets.push(`vendor_ref = $${vals.length}`); }
  if (b.status === 'collected') {
    vals.push(b.collectedBy);
    sets.push(`collected_by_name = $${vals.length}`, `signed_by_name = COALESCE(signed_by_name, $${vals.length})`, 'signed_at = COALESCE(signed_at, now())');
  }
  if (['in_repair', 'diagnosing'].includes(b.status) && !card.repair_route) sets.push("repair_route = 'inhouse'");
  // For the workshop bible: what was wrong and what fixed it (asked when marking ready).
  if (b.faultFound) { vals.push(b.faultFound); sets.push(`fault_found = $${vals.length}`); }
  if (b.resolution) { vals.push(b.resolution); sets.push(`resolution = $${vals.length}`); }
  await q.query(`UPDATE job_cards SET ${sets.join(', ')} WHERE id = $1`, vals);

  let summary = `${WORKSHOP_LABEL[b.status]} (${actor.name})`;
  if (b.status === 'sent_out') summary = `Sent out to ${b.vendor ?? card.repair_vendor}${b.vendorRef ? `, ref ${b.vendorRef}` : ''} (${actor.name})`;
  if (b.status === 'collected') summary = `Collected by ${b.collectedBy} (handed over by ${actor.name})`;
  await addEvent(q, { jobId: id, kind: 'workshop', summary, actorId: actor.id, data: { status: b.status, note: b.note } });
  if (b.note) await q.query('INSERT INTO job_notes (job_id, body, author_id, written_at, internal) VALUES ($1,$2,$3,now(),true)', [id, b.note, actor.id]);
  if (card.assigned_to && card.sent_at) await notify(q, id, [card.assigned_to]);
}

/** ZPL text for a Zebra label. Zebra printers are 203 dpi (8 dots per mm) unless set otherwise. */
export function zplLabel(o: { jobNo: string; customer: string; item: string; date: Date; widthMm: number; heightMm: number; copies?: number }) {
  const clean = (s: string) => s.replace(/[\^~\\]/g, ' ').slice(0, 80);
  const w = o.widthMm * 8;
  const h = o.heightMm * 8;
  const qrMag = Math.max(2, Math.min(6, Math.floor((h - 24) / 25)));
  const qrSize = 25 * qrMag;
  const x = qrSize + 24;
  const tw = w - x - 10;
  const big = Math.round(h * 0.2);
  const small = Math.round(h * 0.11);
  const d = o.date.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' });
  return [
    '^XA', '^CI28', `^PW${w}`, `^LL${h}`,
    `^FO10,10^BQN,2,${qrMag}^FDQA,${clean(o.jobNo)}^FS`,
    `^FO${x},14^A0N,${big},${big}^FD${clean(o.jobNo)}^FS`,
    `^FO${x},${14 + big + 6}^A0N,${small},${small}^FB${tw},2,2,L^FD${clean(o.customer)}^FS`,
    `^FO${x},${14 + big + 6 + small * 2 + 10}^A0N,${small},${small}^FB${tw},1,0,L^FD${clean(o.item)}^FS`,
    `^FO${x},${h - small - 10}^A0N,${small},${small}^FDIn ${d}^FS`,
    `^PQ${o.copies ?? 1}`,
    '^XZ',
  ].join('\n');
}

export async function registerWorkshop(app: FastifyInstance, db: Db, { office, can }: Guards) {
  app.post('/api/cards/:id/workshop', { preHandler: can('workshop.manage') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = WorkshopChange.parse(req.body);
    await tx(db, (q) => changeWorkshopStatus(q, req.user, id, b));
    return { ok: true };
  });

  app.get('/api/cards/:id/label.zpl', { preHandler: office }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { copies = '1' } = req.query as { copies?: string };
    const c = (
      await db.query(
        `SELECT j.job_no, j.customer_name, j.item_description, j.item_make, j.item_model, j.booked_in_at, j.created_at, co.label_width_mm, co.label_height_mm
         FROM job_cards j JOIN companies co ON co.id = j.company_id WHERE j.id = $1`,
        [id],
      )
    ).rows[0];
    if (!c) return reply.status(404).send({ error: 'Job card not found' });
    const item = [c.item_make, c.item_model].filter(Boolean).join(' ') || c.item_description || '';
    reply.type('text/plain; charset=utf-8').header('content-disposition', `attachment; filename="${c.job_no}.zpl"`);
    return zplLabel({
      jobNo: c.job_no, customer: c.customer_name, item, date: c.booked_in_at ?? c.created_at, widthMm: c.label_width_mm, heightMm: c.label_height_mm,
      copies: Math.max(1, Math.min(10, Number(copies) || 1)),
    });
  });

  app.post('/api/cards/:id/label-printed', { preHandler: office }, async (req) => {
    const { id } = req.params as { id: string };
    await db.query('UPDATE job_cards SET labels_printed = labels_printed + 1 WHERE id = $1', [id]);
    return { ok: true };
  });
}
