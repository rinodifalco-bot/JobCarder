import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ragFor } from '../src/jobs.js';
import { zplLabel } from '../src/workshop.js';
import { setup } from './helpers.js';

let h: Awaited<ReturnType<typeof setup>>;
before(async () => {
  h = await setup();
  await h.addUser('office', 'office');
});
after(() => h.teardown());

const detail = async (id: string) => (await h.call('office', 'GET', `/api/cards/${id}`)).body;

async function bookIn() {
  const r = await h.call('office', 'POST', '/api/cards', {
    companyId: 'lanlink', kind: 'workshop', customerName: 'Bayside Dental', description: 'Laptop will not boot',
    itemMake: 'Dell', itemModel: 'Latitude 5420', itemSerial: 'ABC123', itemAccessories: 'Charger', itemCondition: 'Scratched lid',
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.id as string;
}

test('booking in creates a workshop job that is already in the office', async () => {
  const id = await bookIn();
  const d = await detail(id);
  assert.equal(d.kind, 'workshop');
  assert.equal(d.workshop_status, 'booked_in');
  assert.equal(d.status, 'received');
  assert.equal(d.item_model, 'Latitude 5420');
  assert.ok(d.events.some((e: any) => e.kind === 'booked_in'));
  assert.equal(d.rag, 'green');
});

test('sent out to a repair shop, back, ready and collected', async () => {
  const id = await bookIn();
  assert.equal((await h.call('office', 'POST', `/api/cards/${id}/workshop`, { status: 'sent_out' })).status, 400, 'needs a vendor');
  await h.call('office', 'POST', `/api/cards/${id}/workshop`, { status: 'sent_out', vendor: 'Laptop Fix CC', vendorRef: 'RMA-77' });
  let d = await detail(id);
  assert.equal(d.repair_route, 'outsourced');
  assert.equal(d.repair_vendor, 'Laptop Fix CC');
  assert.equal(d.status, 'started');

  await h.call('office', 'POST', `/api/cards/${id}/workshop`, { status: 'back_from_vendor' });
  await h.call('office', 'POST', `/api/cards/${id}/workshop`, { status: 'ready', note: 'New SSD fitted by vendor' });
  d = await detail(id);
  assert.equal(d.status, 'done');
  assert.equal(d.rag, 'amber');
  assert.ok(d.notes.some((n: any) => n.internal && n.body.includes('SSD')));

  assert.equal((await h.call('office', 'POST', `/api/cards/${id}/workshop`, { status: 'collected' })).status, 400, 'needs a name');
  await h.call('office', 'POST', `/api/cards/${id}/workshop`, { status: 'collected', collectedBy: 'Nadia' });
  d = await detail(id);
  assert.equal(d.status, 'signed');
  assert.equal(d.collected_by_name, 'Nadia');
  assert.ok(d.collected_at);
});

test('workshop list filter and job number search (for barcode scanners)', async () => {
  const id = await bookIn();
  const d = await detail(id);
  const list = (await h.call('office', 'GET', '/api/cards?kind=workshop')).body;
  assert.ok(list.every((c: any) => c.kind === 'workshop'));
  const found = (await h.call('office', 'GET', `/api/cards?status=all&q=${d.job_no}`)).body;
  assert.equal(found[0].id, id);
});

test('a ZPL label is produced for the Zebra printer', async () => {
  const id = await bookIn();
  const res = await h.app.inject({ method: 'GET', url: `/api/cards/${id}/label.zpl?copies=2`, headers: { authorization: `Bearer ${h.users.office.token}` } });
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /^\^XA/);
  assert.match(res.body, /\^BQN/);
  assert.match(res.body, /\^PQ2/);
  assert.match(res.body, /Dell Latitude 5420/);
});

test('label text cannot inject ZPL commands', () => {
  const z = zplLabel({ jobNo: 'LL-1', customer: 'Evil ^XZ^XA~JR', item: 'x', date: new Date(), widthMm: 50, heightMm: 25 });
  assert.equal(z.match(/\^XZ/g)?.length, 1);
  assert.ok(!z.includes('~JR'));
});

test('workshop traffic lights', () => {
  const now = new Date('2026-12-11T12:00:00Z');
  const daysAgo = (d: number) => new Date(now.getTime() - d * 86400000);
  assert.equal(ragFor({ kind: 'workshop', status: 'done', workshop_status: 'ready', ready_at: daysAgo(8), due_at: null, sent_at: null }, now).rag, 'red');
  assert.equal(ragFor({ kind: 'workshop', status: 'started', workshop_status: 'sent_out', sent_out_at: daysAgo(15), due_at: null, sent_at: null }, now).rag, 'amber');
  assert.equal(ragFor({ kind: 'workshop', status: 'received', workshop_status: 'booked_in', due_at: null, sent_at: null }, now).rag, 'green');
});
