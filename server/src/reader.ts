/**
 * Reading a photographed supplier invoice with Claude (Anthropic), so that the details don't have to be typed.
 *
 * Optional: without ANTHROPIC_API_KEY it is off and nothing leaves the server. It only runs when someone presses the button. Only the
 * invoice photos are sent. Matching with our own suppliers and items happens here. Whatever comes back is only filled in on the
 * screen: a person checks it and saves.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import { z as z4 } from 'zod/v4';
import { addAuditRules } from './audit.js';
import type { Config } from './config.js';
import type { Db, Q } from './db.js';
import { Day } from './invoices.js';
import { HttpError } from './jobs.js';
import type { Guards } from './perms.js';
import { normCode } from './stock.js';

const MODEL = 'claude-opus-5-6';
const MAX_PAGES = 6;

addAuditRules({ 'POST /api/stock/read-invoice': { entity: 'stock_in', action: 'stock.read_invoice', summary: 'Had a supplier invoice read automatically' } });

const Invoice = z4.object({
  isInvoice: z4.boolean().describe('False when the photos do not show a supplier invoice or delivery note, or cannot be read'),
  supplier: z4.string().nullable().describe('The company that issued it, not the customer it is addressed to'),
  number: z4.string().nullable().describe('Invoice number exactly as printed. On a delivery note without one, the delivery note number'),
  date: z4.string().nullable().describe('Invoice date as YYYY-MM-DD'),
  lines: z4.array(z4.object({
    description: z4.string().describe('As printed'),
    code: z4.string().nullable().describe("The supplier's or maker's item code, as printed"),
    quantity: z4.number().describe('How many were delivered. If ordered and delivered differ, the delivered quantity'),
    warrantyMonths: z4.number().nullable().describe('Only if a warranty period is printed for this item'),
  })),
});
type Invoice = z4.infer<typeof Invoice>;

const ASK = `These photos are the pages of one invoice or delivery note from a supplier in South Africa. Read it for a stock system.
List only goods. Leave out delivery fees, labour, discounts, deposits, VAT and totals. A line that runs over two printed rows is one line.
Dates are written day first (03/04/2026 is 3 April 2026). Use null for anything that is not printed or that you can't read with certainty; do not guess.`;

async function read(key: string, log: FastifyBaseLogger, photos: { mime: string; data: string }[]): Promise<Invoice> {
  const client = new Anthropic({ apiKey: key, baseURL: 'https://api.anthropic.com', timeout: 90_000, maxRetries: 1 });
  let why: unknown;
  try {
    const r = await client.beta.messages.parse({
      model: MODEL, max_tokens: 16000, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      output_config: { effort: 'medium', format: betaZodOutputFormat(Invoice) },
      messages: [{
        role: 'user',
        content: [...photos.map((p) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: p.mime as 'image/jpeg', data: p.data } })), { type: 'text', text: ASK }],
      }],
    });
    log.info({ usage: r.usage, stop: r.stop_reason }, 'Invoice read');
    if (r.stop_reason === 'end_turn' && r.parsed_output) return r.parsed_output;
    why = r.stop_reason;
  } catch (e) {
    why = e instanceof Error ? e.message : e;
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
      log.warn({ why }, 'Reading an invoice failed');
      throw new HttpError(502, 'The invoice reader refused the key in the server settings. Fill the details in by hand, and ask whoever looks after the server to check the key.');
    }
  }
  log.warn({ why }, 'Reading an invoice failed');
  throw new HttpError(502, 'The invoice could not be read right now. Try again, or fill the details in by hand.');
}

/** "Scoop Distribution (Pty) Ltd." and "Scoop Distribution" are the same company. */
export const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\b(pty|ltd|limited|cc|inc)\b/g, ' ').replace(/\s+/g, ' ').trim();

export const nameKey = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 300);

