import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tx, type Db, type Q } from './db.js';
import { addAuditRules } from './audit.js';
import { addEvent, HttpError, lockCard } from './jobs.js';
import type { Guards } from './perms.js';
import { timeByPerson } from './bench.js';

/**
 * Costing ("tally up") of a finished job: parts at a price, labour (hours x the grade's rate) and other charges,
 * with VAT. Then it is sent to accounts, who capture the invoice in Omnibooks by hand and mark it done here.
 * accounting_status: none -> ready (job finished; costed once costed_at is set) -> sent (waiting for accounts) -> invoiced (captured).
 */

addAuditRules({
  'POST /api/labour-rates': { entity: 'labour_rate', table: 'labour_rates', labelCol: 'name', action: 'rate.create', summary: 'Added labour rate' },
  'PATCH /api/labour-rates/:id': { entity: 'labour_rate', table: 'labour_rates', labelCol: 'name', idParam: 'id', action: 'rate.edit', summary: 'Changed labour rate' },
  'PUT /api/cards/:id/costing': { entity: 'job_card', table: 'job_cards', labelCol: 'job_no', idParam: 'id', action: 'costing.save', summary: 'Saved costing' },
  'POST /api/cards/:id/costing/send': { entity: 'job_card', table: 'job_cards', labelCol: 'job_no', idParam: 'id', action: 'costing.send', summary: 'Sent costing to accounts' },
  'POST /api/cards/:id/costing/captured': { entity: 'job_card', table: 'job_cards', labelCol: 'job_no', idParam: 'id', action: 'costing.captured', summary: 'Marked as captured in Omnibooks' },
  'POST /api/cards/:id/costing/return': { entity: 'job_card', table: 'job_cards', labelCol: 'job_no', idParam: 'id', action: 'costing.returned', summary: 'Sent costing back for changes' },
});

const money = (n: number) => Math.round(n * 100) / 100;

export async function loadCosting(q: Q | Db, id: string) {
  const card = (
    await q.query(
      `SELECT c.id, c.job_no, c.company_id, c.kind, c.status, c.customer_name, c.customer_id, c.site_address, c.job_type, c.description,
              c.assigned_to, c.started_at, c.done_at, c.signed_at, c.signed_by_name, c.item_description, c.item_make, c.item_model, c.under_warranty,
              c.warranty_notes, c.accounting_status, c.accounting_ref, c.costing_note, c.costed_at, c.accounts_sent_at, c.accounts_done_at,
              c.deleted_at, cb.name AS costed_by_name, sb.name AS accounts_sent_by_name, db.name AS accounts_done_by_name, co.vat_rate::float AS vat_rate,
              cu.accounting_ref AS customer_accounting_ref, cu.vat_number AS customer_vat_number
       FROM job_cards c JOIN companies co ON co.id = c.company_id LEFT JOIN customers cu ON cu.id = c.customer_id
         LEFT JOIN users cb ON cb.id = c.costed_by LEFT JOIN users sb ON sb.id = c.accounts_sent_by LEFT JOIN users db ON db.id = c.accounts_done_by
       WHERE c.id = $1`,
      [id],
    )
  ).rows[0];
  if (!card) throw new HttpError(404, 'Job card not found');
  const parts = (
    await q.query(
      `SELECT jp.id, jp.name, jp.part_code, jp.qty::float AS qty, jp.unit, jp.unit_price::float AS unit_price, p.sell_price::float AS catalogue_price,
              p.accounting_ref
       FROM job_parts jp LEFT JOIN parts p ON p.id = jp.part_id
         OR (jp.part_id IS NULL AND jp.part_code IS NOT NULL AND lower(p.code) = lower(jp.part_code))
       WHERE jp.job_id = $1 AND jp.removed_at IS NULL ORDER BY jp.added_at`,
      [id],
    )
  ).rows;
  const lines = (
    await q.query(
      `SELECT l.id, l.kind, l.description, l.user_id, u.name AS user_name, l.rate_id, r.name AS rate_name, l.qty::float AS qty, l.unit_price::float AS unit_price
       FROM job_cost_lines l LEFT JOIN users u ON u.id = l.user_id LEFT JOIN labour_rates r ON r.id = l.rate_id
       WHERE l.job_id = $1 ORDER BY l.kind, l.sort, l.created_at`,
      [id],
    )
  ).rows;
  const partsTotal = money(parts.reduce((s, p) => s + p.qty * (p.unit_price ?? 0), 0));
  const labourTotal = money(lines.filter((l) => l.kind === 'labour').reduce((s, l) => s + l.qty * l.unit_price, 0));
  const otherTotal = money(lines.filter((l) => l.kind === 'other').reduce((s, l) => s + l.qty * l.unit_price, 0));
  const subtotal = money(partsTotal + labourTotal + otherTotal);
  const vat = money((subtotal * card.vat_rate) / 100);
  // Time on site from the technician's phone (started -> done), as a hint for the labour hours.
  const phoneHours = card.started_at && card.done_at ? Math.round(((new Date(card.done_at).getTime() - new Date(card.started_at).getTime()) / 3600000) * 4) / 4 : null;
  return {
    card, parts, lines,
    totals: { parts: partsTotal, labour: labourTotal, other: otherTotal, subtotal, vat, total: money(subtotal + vat), vatRate: card.vat_rate },
    hint: { phoneHours, techId: card.assigned_to, time: await timeByPerson(q, id) },
    unpriced: parts.filter((p) => p.unit_price === null).length,
  };
}

