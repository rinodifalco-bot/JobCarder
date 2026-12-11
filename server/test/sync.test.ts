import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { FakePhone, setup } from './helpers.js';

let h: Awaited<ReturnType<typeof setup>>;
before(async () => {
  h = await setup();
  await h.addUser('office', 'office');
  await h.addUser('sipho', 'tech', ['lanlink']);
  await h.addUser('thabo', 'tech');
  await h.addUser('ruan', 'tech', ['goconnect']);
});
after(() => h.teardown());

const minutesAgo = (m: number) => new Date(Date.now() - m * 60000);

async function newCard(tech: string | null, extra: Record<string, unknown> = {}, send = true) {
  const res = await h.call('office', 'POST', '/api/cards', {
    companyId: 'lanlink', customerName: 'Test Customer', description: 'Fix the network', dueAt: new Date(Date.now() + 4 * 3600000).toISOString(),
    assignedTo: tech ? h.users[tech].id : null, send, ...extra,
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.id as string;
}
const detail = async (id: string) => (await h.call('office', 'GET', `/api/cards/${id}`)).body;

describe('office to phone', () => {
  test('a sent card reaches the phone and the office sees a delivery receipt', async () => {
    const id = await newCard('sipho');
    assert.equal((await detail(id)).status, 'sent');

    const phone = new FakePhone(h.call, 'sipho');
    const first = await phone.sync();
    assert.ok(first.cards.some((c: any) => c.id === id), 'card is in the pull');
    // Not "received" until the phone confirms it stored the card.
    assert.equal((await detail(id)).status, 'sent');

    await phone.sync(); // sends the receipt
    const d = await detail(id);
    assert.equal(d.status, 'received');
    assert.ok(d.events.some((e: any) => e.kind === 'received'));
    assert.equal(d.receipts.length, 1);
  });

  test('job numbers are per company and sequential', async () => {
    const a = await detail(await newCard('sipho'));
    const b = await detail(await newCard('sipho'));
    assert.match(a.job_no, /^LL-\d+$/);
    assert.equal(Number(b.job_no.slice(3)), Number(a.job_no.slice(3)) + 1);
  });

  test('a card the phone has not picked up after 15 minutes is flagged red', async () => {
    const id = await newCard('thabo');
    await h.db.query('UPDATE job_cards SET sent_at = $2 WHERE id = $1', [id, minutesAgo(20)]);
    const list = (await h.call('office', 'GET', '/api/cards')).body;
    const row = list.find((c: any) => c.id === id);
    assert.equal(row.rag, 'red');
    assert.match(row.reason, /Not on the technician's phone/);
  });

  test('drafts are not sent to the phone', async () => {
    const id = await newCard('sipho', {}, false);
    const phone = new FakePhone(h.call, 'sipho');
    await phone.syncAll();
    assert.ok(!phone.cards.has(id));
    await h.call('office', 'POST', `/api/cards/${id}/send`);
    await phone.syncAll();
    assert.ok(phone.cards.has(id));
  });

  test('an office edit reaches the phone as a new version', async () => {
    const id = await newCard('sipho');
    const phone = new FakePhone(h.call, 'sipho');
    await phone.syncAll();
    const v1 = phone.cards.get(id).version;
    await h.call('office', 'PATCH', `/api/cards/${id}`, { description: 'Updated instructions' });
    await phone.syncAll();
    assert.equal(phone.cards.get(id).description, 'Updated instructions');
    assert.ok(phone.cards.get(id).version > v1);
  });

  test('a large backlog is paged and nothing is missed', async () => {
    await h.addUser('bulk', 'tech', ['lanlink']);
    const ids = [];
    for (let i = 0; i < 210; i++) ids.push(await newCard('bulk'));
    const phone = new FakePhone(h.call, 'bulk');
    const first = await phone.sync();
    assert.equal(first.hasMore, true);
    await phone.syncAll();
    for (const id of ids) assert.ok(phone.cards.has(id), `missing ${id}`);
  });
});

describe('phone to office', () => {
  test('work done offline arrives later with the original times', async () => {
    const id = await newCard('sipho');
    const phone = new FakePhone(h.call, 'sipho');
    await phone.syncAll();

    // Phone goes offline: everything is queued with the time it really happened.
    phone.queue(id, { kind: 'open' }, minutesAgo(90));
    phone.queue(id, { kind: 'start' }, minutesAgo(85));
    phone.queue(id, { kind: 'part', partId: randomUUID(), name: 'Cat6 UTP cable (m)', qty: 30 }, minutesAgo(70));
    phone.queue(id, { kind: 'note', text: 'Replaced patch panel' }, minutesAgo(60));
    phone.queue(id, { kind: 'done' }, minutesAgo(55));

    const res = await phone.sync();
    assert.deepEqual(res.results.map((r: any) => r.outcome), ['applied', 'applied', 'applied', 'applied', 'applied']);
    assert.equal(phone.outbox.length, 0);

    const d = await detail(id);
    assert.equal(d.status, 'done');
    assert.equal(d.accounting_status, 'ready');
    assert.equal(d.parts.length, 1);
    assert.equal(d.notes[0].body, 'Replaced patch panel');
    const doneEv = d.events.find((e: any) => e.kind === 'done');
    const lagMin = (new Date(doneEv.server_time).getTime() - new Date(doneEv.client_time).getTime()) / 60000;
    assert.ok(lagMin > 50, 'office can see the update was delayed');
  });

  test('a retried upload is applied once (no double parts or notes)', async () => {
    const id = await newCard('sipho');
    const phone = new FakePhone(h.call, 'sipho');
    await phone.syncAll();
    const ops = [
      phone.queue(id, { kind: 'part', partId: randomUUID(), name: 'RJ45 plug', qty: 4 }),
      phone.queue(id, { kind: 'note', text: 'Only once please' }),
    ];
    await phone.sync();
    // Pretend the response was lost and the phone sends the same ops again.
    phone.outbox = ops;
    const again = await phone.sync();
    assert.deepEqual(again.results.map((r: any) => r.outcome), ['duplicate', 'duplicate']);
    const d = await detail(id);
    assert.equal(d.parts.length, 1);
    assert.equal(d.notes.length, 1);
  });

  test('status never moves backwards when ops arrive late', async () => {
    const id = await newCard('sipho');
    const phone = new FakePhone(h.call, 'sipho');
    await phone.syncAll();
    phone.queue(id, { kind: 'done' });
    await phone.sync();
    phone.queue(id, { kind: 'start' }, minutesAgo(30));
    await phone.sync();
    assert.equal((await detail(id)).status, 'done');
  });

  test('a signature is kept as "retry" until its image is uploaded', async () => {
    const id = await newCard('sipho');
    const phone = new FakePhone(h.call, 'sipho');
    await phone.syncAll();
    const sigId = randomUUID();
    phone.queue(id, { kind: 'done' });
    phone.queue(id, { kind: 'sign', name: 'Nadia', signatureId: sigId });
    const r1 = await phone.sync();
    assert.deepEqual(r1.results.map((r: any) => r.outcome), ['applied', 'retry']);
    assert.equal(phone.outbox.length, 1, 'sign op stays queued');

    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    const up = await h.call('sipho', 'PUT', `/api/sync/attachments/${sigId}`, png, {
      'content-type': 'image/png', 'x-job-id': id, 'x-kind': 'signature', 'x-taken-at': new Date().toISOString(),
    });
    assert.equal(up.status, 200, JSON.stringify(up.body));
    const r2 = await phone.sync();
    assert.deepEqual(r2.results.map((r: any) => r.outcome), ['applied']);
    const d = await detail(id);
    assert.equal(d.status, 'signed');
    assert.equal(d.signed_by_name, 'Nadia');
  });

  test('photo uploads are idempotent and show in the history', async () => {
    const id = await newCard('sipho');
    const photoId = randomUUID();
    const jpg = Buffer.from('ffd8ffe000104a464946', 'hex');
    const headers = { 'content-type': 'image/jpeg', 'x-job-id': id, 'x-kind': 'photo', 'x-tag': 'After', 'x-taken-at': minutesAgo(5).toISOString() };
    const a = await h.call('sipho', 'PUT', `/api/sync/attachments/${photoId}`, jpg, headers);
    const b = await h.call('sipho', 'PUT', `/api/sync/attachments/${photoId}`, jpg, headers);
    assert.equal(a.body.result, 'stored');
    assert.equal(b.body.result, 'duplicate');
    const d = await detail(id);
    assert.equal(d.attachments.length, 1);
    assert.equal(d.attachments[0].tag, 'After');
    const img = await h.app.inject({ method: 'GET', url: `/api/attachments/${photoId}`, headers: { authorization: `Bearer ${h.users.office.token}` } });
    assert.equal(img.statusCode, 200);
    assert.equal(img.headers['content-type'], 'image/jpeg');
  });
});

describe('reassigning', () => {
  test('the card moves phones, and the first tech’s offline work is still kept', async () => {
    const id = await newCard('sipho');
    const sipho = new FakePhone(h.call, 'sipho');
    const thabo = new FakePhone(h.call, 'thabo');
    await sipho.syncAll();
    sipho.queue(id, { kind: 'note', text: 'Found the fault before I was moved' }, minutesAgo(10));

    await h.call('office', 'PATCH', `/api/cards/${id}`, { assignedTo: h.users.thabo.id });
    assert.equal((await detail(id)).status, 'sent');

    await thabo.syncAll();
    assert.ok(thabo.cards.has(id));
    assert.equal((await detail(id)).status, 'received');

    const r = await sipho.sync();
    assert.equal(r.results[0].outcome, 'applied');
    assert.ok(r.removed.includes(id), 'card leaves the old phone');
    assert.ok((await detail(id)).notes.some((n: any) => n.body.startsWith('Found the fault')));
  });

  test('a tech who never had the card cannot write to it', async () => {
    const id = await newCard('sipho');
    const ruan = new FakePhone(h.call, 'ruan');
    ruan.queue(id, { kind: 'note', text: 'not mine' });
    const r = await ruan.sync();
    assert.equal(r.results[0].outcome, 'rejected');
  });

  test('cannot assign a tech from the other company', async () => {
    const res = await h.call('office', 'POST', '/api/cards', { companyId: 'lanlink', customerName: 'X', description: 'Y', assignedTo: h.users.ruan.id });
    assert.equal(res.status, 400);
  });

  test('a cancelled card is removed from the phone', async () => {
    const id = await newCard('sipho');
    const phone = new FakePhone(h.call, 'sipho');
    await phone.syncAll();
    await h.call('office', 'POST', `/api/cards/${id}/cancel`, { reason: 'Customer cancelled' });
    const r = await phone.sync();
    assert.ok(r.removed.includes(id));
  });
});

describe('access', () => {
  test('technicians cannot use office endpoints', async () => {
    assert.equal((await h.call('sipho', 'GET', '/api/cards')).status, 403);
  });
  test('a device id cannot be taken over by another user', async () => {
    const p = new FakePhone(h.call, 'sipho');
    await p.sync();
    const thief = new FakePhone(h.call, 'thabo');
    thief.deviceId = p.deviceId;
    await assert.rejects(thief.sync(), /409/);
  });
  test('invalid ops are rejected without blocking valid ones', async () => {
    const id = await newCard('sipho');
    const phone = new FakePhone(h.call, 'sipho');
    await phone.syncAll();
    phone.outbox.push({ opId: randomUUID(), jobId: id, clientTime: new Date().toISOString(), op: { kind: 'note', text: '' } });
    phone.queue(id, { kind: 'start' });
    const r = await phone.sync();
    assert.deepEqual(r.results.map((x: any) => x.outcome), ['rejected', 'applied']);
  });
});