/** Remember which item a supplier's wording meant. */
export async function rememberName(q: Q, supplier: string | null, name: string, partId: string) {
  await q.query(
    `INSERT INTO invoice_names (supplier, name, part_id) VALUES ($1,$2,$3) ON CONFLICT (supplier, name) DO UPDATE SET part_id = EXCLUDED.part_id, updated_at = now()`,
    [nameKey(supplier ?? ''), nameKey(name), partId],
  );
}

async function match(db: Db, inv: Invoice) {
  const suppliers = (await db.query('SELECT name FROM suppliers WHERE active ORDER BY name')).rows.map((r) => r.name as string);
  const wanted = plain(inv.supplier ?? '');
  const supplier = (wanted && suppliers.find((s) => plain(s) === wanted)) || inv.supplier?.trim().slice(0, 200) || null;
  const parts = (await db.query(`SELECT p.id, p.name, p.code, ARRAY(SELECT code FROM part_barcodes b WHERE b.part_id = p.id) AS barcodes FROM parts p WHERE p.active`)).rows as { id: string; name: string; code: string | null; barcodes: string[] }[];
  const known = (await db.query('SELECT n.name, n.part_id FROM invoice_names n JOIN parts p ON p.id = n.part_id AND p.active WHERE n.supplier = $1', [nameKey(supplier ?? '')])).rows;
  const only = (xs: typeof parts) => (xs.length === 1 ? xs[0].id : null); // two that fit is a question for a person
  const find = (l: Invoice['lines'][number]) => {
    const said = known.find((k) => k.name === nameKey(l.description));
    if (said) return said.part_id as string;
    const code = l.code ? normCode(l.code) : null;
    return (code && only(parts.filter((p) => p.code?.toUpperCase() === code || p.barcodes.includes(code)))) || only(parts.filter((p) => plain(p.name) === plain(l.description)));
  };
  const date = Day.safeParse(inv.date);
  return {
    supplier, reference: inv.number?.trim().slice(0, 100) || null, invoiceDate: (date.success && date.data) || null,
    lines: inv.lines.filter((l) => l.description.trim() && l.quantity > 0 && l.quantity <= 100000).slice(0, 200).map((l) => ({
      name: l.description.trim().slice(0, 200), qty: Math.round(l.quantity * 100) / 100, partId: find(l),
      warrantyMonths: l.warrantyMonths !== null && Number.isInteger(l.warrantyMonths) && l.warrantyMonths >= 0 && l.warrantyMonths <= 1200 ? l.warrantyMonths : null,
    })),
  };
}

export function registerReader(app: FastifyInstance, db: Db, cfg: Config, { can }: Guards) {
  const manage = can('stock.manage');
  app.get('/api/stock/read-invoice', { preHandler: manage }, async () => ({ on: !!cfg.anthropicKey }));

  app.post('/api/stock/read-invoice', { preHandler: manage }, async (req) => {
    if (!cfg.anthropicKey) throw new HttpError(400, 'Reading invoices is not set up');
    const { inId } = z.object({ inId: z.string().uuid() }).parse(req.body);
    const rows = (await db.query('SELECT mime, path FROM stock_in_photos WHERE in_id = $1 ORDER BY uploaded_at', [inId])).rows;
    if (!rows.length) throw new HttpError(400, 'Take a photo of the invoice first');
    if (rows.length > MAX_PAGES) throw new HttpError(400, `At most ${MAX_PAGES} photos can be read at once. Remove some, or fill the details in by hand.`);
    const photos = await Promise.all(rows.map(async (r) => ({ mime: r.mime as string, data: (await fs.readFile(path.join(cfg.dataDir, r.path))).toString('base64') })));
    const inv = await read(cfg.anthropicKey, req.log, photos);
    if (!inv.isInvoice) throw new HttpError(422, 'That does not look like an invoice, or it is not sharp enough to read. Take the photo again from straight above, in good light.');
    return match(db, inv);
  });
}
