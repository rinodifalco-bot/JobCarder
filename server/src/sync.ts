/**
 * The sync engine. See docs/SYNC.md for the protocol.
 *
 * One request does everything a phone needs:
 *   1. push: apply the phone's queued ops (idempotent by opId)
 *   2. receipts: record which card versions the phone has stored
 *   3. pull: return every card that changed for this user since the phone's cursor
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { tx, type Db, type Q } from './db.js';
import { deliveryProgress } from './deliveries.js';
import { addEvent, cardForPhone, forward, HttpError, lockCard, notify, onPhone, type Actor, type Status } from './jobs.js';

const iso = z.string().datetime({ offset: true });

export const OpSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('open') }),
  z.object({ kind: z.literal('start') }),
  z.object({ kind: z.literal('done') }),
  z.object({ kind: z.literal('note'), text: z.string().trim().min(1).max(5000) }),
  z.object({
    kind: z.literal('part'), partId: z.string().uuid(), name: z.string().trim().min(1).max(200),
    qty: z.number().positive().max(100000), unit: z.string().max(20).optional(), partCode: z.string().max(60).optional(),
  }),
  z.object({ kind: z.literal('remove_part'), partId: z.string().uuid() }),
  z.object({ kind: z.literal('sign'), name: z.string().trim().min(1).max(200), signatureId: z.string().uuid() }),
]);

export const EnvelopeSchema = z.object({
  opId: z.string().uuid(),
  jobId: z.string().uuid(),
  clientTime: iso,
  op: OpSchema,
});
export type Envelope = z.infer<typeof EnvelopeSchema>;

export const SyncRequestSchema = z.object({
  deviceId: z.string().uuid(),
  deviceLabel: z.string().max(100).optional(),
  cursor: z.number().int().min(0),
  ops: z.array(z.unknown()).max(500).default([]),
  receipts: z.array(z.object({ jobId: z.string().uuid(), version: z.number().int().min(1) })).max(1000).default([]),
});

/**
 * applied   = done now
 * duplicate = already applied earlier (phone can drop it)
 * retry     = can't apply yet (e.g. signature image not uploaded yet); phone keeps it
 * rejected  = invalid and never will be; phone drops it and shows a warning
 */
export type OpOutcome = { opId: string; outcome: 'applied' | 'duplicate' | 'retry' | 'rejected'; reason?: string };

const NOT_ASSIGNED = 'This job was never assigned to you';
const PULL_LIMIT = 200;
/** Signed cards drop off the phone a week after sign-off. */
const KEEP_SIGNED_DAYS = 7;

export async function ensureDevice(q: Q, actor: Actor, deviceId: string, label?: string, ua?: string) {
  const r = await q.query(
    `INSERT INTO devices (id, user_id, label, user_agent, last_seen_at) VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (id) DO UPDATE SET last_seen_at = now(), label = COALESCE(EXCLUDED.label, devices.label),
       user_agent = COALESCE(EXCLUDED.user_agent, devices.user_agent)
     RETURNING user_id`,
    [deviceId, actor.id, label ?? null, ua ?? null],
  );
  if (r.rows[0].user_id !== actor.id) throw new HttpError(409, 'This device is registered to another user. Sign out and in again.');
}

/** May this user write to this card? The current assignee, or anyone it was assigned to before (their offline work still counts). */
async function mayWrite(q: Q, actor: Actor, card: any): Promise<boolean> {
  if (!onPhone(actor.role)) return true;
  if (card.assigned_to === actor.id) return true;
  const r = await q.query(
    `SELECT 1 FROM job_events WHERE job_id = $1 AND kind IN ('sent', 'resent', 'reassigned') AND data->>'to' = $2 LIMIT 1`,
    [card.id, actor.id],
  );
  return !!r.rowCount;
}

