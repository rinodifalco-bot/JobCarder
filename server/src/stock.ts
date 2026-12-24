/** Stock control: count in, receive, take out, bring back, and "taken, not invoiced yet". */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { addAuditRules } from './audit.js';
import { tx, type Db, type Q } from './db.js';
import { addEvent, addOfficeParts, HttpError, lockCard, touch, type Actor } from './jobs.js';
import { takeOffNote } from './deliveries.js';
import { Day, Warranty } from './invoices.js';
import { rememberName } from './reader.js';
import type { Guards } from './perms.js';

const out = { entity: 'stock_out', table: 'stock_outs', labelCol: 'ref_no' };
const item = { entity: 'part', table: 'parts', labelCol: 'name' };
addAuditRules({
  'POST /api/stock/items': { ...item, action: 'part.create', summary: 'Added a stock item' },
  'PATCH /api/stock/items/:id': { ...item, idParam: 'id', action: 'stock.item', summary: 'Changed stock settings of an item' },
  'POST /api/stock/items/:id/barcodes': { ...item, idParam: 'id', action: 'stock.barcode', summary: 'Added a barcode' },
  'DELETE /api/stock/items/:id/barcodes/:code': { ...item, idParam: 'id', action: 'stock.barcode', summary: 'Removed a barcode' },
  'POST /api/stock/items/:id/count': { ...item, idParam: 'id', action: 'stock.count', summary: 'Counted stock' },
  'POST /api/stock/ins': { entity: 'stock_in', table: 'stock_ins', labelCol: 'ref_no', action: 'stock.receive', summary: 'Received stock' },
  'POST /api/stock/outs': { ...out, action: 'stock.take', summary: 'Took stock out of the storeroom' },
  'POST /api/stock/outs/:id/return': { ...out, idParam: 'id', action: 'stock.return', summary: 'Brought stock back' },
  'POST /api/stock/outs/:id/invoice': { ...out, idParam: 'id', action: 'stock.invoice', summary: 'Filled in the invoice number' },
});

/** Scanners read the same maker's code as 12 digits (UPC) or as 13 with a 0 in front (EAN). Both must find the item. */
export const normCode = (s: string) => {
  const c = s.trim().toUpperCase();
  return /^0\d{12}$/.test(c) ? c.slice(1) : c;
};

const Code = z.string().trim().min(1).max(100).transform(normCode);
const Serial = z.string().trim().min(1).max(100).transform((s) => s.toUpperCase());
const Qty = z.number().positive().max(100000);
const Text = (max: number) => z.string().trim().max(max).nullish().transform((s) => s || null);
const Line = z.object({ partId: z.string().uuid(), qty: Qty.optional(), serials: z.array(Serial).max(1000).optional() });
type Line = z.infer<typeof Line>;

const ON_HAND = `(SELECT COALESCE(sum(m.qty), 0)::float FROM stock_moves m WHERE m.part_id = p.id)`;
const COUNTED_AT = `(SELECT max(m.at) FROM stock_moves m WHERE m.part_id = p.id AND m.kind = 'count')`;
const ITEM_COLS = `p.id, p.code, p.name, p.category, p.unit, p.active, p.shelf, p.min_qty::float AS min_qty, p.serialised, p.warranty_months, ${ON_HAND} AS on_hand, ${COUNTED_AT} AS counted_at,
  (SELECT COALESCE(json_agg(json_build_object('code', b.code, 'own', b.own) ORDER BY b.own, b.created_at), '[]') FROM part_barcodes b WHERE b.part_id = p.id) AS barcodes`;

const LABEL: Record<string, string> = { job: 'a job', sale: 'a sale', vehicle: 'a vehicle', office: 'office use' };

