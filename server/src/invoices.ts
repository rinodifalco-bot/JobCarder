/** Supplier invoices: photos, what came on them, and finding the invoice, warranty and notes of an item again. */
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { addAuditRules } from './audit.js';
import { tx, type Db } from './db.js';
import { HttpError } from './jobs.js';
import type { Guards, Permission } from './perms.js';
import { EXT } from './sync.js';

const stockIn = { entity: 'stock_in', table: 'stock_ins', labelCol: 'ref_no', idParam: 'id' };
addAuditRules({
  'PATCH /api/stock/ins/:id': { ...stockIn, action: 'stock.invoice_edit', summary: 'Changed a supplier invoice' },
  'PUT /api/stock/photos/:id': { entity: 'stock_in', action: 'stock.photo', summary: 'Added a photo of a supplier invoice' },
  'DELETE /api/stock/photos/:id': { entity: 'stock_in', action: 'stock.photo', summary: 'Removed a photo of a supplier invoice' },
});

export const Warranty = z.number().int().min(0).max(1200).nullish();
export const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d), 'Not a date').nullish();
const Text = (max: number) => z.string().trim().max(max).nullish().transform((s) => s || null);

/** Invoices show what we paid, so technicians don't get to see the photos. */
const SEES_INVOICES: Permission[] = ['stock.manage', 'accounts.capture', 'costing.edit'];

const PHOTOS = `(SELECT COALESCE(json_agg(ph.id ORDER BY ph.uploaded_at), '[]') FROM stock_in_photos ph WHERE ph.in_id = i.id)`;
/** The first day without warranty is not shown: "until" is the date the warranty started, so many months later. */
const UNTIL = `CASE WHEN l.warranty_months BETWEEN 1 AND 1199 THEN (COALESCE(i.invoice_date, (i.received_at AT TIME ZONE 'Africa/Johannesburg')::date) + make_interval(months => l.warranty_months))::date::text END`;

const EditIn = z.object({
  supplierId: z.string().uuid().nullish(), supplierName: Text(200), reference: Text(100), invoiceDate: Day, note: Text(500),
  lines: z.array(z.object({ id: z.string().uuid(), warrantyMonths: Warranty, note: Text(500) })).max(200),
});