export async function applyOp(db: Db, actor: Actor, deviceId: string, raw: unknown): Promise<OpOutcome> {
  const parsed = EnvelopeSchema.safeParse(raw);
  const opId = (raw as any)?.opId;
  if (!parsed.success) {
    return { opId: typeof opId === 'string' ? opId : 'unknown', outcome: 'rejected', reason: 'Invalid update: ' + parsed.error.issues[0]?.message };
  }
  const env = parsed.data;
  try {
    return await tx(db, async (q) => {
      const seen = await q.query('SELECT outcome FROM applied_ops WHERE op_id = $1', [env.opId]);
      if (seen.rowCount) {
        // If the first answer was lost, a refused update must be reported as refused again, not as delivered.
        if (seen.rows[0].outcome !== 'applied') return { opId: env.opId, outcome: 'rejected' as const, reason: NOT_ASSIGNED };
        return { opId: env.opId, outcome: 'duplicate' as const };
      }

      // A delivery also writes to its workshop job, which is always locked first.
      const parent = (await q.query('SELECT parent_id FROM job_cards WHERE id = $1', [env.jobId])).rows[0]?.parent_id;
      if (parent) await lockCard(q, parent);
      const card = await lockCard(q, env.jobId).catch(() => null);
      const delivery = card?.kind === 'delivery';
      const record = async (outcome: string) =>
        q.query('INSERT INTO applied_ops (op_id, device_id, user_id, job_id, kind, outcome) VALUES ($1,$2,$3,$4,$5,$6)', [
          env.opId, deviceId, actor.id, env.jobId, env.op.kind, outcome,
        ]);
      if (!card) {
        return { opId: env.opId, outcome: 'rejected' as const, reason: 'Job card no longer exists' };
      }
      if (!(await mayWrite(q, actor, card))) {
        await record('rejected:not_assigned');
        return { opId: env.opId, outcome: 'rejected' as const, reason: NOT_ASSIGNED };
      }

      const t = env.clientTime;
      const ev = (kind: string, summary: string, data?: unknown) =>
        addEvent(q, { jobId: card.id, kind, summary, actorId: actor.id, deviceId, clientTime: t, data });
      const status = card.status as Status;
      const setStatus = async (target: Status, col: string) => {
        const next = forward(status, target);
        await q.query(`UPDATE job_cards SET status = $2, ${col} = COALESCE(${col}, $3) WHERE id = $1`, [card.id, next, t]);
      };
      const op = env.op;
      switch (op.kind) {
        case 'open':
          await setStatus('opened', 'opened_at');
          await ev('opened', `Opened by ${actor.name}`);
          break;
        case 'start':
          await setStatus('started', 'started_at');
          await ev('started', delivery ? await deliveryProgress(q, actor, card, 'start', t) : `Work started by ${actor.name}`);
          break;
        case 'done':
          await setStatus('done', 'done_at');
          await q.query(`UPDATE job_cards SET accounting_status = 'ready' WHERE id = $1 AND accounting_status = 'none' AND kind <> 'delivery'`, [card.id]);
          await ev('done', `Marked done by ${actor.name}`);
          break;
        case 'note':
          await q.query('INSERT INTO job_notes (job_id, body, author_id, written_at) VALUES ($1,$2,$3,$4)', [card.id, op.text, actor.id, t]);
          await ev('note', `Note from ${actor.name}`, { text: op.text });
          break;
        case 'part': {
          const ins = await q.query(
            `INSERT INTO job_parts (id, job_id, name, part_code, qty, unit, added_by, added_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
             ON CONFLICT (id) DO NOTHING`,
            [op.partId, card.id, op.name, op.partCode ?? null, op.qty, op.unit ?? null, actor.id, t],
          );
          if (ins.rowCount) await ev('part', `Part added: ${op.name} x${op.qty}`);
          break;
        }
        case 'remove_part': {
          const r = await q.query('UPDATE job_parts SET removed_at = $3 WHERE id = $1 AND job_id = $2 AND removed_at IS NULL RETURNING name', [
            op.partId, card.id, t,
          ]);
          if (r.rowCount) await ev('part_removed', `Part removed: ${r.rows[0].name}`);
          break;
        }
        case 'sign': {
          const sig = await q.query(`SELECT 1 FROM attachments WHERE id = $1 AND job_id = $2 AND kind = 'signature'`, [op.signatureId, card.id]);
          if (!sig.rowCount) return { opId: env.opId, outcome: 'retry' as const, reason: 'Signature image not uploaded yet' };
          await setStatus('signed', 'signed_at');
          await q.query('UPDATE job_cards SET signed_by_name = COALESCE(signed_by_name, $2) WHERE id = $1', [card.id, op.name]);
          if (delivery) await q.query('UPDATE job_cards SET done_at = COALESCE(done_at, $2) WHERE id = $1', [card.id, t]);
          await ev('signed', delivery ? await deliveryProgress(q, actor, card, 'sign', t, op.name) : `Signed by ${op.name} on ${actor.name}'s phone`, { signatureId: op.signatureId });
          break;
        }
      }
      await q.query('UPDATE job_cards SET version = version + 1, updated_at = now() WHERE id = $1', [card.id]);
      await notify(q, card.id, [card.assigned_to]);
      await record('applied');
      return { opId: env.opId, outcome: 'applied' as const };
    });
  } catch (e: any) {
    if (e?.code === '23505') return { opId: env.opId, outcome: 'duplicate' }; // raced with a parallel retry
    // One update the server can't handle must not hold up the others behind it. The phone keeps it and tries again.
    console.error(`sync: op ${env.opId} (${env.op.kind}) failed`, e);
    return { opId: env.opId, outcome: 'retry', reason: 'The server could not save this yet' };
  }
}

