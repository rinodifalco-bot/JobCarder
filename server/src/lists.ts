import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from './db.js';
import { addAuditRules } from './audit.js';
import { HttpError } from './jobs.js';
import type { Guards } from './perms.js';

/** Dropdown lists the admin can edit in Settings. Job types have their own table (they existed first). */
export const LISTS = {
  item_type: 'Item types (workshop)',
  item_make: 'Makes / brands',
  accessory: 'Accessories left with an item',
  condition: 'Condition when booked in',
  cancel_reason: 'Reasons for cancelling',
  job_task: 'Common jobs (what needs doing)',
  fault: 'Common faults reported (workshop)',
  finding: 'Common causes (what was wrong)',
  fix: 'Common fixes (what fixed it)',
  done_note: 'Notes when marking a job done',
  charge: 'Other charges (costing)',
  return_reason: 'Reasons for sending a costing back',
  part_category: 'Part categories',
  part_unit: 'Part units',
  job_title: 'Job titles (team)',
  supplier_status: 'What a supplier says about a repair',
  contact_role: 'Customer contact roles',
} as const;
type ListName = keyof typeof LISTS;
const ListParam = z.enum(Object.keys(LISTS) as [ListName, ...ListName[]]);

addAuditRules({
  'POST /api/lists/:list': { entity: 'pick_list', table: 'pick_lists', labelCol: 'value', action: 'list.add', summary: 'Added a dropdown choice' },
  'PATCH /api/lists/items/:id': { entity: 'pick_list', table: 'pick_lists', labelCol: 'value', idParam: 'id', action: 'list.edit', summary: 'Changed a dropdown choice' },
});

/** Active choices for every list, for the forms. */
export async function activeLists(db: Db) {
  const r = await db.query('SELECT list, value FROM pick_lists WHERE active ORDER BY list, sort, lower(value)');
  const out: Record<string, string[]> = Object.fromEntries(Object.keys(LISTS).map((k) => [k, []]));
  for (const row of r.rows) out[row.list]?.push(row.value);
  return out;
}

export async function registerLists(app: FastifyInstance, db: Db, { office, can }: Guards) {
  app.get('/api/lists', { preHandler: office }, () => activeLists(db));

  /** Models booked in before, so the model box can offer them. */
  app.get('/api/item-models', { preHandler: office }, async () =>
    (await db.query(
      `SELECT min(item_make) AS make, min(item_model) AS model FROM job_cards
       WHERE item_model <> '' AND kind <> 'delivery' AND deleted_at IS NULL GROUP BY lower(item_make), lower(item_model) ORDER BY count(*) DESC, 2 LIMIT 1000`,
    )).rows);

  /** Everything, including removed choices, for the Settings page. */
  app.get('/api/lists/manage', { preHandler: can('settings.manage') }, async () => {
    const r = await db.query('SELECT id, list, value, sort, active FROM pick_lists ORDER BY list, active DESC, sort, lower(value)');
    return { lists: LISTS, items: r.rows };
  });

  app.post('/api/lists/:list', { preHandler: can('settings.manage') }, async (req) => {
    const list = ListParam.parse((req.params as { list: string }).list);
    const { value } = z.object({ value: z.string().trim().min(1).max(100) }).parse(req.body);
    const existing = await db.query('SELECT id, active FROM pick_lists WHERE list = $1 AND lower(value) = lower($2)', [list, value]);
    if (existing.rowCount) {
      if (existing.rows[0].active) throw new HttpError(409, 'That choice is already in the list');
      await db.query('UPDATE pick_lists SET active = true WHERE id = $1', [existing.rows[0].id]);
      return { id: existing.rows[0].id };
    }
    const sort = (await db.query('SELECT COALESCE(max(sort), 0) + 10 AS s FROM pick_lists WHERE list = $1', [list])).rows[0].s;
    const r = await db.query('INSERT INTO pick_lists (list, value, sort) VALUES ($1,$2,$3) RETURNING id', [list, value, sort]);
    return { id: r.rows[0].id };
  });

  app.patch('/api/lists/items/:id', { preHandler: can('settings.manage') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = z.object({ value: z.string().trim().min(1).max(100).optional(), active: z.boolean().optional(), sort: z.number().int().optional() }).parse(req.body);
    const r = await db.query(
      'UPDATE pick_lists SET value = COALESCE($2, value), active = COALESCE($3, active), sort = COALESCE($4, sort) WHERE id = $1 RETURNING id',
      [id, b.value ?? null, b.active ?? null, b.sort ?? null],
    ).catch((e) => {
      if (e.code === '23505') throw new HttpError(409, 'That choice is already in the list');
      throw e;
    });
    if (!r.rowCount) throw new HttpError(404, 'Not found');
    return { ok: true };
  });
}
