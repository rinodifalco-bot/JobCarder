import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { setup } from './helpers.js';

let h: Awaited<ReturnType<typeof setup>>;
let benchToken: string;
before(async () => {
  h = await setup();
  await h.addUser('admin', 'admin');
  await h.addUser('office', 'office');
  await h.addUser('thabo', 'tech', ['lanlink']);
  await h.addUser('ruan', 'tech', ['goconnect']);
});
after(() => h.teardown());

const benchCall = async (url: string, body?: unknown, token = benchToken) => {
  const r = await h.app.inject({ method: body === undefined ? 'GET' : 'POST', url, payload: body as any, headers: { 'x-bench-token': token } });
  return { status: r.statusCode, body: r.json() };
};
async function signIn(userId: string, pin: string) {
  return benchCall('/api/bench/login', { userId, pin });
}
async function asBench(token: string, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) {
  const r = await h.app.inject({ method, url, payload: payload as any, headers: { authorization: `Bearer ${token}` } });
  return { status: r.statusCode, body: r.body ? r.json() : null };
}
async function bookIn(company = 'lanlink') {
  return (await h.call('office', 'POST', '/api/cards', {
    companyId: company, kind: 'workshop', customerName: 'Karoo Freight', description: 'No power', itemDescription: 'Router', itemMake: 'MikroTik', itemModel: 'hAP ac2',
  })).body.id as string;
}

describe('setting up a bench', () => {
  test('only settings people can set up a bench, and only users.manage can set PINs', async () => {
    assert.equal((await h.call('office', 'POST', '/api/benches', { name: 'Workshop PC' })).status, 403);
    const r = await h.call('admin', 'POST', '/api/benches', { name: 'Workshop PC' });
    assert.equal(r.status, 200);
    benchToken = r.body.benchToken;
    assert.equal((await h.call('office', 'PUT', `/api/users/${h.users.thabo.id}/pin`, { pin: '4821' })).status, 403);
    assert.equal((await h.call('admin', 'PUT', `/api/users/${h.users.thabo.id}/pin`, { pin: '1234' })).status, 400); // too easy
    assert.equal((await h.call('admin', 'PUT', `/api/users/${h.users.thabo.id}/pin`, { pin: '4821' })).status, 200);
    const people = (await benchCall('/api/bench/people')).body;
    assert.equal(people.bench.name, 'Workshop PC');
    assert.deepEqual(people.people.map((p: any) => p.name), ['Thabo']);
    // A normal sign-in token is not a bench token
    assert.equal((await benchCall('/api/bench/people', undefined, h.users.admin.token)).status, 401);
  });

  test('PIN sign-in works, wrong PINs lock it, and a switched-off bench stops working', async () => {
    assert.equal((await signIn(h.users.thabo.id, '0000')).status, 401);
    const ok = await signIn(h.users.thabo.id, '4821');
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.name, 'Thabo');
    for (let i = 0; i < 5; i++) await signIn(h.users.thabo.id, '9999');
    assert.equal((await signIn(h.users.thabo.id, '4821')).status, 429);
    await h.db.query('UPDATE users SET pin_locked_until = NULL WHERE id = $1', [h.users.thabo.id]);
    const log = (await h.call('admin', 'GET', '/api/audit?action=login')).body.entries;
    assert.ok(log.some((e: any) => e.summary === 'Signed in at the workshop bench'));
    assert.ok(log.some((e: any) => /locked/.test(e.summary)));

    const second = (await h.call('admin', 'POST', '/api/benches', { name: 'Old laptop' })).body;
    await h.call('admin', 'PATCH', `/api/benches/${second.id}`, { revoked: true });
    assert.equal((await benchCall('/api/bench/people', undefined, second.benchToken)).status, 401);
  });
});