/** Lock the items (always in the same order) and check that serial numbers were scanned where they are needed. */
async function lockItems(q: Q, lines: Line[]) {
  const ids = lines.map((l) => l.partId);
  if (new Set(ids).size !== ids.length) throw new HttpError(400, 'The same item is listed twice');
  const rows = (await q.query('SELECT id, name, unit, code, serialised FROM parts WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [ids])).rows;
  const result = [];
  for (const l of lines) {
    const part = rows.find((r) => r.id === l.partId);
    if (!part) throw new HttpError(400, 'Unknown item');
    result.push({ part, ...await checkSerials(q, part, l) });
  }
  return result;
}

async function checkSerials(q: Q, part: any, l: { qty?: number; serials?: string[] }) {
  if (!part.serialised) {
    if (!l.qty) throw new HttpError(400, `Fill in how many: ${part.name}`);
    return { qty: l.qty, serials: null };
  }
  const serials = l.serials ?? [];
  if (!serials.length) throw new HttpError(400, `Scan the serial numbers of ${part.name}`);
  if (new Set(serials).size !== serials.length) throw new HttpError(400, `A serial number of ${part.name} was scanned twice`);
  if (l.qty !== undefined && l.qty !== serials.length) throw new HttpError(400, `${part.name}: ${l.qty} items but ${serials.length} serial numbers`);
  const bar = (await q.query('SELECT code FROM part_barcodes WHERE code = ANY($1) LIMIT 1', [serials.map(normCode)])).rows[0];
  if (bar) throw new HttpError(400, `${bar.code} is the barcode of an item, not a serial number`);
  return { qty: serials.length, serials };
}

const serialRows = async (q: Q, partId: string, serials: string[]) =>
  (
    await q.query(
      `SELECT s.serial, s.status, o.ref_no FROM stock_serials s LEFT JOIN stock_out_lines l ON l.id = s.out_line_id LEFT JOIN stock_outs o ON o.id = l.out_id
       WHERE s.part_id = $1 AND s.serial = ANY($2)`,
      [partId, serials],
    )
  ).rows as { serial: string; status: string; ref_no: string | null }[];

const setSerials = (q: Q, partId: string, serials: string[], status: 'in' | 'out', lineId: string | null = null) =>
  q.query(
    `INSERT INTO stock_serials (part_id, serial, status, out_line_id) SELECT $1, s, $3, $4 FROM unnest($2::text[]) s
     ON CONFLICT (part_id, serial) DO UPDATE SET status = EXCLUDED.status, out_line_id = EXCLUDED.out_line_id, updated_at = now()`,
    [partId, serials, status, lineId],
  );

function refuseOut(name: string, known: { serial: string; status: string; ref_no: string | null }[]) {
  const s = known.find((k) => k.status === 'out');
  if (s) throw new HttpError(400, `${name} ${s.serial} is already out${s.ref_no ? ` on ${s.ref_no}` : ''}. Bring it back there first.`);
}

async function move(q: Q, actor: Actor, m: { partId: string; kind: string; qty: number; counted?: number; serials?: string[] | null; inId?: string; lineId?: string; note?: string | null }) {
  await q.query('INSERT INTO stock_moves (part_id, kind, qty, counted, serials, in_id, out_line_id, note, user_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [
    m.partId, m.kind, m.qty, m.counted ?? null, m.serials?.length ? m.serials : null, m.inId ?? null, m.lineId ?? null, m.note ?? null, actor.id,
  ]);
}

export const Count = z.object({
  qty: z.number().min(0).max(100000).optional(),
  serials: z.array(Serial).max(1000).optional(),
  /** More of it was found on another shelf: add to the count instead of replacing it. */
  more: z.boolean().default(false),
  shelf: Text(50),
  note: Text(300),
});

async function count(q: Q, actor: Actor, partId: string, b: z.infer<typeof Count>) {
  const part = (await q.query('SELECT id, name, serialised FROM parts WHERE id = $1 FOR UPDATE', [partId])).rows[0];
  if (!part) throw new HttpError(404, 'Item not found');
  const onHand = Number((await q.query('SELECT COALESCE(sum(qty), 0) AS n FROM stock_moves WHERE part_id = $1', [partId])).rows[0].n);
  let counted: number;
  let serials: string[] | null = null;
  if (part.serialised) {
    if (b.serials?.length) serials = (await checkSerials(q, part, { serials: b.serials })).serials!;
    else if (b.qty === 0) serials = []; // none left
    else throw new HttpError(400, `Scan the serial numbers of ${part.name}`);
    refuseOut(part.name, await serialRows(q, partId, serials));
    if (!b.more) await q.query(`UPDATE stock_serials SET status = 'missing', updated_at = now() WHERE part_id = $1 AND status = 'in' AND serial <> ALL($2)`, [partId, serials]);
    await setSerials(q, partId, serials, 'in');
    counted = (await q.query(`SELECT count(*)::int AS n FROM stock_serials WHERE part_id = $1 AND status = 'in'`, [partId])).rows[0].n;
  } else {
    if (b.qty === undefined) throw new HttpError(400, 'Fill in how many there are');
    counted = b.more ? onHand + b.qty : b.qty;
  }
  await move(q, actor, { partId, kind: 'count', qty: counted - onHand, counted, serials, note: b.note });
  if (b.shelf) await q.query('UPDATE parts SET shelf = $2, updated_at = now() WHERE id = $1', [partId, b.shelf]);
  return { onHand: counted, was: onHand };
}

const Receive = z.object({
  id: z.string().uuid(), supplierId: z.string().uuid().nullish(), supplierName: Text(200), reference: Text(100), invoiceDate: Day, note: Text(500),
  /** invoiceName: what the supplier's invoice calls it, when the invoice was read automatically. */
  lines: z.array(Line.extend({ warrantyMonths: Warranty, note: Text(500), invoiceName: Text(200) })).min(1).max(200),
});

async function receive(q: Q, actor: Actor, b: z.infer<typeof Receive>) {
  const supplier = b.supplierId ? (await q.query('SELECT name FROM suppliers WHERE id = $1', [b.supplierId])).rows[0] : null;
  if (b.supplierId && !supplier) throw new HttpError(400, 'Unknown supplier');
  const saved = await q.query('INSERT INTO stock_ins (id, supplier_id, supplier_name, reference, note, received_by, invoice_date) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING RETURNING ref_no', [
    b.id, b.supplierId ?? null, supplier?.name ?? b.supplierName, b.reference, b.note, actor.id, b.invoiceDate ?? null,
  ]);
  if (saved.rowCount) {
    for (const [n, { part, qty, serials }] of (await lockItems(q, b.lines)).entries()) {
      if (serials) {
        const known = await serialRows(q, part.id, serials);
        const there = known.find((k) => k.status === 'in');
        if (there) throw new HttpError(400, `${part.name} ${there.serial} is already in stock`);
        refuseOut(part.name, known);
        await setSerials(q, part.id, serials, 'in');
        await q.query('UPDATE stock_serials SET in_id = $3 WHERE part_id = $1 AND serial = ANY($2)', [part.id, serials, b.id]);
      }
      await move(q, actor, { partId: part.id, kind: 'receive', qty, serials, inId: b.id });
      const { warrantyMonths = null, note, invoiceName } = b.lines[n];
      if (invoiceName) await rememberName(q, supplier?.name ?? b.supplierName, invoiceName, part.id);
      await q.query('INSERT INTO stock_in_lines (in_id, part_id, qty, serials, warranty_months, note) VALUES ($1,$2,$3,$4,$5,$6)', [b.id, part.id, qty, serials, warrantyMonths, note]);
      if (warrantyMonths !== null) await q.query('UPDATE parts SET warranty_months = $2 WHERE id = $1', [part.id, warrantyMonths]);
    }
  }
  return (await q.query('SELECT id, ref_no AS "refNo" FROM stock_ins WHERE id = $1', [b.id])).rows[0];
}

const Take = z.object({
  id: z.string().uuid(),
  destination: z.enum(['job', 'sale', 'vehicle', 'office']),
  companyId: z.string().optional(),
  jobId: z.string().uuid().nullish(),
  customerId: z.string().uuid().nullish(),
  customerName: Text(200),
  quoteNo: Text(50),
  fileNo: Text(50),
  forUser: z.string().uuid().nullish(),
  note: Text(500),
  lines: z.array(Line).min(1).max(200),
});

async function take(q: Q, actor: Actor, b: z.infer<typeof Take>) {
  let companyId = b.companyId;
  let customer = { id: null as string | null, name: null as string | null };
  let forUser: string | null = null;
  if (b.destination === 'job') {
    if (!b.jobId) throw new HttpError(400, 'Choose the job card');
    const card = await lockCard(q, b.jobId);
    // A second press of Save must not be refused because of what happened to the job since.
    if (!(await q.query('SELECT 1 FROM stock_outs WHERE id = $1', [b.id])).rowCount) {
      if (card.deleted_at || card.status === 'cancelled') throw new HttpError(400, `${card.job_no} is cancelled or deleted`);
      if (card.kind === 'delivery') throw new HttpError(400, `${card.job_no} is a delivery. Choose the job card it belongs to.`);
      if (['sent', 'invoiced'].includes(card.accounting_status)) throw new HttpError(400, `${card.job_no} is already with accounts. Ask them to send it back, or make a new job card.`);
    }
    companyId = card.company_id;
    customer = { id: card.customer_id, name: card.customer_name };
  } else {
    if (!companyId || !(await q.query('SELECT 1 FROM companies WHERE id = $1', [companyId])).rowCount) throw new HttpError(400, 'Choose LAN Link or Go Connect');
    if (b.destination === 'sale') {
      if (!b.quoteNo && !b.fileNo) throw new HttpError(400, 'A sale needs a quote number or a file number');
      const c = b.customerId ? (await q.query('SELECT id, name FROM customers WHERE id = $1 AND company_id = $2', [b.customerId, companyId])).rows[0] : null;
      customer = { id: c?.id ?? null, name: c?.name ?? b.customerName };
      if (!customer.name) throw new HttpError(400, 'Fill in the customer');
    }
    if (b.destination === 'vehicle') {
      const u = b.forUser ? (await q.query(`SELECT id FROM users WHERE id = $1 AND active AND role IN ('tech', 'driver')`, [b.forUser])).rows[0] : null;
      if (!u) throw new HttpError(400, "Choose whose vehicle it is for");
      forUser = u.id;
    }
  }
  const sale = b.destination === 'sale';
  const saved = await q.query(
    `INSERT INTO stock_outs (id, company_id, destination, job_id, customer_id, customer_name, quote_no, file_no, for_user, note, taken_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING RETURNING ref_no`,
    [b.id, companyId, b.destination, b.destination === 'job' ? b.jobId : null, customer.id, customer.name, sale ? b.quoteNo : null, sale ? b.fileNo : null, forUser, b.note, actor.id],
  );
  if (saved.rowCount) {
    const lines = await lockItems(q, b.lines);
    const jobParts = b.destination === 'job'
      ? await addOfficeParts(q, actor, b.jobId!, lines.map((l) => ({ partId: l.part.id, name: l.part.name, partCode: l.part.code, unit: l.part.unit, qty: l.qty })), `from the storeroom (${saved.rows[0].ref_no})`)
      : [];
    for (const [i, { part, qty, serials }] of lines.entries()) {
      if (serials) refuseOut(part.name, await serialRows(q, part.id, serials));
      const lineId = (
        await q.query('INSERT INTO stock_out_lines (out_id, part_id, name, unit, qty, job_part_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [b.id, part.id, part.name, part.unit, qty, jobParts[i] ?? null])
      ).rows[0].id;
      // Not enough on the books, or a serial number nobody counted in: the person has the item in hand, so it goes through and the
      // stock list asks for a count. Refusing would only teach people to take things without scanning.
      if (serials) await setSerials(q, part.id, serials, 'out', lineId);
      await move(q, actor, { partId: part.id, kind: 'take', qty: -qty, serials, lineId });
    }
  }
  return (await q.query('SELECT id, ref_no AS "refNo" FROM stock_outs WHERE id = $1', [b.id])).rows[0];
}

const Return = z.object({ note: Text(300), lines: z.array(z.object({ lineId: z.string().uuid(), qty: Qty.optional(), serials: z.array(Serial).max(1000).optional() })).min(1).max(200) });

async function bringBack(q: Q, actor: Actor, outId: string, b: z.infer<typeof Return>) {
  // Job card before items, the same order as taking out.
  const jobId = (await q.query('SELECT job_id FROM stock_outs WHERE id = $1', [outId])).rows[0]?.job_id;
  const card = jobId ? await lockCard(q, jobId) : null;
  const o = (await q.query('SELECT * FROM stock_outs WHERE id = $1 FOR UPDATE', [outId])).rows[0];
  if (!o) throw new HttpError(404, 'Not found');
  const lines = (await q.query('SELECT l.*, l.qty::float AS qty, l.returned_qty::float AS returned_qty FROM stock_out_lines l WHERE out_id = $1', [outId])).rows;
  const wanted = b.lines.map((w) => {
    const line = lines.find((l) => l.id === w.lineId);
    if (!line) throw new HttpError(400, `That item is not on ${o.ref_no}`);
    return { ...w, line };
  });
  if (new Set(b.lines.map((l) => l.lineId)).size !== b.lines.length) throw new HttpError(400, 'The same item is listed twice');
  const parts = (await q.query('SELECT id, name FROM parts WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [wanted.map((w) => w.line.part_id)])).rows;
  const back: string[] = [];
  const off: { lineId: string; qty: number; serials: string[] }[] = [];
  for (const { line, qty: asked, serials } of wanted) {
    const name = parts.find((p) => p.id === line.part_id).name;
    // What was scanned out by serial number comes back by serial number, also if the item's setting changed since.
    const outSerials = (await q.query(`SELECT serial FROM stock_serials WHERE out_line_id = $1 AND status = 'out'`, [line.id])).rows.map((r) => r.serial as string);
    let qty = asked ?? 0;
    if (outSerials.length) {
      if (!serials?.length) throw new HttpError(400, `Scan or tick the serial numbers of ${name}`);
      const wrong = serials.find((s) => !outSerials.includes(s));
      if (wrong) throw new HttpError(400, `${name} ${wrong} is not out on ${o.ref_no}`);
      qty = new Set(serials).size;
      await setSerials(q, line.part_id, [...new Set(serials)], 'in');
    }
    if (!(qty > 0)) throw new HttpError(400, `Fill in how many came back: ${name}`);
    const left = Math.round((line.qty - line.returned_qty - qty) * 100) / 100;
    if (left < 0) throw new HttpError(400, `Only ${line.qty - line.returned_qty} of ${name} are still out on ${o.ref_no}`);
    await q.query('UPDATE stock_out_lines SET returned_qty = returned_qty + $2 WHERE id = $1', [line.id, qty]);
    await move(q, actor, { partId: line.part_id, kind: 'return', qty, serials: outSerials.length ? serials : null, lineId: line.id, note: b.note });
    if (line.job_part_id) {
      if (left > 0) await q.query('UPDATE job_parts SET qty = $2 WHERE id = $1', [line.job_part_id, left]);
      else await q.query('UPDATE job_parts SET removed_at = COALESCE(removed_at, now()) WHERE id = $1', [line.job_part_id]);
    }
    back.push(`${name} x${qty}`);
    off.push({ lineId: line.id, qty, serials: serials ?? [] });
  }
  if (card) {
    await addEvent(q, { jobId: card.id, kind: 'part_removed', summary: `Back in the storeroom (${o.ref_no}, ${actor.name}): ${back.join(', ')}`, actorId: actor.id });
    await touch(q, card);
  }
  const billed = o.invoice_no ? `invoice ${o.invoice_no}` : card && ['sent', 'invoiced'].includes(card.accounting_status) ? `the costing of ${card.job_no}` : null;
  const warning = [billed && `This was already on ${billed}. Tell accounts that it came back.`, await takeOffNote(q, actor, outId, off)].filter(Boolean).join(' ');
  return { ok: true, back: back.join('; '), warning: warning || null };
}

/** ZPL text for a shelf or item label with a Code 128 barcode, which every hand scanner can read. */
export function stockZpl(o: { code: string; name: string; sub: string; widthMm: number; heightMm: number; copies: number }) {
  const clean = (s: string) => s.replace(/[\^~\\]/g, ' ').slice(0, 80);
  const w = o.widthMm * 8;
  const h = o.heightMm * 8;
  const font = Math.round(h * 0.12);
  const top = 10 + font * 2 + 8;
  const thin = (o.code.length + 3) * 11 + 2; // width in bars; leave a white margin so it scans
  return [
    '^XA', '^CI28', `^PW${w}`, `^LL${h}`,
    `^FO12,10^A0N,${font},${font}^FB${w - 24},2,2,L^FD${clean(o.name)}^FS`,
    `^BY${thin * 2 <= w - 40 ? 2 : 1}^FO20,${top}^BCN,${Math.max(24, h - top - font * 2 - 18)},N,N,N^FD${clean(o.code)}^FS`,
    `^FO12,${h - font - 8}^A0N,${font},${font}^FB${w - 24},1,0,L^FD${clean([o.code, o.sub].filter(Boolean).join('  '))}^FS`,
    `^PQ${o.copies}`, '^XZ',
  ].join('\n');
}

/** The audit log shows names and amounts instead of ids. */
async function linesText(db: Db, lines: Line[]) {
  const names = (await db.query('SELECT id, name FROM parts WHERE id = ANY($1::uuid[])', [lines.map((l) => l.partId)])).rows;
  return lines.map((l) => `${names.find((n) => n.id === l.partId)?.name} x${l.serials?.length ? `${l.serials.length} (${l.serials.join(', ')})` : l.qty}`).join('; ');
}

export async function registerStock(app: FastifyInstance, db: Db, { crew, can, canAny }: Guards) {
  const manage = can('stock.manage');

  // ---------- finding things ----------
  app.get('/api/stock/items', { preHandler: crew }, async (req) => {
    const { q = '', show = 'all' } = z.object({ q: z.string().optional(), show: z.enum(['all', 'low', 'check', 'nobarcode']).optional() }).parse(req.query);
    const only = {
      all: 'true', low: 'min_qty IS NOT NULL AND counted_at IS NOT NULL AND on_hand <= min_qty', check: 'counted_at IS NULL OR on_hand < 0', nobarcode: `json_array_length(barcodes) = 0`,
    }[show];
    return (
      await db.query(
        `SELECT * FROM (SELECT ${ITEM_COLS} FROM parts p WHERE p.active) i
         WHERE ($1 = '' OR lower(name || ' ' || COALESCE(code, '') || ' ' || COALESCE(category, '') || ' ' || COALESCE(shelf, '') || ' ' || barcodes::text) LIKE '%' || lower($1) || '%') AND (${only})
         ORDER BY name LIMIT 1000`,
        [q.trim()],
      )
    ).rows;
  });

  app.get('/api/stock/items/:id', { preHandler: crew }, async (req) => {
    const { id } = req.params as { id: string };
    const p = (await db.query(`SELECT ${ITEM_COLS} FROM parts p WHERE p.id::text = $1`, [id])).rows[0];
    if (!p) throw new HttpError(404, 'Item not found');
    const moves = await db.query(
      `SELECT m.id, m.kind, m.qty::float AS qty, m.counted::float AS counted, m.serials, m.note, m.at, u.name AS by_name, i.ref_no AS in_ref, i.supplier_name, i.reference,
              o.ref_no AS out_ref, o.destination, o.company_id, o.customer_name, o.quote_no, o.file_no, j.job_no, f.name AS for_name
       FROM stock_moves m LEFT JOIN users u ON u.id = m.user_id LEFT JOIN stock_ins i ON i.id = m.in_id LEFT JOIN stock_out_lines l ON l.id = m.out_line_id
       LEFT JOIN stock_outs o ON o.id = l.out_id LEFT JOIN job_cards j ON j.id = o.job_id LEFT JOIN users f ON f.id = o.for_user
       WHERE m.part_id = $1 ORDER BY m.id DESC LIMIT 100`,
      [p.id],
    );
    const serials = await db.query(`SELECT serial, status FROM stock_serials WHERE part_id = $1 AND status <> 'out' ORDER BY status, serial`, [p.id]);
    return { ...p, moves: moves.rows, serials: serials.rows };
  });

  /** What did they scan? An item's barcode, a serial number, or the label of a job. */
  app.get('/api/stock/scan', { preHandler: crew }, async (req) => {
    const code = Code.parse((req.query as { code?: string }).code ?? '');
    const find = async (where: string, val: string) => (await db.query(`SELECT ${ITEM_COLS} FROM parts p WHERE ${where} LIMIT 1`, [val])).rows[0];
    const byBar = await find('p.id = (SELECT part_id FROM part_barcodes WHERE code = $1)', code);
    if (byBar) return { type: 'item', item: byBar };
    const s = (
      await db.query(
        `SELECT s.part_id, s.serial, s.status, o.ref_no FROM stock_serials s LEFT JOIN stock_out_lines l ON l.id = s.out_line_id LEFT JOIN stock_outs o ON o.id = l.out_id
         WHERE s.serial = $1 ORDER BY (s.status = 'in') DESC, s.updated_at DESC LIMIT 1`,
        [code],
      )
    ).rows[0];
    if (s) return { type: 'item', item: await find('p.id = $1', s.part_id), serial: s.serial, status: s.status, refNo: s.ref_no };
    const byCode = await find('p.active AND upper(p.code) = $1', code);
    if (byCode) return { type: 'item', item: byCode };
    const j = (await db.query(`SELECT id, job_no, company_id, customer_name, description FROM job_cards WHERE upper(job_no) = $1 AND kind <> 'delivery' AND deleted_at IS NULL`, [code])).rows[0];
    if (j) return { type: 'job', job: j };
    throw new HttpError(404, `${code} is not known yet`);
  });

  /** Choices for the forms. Technicians at the storeroom can't use the office pages these come from. */
  app.get('/api/stock/jobs', { preHandler: crew }, async (req) => {
    const { q = '' } = req.query as { q?: string };
    return (
      await db.query(
        `SELECT c.id, c.job_no, c.company_id, c.customer_name, c.description, u.name AS tech_name FROM job_cards c LEFT JOIN users u ON u.id = c.assigned_to
         WHERE c.deleted_at IS NULL AND c.kind <> 'delivery' AND c.status <> 'cancelled' AND c.accounting_status NOT IN ('sent', 'invoiced')
           AND ($1 = '' OR lower(c.job_no || ' ' || c.customer_name || ' ' || c.description || ' ' || COALESCE(u.name, '')) LIKE '%' || lower($1) || '%')
         ORDER BY (c.assigned_to = $2) DESC NULLS LAST, c.updated_at DESC LIMIT 50`,
        [q.trim(), req.user.id],
      )
    ).rows;
  });
  app.get('/api/stock/choices', { preHandler: crew }, async () => {
    const [customers, people, suppliers, companies] = await Promise.all([
      db.query('SELECT id, name, company_id FROM customers WHERE active ORDER BY name LIMIT 5000'),
      db.query(`SELECT id, name FROM users WHERE active AND role IN ('tech', 'driver') ORDER BY name`),
      db.query('SELECT id, name FROM suppliers WHERE active ORDER BY name'),
      db.query('SELECT id, name, label_width_mm, label_height_mm FROM companies ORDER BY id DESC'),
    ]);
    return { customers: customers.rows, people: people.rows, suppliers: suppliers.rows, companies: companies.rows };
  });

  // ---------- items ----------
  const addBarcode = async (q: Q, actor: Actor, partId: string, code: string | null) => {
    const c = code ?? `JC${(await q.query(`SELECT nextval('stock_barcode_seq') AS n`)).rows[0].n}`;
    const r = await q.query('INSERT INTO part_barcodes (code, part_id, own, created_by) VALUES ($1,$2,$3,$4) ON CONFLICT (code) DO NOTHING', [c, partId, code === null, actor.id]);
    if (!r.rowCount) {
      const had = (await q.query('SELECT p.id, p.name FROM part_barcodes b JOIN parts p ON p.id = b.part_id WHERE b.code = $1', [c])).rows[0];
      if (had.id !== partId) throw new HttpError(409, `That barcode already belongs to ${had.name}`);
    }
    return c;
  };

  app.post('/api/stock/items', { preHandler: manage }, async (req) => {
    const b = z.object({ name: z.string().trim().min(1).max(200), code: Text(50), category: Text(100), unit: Text(20), shelf: Text(50), serialised: z.boolean().default(false), barcode: Code.nullish() }).parse(req.body);
    return tx(db, async (q) => {
      const r = await q.query('INSERT INTO parts (name, code, category, unit, shelf, serialised) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [b.name, b.code, b.category, b.unit, b.shelf, b.serialised]).catch((e) => {
        if (e.code === '23505') throw new HttpError(409, 'An item with that code already exists');
        throw e;
      });
      // Without a maker's barcode it gets one of ours, ready to print.
      await addBarcode(q, req.user, r.rows[0].id, b.barcode ?? null);
      return { id: r.rows[0].id };
    });
  });

  app.patch('/api/stock/items/:id', { preHandler: manage }, async (req) => {
    const { id } = req.params as { id: string };
    const b = z.object({ shelf: Text(50), minQty: z.number().min(0).max(100000).nullable(), serialised: z.boolean() }).parse(req.body);
    const r = await db.query('UPDATE parts SET shelf = $2, min_qty = $3, serialised = $4, updated_at = now() WHERE id = $1', [id, b.shelf, b.minQty, b.serialised]);
    if (!r.rowCount) throw new HttpError(404, 'Item not found');
    return { ok: true };
  });

  app.post('/api/stock/items/:id/barcodes', { preHandler: manage }, async (req) => {
    const { id } = req.params as { id: string };
    const { code } = z.object({ code: Code.nullish() }).parse(req.body ?? {});
    if (!(await db.query('SELECT 1 FROM parts WHERE id = $1', [id])).rowCount) throw new HttpError(404, 'Item not found');
    return { code: await addBarcode(db, req.user, id, code ?? null) };
  });

  app.delete('/api/stock/items/:id/barcodes/:code', { preHandler: manage }, async (req) => {
    const { id, code } = req.params as { id: string; code: string };
    await db.query('DELETE FROM part_barcodes WHERE part_id = $1 AND code = $2', [id, code]);
    req.auditNote = { changes: { barcode: { from: code } } };
    return { ok: true };
  });

  app.get('/api/stock/items/:id/label.zpl', { preHandler: crew }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { copies } = z.object({ copies: z.coerce.number().int().min(1).max(200).default(1) }).parse(req.query);
    const p = (await db.query('SELECT p.name, p.shelf, b.code FROM parts p JOIN part_barcodes b ON b.part_id = p.id WHERE p.id = $1 ORDER BY b.own DESC, b.created_at LIMIT 1', [id])).rows[0];
    if (!p) throw new HttpError(404, 'This item has no barcode yet');
    const size = (await db.query('SELECT label_width_mm, label_height_mm FROM companies ORDER BY id DESC LIMIT 1')).rows[0];
    reply.type('text/plain; charset=utf-8').header('content-disposition', `attachment; filename="${p.code.replace(/[^\w-]/g, '_')}.zpl"`);
    return stockZpl({ code: p.code, name: p.name, sub: p.shelf ? `Shelf ${p.shelf}` : '', widthMm: size.label_width_mm, heightMm: size.label_height_mm, copies });
  });

  // ---------- in ----------
  app.post('/api/stock/items/:id/count', { preHandler: manage }, async (req) => {
    const { id } = req.params as { id: string };
    const b = Count.parse(req.body);
    const r = await tx(db, (q) => count(q, req.user, id, b));
    req.auditNote = { changes: { on_hand: { from: r.was, to: r.onHand } } };
    return r;
  });

  app.post('/api/stock/ins', { preHandler: manage }, async (req) => {
    const b = Receive.parse(req.body);
    const r = await tx(db, (q) => receive(q, req.user, b));
    req.auditNote = { changes: { lines: { to: await linesText(db, b.lines) } } };
    return r;
  });

  // ---------- out ----------
  app.post('/api/stock/outs', { preHandler: crew }, async (req) => {
    const b = Take.parse(req.body);
    const r = await tx(db, (q) => take(q, req.user, b));
    req.auditNote = { summary: `Took stock out for ${LABEL[b.destination]}`, changes: { lines: { to: await linesText(db, b.lines) } } };
    return r;
  });

  app.get('/api/stock/outs', { preHandler: crew }, async (req) => {
    const p = z.object({ q: z.string().default(''), companyId: z.string().optional(), view: z.enum(['uninvoiced', 'nopod', 'vehicles', 'open', 'all']).default('all') }).parse(req.query);
    const where = {
      uninvoiced: `o.destination = 'sale' AND o.invoice_no IS NULL AND still_out > 0`, vehicles: `o.destination = 'vehicle' AND still_out > 0`, open: 'still_out > 0', all: 'true',
      nopod: `o.destination = 'sale' AND still_out > 0 AND d.status IS DISTINCT FROM 'signed'`,
    }[p.view];
    const r = await db.query(
      `SELECT o.id, o.ref_no, o.company_id, o.destination, o.job_id, j.job_no, o.customer_name, o.quote_no, o.file_no, o.note, o.taken_at, o.invoice_no, o.invoiced_at,
              t.name AS taken_by_name, f.name AS for_name, i.name AS invoiced_by_name, l.lines, d.id AS delivery_id, d.job_no AS delivery_no, d.status AS delivery_status, d.signed_by_name, d.signed_at, du.name AS driver_name, o.customer_id, floor(EXTRACT(EPOCH FROM now() - o.taken_at) / 86400)::int AS days
       FROM stock_outs o LEFT JOIN job_cards j ON j.id = o.job_id JOIN users t ON t.id = o.taken_by LEFT JOIN users f ON f.id = o.for_user LEFT JOIN users i ON i.id = o.invoiced_by
       LEFT JOIN job_cards d ON d.stock_out_id = o.id AND d.status <> 'cancelled' LEFT JOIN users du ON du.id = d.assigned_to
       CROSS JOIN LATERAL (
         SELECT sum(x.qty - x.returned_qty) AS still_out, string_agg(x.name || ' ' || COALESCE(p.code, ''), ' ') AS names,
                json_agg(json_build_object('id', x.id, 'partId', x.part_id, 'name', x.name, 'unit', x.unit, 'qty', x.qty::float, 'returned', x.returned_qty::float,
                  'serials', (SELECT COALESCE(json_agg(s.serial ORDER BY s.serial), '[]') FROM stock_serials s WHERE s.out_line_id = x.id AND s.status = 'out')) ORDER BY x.name) AS lines
         FROM stock_out_lines x JOIN parts p ON p.id = x.part_id WHERE x.out_id = o.id) l
       WHERE (${where}) AND ($2::text IS NULL OR o.company_id = $2)
         AND ($1 = '' OR lower(concat_ws(' ', o.ref_no, j.job_no, o.customer_name, o.quote_no, o.file_no, o.invoice_no, t.name, f.name, l.names)) LIKE '%' || lower($1) || '%'
           OR EXISTS (SELECT 1 FROM stock_out_lines x JOIN stock_serials s ON s.out_line_id = x.id WHERE x.out_id = o.id AND s.status = 'out' AND s.serial = upper($1))
           OR EXISTS (SELECT 1 FROM stock_out_lines x JOIN part_barcodes b ON b.part_id = x.part_id WHERE x.out_id = o.id AND b.code = $3))
       ORDER BY ${['uninvoiced', 'nopod'].includes(p.view) ? 'o.taken_at' : 'o.taken_at DESC'} LIMIT 300`,
      [p.q.trim(), p.companyId ?? null, normCode(p.q)],
    );
    return r.rows;
  });

  app.post('/api/stock/outs/:id/return', { preHandler: crew }, async (req) => {
    const { id } = req.params as { id: string };
    const b = Return.parse(req.body);
    const r = await tx(db, (q) => bringBack(q, req.user, id, b));
    req.auditNote = { changes: { lines: { to: r.back } } };
    return r;
  });

  /** Accounts made the invoice in Omnibooks. An empty number puts the sale back on the list. */
  app.post('/api/stock/outs/:id/invoice', { preHandler: canAny('accounts.capture', 'costing.edit', 'stock.manage') }, async (req) => {
    const { id } = req.params as { id: string };
    const { invoiceNo } = z.object({ invoiceNo: Text(50) }).parse(req.body);
    const r = await db.query(
      `UPDATE stock_outs SET invoice_no = $2, invoiced_at = CASE WHEN $2::text IS NULL THEN NULL ELSE now() END, invoiced_by = CASE WHEN $2::text IS NULL THEN NULL ELSE $3::uuid END WHERE id = $1 AND destination = 'sale'`,
      [id, invoiceNo, req.user.id],
    );
    if (!r.rowCount) throw new HttpError(404, 'Sale not found');
    return { ok: true };
  });
}
