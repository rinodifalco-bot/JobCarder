import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { FakePhone, setup } from './helpers.js';

let h: Awaited<ReturnType<typeof setup>>;
let cable: string;
let router: string;
before(async () => {
  h = await setup();
  await h.addUser('admin', 'admin');
  await h.addUser('sales', 'office');
  await h.addUser('piet', 'driver' as any);
  await h.addUser('thabo', 'tech');
  await h.db.query(`UPDATE users SET permissions = '{cards.send}' WHERE id = $1`, [h.users.sales.id]);
  cable = (await ok('admin', 'POST', '/api/stock/items', { name: 'Cable', unit: 'm' })).id;
  router = (await ok('admin', 'POST', '/api/stock/items', { name: 'Router', serialised: true })).id;
  await ok('admin', 'POST', `/api/stock/items/${cable}/count`, { qty: 1000 });
  await ok('admin', 'POST', `/api/stock/items/${router}/count`, { serials: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'] });
});
after(() => h.teardown());

const ok = async (who: string, method: any, url: string, body?: unknown) => {
  const r = await h.call(who, method, url, body);
  assert.equal(r.status, 200, `${method} ${url}: ${JSON.stringify(r.body)}`);
  return r.body;
};
const sell = (serials: string[] = []) => ok('sales', 'POST', '/api/stock/outs', {
  id: randomUUID(), destination: 'sale', companyId: 'lanlink', customerName: 'Karoo Freight', quoteNo: 'Q-9',
  lines: [{ partId: cable, qty: 30 }, ...(serials.length ? [{ partId: router, serials }] : [])],
}) as Promise<{ id: string; refNo: string }>;
const send = async (out: string, extra: object = {}) => (await ok('sales', 'POST', `/api/stock/outs/${out}/delivery`, { address: '7 Dock Rd', contactName: 'Anna', contactPhone: '021 555', ...extra })).id as string;
const note = (id: string) => ok('sales', 'GET', `/api/deliveries/${id}`);
const list = async (view: string, ref: string) => (await ok('sales', 'GET', `/api/stock/outs?view=${view}&q=${ref}`)) as any[];
const back = async (out: string, ref: string, what: { name: string; qty?: number; serials?: string[] }) => {
  const line = (await list('open', ref))[0].lines.find((l: any) => l.name === what.name);
  return ok('thabo', 'POST', `/api/stock/outs/${out}/return`, { lines: [{ lineId: line.id, qty: what.qty, serials: what.serials }] });
};

test('the driver gets the goods on the phone, the customer signs, and the sale has its POD', async () => {
  const s = await sell(['A1', 'A2']);
  assert.equal((await list('nopod', s.refNo)).length, 1);
  const d = await send(s.id, { assignedTo: h.users.piet.id });
  assert.equal((await h.call('sales', 'POST', `/api/stock/outs/${s.id}/delivery`, { address: 'x' })).status, 409, 'one note at a time');

  const phone = new FakePhone(h.call, 'piet');
  await phone.syncAll();
  const card = phone.cards.get(d);
  assert.deepEqual([card.jobNo, card.customerName, card.siteAddress, card.delivery.quoteNo], [`${s.refNo}-D1`, 'Karoo Freight', '7 Dock Rd', 'Q-9']);
  assert.deepEqual(card.delivery.goods, [{ name: 'Cable', unit: 'm', qty: 30, serials: [] }, { name: 'Router', unit: null, qty: 2, serials: ['A1', 'A2'] }]);

  phone.queue(d, { kind: 'start' });
  await phone.syncAll();
  assert.equal((await list('nopod', s.refNo))[0].delivery_status, 'started');
  const sig = randomUUID();
  const up = await h.call('piet', 'PUT', `/api/sync/attachments/${sig}`, Buffer.from('89504e47', 'hex'), { 'content-type': 'image/png', 'x-job-id': d, 'x-kind': 'signature', 'x-taken-at': new Date().toISOString() });
  assert.equal(up.status, 200);
  phone.queue(d, { kind: 'sign', name: 'Anna Nel', signatureId: sig });
  await phone.syncAll();
  const n = await note(d);
  assert.deepEqual([n.status, n.signed_by_name, n.parent_no, n.attachments.length], ['signed', 'Anna Nel', s.refNo, 1]);
  assert.equal((await list('nopod', s.refNo)).length, 0);
  assert.equal((await list('uninvoiced', s.refNo))[0].signed_by_name, 'Anna Nel', 'still waits for its invoice');
  assert.ok(!(await ok('admin', 'GET', '/api/accounts?status=uncosted')).some((c: any) => c.id === d), 'a delivery is not a job to cost');

  // What was signed for stays as it was, also when something comes back later.
  await back(s.id, s.refNo, { name: 'Router', serials: ['A2'] });
  assert.equal((await note(d)).goods[1].qty, 2);
});

test('goods that come back before signing come off the note, and an empty note is cancelled', async () => {
  const s = await sell(['A3', 'A4']);
  const d = await send(s.id, { assignedTo: h.users.piet.id });
  const phone = new FakePhone(h.call, 'piet');
  await phone.syncAll();
  assert.match((await back(s.id, s.refNo, { name: 'Router', serials: ['A3'] })).warning, /print it again/);
  await phone.syncAll();
  assert.deepEqual(phone.cards.get(d).delivery.goods[1], { name: 'Router', unit: null, qty: 1, serials: ['A4'] });
  await back(s.id, s.refNo, { name: 'Router', serials: ['A4'] });
  assert.match((await back(s.id, s.refNo, { name: 'Cable', qty: 30 })).warning, /cancelled/);
  await phone.syncAll();
  assert.equal(phone.cards.has(d), false);
  assert.equal((await note(d)).status, 'cancelled');
  assert.equal((await h.call('sales', 'POST', `/api/stock/outs/${s.id}/delivery`, { address: 'x' })).status, 400, 'nothing left to deliver');
});

test('on paper, cancelled and made again', async () => {
  const s = await sell();
  await ok('sales', 'POST', `/api/deliveries/${await send(s.id)}/cancel`);
  assert.equal((await list('nopod', s.refNo))[0].delivery_id, null);
  const d = await send(s.id);
  assert.equal((await note(d)).job_no, `${s.refNo}-D2`);
  assert.ok((await ok('sales', 'GET', '/api/deliveries')).some((x: any) => x.id === d && x.rag === 'amber'));
  await ok('sales', 'POST', `/api/deliveries/${d}/signed`, { name: 'Anna' });
  assert.equal((await list('nopod', s.refNo)).length, 0);
});

test('only sales get one, technicians cannot make one, and sending goods gives no say over workshop deliveries', async () => {
  const s = await sell();
  assert.equal((await h.call('thabo', 'POST', `/api/stock/outs/${s.id}/delivery`, { address: 'x' })).status, 403);
  const office = await ok('sales', 'POST', '/api/stock/outs', { id: randomUUID(), destination: 'office', companyId: 'lanlink', lines: [{ partId: cable, qty: 1 }] });
  assert.equal((await h.call('sales', 'POST', `/api/stock/outs/${office.id}/delivery`, { address: 'x' })).status, 400);
  const job = (await ok('admin', 'POST', '/api/cards', { companyId: 'lanlink', kind: 'workshop', customerName: 'A', description: 'x' })).id;
  const w = (await ok('admin', 'POST', `/api/cards/${job}/deliveries`, { type: 'deliver', supplier: { name: 'Fixit', phone: '1', address: 'B' }, description: 'x' })).id;
  for (const [m, p, b] of [['PATCH', '', { assignedTo: null }], ['POST', '/signed', { name: 'x' }], ['POST', '/cancel', {}]] as const) assert.equal((await h.call('sales', m, `/api/deliveries/${w}${p}`, b)).status, 403, p);
});
