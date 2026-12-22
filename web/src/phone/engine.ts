/**
 * The phone's side of sync (docs/SYNC.md). Everything the technician does is saved on the phone first, then sent, and
 * only forgotten once the office server has confirmed it.
 */
import { uuid } from '../uuid';
import { Store, type Card, type Op, type Pulled, type QueuedFile, type QueuedOp, type Status } from './store';

const EVERY_MS = 30_000;
const OPS_PER_SYNC = 100;
const RANK: Record<Status, number> = { draft: 0, sent: 1, received: 2, opened: 3, started: 4, done: 5, signed: 6, cancelled: 99 };
export const atLeast = (s: Status, t: Status) => RANK[s] >= RANK[t];

export type Conn = 'starting' | 'ok' | 'offline' | 'error' | 'signedout';
/** A card as the technician should see it: what the office has, plus what is still waiting on this phone. */
export interface JobView extends Omit<Card, 'notes' | 'attachments'> {
  notes: (Card['notes'][number] & { waiting?: boolean })[];
  attachments: (Card['attachments'][number] & { waiting?: boolean; local?: boolean })[];
  waiting: number;
}
export interface Snapshot { ready: boolean; jobs: JobView[]; waiting: number; ops: QueuedOp[]; files: QueuedFile[]; refused: number; conn: Conn; busy: boolean; lastOk: number | null; error: string | null }

class Unreachable extends Error {}
class SignedOut extends Error {}

export function overlay(card: Card, ops: QueuedOp[], files: QueuedFile[], me: string): JobView {
  const mine = ops.filter((o) => o.jobId === card.id && o.state === 'waiting');
  const v: JobView = { ...card, notes: [...card.notes], attachments: [...card.attachments], waiting: mine.length };
  const up = (s: Status) => { if (RANK[s] > RANK[v.status]) v.status = s; };
  for (const { op, opId, clientTime } of mine) {
    if (op.kind === 'open') up('opened');
    else if (op.kind === 'start') up('started');
    else if (op.kind === 'done') up('done');
    else if (op.kind === 'note') v.notes.push({ id: opId, body: op.text, written_at: clientTime, author: me, internal: false, waiting: true });
    else if (op.kind === 'sign') { up('signed'); v.signedByName ??= op.name; v.signedAt ??= clientTime; }
  }
  for (const f of files) {
    if (f.jobId !== card.id || f.state === 'refused' || v.attachments.some((a) => a.id === f.id)) continue;
    const waiting = f.state === 'waiting';
    if (waiting) v.waiting++;
    v.attachments.push({ id: f.id, kind: f.kind, tag: f.tag ?? null, taken_at: f.takenAt, waiting, local: true });
  }
  return v;
}

export interface EngineOptions {
  user: { id: string; name: string };
  token: () => string | null;
  onSignedOut: (usedToken: string | null) => void;
  fetch?: typeof fetch;
}

export class Engine {
  private store!: Store;
  private listeners = new Set<() => void>();
  private running: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private fetch: typeof fetch;
  snap: Snapshot = { ready: false, jobs: [], waiting: 0, ops: [], files: [], refused: 0, conn: 'starting', busy: false, lastOk: null, error: null };

  constructor(private o: EngineOptions) { this.fetch = o.fetch ?? ((...a) => fetch(...a)); }

  async open() {
    this.store = await Store.open(this.o.user.id);
    if (!(await this.store.meta('deviceId'))) await this.store.setMeta('deviceId', uuid());
    this.snap.lastOk = (await this.store.meta<number>('lastOk')) ?? null;
    await this.refresh({ ready: true });
  }

  private wake = () => { if (document.visibilityState === 'visible') this.sync(); };
  start() {
    this.timer = setInterval(this.wake, EVERY_MS);
    addEventListener('online', this.wake);
    document.addEventListener('visibilitychange', this.wake);
    this.sync();
  }
  stop() {
    clearInterval(this.timer);
    removeEventListener('online', this.wake);
    document.removeEventListener('visibilitychange', this.wake);
  }

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  getSnapshot = () => this.snap;
  private set(patch: Partial<Snapshot>) { this.snap = { ...this.snap, ...patch }; this.listeners.forEach((f) => f()); }

