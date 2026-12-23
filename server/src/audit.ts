import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Db, Q } from './db.js';

/**
 * Audit log. Every change made through the office app (any non-GET /api call) is written here,
 * with who, when, what and, for edits, the wording before and after. Rows can't be changed or deleted
 * (a database trigger refuses it). Technician phone work is recorded in each card's history instead.
 */

export interface AuditEntry {
  userId?: string | null;
  userName?: string | null;
  action: string;
  entity?: string | null;
  entityId?: string | null;
  label?: string | null;
  summary: string;
  changes?: Record<string, { from?: unknown; to?: unknown }> | null;
  ip?: string | null;
  status?: number | null;
}

export async function writeAudit(q: Q | Db, e: AuditEntry) {
  await q.query(
    `INSERT INTO audit_log (user_id, user_name, action, entity, entity_id, label, summary, changes, ip, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [e.userId ?? null, e.userName ?? null, e.action, e.entity ?? null, e.entityId ?? null, e.label ?? null, e.summary,
      e.changes && Object.keys(e.changes).length ? JSON.stringify(e.changes) : null, e.ip ?? null, e.status ?? null],
  );
}

interface Rule {
  action: string;
  entity: string;
  summary: string;
  /** Table whose row is compared before and after. */
  table?: string;
  /** Route param holding the row id. Missing = the new row id comes back in the response (a create). */
  idParam?: string;
  /** Column used as the human name of the row in the log. */
  labelCol?: string;
}

const T = {
  card: { entity: 'job_card', table: 'job_cards', labelCol: 'job_no' },
  customer: { entity: 'customer', table: 'customers', labelCol: 'name' },
  site: { entity: 'customer_site', table: 'customer_sites', labelCol: 'name' },
  contact: { entity: 'customer_contact', table: 'customer_contacts', labelCol: 'name' },
  part: { entity: 'part', table: 'parts', labelCol: 'name' },
  kit: { entity: 'job_kit', table: 'job_kits', labelCol: 'name' },
  jobType: { entity: 'job_type', table: 'job_types', labelCol: 'name' },
  company: { entity: 'company', table: 'companies', labelCol: 'name' },
  user: { entity: 'user', table: 'users', labelCol: 'name' },
};

/** Routes are matched on "METHOD /url/pattern". Other modules add theirs with addAuditRules. */
const RULES: Record<string, Rule> = {
  'POST /api/cards': { ...T.card, action: 'card.create', summary: 'Created job card' },
  'PATCH /api/cards/:id': { ...T.card, idParam: 'id', action: 'card.edit', summary: 'Edited job card' },
  'POST /api/cards/:id/send': { ...T.card, idParam: 'id', action: 'card.send', summary: 'Sent job card to technician' },
  'POST /api/cards/:id/done': { ...T.card, idParam: 'id', action: 'card.done', summary: 'Marked job done in the office' },
  'POST /api/cards/:id/cancel': { ...T.card, idParam: 'id', action: 'card.cancel', summary: 'Cancelled job card' },
  'DELETE /api/cards/:id': { ...T.card, idParam: 'id', action: 'card.delete', summary: 'Deleted job card' },
  'POST /api/cards/:id/restore': { ...T.card, idParam: 'id', action: 'card.restore', summary: 'Restored deleted job card' },
  'POST /api/cards/:id/notes': { ...T.card, idParam: 'id', action: 'card.note', summary: 'Added a note' },
  'POST /api/cards/:id/parts': { ...T.card, idParam: 'id', action: 'card.parts_added', summary: 'Added parts' },
  'DELETE /api/cards/:id/parts/:partRowId': { ...T.card, idParam: 'id', action: 'card.part_removed', summary: 'Removed a part' },
  'POST /api/cards/:id/workshop': { ...T.card, idParam: 'id', action: 'workshop.status', summary: 'Changed workshop status' },
  'POST /api/cards/:id/label-printed': { ...T.card, idParam: 'id', action: 'workshop.label', summary: 'Printed label' },
  'PUT /api/sync/attachments/:id': { entity: 'job_card', action: 'card.photo', summary: 'Added a photo' },
  'POST /api/customers': { ...T.customer, action: 'customer.create', summary: 'Added customer' },
  'PATCH /api/customers/:id': { ...T.customer, idParam: 'id', action: 'customer.edit', summary: 'Edited customer' },
  'POST /api/customers/:id/sites': { ...T.site, action: 'site.create', summary: 'Added site' },
  'PATCH /api/sites/:id': { ...T.site, idParam: 'id', action: 'site.edit', summary: 'Edited site' },
  'POST /api/customers/:id/contacts': { ...T.contact, action: 'contact.create', summary: 'Added contact' },
  'PATCH /api/contacts/:id': { ...T.contact, idParam: 'id', action: 'contact.edit', summary: 'Edited contact' },
  'POST /api/parts': { ...T.part, action: 'part.create', summary: 'Added part' },
  'PATCH /api/parts/:id': { ...T.part, idParam: 'id', action: 'part.edit', summary: 'Edited part' },
  'POST /api/kits': { ...T.kit, action: 'kit.create', summary: 'Added job kit' },
  'PATCH /api/kits/:id': { ...T.kit, idParam: 'id', action: 'kit.edit', summary: 'Edited job kit' },
  'POST /api/job-types': { ...T.jobType, action: 'job_type.create', summary: 'Added job type' },
  'PATCH /api/job-types/:id': { ...T.jobType, idParam: 'id', action: 'job_type.edit', summary: 'Edited job type' },
  'PATCH /api/companies/:id': { ...T.company, idParam: 'id', action: 'settings.company', summary: 'Changed company settings' },
  'PUT /api/companies/:id/logo': { ...T.company, idParam: 'id', action: 'settings.logo', summary: 'Uploaded company logo' },
  'DELETE /api/companies/:id/logo': { ...T.company, idParam: 'id', action: 'settings.logo', summary: 'Removed company logo' },
  'POST /api/users': { ...T.user, action: 'user.create', summary: 'Added person' },
  'PATCH /api/users/:id': { ...T.user, idParam: 'id', action: 'user.edit', summary: 'Changed person' },
};

export function addAuditRules(rules: Record<string, Rule>) {
  Object.assign(RULES, rules);
}

/** Never compared or shown. */
const SKIP_COLS = new Set(['version', 'updated_at', 'created_at', 'password_hash', 'logo', 'search', 'next_job_no_lock']);
const SECRET = /password/i;

function norm(v: unknown): unknown {
  if (v instanceof Date) return v.toISOString();
  if (Buffer.isBuffer(v)) return `(${v.length} bytes)`;
  if (typeof v === 'string' && /^-?\d+\.\d+$/.test(v)) return Number(v);
  return v ?? null;
}

export function diffRows(before: Record<string, unknown> | null, after: Record<string, unknown> | null) {
  const out: Record<string, { from?: unknown; to?: unknown }> = {};
  if (!before || !after) return out;
  for (const k of Object.keys(after)) {
    if (SKIP_COLS.has(k)) continue;
    const a = norm(before[k]);
    const b = norm(after[k]);
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    out[k] = SECRET.test(k) ? { from: '(hidden)', to: '(changed)' } : { from: a, to: b };
  }
  return out;
}

function fromBody(body: unknown) {
  const out: Record<string, { to: unknown }> = {};
  if (!body || typeof body !== 'object' || Buffer.isBuffer(body)) return out;
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
    if (v === undefined) continue;
    out[k] = { to: SECRET.test(k) ? '(set)' : typeof v === 'object' && v !== null ? JSON.stringify(v).slice(0, 2000) : v };
  }
  return out;
}

/** Show names instead of ids for the usual links (technician, customer, site). */
const ID_NAMES: Record<string, string> = {
  assigned_to: 'users', created_by: 'users', deleted_by: 'users', assignedTo: 'users',
  customer_id: 'customers', customerId: 'customers', site_id: 'customer_sites', siteId: 'customer_sites',
  supplier_id: 'suppliers', requested_by: 'users', requestedBy: 'users', forUser: 'users', supplierId: 'suppliers',
};
async function nameIds(db: Db, changes: Record<string, { from?: unknown; to?: unknown }>) {
  for (const [k, v] of Object.entries(changes)) {
    const table = ID_NAMES[k];
    if (!table) continue;
    for (const side of ['from', 'to'] as const) {
      const id = v[side];
      if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) continue;
      const r = await db.query(`SELECT name FROM ${table} WHERE id = $1`, [id]);
      if (r.rows[0]) v[side] = r.rows[0].name;
    }
  }
}

declare module 'fastify' {
  interface FastifyRequest {
    auditBefore?: Record<string, unknown> | null;
    /** Handlers may set this to add detail or override the summary. */
    auditNote?: Partial<AuditEntry>;
  }
}

async function readRow(db: Db, table: string, id: string) {
  // ids are uuids or short text keys (companies); compare as text so a bad id can't throw
  const r = await db.query(`SELECT * FROM ${table} WHERE id::text = $1`, [id]);
  return r.rows[0] ?? null;
}

function ruleFor(req: FastifyRequest) {
  const url = req.routeOptions?.url;
  if (!url) return null;
  return RULES[`${req.method} ${url}`] ?? null;
}

export function registerAudit(app: FastifyInstance, db: Db) {
  app.addHook('preHandler', async (req) => {
    if (req.method === 'GET' || req.method === 'HEAD') return;
    const rule = ruleFor(req);
    if (rule?.table && rule.idParam) {
      const id = (req.params as Record<string, string>)[rule.idParam];
      if (id) req.auditBefore = await readRow(db, rule.table, id).catch(() => null);
    }
  });

  app.addHook('onSend', async (req, reply, payload) => {
    if (req.method === 'GET' || req.method === 'HEAD' || !req.url.startsWith('/api/')) return payload;
    if (req.url.startsWith('/api/auth/login')) return payload; // logged by the login route itself
    if (req.url === '/api/sync' || req.url.startsWith('/api/sync?')) return payload; // phone sync: see card history
    const user = (req as any).user as { id: string; name: string; role: string } | undefined;
    if (!user) return payload; // not signed in: nothing happened
    const rule = ruleFor(req);
    if (rule?.action === 'card.photo' && (user.role === 'tech' || user.role === 'driver')) return payload;
    const status = reply.statusCode;
    try {
      const params = (req.params ?? {}) as Record<string, string>;
      let entityId = rule?.idParam ? params[rule.idParam] : null;
      let changes: AuditEntry['changes'] = null;
      let after: Record<string, unknown> | null = null;
      if (status < 300 && rule?.table) {
        if (!entityId && typeof payload === 'string') {
          try {
            entityId = JSON.parse(payload)?.id ?? null;
          } catch {
            /* not JSON */
          }
        }
        if (entityId) after = await readRow(db, rule.table, entityId).catch(() => null);
        changes = req.auditBefore ? diffRows(req.auditBefore, after) : {};
        if (!Object.keys(changes).length) changes = fromBody(req.body);
      } else if (status < 300 && rule?.action === 'card.photo') {
        entityId = String(req.headers['x-job-id'] ?? '') || null;
        changes = { photo: { to: req.headers['x-tag'] ? decodeURIComponent(String(req.headers['x-tag'])) : 'photo' } };
      } else {
        changes = fromBody(req.body);
      }
      let label: string | null = null;
      const row = after ?? req.auditBefore ?? null;
      if (row && rule?.labelCol) label = String(row[rule.labelCol] ?? '') || null;
      if (!label && rule?.entity === 'job_card' && entityId) {
        const c = await db.query('SELECT job_no FROM job_cards WHERE id::text = $1', [entityId]);
        label = c.rows[0]?.job_no ?? null;
      }
      if (changes) await nameIds(db, changes);
      const failed = status >= 400;
      let summary = req.auditNote?.summary ?? rule?.summary ?? `${req.method} ${req.routeOptions?.url ?? req.url}`;
      if (failed) {
        let why = '';
        if (typeof payload === 'string') {
          try {
            why = JSON.parse(payload)?.error ?? '';
          } catch {
            /* ignore */
          }
        }
        summary = `Tried: ${summary}${why ? ` (${why})` : ''}`;
      }
      await writeAudit(db, {
        userId: user.id,
        userName: user.name,
        action: req.auditNote?.action ?? rule?.action ?? 'other',
        entity: rule?.entity ?? null,
        entityId,
        label,
        summary,
        changes: { ...(changes ?? {}), ...(req.auditNote?.changes ?? {}) },
        ip: req.ip,
        status,
      });
    } catch (err) {
      req.log.error({ err }, 'audit write failed');
    }
    return payload;
  });
}