export async function recordReceipts(db: Db, actor: Actor, deviceId: string, receipts: { jobId: string; version: number }[]) {
  for (const r of receipts) {
    await tx(db, async (q) => {
      const card = (await q.query('SELECT id, assigned_to, status FROM job_cards WHERE id = $1 FOR UPDATE', [r.jobId])).rows[0];
      if (!card || card.assigned_to !== actor.id) return;
      await q.query(
        `INSERT INTO card_receipts (job_id, device_id, version) VALUES ($1,$2,$3)
         ON CONFLICT (job_id, device_id) DO UPDATE SET version = GREATEST(card_receipts.version, EXCLUDED.version), received_at = now()`,
        [r.jobId, deviceId, r.version],
      );
      if (card.status === 'sent') {
        // Not a version bump: the phone already has the content; only the office view changes.
        await q.query(`UPDATE job_cards SET status = 'received', received_at = now(), updated_at = now() WHERE id = $1`, [r.jobId]);
        await addEvent(q, { jobId: r.jobId, kind: 'received', summary: `Received on ${actor.name}'s phone`, actorId: actor.id, deviceId });
      }
    });
  }
}

export async function pull(q: Q, actor: Actor, from: number) {
  // A cursor ahead of the server means the server was restored from a backup: the phone must fetch everything again.
  const m = await q.query('SELECT COALESCE(max(seq), 0) AS m FROM change_log WHERE user_id = $1', [actor.id]);
  const reset = from > Number(m.rows[0].m);
  const cursor = reset ? 0 : from;
  const rows = (
    await q.query(
      `SELECT job_id, max(seq) AS seq FROM change_log WHERE user_id = $1 AND seq > $2
       GROUP BY job_id ORDER BY max(seq) LIMIT $3`,
      [actor.id, cursor, PULL_LIMIT + 1],
    )
  ).rows;
  const hasMore = rows.length > PULL_LIMIT;
  const batch = rows.slice(0, PULL_LIMIT);
  // Only ever move to the highest change actually returned, so one that lands meanwhile is picked up next time.
  const next = batch.length ? Number(batch[batch.length - 1].seq) : cursor;
  const cards = [];
  const removed: string[] = [];
  for (const r of batch) {
    const c = (await q.query('SELECT assigned_to, status, signed_at, deleted_at, kind FROM job_cards WHERE id = $1', [r.job_id])).rows[0];
    const old = c?.status === 'signed' && c.signed_at && Date.now() - new Date(c.signed_at).getTime() > KEEP_SIGNED_DAYS * 86400000;
    const notTheirs = actor.role === 'driver' && c?.kind !== 'delivery'; // e.g. a technician who became a driver
    if (!c || notTheirs || c.deleted_at || c.assigned_to !== actor.id || c.status === 'draft' || c.status === 'cancelled' || old) removed.push(r.job_id);
    else cards.push(await cardForPhone(q, r.job_id));
  }
  return { cursor: next, hasMore, cards, removed, reset };
}