  private async refresh(patch: Partial<Snapshot> = {}) {
    const [rows, ops, files] = await Promise.all([this.store.cardRows(), this.store.ops(), this.store.files()]);
    this.set({
      ...patch, ops, files,
      jobs: rows.map((r) => overlay(r.card, ops, files, this.o.user.name)),
      waiting: ops.filter((o) => o.state === 'waiting').length + files.filter((f) => f.state === 'waiting' && f.kind === 'photo').length,
      refused: ops.filter((o) => o.state === 'refused').length + files.filter((f) => f.state === 'refused').length,
    });
  }

  // ---------- what the technician does ----------

  private op(job: { id: string; jobNo: string }, op: Op): QueuedOp {
    return { opId: uuid(), jobId: job.id, jobNo: job.jobNo, clientTime: new Date().toISOString(), op, state: 'waiting' };
  }

  /** Resolves once the updates are safely on the phone; sending happens after that. Rejects if the phone could not save them. */
  async act(job: { id: string; jobNo: string }, ...ops: Op[]) {
    await this.store.enqueue(ops.map((x) => this.op(job, x)));
    await this.refresh();
    void this.sync();
  }

  async addPhoto(job: { id: string; jobNo: string }, tag: string, takenAt: Date, image: Blob) {
    const meta: QueuedFile = { id: uuid(), jobId: job.id, jobNo: job.jobNo, kind: 'photo', tag, takenAt: takenAt.toISOString(), mime: image.type, state: 'waiting' };
    await this.store.enqueue([], { meta, bytes: await image.arrayBuffer() });
    await this.refresh();
    void this.sync();
  }

  async sign(job: { id: string; jobNo: string }, name: string, image: Blob) {
    const op = this.op(job, { kind: 'sign', name, signatureId: uuid() });
    const meta: QueuedFile = { id: (op.op as { signatureId: string }).signatureId, jobId: job.id, jobNo: job.jobNo, kind: 'signature', takenAt: op.clientTime, mime: image.type, state: 'waiting' };
    await this.store.enqueue([op], { meta, bytes: await image.arrayBuffer() });
    await this.refresh();
    void this.sync();
  }

  async dismissRefused() { await this.store.dropRefused(); await this.refresh(); }

  async localImage(id: string): Promise<Blob | null> {
    const b = await this.store.blob(id);
    return b ? new Blob([b], { type: this.snap.files.find((f) => f.id === id)?.mime }) : null;
  }

  // ---------- sync ----------

  sync(): Promise<void> {
    if (this.running) { this.again = true; return this.running; }
    this.running = (async () => {
      this.set({ busy: true });
      let ok = true;
      do { this.again = false; ok = await this.cycle(); } while (ok && this.again);
    })().finally(() => { this.running = null; this.set({ busy: false }); });
    return this.running;
  }

  private async cycle(): Promise<boolean> {
    const tried = new Set<string>(); // each op and file is tried once per round, so a stuck one can't cause a loop
    try {
      const nextFile = async (kind: QueuedFile['kind']) => (await this.store.files()).find((f) => f.kind === kind && f.state === 'waiting' && !tried.has(f.id));
      for (;;) {
        // Signatures first (small, and the "signed" update needs them), then updates, then photos one at a time,
        // checking in with the office between photos so a slow upload never holds up a new job.
        for (let f = await nextFile('signature'); f; f = await nextFile('signature')) await this.upload(f, tried);
        if (await this.exchange(tried)) continue;
        const photo = await nextFile('photo');
        if (!photo) break;
        await this.upload(photo, tried);
      }
      return true;
    } catch (e) {
      if (e instanceof SignedOut) await this.refresh({ conn: 'signedout', error: null });
      else if (e instanceof Unreachable) await this.refresh({ conn: 'offline', error: null });
      else await this.refresh({ conn: 'error', error: (e as Error).message });
      return false;
    }
  }