describe('working on a job at the bench', () => {
  test('a technician can do the whole repair without a phone', async () => {
    const id = await bookIn();
    const gcJob = await bookIn('goconnect');
    const t = (await signIn(h.users.thabo.id, '4821')).body.token;

    const list = (await asBench(t, 'GET', '/api/bench/jobs')).body;
    assert.ok(list.some((j: any) => j.id === id));
    assert.ok(!list.some((j: any) => j.id === gcJob)); // only his company's jobs
    const byScan = (await asBench(t, 'GET', `/api/bench/jobs?q=${(await h.call('office', 'GET', `/api/cards/${id}`)).body.job_no}`)).body;
    assert.equal(byScan.length, 1);

    assert.equal((await asBench(t, 'POST', `/api/bench/jobs/${id}/time/start`, {})).status, 200);
    assert.equal((await asBench(t, 'POST', `/api/bench/jobs/${id}/status`, { status: 'diagnosing' })).status, 200);
    await asBench(t, 'POST', `/api/bench/jobs/${id}/notes`, { body: 'Measured 0 V at the board' });
    const part = (await h.call('admin', 'POST', '/api/parts', { name: 'DC jack 2.1mm', code: 'DCJ21', sellPrice: 35 })).body;
    assert.equal((await asBench(t, 'POST', `/api/bench/jobs/${id}/parts`, { partId: part.id, qty: 1 })).status, 200);
    assert.equal((await asBench(t, 'POST', `/api/bench/jobs/${id}/time`, { hours: 0.75, note: 'Soldering' })).status, 200);
    // Photos work too, because the job is now in his name
    const up = await h.app.inject({
      method: 'PUT', url: `/api/sync/attachments/${randomUUID()}`, payload: Buffer.from('ffd8ffe000104a464946', 'hex'),
      headers: { authorization: `Bearer ${t}`, 'content-type': 'image/jpeg', 'x-job-id': id, 'x-kind': 'photo', 'x-tag': 'During', 'x-taken-at': new Date().toISOString() },
    });
    assert.equal(up.statusCode, 200);

    // Ready needs the fix, for the workshop bible
    assert.equal((await asBench(t, 'POST', `/api/bench/jobs/${id}/status`, { status: 'ready' })).status, 400);
    assert.equal((await asBench(t, 'POST', `/api/bench/jobs/${id}/status`, { status: 'ready', faultFound: 'DC jack cracked', resolution: 'Replaced DC jack' })).status, 200);
    // Sending out and handing over stay with the office
    assert.equal((await asBench(t, 'POST', `/api/bench/jobs/${id}/status`, { status: 'collected' })).status, 400);

    const d = (await asBench(t, 'GET', `/api/bench/jobs/${id}`)).body;
    assert.equal(d.workshop_status, 'ready');
    assert.equal(d.tech_name, 'Thabo');
    assert.equal(d.myTimer, null); // ready stops the timer
    assert.equal(d.parts[0].name, 'DC jack 2.1mm');
    assert.equal(d.photos.length, 1);
    assert.ok(d.time[0].hours >= 0.75);

    // Office side: the card is done, in the bible, and costing sees the time
    const card = (await h.call('office', 'GET', `/api/cards/${id}`)).body;
    assert.equal(card.status, 'done');
    assert.equal((await h.call('office', 'GET', '/api/bible?q=jack')).body[0].id, id);
    const costing = (await h.call('office', 'GET', `/api/cards/${id}/costing`)).body;
    assert.equal(costing.hint.time[0].name, 'Thabo');
    assert.equal(costing.parts[0].unit_price, 35);
  });

  test('one running timer per person; starting another job stops the first', async () => {
    const a = await bookIn();
    const b = await bookIn();
    const t = (await signIn(h.users.thabo.id, '4821')).body.token;
    await asBench(t, 'POST', `/api/bench/jobs/${a}/time/start`, {});
    const r = (await asBench(t, 'POST', `/api/bench/jobs/${b}/time/start`, {})).body;
    assert.match(r.stoppedOn, /^LL-/);
    const da = (await asBench(t, 'GET', `/api/bench/jobs/${a}`)).body;
    assert.equal(da.time[0].running, false);
    await asBench(t, 'POST', '/api/bench/signout', { stopTimer: true });
    assert.equal((await asBench(t, 'GET', `/api/bench/jobs/${b}`)).body.myTimer, null);
  });

  test('technicians still cannot use the office API, and on-site jobs are not for the bench', async () => {
    const t = (await signIn(h.users.thabo.id, '4821')).body.token;
    assert.equal((await asBench(t, 'GET', '/api/cards')).status, 403);
    const onsite = (await h.call('office', 'POST', '/api/cards', { companyId: 'lanlink', customerName: 'X', description: 'y' })).body.id;
    assert.equal((await asBench(t, 'POST', `/api/bench/jobs/${onsite}/notes`, { body: 'hi' })).status, 400);
  });
});
