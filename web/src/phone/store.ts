/**
 * What the phone keeps, in the browser's own database (IndexedDB). One database per technician, so if two people share
 * a phone, one person's unsent work is never mixed with or sent as the other's.
 */

export type Status = 'draft' | 'sent' | 'received' | 'opened' | 'started' | 'done' | 'signed' | 'cancelled';

/** For a delivery or collection. The card's customer, contact and address are then the supplier's. With `goods` it is a sale, going to the customer. */
export interface DeliveryInfo {
  type: 'deliver' | 'collect'; parentNo: string; requestedBy: string | null; requestedByPhone: string | null; make: string | null; model: string | null;
  accessories: string | null; condition: string | null; vendorRef: string | null; mapAddress?: string | null; itemPhotos: { id: string; tag: string | null; taken_at: string }[];
  goods?: { name: string; unit: string | null; qty: number; serials: string[] }[]; quoteNo?: string | null; fileNo?: string | null;
}

export interface Card {
  delivery?: DeliveryInfo | null; // not on cards stored by an older version of the app
  id: string; version: number; jobNo: string; companyId: string; companyName: string; brandColor: string; kind: 'onsite' | 'workshop' | 'delivery'; status: Status;
  customerName: string; siteAddress: string | null; contactName: string | null; contactPhone: string | null; jobType: string | null;
  description: string; priority: string; dueAt: string | null; itemDescription: string | null; itemSerial: string | null;
  signedByName: string | null; signedAt?: string | null; underWarranty: boolean | null;
  parts: { id: string; name: string; qty: number; unit: string | null }[];
  notes: { id: string; body: string; written_at: string; author: string | null; internal: boolean }[];
  attachments: { id: string; kind: 'photo' | 'signature'; tag: string | null; taken_at: string }[];
}

export type Op =
  | { kind: 'open' } | { kind: 'start' } | { kind: 'done' }
  | { kind: 'note'; text: string }
  | { kind: 'sign'; name: string; signatureId: string };

/** An update waiting to reach the office. `refused` ones stay until the technician has seen them. */
export interface QueuedOp { n?: number; opId: string; jobId: string; jobNo: string; clientTime: string; op: Op; state: 'waiting' | 'refused'; reason?: string }

/** A photo or signature image. `uploaded` ones stay until the card from the office lists them. */
export interface QueuedFile {
  id: string; jobId: string; jobNo: string; kind: 'photo' | 'signature'; tag?: string; takenAt: string; mime: string;
  state: 'waiting' | 'uploaded' | 'refused'; reason?: string;
}

/** receipted = the version the office knows is on this phone. */
interface CardRow { id: string; card: Card; receipted: number }

export interface Pulled { cursor: number; reset: boolean; cards: Card[]; removed: string[]; results: { opId: string; outcome: string; reason?: string }[] }

const STORES = ['meta', 'cards', 'ops', 'files', 'blobs'] as const;
type StoreName = (typeof STORES)[number];

const got = <T>(r: IDBRequest<T>) => new Promise<T>((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });

export class Store {
  private constructor(private db: IDBDatabase) {}

  static async open(userId: string): Promise<Store> {
    const req = indexedDB.open(`jobcarder-${userId}`, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('meta');
      db.createObjectStore('cards', { keyPath: 'id' });
      db.createObjectStore('ops', { keyPath: 'n', autoIncrement: true }); // n keeps them in the order they were done
      db.createObjectStore('files', { keyPath: 'id' });
      db.createObjectStore('blobs');
    };
    return new Store(await got(req));
  }
  close() { this.db.close(); }

  /** Run one all-or-nothing change. Resolves only once it is on disk ("strict"), so a flat battery can't undo it. */
  private async write<T>(fn: (s: (n: StoreName) => IDBObjectStore) => Promise<T>): Promise<T> {
    const t = this.db.transaction([...STORES], 'readwrite', { durability: 'strict' });
    const done = new Promise<void>((ok, no) => {
      t.oncomplete = () => ok();
      t.onabort = () => no(t.error ?? new Error('The phone could not save this'));
    });
    done.catch(() => {}); // reported below
    let out: T;
    try { out = await fn((n) => t.objectStore(n)); } catch (e) {
      try { t.abort(); } catch { /* already aborted */ }
      throw e;
    }
    await done;
    return out;
  }

