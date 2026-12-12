import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { FakePhone, setup } from './helpers.js';

let h: Awaited<ReturnType<typeof setup>>;
before(async () => {
  h = await setup();
  await h.addUser('office', 'office');
  await h.addUser('sipho', 'tech', ['lanlink']);
});
after(() => h.teardown());

const range = () => {
  const from = new Date(Date.now() - 86400000).toISOString();
  const to = new Date(Date.now() + 86400000).toISOString();
  return `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
};

test('summary counts completed work per technician, parts used and sync health', async () => {
  const phone = new FakePhone(h.call, 'sipho');
  for (let i = 0; i < 2; i++) {
    const id = (await h.call('office', 'POST', '/api/cards', {
      companyId: 'lanlink', customerName: 'Bayside', jobType: 'Wi-Fi', description: 'x', assignedTo: h.users.sipho.id, send: true,
      dueAt: new Date(Date.now() + 3600000).toISOString(),
    })).body.id;
    await phone.syncAll();
    phone.queue(id, { kind: 'start' });
    phone.queue(id, { kind: 'part', partId: randomUUID(), name: 'RJ45 plug', qty: 2 });
    phone.queue(id, { kind: 'done' });
    await phone.sync();
  }
  const r = await h.call('office', 'GET', `/api/reports/summary?${range()}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const s = r.body;
  assert.equal(s.totals.completed, 2);
  assert.equal(s.totals.on_time, 2);
  const sipho = s.technicians.find((t: any) => t.name === 'Sipho');
  assert.equal(sipho.completed, 2);
  assert.equal(s.jobTypes[0].name, 'Wi-Fi');
  assert.equal(s.parts[0].qty, 4);
  assert.equal(s.sync.sent, 2);
  assert.ok(s.sync.phone_updates >= 6);
});

test('job list CSV escapes text and blocks spreadsheet formulas', async () => {
  await h.call('office', 'POST', '/api/cards', { companyId: 'lanlink', customerName: '=HYPERLINK("x")', description: 'Line one, "quoted"\nline two' });
  const res = await h.app.inject({ method: 'GET', url: `/api/reports/jobs.csv?${range()}`, headers: { authorization: `Bearer ${h.users.office.token}` } });
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['content-type'] as string, /text\/csv/);
  assert.ok(res.body.includes(`"'=HYPERLINK(""x"")"`));
  assert.ok(res.body.includes('"Line one, ""quoted""\nline two"'));
});

test('technicians cannot see reports', async () => {
  assert.equal((await h.call('sipho', 'GET', `/api/reports/summary?${range()}`)).status, 403);
});
