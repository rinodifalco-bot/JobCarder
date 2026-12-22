/** Office reports. All periods are [from, to) and filter on when the work happened. */
import type { FastifyInstance } from 'fastify';
import type { Guards } from './perms.js';
import { z } from 'zod';
import type { Db } from './db.js';

const Range = z.object({
  from: z.string().datetime({ offset: true }),
  to: z.string().datetime({ offset: true }),
  companyId: z.string().optional(),
});

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export async function summary(db: Db, from: string, to: string, companyId: string | null) {
  const p = [from, to, companyId];
  // Deliveries belong to a workshop job; they are not jobs of their own.
  const co = `(j.deleted_at IS NULL AND j.kind <> 'delivery' AND ($3::text IS NULL OR j.company_id = $3))`;
  const [totals, techs, types, customers, parts, sync, workshop] = await Promise.all([
    db.query(
      `SELECT
         count(*) FILTER (WHERE j.created_at >= $1 AND j.created_at < $2)::int AS created,
         count(*) FILTER (WHERE j.done_at >= $1 AND j.done_at < $2)::int AS completed,
         count(*) FILTER (WHERE j.signed_at >= $1 AND j.signed_at < $2)::int AS signed,
         count(*) FILTER (WHERE j.done_at >= $1 AND j.done_at < $2 AND j.due_at IS NOT NULL AND j.done_at <= j.due_at)::int AS on_time,
         count(*) FILTER (WHERE j.done_at >= $1 AND j.done_at < $2 AND j.due_at IS NOT NULL)::int AS with_due,
         count(*) FILTER (WHERE j.status NOT IN ('draft', 'done', 'signed', 'cancelled'))::int AS open_now,
         count(*) FILTER (WHERE j.status NOT IN ('draft', 'done', 'signed', 'cancelled') AND j.due_at < now())::int AS overdue_now
       FROM job_cards j WHERE ${co}`,
      p,
    ),
    db.query(
      `SELECT u.id, u.name,
         count(j.id) FILTER (WHERE j.done_at >= $1 AND j.done_at < $2)::int AS completed,
         count(j.id) FILTER (WHERE j.done_at >= $1 AND j.done_at < $2 AND j.due_at IS NOT NULL AND j.done_at <= j.due_at)::int AS on_time,
         count(j.id) FILTER (WHERE j.done_at >= $1 AND j.done_at < $2 AND j.due_at IS NOT NULL)::int AS with_due,
         avg(EXTRACT(EPOCH FROM (j.done_at - j.started_at)) / 3600) FILTER (WHERE j.done_at >= $1 AND j.done_at < $2 AND j.started_at IS NOT NULL) AS avg_work_hours,
         count(j.id) FILTER (WHERE j.status NOT IN ('draft', 'done', 'signed', 'cancelled'))::int AS open_now
       FROM users u LEFT JOIN job_cards j ON j.assigned_to = u.id AND ${co}
       WHERE u.role = 'tech' GROUP BY u.id, u.name ORDER BY completed DESC, u.name`,
      p,
    ),
    db.query(
      `SELECT COALESCE(j.job_type, 'Not set') AS name, count(*)::int AS completed
       FROM job_cards j WHERE j.done_at >= $1 AND j.done_at < $2 AND ${co} GROUP BY 1 ORDER BY 2 DESC`,
      p,
    ),
    db.query(
      `SELECT j.customer_name AS name, count(*)::int AS completed
       FROM job_cards j WHERE j.done_at >= $1 AND j.done_at < $2 AND ${co} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 10`,
      p,
    ),
    db.query(
      `SELECT p.name, p.unit, sum(p.qty)::float AS qty, count(DISTINCT j.id)::int AS jobs
       FROM job_parts p JOIN job_cards j ON j.id = p.job_id
       WHERE p.removed_at IS NULL AND j.done_at >= $1 AND j.done_at < $2 AND ${co}
       GROUP BY p.name, p.unit ORDER BY qty DESC LIMIT 25`,
      p,
    ),
    // How well sync is doing: how long cards took to reach phones, and how many updates arrived late.
    db.query(
      `SELECT
         avg(EXTRACT(EPOCH FROM (j.received_at - j.sent_at)) / 60) FILTER (WHERE j.kind = 'onsite') AS avg_pickup_min,
         count(*) FILTER (WHERE j.kind = 'onsite' AND j.received_at - j.sent_at > interval '15 minutes')::int AS slow_pickups,
         count(*) FILTER (WHERE j.kind = 'onsite')::int AS sent,
         (SELECT count(*) FROM job_events e JOIN job_cards j2 ON j2.id = e.job_id
          WHERE e.client_time >= $1 AND e.client_time < $2 AND ($3::text IS NULL OR j2.company_id = $3)
            AND e.device_id IS NOT NULL AND e.server_time - e.client_time > interval '10 minutes')::int AS late_updates,
         (SELECT count(*) FROM job_events e JOIN job_cards j2 ON j2.id = e.job_id
          WHERE e.client_time >= $1 AND e.client_time < $2 AND ($3::text IS NULL OR j2.company_id = $3) AND e.device_id IS NOT NULL)::int AS phone_updates
       FROM job_cards j WHERE j.sent_at >= $1 AND j.sent_at < $2 AND j.received_at IS NOT NULL AND ${co}`,
      p,
    ),
    db.query(
      `SELECT
         count(*) FILTER (WHERE j.booked_in_at >= $1 AND j.booked_in_at < $2)::int AS booked_in,
         count(*) FILTER (WHERE j.collected_at >= $1 AND j.collected_at < $2)::int AS collected,
         count(*) FILTER (WHERE j.sent_out_at >= $1 AND j.sent_out_at < $2)::int AS sent_out,
         avg(EXTRACT(EPOCH FROM (j.ready_at - j.booked_in_at)) / 86400) FILTER (WHERE j.ready_at >= $1 AND j.ready_at < $2) AS avg_turnaround_days,
         count(*) FILTER (WHERE j.workshop_status IS NOT NULL AND j.workshop_status <> 'collected' AND j.status <> 'cancelled')::int AS in_workshop_now
       FROM job_cards j WHERE j.kind = 'workshop' AND ${co}`,
      p,
    ),
  ]);
  const s = sync.rows[0];
  const w = workshop.rows[0];
  return {
    from, to,
    totals: totals.rows[0],
    technicians: techs.rows.map((r) => ({ ...r, avg_work_hours: num(r.avg_work_hours) })),
    jobTypes: types.rows,
    customers: customers.rows,
    parts: parts.rows,
    sync: { avg_pickup_min: num(s.avg_pickup_min), slow_pickups: s.slow_pickups, sent: s.sent, late_updates: s.late_updates, phone_updates: s.phone_updates },
    workshop: { ...w, avg_turnaround_days: num(w.avg_turnaround_days) },
  };
}

