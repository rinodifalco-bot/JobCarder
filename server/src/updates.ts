/**
 * Telling the customer how their repair is going, and asking the supplier how theirs is.
 *
 * JobCarder writes the message and opens it in WhatsApp or the mail program; a person presses send there. So the history
 * says a message was opened, not that it was delivered. None of this is on the technicians' phones, so it doesn't sync.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { addAuditRules } from './audit.js';
import { addWorkdays, dayOf, showDay } from './dates.js';
import { tx, type Db, type Q } from './db.js';
import { addEvent, customerDue, HttpError, lockCard, ragFor, supplierDue, updateCard } from './jobs.js';
import type { Guards } from './perms.js';

const card = { entity: 'job_card', table: 'job_cards', labelCol: 'job_no', idParam: 'id' };
addAuditRules({
  'POST /api/cards/:id/customer-update': { ...card, action: 'card.customer_update', summary: 'Updated the customer' },
  'POST /api/cards/:id/supplier-ask': { ...card, action: 'card.supplier_ask', summary: 'Asked the supplier for an update' },
  'POST /api/cards/:id/supplier-reply': { ...card, action: 'card.supplier_reply', summary: 'Recorded what the supplier said' },
});

const Message = z.object({
  channel: z.enum(['whatsapp', 'email', 'phone']),
  text: z.string().trim().max(5000).default(''),
  /** Where it went. Kept for next time if there was nothing yet. */
  phone: z.string().trim().max(50).optional(),
  email: z.union([z.string().trim().email().max(200), z.literal('')]).optional(),
});
const how = { whatsapp: 'message opened in WhatsApp', email: 'message opened in email', phone: 'phoned' };

/** What the office needs to write to the customer and the supplier. Joins on job_cards c. */
export const CONTACTS = `co.name AS company_name, co.phone AS company_phone, co.update_after_days,
  COALESCE(c.contact_email, cu.email) AS customer_email, s.phone AS supplier_phone, s.email AS supplier_email, s.contact_name AS supplier_contact`;
export const CONTACT_JOINS = `JOIN companies co ON co.id = c.company_id LEFT JOIN customers cu ON cu.id = c.customer_id
  LEFT JOIN suppliers s ON s.id = COALESCE(c.supplier_id, (SELECT x.id FROM suppliers x WHERE lower(x.name) = lower(trim(c.repair_vendor))))`;

async function openWorkshopJob(q: Q, id: string) {
  const c = await lockCard(q, id);
  if (c.kind !== 'workshop') throw new HttpError(400, 'This is not a workshop job');
  if (c.status === 'cancelled') throw new HttpError(400, 'This job card is cancelled');
  return c;
}
async function atSupplier(q: Q, id: string) {
  const c = await openWorkshopJob(q, id);
  if (c.workshop_status !== 'sent_out') throw new HttpError(400, 'This item is not at a supplier');
  return c;
}

export function registerUpdates(app: FastifyInstance, db: Db, { office, can, canAny }: Guards) {
  app.post('/api/cards/:id/customer-update', { preHandler: canAny('cards.edit', 'workshop.manage') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = Message.parse(req.body);
    await tx(db, async (q) => {
      const c = await openWorkshopJob(q, id);
      // The phone shows the customer's number, so that goes through the normal edit.
      if (b.phone && !c.contact_phone) await updateCard(q, req.user, id, { contactPhone: b.phone });
      await q.query('UPDATE job_cards SET customer_updated_at = now(), contact_email = COALESCE($2, contact_email), updated_at = now() WHERE id = $1', [id, b.email || null]);
      await addEvent(q, { jobId: id, kind: 'customer_update', summary: `Customer updated by ${req.user.name}: ${how[b.channel]}`, actorId: req.user.id, data: { channel: b.channel, text: b.text } });
    });
    return { ok: true };
  });

  app.post('/api/cards/:id/supplier-ask', { preHandler: can('workshop.manage') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = Message.parse(req.body);
    await tx(db, async (q) => {
      const c = await atSupplier(q, id);
      if (b.phone || b.email) {
        await q.query('UPDATE suppliers SET phone = COALESCE(phone, $2), email = COALESCE(email, $3), updated_at = now() WHERE id = $1', [c.supplier_id, b.phone || null, b.email || null]);
      }
      // No answer by the next working day: ask again.
      await q.query('UPDATE job_cards SET vendor_followup = $2, updated_at = now() WHERE id = $1', [id, addWorkdays(dayOf(new Date()), 1)]);
      await addEvent(q, { jobId: id, kind: 'supplier_ask', summary: `${req.user.name} asked ${c.repair_vendor} for an update: ${how[b.channel]}`, actorId: req.user.id, data: { channel: b.channel, text: b.text } });
    });
    return { ok: true };
  });

  app.post('/api/cards/:id/supplier-reply', { preHandler: can('workshop.manage') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = z.object({ status: z.string().trim().min(1).max(200), dueBack: z.string().date().nullish(), followUp: z.string().date().nullish(), note: z.string().trim().max(2000).default('') }).parse(req.body);
    const followUp = b.followUp ?? addWorkdays(dayOf(new Date()), 3);
    await tx(db, async (q) => {
      const c = await atSupplier(q, id);
      await q.query('UPDATE job_cards SET vendor_status = $2, vendor_due = $3, vendor_followup = $4, vendor_replied_at = now(), updated_at = now() WHERE id = $1', [id, b.status, b.dueBack ?? null, followUp]);
      await addEvent(q, {
        jobId: id, kind: 'supplier_reply', actorId: req.user.id, data: b,
        summary: `${c.repair_vendor} says: ${b.status}${b.dueBack ? `, expected back ${showDay(b.dueBack)}` : ''} (${req.user.name})`,
      });
      if (b.note) await q.query('INSERT INTO job_notes (job_id, body, author_id, written_at, internal) VALUES ($1,$2,$3,now(),true)', [id, `${c.repair_vendor}: ${b.note}`, req.user.id]);
    });
    return { ok: true };
  });

  /** Who has to be asked or told something today, and everything else that is at a supplier. */
  app.get('/api/chase', { preHandler: office }, async (req) => {
    const { companyId } = z.object({ companyId: z.string().optional() }).parse(req.query);
    const r = await db.query(
      `SELECT c.id, c.job_no, c.company_id, c.kind, c.status, c.customer_name, c.contact_name, c.contact_phone, c.due_at, c.sent_at, c.item_description, c.item_make, c.item_model,
         c.item_serial, c.workshop_status, c.booked_in_at, c.sent_out_at, c.returned_at, c.ready_at, c.repair_vendor, c.vendor_ref, c.vendor_due, c.vendor_followup, c.vendor_status,
         c.vendor_replied_at, c.customer_updated_at, ${CONTACTS}
       FROM job_cards c ${CONTACT_JOINS}
       WHERE c.kind = 'workshop' AND c.deleted_at IS NULL AND c.status NOT IN ('signed', 'cancelled') AND ($1::text IS NULL OR c.company_id = $1)
       ORDER BY COALESCE(c.vendor_due, c.vendor_followup) NULLS FIRST, c.booked_in_at`,
      [companyId ?? null],
    );
    const now = new Date();
    const rows = r.rows.map((c) => ({ ...c, ...ragFor(c, now), supplier_due: supplierDue(c, now), customer_due: customerDue(c, now) }));
    return {
      suppliers: rows.filter((c) => c.supplier_due),
      customers: rows.filter((c) => c.customer_due),
      later: rows.filter((c) => c.workshop_status === 'sent_out' && !c.supplier_due),
    };
  });
}
