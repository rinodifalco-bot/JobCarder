import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from './db.js';
import { HttpError } from './jobs.js';
import type { Guards } from './perms.js';

/**
 * Workshop bible: search finished jobs for a fault and see what fixed it.
 * Searches the item (type, make, model), the reported fault, what was found, the fix, the job type and the notes.
 * Word starts match ("mikro" finds MikroTik). Jobs with a recorded fix come first.
 */

const DOC = `concat_ws(' ', c.item_description, c.item_make, c.item_model, c.job_type, c.description, c.fault_found, c.resolution,
  (SELECT string_agg(n.body, ' ') FROM job_notes n WHERE n.job_id = c.id))`;

/** "Mikrotik no power" -> 'mikrotik:* & no:* & power:*'. Only letters and digits get through. */
export function toTsQuery(text: string, joiner = ' & ') {
  const words = (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 12);
  return words.length ? words.map((w) => `${w}:*`).join(joiner) : null;
}

const STOP = new Set(['the', 'and', 'for', 'not', 'with', 'from', 'when', 'will', 'does', 'job', 'card', 'customer', 'please', 'check', 'fix']);

interface SearchOpts { q?: string; any?: boolean; make?: string; itemType?: string; excludeId?: string; limit: number; offset?: number }

async function search(db: Db, o: SearchOpts) {
  const tsq = o.q ? toTsQuery(o.q, o.any ? ' | ' : ' & ') : null;
  const r = await db.query(
    `SELECT c.id, c.job_no, c.company_id, c.kind, c.item_description, c.item_make, c.item_model, c.job_type, c.description, c.fault_found, c.resolution,
            c.repair_vendor, c.under_warranty, COALESCE(c.ready_at, c.done_at, c.signed_at) AS finished_at, c.customer_name, u.name AS tech_name,
            (SELECT string_agg(p.name || ' x' || p.qty::float, ', ' ORDER BY p.added_at) FROM job_parts p WHERE p.job_id = c.id AND p.removed_at IS NULL) AS parts,
            (SELECT json_agg(json_build_object('body', n.body, 'author', a.name, 'at', n.written_at) ORDER BY n.written_at)
               FROM job_notes n LEFT JOIN users a ON a.id = n.author_id WHERE n.job_id = c.id) AS notes,
            ${tsq ? `ts_rank(to_tsvector('simple', ${DOC}), to_tsquery('simple', $1))` : '0'} AS rank
     FROM job_cards c LEFT JOIN users u ON u.id = c.assigned_to
     WHERE c.deleted_at IS NULL AND c.kind <> 'delivery' AND c.status IN ('done', 'signed')
       AND ($1::text IS NULL OR to_tsvector('simple', ${DOC}) @@ to_tsquery('simple', $1))
       AND ($2::text IS NULL OR lower(c.item_make) = lower($2))
       AND ($3::text IS NULL OR lower(c.item_description) = lower($3))
       AND ($4::uuid IS NULL OR c.id <> $4)
     ORDER BY (c.resolution IS NOT NULL OR c.fault_found IS NOT NULL) DESC, rank DESC, finished_at DESC NULLS LAST
     LIMIT $5 OFFSET $6`,
    [tsq, o.make || null, o.itemType || null, o.excludeId ?? null, o.limit, o.offset ?? 0],
  );
  return r.rows;
}

export async function registerBible(app: FastifyInstance, db: Db, { crew }: Guards) {
  // Technicians may read it too (for the phone app later).
  app.get('/api/bible', { preHandler: crew }, async (req) => {
    const p = z
      .object({ q: z.string().max(200).default(''), make: z.string().max(100).optional(), itemType: z.string().max(100).optional(), offset: z.coerce.number().int().min(0).default(0) })
      .parse(req.query);
    if (!p.q.trim() && !p.make && !p.itemType) return [];
    return search(db, { q: p.q, make: p.make, itemType: p.itemType, limit: 50, offset: p.offset });
  });

  /** Past jobs like this one: same make and model first, then the same words in the fault. */
  app.get('/api/cards/:id/similar', { preHandler: crew }, async (req) => {
    const { id } = req.params as { id: string };
    const c = (await db.query('SELECT id, item_make, item_model, item_description, description FROM job_cards WHERE id::text = $1', [id])).rows[0];
    if (!c) throw new HttpError(404, 'Job card not found');
    const words = (String(c.description ?? '').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !STOP.has(w)).slice(0, 8);
    const seen = new Set<string>();
    const out: any[] = [];
    const add = (rows: any[]) => {
      for (const r of rows) if (!seen.has(r.id) && out.length < 6) { seen.add(r.id); out.push(r); }
    };
    // Same make and model with the same fault words first, then same make and model, then the fault words on any item.
    if (c.item_make && c.item_model && words.length) add(await search(db, { q: [c.item_model, ...words].join(' '), any: true, make: c.item_make, excludeId: id, limit: 6 }));
    if (c.item_make && c.item_model) add(await search(db, { q: c.item_model, make: c.item_make, excludeId: id, limit: 6 }));
    if (c.item_make && words.length) add(await search(db, { q: words.join(' '), any: true, make: c.item_make, excludeId: id, limit: 6 }));
    if (words.length) add(await search(db, { q: [c.item_description, ...words].filter(Boolean).join(' '), any: true, excludeId: id, limit: 6 }));
    // Without a recorded fix or a real match on words, an "any word" hit is noise.
    return out.filter((r) => r.resolution || r.fault_found || r.rank > 0.05);
  });
}