  /** Returns the parsed JSON. Anything that isn't JSON didn't come from the office (e.g. a Wi-Fi hotspot's sign-in page). */
  private async request(url: string, init: RequestInit, timeoutMs: number): Promise<{ status: number; body: any }> {
    const token = this.o.token();
    if (!token) throw new SignedOut();
    const abort = new AbortController();
    const t = setTimeout(() => abort.abort(), timeoutMs);
    let status: number;
    let body: any;
    try {
      const res = await this.fetch(url, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` }, signal: abort.signal });
      status = res.status;
      body = await res.json();
    } catch {
      throw new Unreachable();
    } finally {
      clearTimeout(t);
    }
    if (status === 401 && body?.error) { this.o.onSignedOut(token); throw new SignedOut(); }
    return { status, body };
  }

  /** One round trip: send updates and receipts, store what changed. True if there is more to do straight away. */
  private async exchange(tried: Set<string>): Promise<boolean> {
    const [deviceId, cursor, rows, queued] = await Promise.all([this.store.meta<string>('deviceId'), this.store.meta<number>('cursor'), this.store.cardRows(), this.store.ops()]);
    const untried = queued.filter((o) => o.state === 'waiting' && !tried.has(o.opId));
    const ops = untried.slice(0, OPS_PER_SYNC);
    const receipts = rows.filter((r) => r.receipted < r.card.version).slice(0, 500).map((r) => ({ jobId: r.id, version: r.card.version }));
    const { status, body } = await this.request('/api/sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, deviceLabel: 'Phone app', cursor: cursor ?? 0, receipts, ops: ops.map(({ opId, jobId, clientTime, op }) => ({ opId, jobId, clientTime, op })) }),
    }, 30_000);
    if (status === 409) await this.store.setMeta('deviceId', uuid());
    if (status !== 200) throw new Error(body?.error ?? `The office server answered with an error (${status})`);
    if (!Array.isArray(body?.results) || !Array.isArray(body.cards) || !Array.isArray(body.removed) || typeof body.cursor !== 'number') throw new Unreachable();
    ops.forEach((o) => tried.add(o.opId));
    await this.store.applyPull(body as Pulled, receipts);
    const now = Date.now();
    await this.store.setMeta('lastOk', now);
    await this.refresh({ conn: 'ok', error: null, lastOk: now });
    const after = await this.store.cardRows();
    return body.hasMore || untried.length > ops.length || after.some((r) => r.receipted < r.card.version);
  }

  private async upload(f: QueuedFile, tried: Set<string>) {
    tried.add(f.id);
    const bytes = await this.store.blob(f.id);
    if (!bytes) return this.store.setFile(f.id, 'refused', 'The image is no longer on this phone');
    const { status, body } = await this.request(`/api/sync/attachments/${f.id}`, {
      method: 'PUT',
      headers: {
        'content-type': f.mime, 'x-device-id': (await this.store.meta<string>('deviceId'))!, 'x-job-id': f.jobId, 'x-kind': f.kind, 'x-taken-at': f.takenAt,
        ...(f.tag ? { 'x-tag': encodeURIComponent(f.tag) } : {}),
      },
      body: bytes,
    }, 120_000);
    if (status === 200 && (body?.result === 'stored' || body?.result === 'duplicate')) await this.store.setFile(f.id, 'uploaded');
    else if ([400, 403, 404, 413, 415].includes(status) && body?.error) await this.store.setFile(f.id, 'refused', body.error);
    else if (status === 200) throw new Unreachable();
    else await this.store.setFile(f.id, 'waiting', body?.error ?? `The office server answered with an error (${status})`);
    await this.refresh();
  }
}

/** How many updates a technician still has waiting on this phone (shown on the sign-in screen). */
export async function waitingFor(userId: string): Promise<number> {
  const s = await Store.open(userId);
  try {
    const [ops, files] = await Promise.all([s.ops(), s.files()]);
    return ops.filter((o) => o.state === 'waiting').length + files.filter((f) => f.state === 'waiting' && f.kind === 'photo').length;
  } finally { s.close(); }
}