export function registerInvoices(app: FastifyInstance, db: Db, dataDir: string, { crew, office, can, canAny }: Guards) {
  const manage = can('stock.manage');
  const seeInvoices = canAny(...SEES_INVOICES);

  app.get('/api/stock/ins', { preHandler: seeInvoices }, async (req) => {
    const { q = '' } = z.object({ q: z.string().optional() }).parse(req.query);
    return (
      await db.query(
        `SELECT i.id, i.ref_no, i.supplier_id, i.supplier_name, i.reference, i.invoice_date::text AS invoice_date, i.note, i.received_at, u.name AS received_by_name, ${PHOTOS} AS photos, x.lines
         FROM stock_ins i LEFT JOIN users u ON u.id = i.received_by
         CROSS JOIN LATERAL (
           SELECT string_agg(p.name || ' ' || COALESCE(p.code, '') || ' ' || COALESCE(l.note, ''), ' ') AS words, COALESCE(json_agg(json_build_object('id', l.id, 'partId', l.part_id, 'name', p.name, 'unit', p.unit, 'qty', l.qty::float,
             'serials', COALESCE(l.serials, '{}'), 'warranty_months', l.warranty_months, 'warranty_until', ${UNTIL}, 'note', l.note) ORDER BY p.name), '[]') AS lines
           FROM stock_in_lines l JOIN parts p ON p.id = l.part_id WHERE l.in_id = i.id) x
         WHERE $1 = '' OR lower(concat_ws(' ', i.ref_no, i.supplier_name, i.reference, i.note, x.words)) LIKE '%' || lower($1) || '%'
           OR EXISTS (SELECT 1 FROM stock_in_lines l WHERE l.in_id = i.id AND upper($1) = ANY(l.serials))
         ORDER BY i.received_at DESC LIMIT 200`,
        [q.trim()],
      )
    ).rows;
  });

  app.patch('/api/stock/ins/:id', { preHandler: manage }, async (req) => {
    const { id } = req.params as { id: string };
    const b = EditIn.parse(req.body);
    return tx(db, async (q) => {
      const supplier = b.supplierId ? (await q.query('SELECT name FROM suppliers WHERE id = $1', [b.supplierId])).rows[0] : null;
      if (b.supplierId && !supplier) throw new HttpError(400, 'Unknown supplier');
      const r = await q.query('UPDATE stock_ins SET supplier_id = $2, supplier_name = $3, reference = $4, invoice_date = $5, note = $6 WHERE id::text = $1', [
        id, b.supplierId ?? null, supplier?.name ?? b.supplierName, b.reference, b.invoiceDate ?? null, b.note,
      ]);
      if (!r.rowCount) throw new HttpError(404, 'Invoice not found');
      const was = (await q.query('SELECT l.id, l.warranty_months, l.note, p.name FROM stock_in_lines l JOIN parts p ON p.id = l.part_id WHERE l.in_id = $1 FOR UPDATE OF l', [id])).rows;
      const changed: string[] = [];
      for (const l of b.lines) {
        const old = was.find((w) => w.id === l.id);
        if (!old) throw new HttpError(400, 'That item is not on this invoice');
        const months = l.warrantyMonths ?? null;
        if (old.warranty_months === months && old.note === l.note) continue;
        await q.query('UPDATE stock_in_lines SET warranty_months = $2, note = $3 WHERE id = $1', [l.id, months, l.note]);
        changed.push(`${old.name}: warranty ${old.warranty_months ?? '-'} to ${months ?? '-'} months, note "${old.note ?? ''}" to "${l.note ?? ''}"`);
      }
      if (changed.length) req.auditNote = { summary: `Changed a supplier invoice. ${changed.join('; ')}`.slice(0, 1000) };
      return { ok: true };
    });
  });

  /**
   * Where did this come from, and is it still under warranty? With a serial number: the invoice that one came on, and where it is now.
   * Without: every invoice the item came on, the newest first.
   */
  app.get('/api/stock/items/:id/origin', { preHandler: crew }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { serial } = z.object({ serial: z.string().trim().min(1).max(100).transform((s) => s.toUpperCase()).optional() }).parse(req.query);
    const photos = SEES_INVOICES.some((p) => req.perms?.includes(p));
    const ins = await db.query(
      `SELECT i.id, i.ref_no, i.supplier_name, i.reference, i.invoice_date::text AS invoice_date, i.received_at, i.note AS in_note, l.qty::float AS qty, l.warranty_months, ${UNTIL} AS warranty_until, l.note,
              ${photos ? PHOTOS : `'[]'::json`} AS photos
       FROM stock_in_lines l JOIN stock_ins i ON i.id = l.in_id
       WHERE l.part_id = $1 AND ($2::text IS NULL OR i.id = (SELECT in_id FROM stock_serials WHERE part_id = $1 AND serial = $2)) ORDER BY i.received_at DESC LIMIT 20`,
      [id, serial ?? null],
    );
    const out = serial ? (
      await db.query(
        `SELECT o.ref_no, o.destination, o.company_id, o.customer_name, o.quote_no, o.file_no, o.invoice_no, o.taken_at, j.job_no, f.name AS for_name
         FROM stock_serials s JOIN stock_out_lines l ON l.id = s.out_line_id JOIN stock_outs o ON o.id = l.out_id LEFT JOIN job_cards j ON j.id = o.job_id LEFT JOIN users f ON f.id = o.for_user
         WHERE s.part_id = $1 AND s.serial = $2 AND s.status = 'out'`,
        [id, serial],
      )
    ).rows[0] : null;
    return { ins: ins.rows, out: out ?? null };
  });

  /** At booking-in: did this one come from us, and does the supplier's warranty still run? */
  app.get('/api/stock/serials/:serial', { preHandler: office }, async (req) => {
    const { serial } = z.object({ serial: z.string().trim().min(1).max(100).transform((s) => s.toUpperCase()) }).parse(req.params);
    return (
      await db.query(
        `SELECT p.name, s.status, i.supplier_name, i.reference, i.invoice_date::text AS invoice_date, i.received_at, l.warranty_months, ${UNTIL} AS warranty_until, l.note,
                o.ref_no, o.destination, o.company_id, o.customer_name, o.quote_no, o.file_no, o.invoice_no, o.taken_at, j.job_no, f.name AS for_name
         FROM stock_serials s JOIN parts p ON p.id = s.part_id LEFT JOIN stock_ins i ON i.id = s.in_id LEFT JOIN stock_in_lines l ON l.in_id = s.in_id AND l.part_id = s.part_id
         LEFT JOIN stock_out_lines x ON x.id = s.out_line_id AND s.status = 'out' LEFT JOIN stock_outs o ON o.id = x.out_id LEFT JOIN job_cards j ON j.id = o.job_id LEFT JOIN users f ON f.id = o.for_user
         WHERE s.serial = $1 ORDER BY (s.status = 'out') DESC, s.updated_at DESC LIMIT 5`,
        [serial],
      )
    ).rows;
  });

  // ---------- photos ----------
  app.put('/api/stock/photos/:id', { preHandler: manage }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const inId = z.string().uuid().parse(req.headers['x-in-id']);
    const mime = String(req.headers['content-type']).split(';')[0];
    const bytes = req.body;
    if (!EXT[mime] || !Buffer.isBuffer(bytes) || !bytes.length) throw new HttpError(415, 'Only JPEG, PNG or WebP images');
    if ((await db.query('SELECT 1 FROM stock_in_photos WHERE id = $1', [id])).rowCount) return { result: 'duplicate' };
    const rel = path.join('files', 'stock', inId, `${id}.${EXT[mime]}`);
    await fs.promises.mkdir(path.dirname(path.join(dataDir, rel)), { recursive: true });
    await fs.promises.writeFile(path.join(dataDir, rel), bytes);
    await db.query('INSERT INTO stock_in_photos (id, in_id, mime, size_bytes, path, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING', [id, inId, mime, bytes.length, rel, req.user.id]);
    return { result: 'stored' };
  });

  /** A bad photo can be taken again until the receipt is saved. After that it is part of the record. */
  app.delete('/api/stock/photos/:id', { preHandler: manage }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const r = await db.query('DELETE FROM stock_in_photos WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM stock_ins i WHERE i.id = in_id) RETURNING path', [id]);
    if (r.rowCount) await fs.promises.rm(path.join(dataDir, r.rows[0].path), { force: true });
    else if ((await db.query('SELECT 1 FROM stock_in_photos WHERE id = $1', [id])).rowCount) throw new HttpError(409, 'This invoice is already saved, so its photos stay with it');
    return { ok: true };
  });

  app.get('/api/stock/photos/:id', { preHandler: seeInvoices }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const a = (await db.query('SELECT mime, path FROM stock_in_photos WHERE id = $1', [id])).rows[0];
    if (!a) throw new HttpError(404, 'Photo not found');
    reply.header('cache-control', 'private, max-age=31536000, immutable').type(a.mime);
    return reply.send(fs.createReadStream(path.join(dataDir, a.path)));
  });
}