const Line = z.object({
  kind: z.enum(['labour', 'other']),
  description: z.string().trim().max(300).default(''),
  userId: z.string().uuid().nullish(),
  rateId: z.string().uuid().nullish(),
  qty: z.number().positive().max(100000),
  unitPrice: z.number().min(0).max(10000000).optional(),
});
const CostingBody = z.object({
  parts: z.array(z.object({ id: z.string().uuid(), unitPrice: z.number().min(0).max(10000000).nullable() })).default([]),
  lines: z.array(Line).max(200),
  note: z.string().max(1000).nullish(),
});

const FINISHED = ['done', 'signed'];

export async function registerCosting(app: FastifyInstance, db: Db, { office, can, canAny }: Guards) {
  // ---------- labour rates ----------
  app.get('/api/labour-rates', { preHandler: office }, async () =>
    (await db.query('SELECT id, name, rate::float AS rate, active, sort FROM labour_rates ORDER BY active DESC, sort, name')).rows);

  const RateBody = z.object({ name: z.string().trim().min(1).max(100), rate: z.number().min(0).max(1000000) });
  app.post('/api/labour-rates', { preHandler: can('settings.manage') }, async (req) => {
    const b = RateBody.parse(req.body);
    const r = await db.query('INSERT INTO labour_rates (name, rate, sort) VALUES ($1, $2, (SELECT COALESCE(max(sort), 0) + 10 FROM labour_rates)) RETURNING id', [b.name, b.rate])
      .catch((e) => { if (e.code === '23505') throw new HttpError(409, 'There is already a rate with that name'); throw e; });
    return { id: r.rows[0].id };
  });
  app.patch('/api/labour-rates/:id', { preHandler: can('settings.manage') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = RateBody.partial().extend({ active: z.boolean().optional() }).parse(req.body);
    const r = await db.query('UPDATE labour_rates SET name = COALESCE($2, name), rate = COALESCE($3, rate), active = COALESCE($4, active) WHERE id = $1', [
      id, b.name ?? null, b.rate ?? null, b.active ?? null,
    ]).catch((e) => { if (e.code === '23505') throw new HttpError(409, 'There is already a rate with that name'); throw e; });
    if (!r.rowCount) throw new HttpError(404, 'Not found');
    return { ok: true };
  });

  // ---------- costing a job ----------
  app.get('/api/cards/:id/costing', { preHandler: office }, async (req) => loadCosting(db, (req.params as { id: string }).id));

  app.put('/api/cards/:id/costing', { preHandler: can('costing.edit') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = CostingBody.parse(req.body);
    await tx(db, async (q) => {
      const card = await lockCard(q, id);
      if (card.status === 'cancelled') throw new HttpError(400, 'This job card is cancelled');
      if (card.accounting_status === 'sent') throw new HttpError(400, 'This costing is with accounts. Ask them to send it back to change it.');
      if (card.accounting_status === 'invoiced') throw new HttpError(400, 'This job has already been invoiced');
      for (const p of b.parts) {
        await q.query('UPDATE job_parts SET unit_price = $3 WHERE id = $1 AND job_id = $2', [p.id, id, p.unitPrice]);
      }
      await q.query('DELETE FROM job_cost_lines WHERE job_id = $1', [id]);
      let sort = 0;
      for (const l of b.lines) {
        let price = l.unitPrice;
        let description = l.description;
        if (l.kind === 'labour') {
          const rate = l.rateId ? (await q.query('SELECT name, rate FROM labour_rates WHERE id = $1', [l.rateId])).rows[0] : null;
          if (l.rateId && !rate) throw new HttpError(400, 'Unknown labour rate');
          price ??= rate ? Number(rate.rate) : undefined;
          if (!description) {
            const who = l.userId ? (await q.query('SELECT name FROM users WHERE id = $1', [l.userId])).rows[0]?.name : null;
            description = [rate?.name ?? 'Labour', who].filter(Boolean).join(': ');
          }
        }
        if (price === undefined) throw new HttpError(400, `Enter a price for "${description || 'other charge'}"`);
        if (!description) throw new HttpError(400, 'Each charge needs a description');
        await q.query(
          `INSERT INTO job_cost_lines (job_id, kind, description, user_id, rate_id, qty, unit_price, sort, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [id, l.kind, description, l.kind === 'labour' ? l.userId ?? null : null, l.kind === 'labour' ? l.rateId ?? null : null, l.qty, price, sort++, req.user.id],
        );
      }
      await q.query(
        `UPDATE job_cards SET accounting_status = 'ready', costed_at = now(), costed_by = $2, costing_note = $3 WHERE id = $1`,
        [id, req.user.id, b.note ?? null],
      );
    });
    const out = await loadCosting(db, id);
    req.auditNote = {
      changes: {
        labour: { to: out.lines.filter((l) => l.kind === 'labour').map((l) => `${l.description} ${l.qty} h x R${l.unit_price}`).join('; ') || '(none)' },
        other: { to: out.lines.filter((l) => l.kind === 'other').map((l) => `${l.description} ${l.qty} x R${l.unit_price}`).join('; ') || '(none)' },
        total: { to: `R ${out.totals.total.toFixed(2)} incl. VAT` },
      },
    };
    return out;
  });

  app.post('/api/cards/:id/costing/send', { preHandler: can('costing.edit') }, async (req) => {
    const { id } = req.params as { id: string };
    await tx(db, async (q) => {
      const card = await lockCard(q, id);
      if (!FINISHED.includes(card.status)) throw new HttpError(400, 'Finish the job before sending it to accounts');
      if (card.accounting_status === 'sent' || card.accounting_status === 'invoiced') throw new HttpError(400, 'Already with accounts');
      if (!card.costed_at) throw new HttpError(400, 'Save the costing first');
      const c = await loadCosting(q, id);
      if (c.unpriced) throw new HttpError(400, `${c.unpriced} part(s) have no price yet`);
      if (!c.lines.length && !c.parts.length) throw new HttpError(400, 'Add labour, parts or another charge first');
      await q.query(
        `UPDATE job_cards SET accounting_status = 'sent', accounts_sent_at = now(), accounts_sent_by = $2, costing_total = $3 WHERE id = $1`,
        [id, req.user.id, c.totals.total],
      );
      await addEvent(q, { jobId: id, kind: 'costing_sent', summary: `Costing sent to accounts by ${req.user.name}: R ${c.totals.total.toFixed(2)} incl. VAT`, actorId: req.user.id });
    });
    return { ok: true };
  });

  app.post('/api/cards/:id/costing/captured', { preHandler: can('accounts.capture') }, async (req) => {
    const { id } = req.params as { id: string };
    const { invoiceNo } = z.object({ invoiceNo: z.string().trim().min(1).max(100) }).parse(req.body);
    await tx(db, async (q) => {
      const card = await lockCard(q, id);
      if (card.accounting_status !== 'sent') throw new HttpError(400, 'This costing is not waiting for accounts');
      await q.query(
        `UPDATE job_cards SET accounting_status = 'invoiced', accounting_ref = $3, accounts_done_at = now(), accounts_done_by = $2 WHERE id = $1`,
        [id, req.user.id, invoiceNo],
      );
      await addEvent(q, { jobId: id, kind: 'invoiced', summary: `Captured in Omnibooks by ${req.user.name}, invoice ${invoiceNo}`, actorId: req.user.id });
    });
    return { ok: true };
  });

  app.post('/api/cards/:id/costing/return', { preHandler: canAny('accounts.capture', 'costing.edit') }, async (req) => {
    const { id } = req.params as { id: string };
    const { reason } = z.object({ reason: z.string().trim().min(1).max(500) }).parse(req.body);
    await tx(db, async (q) => {
      const card = await lockCard(q, id);
      if (card.accounting_status !== 'sent') throw new HttpError(400, 'This costing is not with accounts');
      await q.query(`UPDATE job_cards SET accounting_status = 'ready', accounts_sent_at = NULL, accounts_sent_by = NULL, costing_total = NULL WHERE id = $1`, [id]);
      await addEvent(q, { jobId: id, kind: 'costing_returned', summary: `Costing sent back by ${req.user.name}: ${reason}`, actorId: req.user.id });
    });
    return { ok: true };
  });

  // ---------- accounts queue ----------
  app.get('/api/accounts', { preHandler: canAny('accounts.capture', 'costing.edit') }, async (req) => {
    const { status = 'sent', companyId } = req.query as { status?: string; companyId?: string };
    const where =
      status === 'uncosted' ? `c.status IN ('done', 'signed') AND c.accounting_status IN ('none', 'ready') AND c.costed_at IS NULL`
      : status === 'ready' ? `c.accounting_status = $2 AND c.costed_at IS NOT NULL` : `c.accounting_status = $2`;
    const r = await db.query(
      `SELECT c.id, c.job_no, c.company_id, c.customer_name, c.job_type, c.status, c.done_at, c.signed_at, c.accounting_status, c.accounting_ref,
              c.costing_total::float AS costing_total, c.costing_note, c.costed_at, c.accounts_sent_at, c.accounts_done_at, c.under_warranty,
              sb.name AS sent_by, db.name AS done_by, cu.accounting_ref AS customer_accounting_ref
       FROM job_cards c LEFT JOIN users sb ON sb.id = c.accounts_sent_by LEFT JOIN users db ON db.id = c.accounts_done_by
         LEFT JOIN customers cu ON cu.id = c.customer_id
       WHERE c.deleted_at IS NULL AND c.kind <> 'delivery' AND c.status <> 'cancelled' AND ($1::text IS NULL OR c.company_id = $1) AND ${where}
       ORDER BY COALESCE(c.accounts_sent_at, c.done_at, c.created_at) ${status === 'invoiced' ? 'DESC' : 'ASC'} LIMIT 500`,
      status === 'uncosted' ? [companyId ?? null] : [companyId ?? null, status],
    );
    return r.rows;
  });
}