  private all<T>(n: StoreName) { return got(this.db.transaction(n).objectStore(n).getAll() as IDBRequest<T[]>); }
  meta<T>(key: string) { return got(this.db.transaction('meta').objectStore('meta').get(key) as IDBRequest<T | undefined>); }
  setMeta(key: string, v: unknown) { return this.write(async (s) => { s('meta').put(v, key); }); }
  cardRows() { return this.all<CardRow>('cards'); }
  ops() { return this.all<QueuedOp>('ops'); }
  files() { return this.all<QueuedFile>('files'); }
  blob(id: string) { return got(this.db.transaction('blobs').objectStore('blobs').get(id) as IDBRequest<ArrayBuffer | undefined>); }

  /** Queue updates (and the image that belongs with them) in one go. */
  enqueue(ops: QueuedOp[], file?: { meta: QueuedFile; bytes: ArrayBuffer }) {
    return this.write(async (s) => {
      if (file) { s('files').put(file.meta); s('blobs').put(file.bytes, file.meta.id); }
      for (const o of ops) s('ops').add(o);
    });
  }

  setFile(id: string, state: QueuedFile['state'], reason?: string) {
    return this.write(async (s) => {
      const f = await got(s('files').get(id) as IDBRequest<QueuedFile | undefined>);
      if (f) s('files').put({ ...f, state, reason });
    });
  }

  /** The technician has read why these were refused. */
  dropRefused() {
    return this.write(async (s) => {
      for (const o of await got(s('ops').getAll() as IDBRequest<QueuedOp[]>)) if (o.state === 'refused') s('ops').delete(o.n!);
      for (const f of await got(s('files').getAll() as IDBRequest<QueuedFile[]>)) if (f.state === 'refused') { s('files').delete(f.id); s('blobs').delete(f.id); }
    });
  }

  /** Store the office's answer: confirmed updates leave the queue in the same step as the new cards arrive. */
  applyPull(r: Pulled, receipts: { jobId: string; version: number }[]) {
    return this.write(async (s) => {
      const files = await got(s('files').getAll() as IDBRequest<QueuedFile[]>);
      const dropFile = (id: string) => { s('files').delete(id); s('blobs').delete(id); };

      const results = new Map(r.results.map((x) => [x.opId, x]));
      for (const o of await got(s('ops').getAll() as IDBRequest<QueuedOp[]>)) {
        const res = results.get(o.opId);
        if (!res) continue;
        if (res.outcome === 'applied' || res.outcome === 'duplicate') {
          s('ops').delete(o.n!);
          if (o.op.kind === 'sign') dropFile(o.op.signatureId); // the office only accepts a signing once it has the image
        }
        else if (res.outcome === 'rejected') s('ops').put({ ...o, state: 'refused', reason: res.reason });
        else {
          s('ops').put({ ...o, reason: res.reason });
          // The office doesn't have the signature image after all: send it again.
          const sig = o.op.kind === 'sign' ? o.op.signatureId : null;
          const f = files.find((x) => x.id === sig && x.state === 'uploaded');
          if (f) s('files').put({ ...f, state: 'waiting' });
        }
      }

      for (const x of receipts) {
        const row = await got(s('cards').get(x.jobId) as IDBRequest<CardRow | undefined>);
        if (row) s('cards').put({ ...row, receipted: Math.max(row.receipted, x.version) });
      }

      // An answer older than what is stored (a second tab got there first) has nothing new in it.
      const cursor = (await got(s('meta').get('cursor') as IDBRequest<number | undefined>)) ?? 0;
      if (!r.reset && r.cursor <= cursor) return;
      if (r.reset) s('cards').clear();
      for (const card of r.cards) {
        s('cards').put({ id: card.id, card, receipted: 0 } satisfies CardRow);
        const listed = new Set(card.attachments.map((a) => a.id));
        for (const f of files) if (f.jobId === card.id && f.state === 'uploaded' && listed.has(f.id)) dropFile(f.id);
      }
      for (const id of r.removed) {
        s('cards').delete(id);
        for (const f of files) if (f.jobId === id && f.state === 'uploaded' && f.kind === 'photo') dropFile(f.id);
      }
      s('meta').put(r.cursor, 'cursor');
    });
  }
}