const csvCell = (v: unknown) => {
  if (v === null || v === undefined) return '';
  let s = v instanceof Date ? v.toISOString() : String(v);
  // Stop spreadsheet formula injection from customer-entered text.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export async function registerReports(app: FastifyInstance, db: Db, { can }: Guards) {
  const office = can('reports.view');
  app.get('/api/reports/summary', { preHandler: office }, async (req) => {
    const r = Range.parse(req.query);
    return summary(db, r.from, r.to, r.companyId ?? null);
  });

  /** Plain job list for Excel. Jobs created in the period. */
  app.get('/api/reports/jobs.csv', { preHandler: office }, async (req, reply) => {
    const r = Range.parse(req.query);
    const rows = (
      await db.query(
        `SELECT j.job_no, co.name AS company, j.kind, j.job_type, j.customer_name, j.site_address, j.status, j.workshop_status, u.name AS technician,
           j.created_at, j.due_at, j.sent_at, j.received_at, j.started_at, j.done_at, j.signed_at, j.signed_by_name,
           (SELECT string_agg(p.name || ' x' || p.qty::float, '; ' ORDER BY p.added_at) FROM job_parts p WHERE p.job_id = j.id AND p.removed_at IS NULL) AS parts,
           j.description
         FROM job_cards j JOIN companies co ON co.id = j.company_id LEFT JOIN users u ON u.id = j.assigned_to
         WHERE j.deleted_at IS NULL AND j.kind <> 'delivery' AND j.created_at >= $1 AND j.created_at < $2 AND ($3::text IS NULL OR j.company_id = $3)
         ORDER BY j.created_at`,
        [r.from, r.to, r.companyId ?? null],
      )
    ).rows;
    const cols = ['job_no', 'company', 'kind', 'job_type', 'customer_name', 'site_address', 'status', 'workshop_status', 'technician', 'created_at', 'due_at',
      'sent_at', 'received_at', 'started_at', 'done_at', 'signed_at', 'signed_by_name', 'parts', 'description'];
    const body = [cols.join(','), ...rows.map((row) => cols.map((c) => csvCell(row[c])).join(','))].join('\r\n');
    reply.type('text/csv; charset=utf-8').header('content-disposition', `attachment; filename="jobcarder-jobs-${r.from.slice(0, 10)}.csv"`);
    return '﻿' + body; // BOM so Excel reads it as UTF-8
  });
}
