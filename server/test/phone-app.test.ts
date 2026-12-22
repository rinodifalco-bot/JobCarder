/** The real phone app's sync engine (web/src/phone) against the real server, over connections that fail in nasty ways. */
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { Engine, waitingFor } from '../../web/src/phone/engine.js';
import { FakePhone, setup } from './helpers.js';

let h: Awaited<ReturnType<typeof setup>>;
before(async () => {
  h = await setup();
  await h.addUser('office', 'office');
});
after(() => h.teardown());

type Net = 'up' | 'down' | 'answer lost' | 'hotspot page';
let n = 0;
/** A technician with their own phone. */
async function tech() {
  const key = `tech${++n}`;
  const user = await h.addUser(key, 'tech');
  const net = { mode: 'up' as Net, signedOut: 0, calls: [] as string[], fail: null as null | ((url: string) => Response | null) };
  const fetch = (async (url: string, init: any) => {
    net.calls.push(`${init.method} ${url.replace(/[0-9a-f-]{36}/, ':id')}`);
    if (net.mode === 'down') throw new TypeError('Failed to fetch');
    if (net.mode === 'hotspot page') return new Response('<html>Welcome to Free Wi-Fi</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    const forced = net.fail?.(url);
    if (forced) return forced;
    const payload = typeof init.body === 'string' ? init.body : Buffer.from(init.body);
    const r = await h.app.inject({ method: init.method, url, headers: init.headers, payload });
    if (net.mode === 'answer lost') throw new TypeError('Failed to fetch');
    return new Response(r.body, { status: r.statusCode });
  }) as unknown as typeof globalThis.fetch;
  const token = { value: user.token as string | null };
  const make = async () => {
    const e = new Engine({ user: { id: user.id, name: key }, token: () => token.value, onSignedOut: () => { net.signedOut++; token.value = null; }, fetch });
    await e.open();
    return e;
  };
  return { key, id: user.id, net, token, phone: await make(), restart: make };
}
async function newCard(techId: string) {
  const res = await h.call('office', 'POST', '/api/cards', { companyId: 'lanlink', customerName: 'Test Customer', description: 'Fix the network', assignedTo: techId, send: true });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.id as string;
}
const detail = async (id: string) => (await h.call('office', 'GET', `/api/cards/${id}`)).body;
const photo = () => new Blob([Buffer.from('ffd8ffe000104a464946', 'hex')], { type: 'image/jpeg' });
const png = () => new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' });

describe('phone app', () => {
  test('a whole job: card arrives with a receipt, work and signature reach the office', async () => {
    const t = await tech();
    const id = await newCard(t.id);
    await t.phone.sync();
    assert.equal((await detail(id)).status, 'received', 'one sync both fetches the card and confirms it');
    const job = t.phone.snap.jobs[0];
    await t.phone.act(job, { kind: 'open' }, { kind: 'start' });
    await t.phone.addPhoto(job, 'After', new Date(), photo());
    await t.phone.act(job, { kind: 'note', text: 'Replaced the switch' }, { kind: 'done' });
    await t.phone.sign(job, 'Nadia', png());
    await t.phone.sync();
    const d = await detail(id);
    assert.equal(d.status, 'signed');
    assert.equal(d.signed_by_name, 'Nadia');
    assert.equal(d.notes.length, 1);
    assert.deepEqual(d.attachments.map((a: any) => a.kind).sort(), ['photo', 'signature']);
    const s = t.phone.snap;
    assert.deepEqual([s.waiting, s.refused, s.ops.length, s.files.length, s.conn], [0, 0, 0, 0, 'ok']);
    assert.equal(s.jobs[0].status, 'signed');
  });

  test('offline work shows at once, survives closing the app, and arrives with its real times', async () => {
    const t = await tech();
    const id = await newCard(t.id);
    await t.phone.sync();
    t.net.mode = 'down';
    const job = t.phone.snap.jobs[0];
    await t.phone.act(job, { kind: 'start' }, { kind: 'note', text: 'In the basement' });
    await t.phone.addPhoto(job, 'Before', new Date(), photo());
    await t.phone.sign(job, 'Pieter', png());
    await t.phone.sync();
    const again = await t.restart(); // the browser was closed and opened again
    assert.equal(again.snap.waiting, 4);
    assert.equal(again.snap.jobs[0].status, 'signed');
    assert.equal(again.snap.jobs[0].notes[0].waiting, true);
    assert.equal(await waitingFor(t.id), 4);
    await again.sync();
    assert.equal(again.snap.conn, 'offline');
    assert.equal((await detail(id)).notes.length, 0);
    t.net.mode = 'up';
    await again.sync();
    const d = await detail(id);
    assert.equal(again.snap.waiting, 0);
    assert.deepEqual([d.status, d.notes.length, d.attachments.length], ['signed', 1, 2]);
  });

  test('when only the answers get lost, work is kept and is not doubled', async () => {
    const t = await tech();
    const id = await newCard(t.id);
    await t.phone.sync();
    t.net.mode = 'answer lost';
    const job = t.phone.snap.jobs[0];
    await t.phone.act(job, { kind: 'note', text: 'Once' });
    await t.phone.addPhoto(job, 'During', new Date(), photo());
    await t.phone.sync();
    await t.phone.sync();
    assert.equal(t.phone.snap.waiting, 2);
    t.net.mode = 'up';
    await t.phone.sync();
    const d = await detail(id);
    assert.deepEqual([t.phone.snap.waiting, d.notes.length, d.attachments.length], [0, 1, 1]);
  });

  test("a Wi-Fi hotspot's sign-in page is not mistaken for the office", async () => {
    const t = await tech();
    const id = await newCard(t.id);
    await t.phone.sync();
    t.net.mode = 'hotspot page';
    await t.phone.sign(t.phone.snap.jobs[0], 'Nadia', png());
    await t.phone.addPhoto(t.phone.snap.jobs[0], 'After', new Date(), photo());
    await t.phone.sync();
    assert.deepEqual([t.phone.snap.conn, t.phone.snap.waiting], ['offline', 2]);
    t.net.mode = 'up';
    await t.phone.sync();
    assert.equal((await detail(id)).attachments.length, 2);
  });

  test('a photo the server cannot take now does not hold up anything else', async () => {
    const t = await tech();
    const id = await newCard(t.id);
    await t.phone.sync();
    const job = t.phone.snap.jobs[0];
    t.net.fail = (url) => (url.includes('attachments') ? new Response('{"error":"Disk full"}', { status: 500 }) : null);
    await t.phone.addPhoto(job, 'After', new Date(), photo());
    await t.phone.act(job, { kind: 'start' });
    await t.phone.sync();
    assert.equal((await detail(id)).status, 'started');
    assert.deepEqual([t.phone.snap.waiting, t.phone.snap.files[0].reason], [1, 'Disk full']);
    t.net.fail = null;
    await t.phone.sync();
    assert.equal(t.phone.snap.waiting, 0);
  });

  test('refused work is shown until the technician clears it', async () => {
    const t = await tech();
    const other = await tech();
    const id = await newCard(other.id);
    await t.phone.act({ id, jobNo: 'LL-X' }, { kind: 'note', text: 'Wrong job' });
    await t.phone.addPhoto({ id, jobNo: 'LL-X' }, 'After', new Date(), photo());
    await t.phone.sync();
    const s = t.phone.snap;
    assert.deepEqual([s.waiting, s.refused], [0, 2]);
    assert.match(s.ops[0].reason!, /never assigned/);
    await t.phone.dismissRefused();
    assert.equal(t.phone.snap.refused, 0);
  });

  test('an expired sign-in keeps the work, and signing in again sends it', async () => {
    const t = await tech();
    const id = await newCard(t.id);
    await t.phone.sync();
    const good = t.token.value;
    t.token.value = 'expired';
    await t.phone.act(t.phone.snap.jobs[0], { kind: 'note', text: 'Still here' });
    await t.phone.sync();
    assert.deepEqual([t.net.signedOut, t.phone.snap.conn, t.phone.snap.waiting], [1, 'signedout', 1]);
    t.token.value = good;
    await (await t.restart()).sync();
    assert.equal((await detail(id)).notes.length, 1);
  });

  test('a reassigned card leaves the phone and the unsent work on it still arrives', async () => {
    const t = await tech();
    const other = await tech();
    const id = await newCard(t.id);
    await t.phone.sync();
    t.net.mode = 'down';
    await t.phone.act(t.phone.snap.jobs[0], { kind: 'note', text: 'Before I was moved' });
    await t.phone.addPhoto(t.phone.snap.jobs[0], 'Before', new Date(), photo());
    await t.phone.sync();
    await h.call('office', 'PATCH', `/api/cards/${id}`, { assignedTo: other.id });
    t.net.mode = 'up';
    await t.phone.sync();
    assert.deepEqual([t.phone.snap.jobs.length, t.phone.snap.waiting], [0, 0]);
    const d = await detail(id);
    assert.deepEqual([d.notes.length, d.attachments.length], [1, 1]);
  });

  test('after the server is restored from an older backup, the phone fetches everything again', async () => {
    const t = await tech();
    const id = await newCard(t.id);
    await t.phone.sync();
    const gone = await newCard(t.id);
    await h.db.query('UPDATE change_log SET seq = seq + 100000 WHERE user_id = $1', [t.id]);
    await t.phone.sync();
    assert.equal(t.phone.snap.jobs.length, 2);
    // The backup is from before the second card, and its numbering is far behind the phone's.
    await h.db.query('DELETE FROM job_cards WHERE id = $1', [gone]);
    await h.db.query('UPDATE change_log SET seq = seq - 100000 WHERE user_id = $1', [t.id]);
    await h.call('office', 'PATCH', `/api/cards/${id}`, { description: 'From the backup' });
    await t.phone.sync();
    assert.deepEqual(t.phone.snap.jobs.map((j) => [j.id, j.description]), [[id, 'From the backup']]);
  });
});

describe('server side of the promise', () => {
  test('two changes saved at the same moment both reach the phone', async () => {
    const t = await tech();
    const [a, b] = [await newCard(t.id), await newCard(t.id)];
    await t.phone.sync();
    const { notify } = await import('../src/jobs.js');
    const [q1, q2] = [await h.db.connect(), await h.db.connect()];
    try {
      const edit = async (q: typeof q1, id: string) => {
        await q.query('BEGIN');
        await q.query(`UPDATE job_cards SET description = 'changed', version = version + 1 WHERE id = $1`, [id]);
        await notify(q as any, id, [t.id]);
      };
      await edit(q1, a); // has its number, not committed yet
      const second = edit(q2, b).then(() => q2.query('COMMIT'));
      await Promise.race([second, new Promise((r) => setTimeout(r, 200))]);
      await t.phone.sync(); // lands in between
      await q1.query('COMMIT');
      await second;
    } finally { q1.release(); q2.release(); }
    await t.phone.sync();
    assert.deepEqual(t.phone.snap.jobs.map((j) => j.description), ['changed', 'changed']);
  });

  test('a refused update sent twice is refused twice, never reported as delivered', async () => {
    const t = await tech();
    const other = await tech();
    const id = await newCard(other.id);
    const p = new FakePhone(h.call, t.key);
    const op = p.queue(id, { kind: 'note', text: 'x' });
    assert.equal((await p.sync()).results[0].outcome, 'rejected');
    p.outbox = [op];
    assert.equal((await p.sync()).results[0].outcome, 'rejected');
  });

  test('an update the server chokes on does not block the ones behind it', async () => {
    const t = await tech();
    const id = await newCard(t.id);
    const p = new FakePhone(h.call, t.key);
    p.queue(id, { kind: 'note', text: 'bad \u0000 character' });
    p.queue(id, { kind: 'part', partId: randomUUID(), name: 'RJ45 plug', qty: 1 });
    assert.deepEqual((await p.sync()).results.map((r: any) => r.outcome), ['retry', 'applied']);
  });
});
