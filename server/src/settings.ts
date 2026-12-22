/** Company settings: details printed on job cards, logo, next job number. */
import type { FastifyInstance } from 'fastify';
import type { Guards } from './perms.js';
import { z } from 'zod';
import type { Db } from './db.js';
import { HttpError } from './jobs.js';

const opt = (max = 500) => z.string().trim().max(max).nullish().transform((v) => (v ? v : null));
const COLS = 'id, name, job_prefix, next_job_no, brand_color, address, phone, email, website, vat_number, reg_number, card_terms, label_width_mm, label_height_mm, update_after_days, (logo IS NOT NULL) AS has_logo';

export async function registerSettings(app: FastifyInstance, db: Db, { anyone, can }: Guards) {
  const admin = can('settings.manage');
  app.get('/api/companies', { preHandler: anyone }, async () => (await db.query(`SELECT ${COLS} FROM companies ORDER BY name`)).rows);

  app.patch('/api/companies/:id', { preHandler: admin }, async (req) => {
    const { id } = req.params as { id: string };
    const b = z
      .object({
        name: z.string().trim().min(1).max(200), address: opt(), phone: opt(50), email: opt(200), website: opt(200), vatNumber: opt(50),
        regNumber: opt(50), cardTerms: opt(5000), brandColor: z.string().regex(/^#[0-9a-fA-F]{6}$/), nextJobNo: z.number().int().min(1).max(99_999_999),
        labelWidthMm: z.number().int().min(20).max(150), labelHeightMm: z.number().int().min(10).max(150),
        updateAfterDays: z.number().int().min(1).max(30),
      })
      .partial()
      .parse(req.body);
    if (b.nextJobNo !== undefined) {
      // Never allow a number that would clash with a job card that already exists.
      const co = (await db.query('SELECT job_prefix FROM companies WHERE id = $1', [id])).rows[0];
      if (!co) throw new HttpError(404, 'Company not found');
      const max = (
        await db.query(`SELECT COALESCE(max(substring(job_no from '[0-9]+$')::int), 0) AS m FROM job_cards WHERE company_id = $1`, [id])
      ).rows[0].m;
      if (b.nextJobNo <= max) throw new HttpError(400, `The next job number must be higher than ${max}, the last one used`);
    }
    const map: Record<string, string> = {
      name: 'name', address: 'address', phone: 'phone', email: 'email', website: 'website', vatNumber: 'vat_number', regNumber: 'reg_number',
      cardTerms: 'card_terms', brandColor: 'brand_color', nextJobNo: 'next_job_no', labelWidthMm: 'label_width_mm', labelHeightMm: 'label_height_mm', updateAfterDays: 'update_after_days',
    };
    const sets: string[] = [];
    const vals: unknown[] = [];
    for (const [k, col] of Object.entries(map)) {
      if (k in b) {
        vals.push((b as Record<string, unknown>)[k]);
        sets.push(`${col} = $${vals.length}`);
      }
    }
    if (sets.length) await db.query(`UPDATE companies SET ${sets.join(', ')} WHERE id = $${vals.length + 1}`, [...vals, id]);
    return { ok: true };
  });

  app.put('/api/companies/:id/logo', { preHandler: admin, bodyLimit: 1024 * 1024 }, async (req) => {
    const { id } = req.params as { id: string };
    const mime = String(req.headers['content-type']).split(';')[0];
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime)) throw new HttpError(415, 'Use a PNG, JPEG or WebP image');
    const r = await db.query('UPDATE companies SET logo = $2, logo_mime = $3 WHERE id = $1', [id, req.body as Buffer, mime]);
    if (!r.rowCount) throw new HttpError(404, 'Company not found');
    return { ok: true };
  });

  app.delete('/api/companies/:id/logo', { preHandler: admin }, async (req) => {
    const { id } = req.params as { id: string };
    await db.query('UPDATE companies SET logo = NULL, logo_mime = NULL WHERE id = $1', [id]);
    return { ok: true };
  });

  // Logos are not secret, and the customer signing page will need them without signing in.
  app.get('/api/companies/:id/logo', async (req, reply) => {
    const { id } = req.params as { id: string };
    const r = (await db.query('SELECT logo, logo_mime FROM companies WHERE id = $1', [id])).rows[0];
    if (!r?.logo) return reply.status(404).send({ error: 'No logo' });
    reply.header('cache-control', 'public, max-age=300').type(r.logo_mime);
    return reply.send(r.logo);
  });
}