export async function handleSync(db: Db, actor: Actor, body: unknown, ua?: string) {
  const req = SyncRequestSchema.parse(body);
  await ensureDevice(db, actor, req.deviceId, req.deviceLabel, ua);
  const results: OpOutcome[] = [];
  // Ops are applied in the order the technician did them; one bad op doesn't block the rest.
  for (const raw of req.ops) results.push(await applyOp(db, actor, req.deviceId, raw));
  await recordReceipts(db, actor, req.deviceId, req.receipts);
  const out = await pull(db, actor, req.cursor);
  await db.query('UPDATE devices SET last_cursor = $2, last_seen_at = now() WHERE id = $1', [req.deviceId, out.cursor]);
  return { serverTime: new Date().toISOString(), results, ...out };
}

// ---------- attachments (photos and signatures) ----------

export const AttachmentMetaSchema = z.object({
  jobId: z.string().uuid(),
  kind: z.enum(['photo', 'signature']),
  tag: z.enum(['Booked in', 'Before', 'During', 'After', 'Damage found', 'Picked up', 'Handed over']).optional(),
  takenAt: iso,
});
export const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/** Idempotent upload: the phone picks the attachment id, so a retried upload is stored once. */
export async function saveAttachment(
  db: Db, dataDir: string, actor: Actor, deviceId: string | null, id: string, mime: string, bytes: Buffer, metaRaw: unknown,
): Promise<'stored' | 'duplicate'> {
  const meta = AttachmentMetaSchema.parse(metaRaw);
  const ext = EXT[mime];
  if (!ext) throw new HttpError(415, 'Only JPEG, PNG or WebP images');
  if (!z.string().uuid().safeParse(id).success) throw new HttpError(400, 'Bad attachment id');
  const exists = await db.query('SELECT job_id FROM attachments WHERE id = $1', [id]);
  if (exists.rowCount) return 'duplicate';
  const rel = path.join('files', meta.jobId, `${id}.${ext}`);
  const abs = path.join(dataDir, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, bytes);
  return tx(db, async (q) => {
    const card = await lockCard(q, meta.jobId);
    if (!(await mayWrite(q, actor, card))) throw new HttpError(403, 'This job was never assigned to you');
    const ins = await q.query(
      `INSERT INTO attachments (id, job_id, kind, tag, mime, size_bytes, path, taken_at, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING`,
      [id, meta.jobId, meta.kind, meta.tag ?? null, mime, bytes.length, rel, meta.takenAt, actor.id],
    );
    if (!ins.rowCount) return 'duplicate';
    if (meta.kind === 'photo') {
      await addEvent(q, { jobId: meta.jobId, kind: 'photo', summary: `Photo added (${meta.tag ?? 'untagged'}) by ${actor.name}`, actorId: actor.id, deviceId, clientTime: meta.takenAt, data: { attachmentId: id } });
      await q.query('UPDATE job_cards SET version = version + 1, updated_at = now() WHERE id = $1', [meta.jobId]);
      await notify(q, meta.jobId, [card.assigned_to]);
    }
    return 'stored';
  });
}
