import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FakePhone, setup } from './helpers.js';

let h: Awaited<ReturnType<typeof setup>>;
before(async () => {
  h = await setup();
  await h.addUser('office', 'office');
  await h.addUser('admin', 'admin');
  await h.addUser('piet', 'driver');
  await h.addUser('lerato', 'driver');
  await h.addUser('sipho', 'tech');
  await h.addUser('gcdriver', 'driver', ['goconnect']);
});
after(() => h.teardown());

const ok = async (who: string, method: any, url: string, body?: unknown) => {
  const r = await h.call(who, method, url, body);
  assert.equal(r.status, 200, `${method} ${url}: ${JSON.stringify(r.body)}`);
  return r.body;
};
const item = async () => (await ok('office', 'POST', '/api/cards', {
  companyId: 'lanlink', kind: 'workshop', customerName: 'Bayside Dental', description: 'No picture', itemDescription: 'Laptop', itemMake: 'Dell',
  itemSerial: 'ABC123', itemAccessories: 'Charger', itemCondition: 'Cracked screen', itemPassword: 'secret1',
})).id as string;
const supplier = { name: 'Laptop Fix CC', phone: '021 555 0100', address: '1 Main Rd', contactName: 'Jan' };
const body = (extra: object = {}) => ({ type: 'deliver', supplier, description: 'No picture, please quote', condition: 'Cracked screen', accessories: 'Charger', ...extra });
const detail = (id: string) => ok('office', 'GET', `/api/cards/${id}`);
const delivery = (id: string) => ok('office', 'GET', `/api/deliveries/${id}`);
const upload = (who: string, jobId: string, kind: string, tag?: string, id = randomUUID()) =>
  h.call(who, 'PUT', `/api/sync/attachments/${id}`, Buffer.from('ffd8ffe000104a464946', 'hex'), {
    'content-type': 'image/jpeg', 'x-job-id': jobId, 'x-kind': kind, 'x-taken-at': new Date().toISOString(), ...(tag ? { 'x-tag': encodeURIComponent(tag) } : {}),
  }).then((r) => ({ ...r, id }));

test('out and back with a driver: signed on the phone, shown on the workshop job', async () => {
  const job = await item();
  const photo = await upload('office', job, 'photo', 'Booked in');
  const d = (await ok('office', 'POST', `/api/cards/${job}/deliveries`, body({ assignedTo: h.users.piet.id, requestedBy: h.users.sipho.id }))).id;
  let j = await detail(job);
  assert.deepEqual([j.workshop_status, j.repair_vendor], ['sent_out', 'Laptop Fix CC']);

  const phone = new FakePhone(h.call, 'piet');
  await phone.syncAll();
  const card = phone.cards.get(d);
  assert.equal(card.jobNo, `${j.job_no}-D1`);
  assert.deepEqual([card.customerName, card.siteAddress, card.contactPhone], ['Laptop Fix CC', '1 Main Rd', '021 555 0100']);
  assert.deepEqual([card.delivery.requestedBy, card.delivery.condition, card.delivery.itemPhotos.length], ['Sipho', 'Cracked screen', 1]);
  assert.ok(!JSON.stringify(card).includes('secret1') && !JSON.stringify(card).includes('Bayside'), 'no password or customer on the driver\'s phone');
  assert.equal((await delivery(d)).status, 'received');
  assert.equal((await h.call('piet', 'GET', `/api/attachments/${photo.id}`)).status, 200, 'sees the condition photo');
  assert.equal((await h.call('lerato', 'GET', `/api/attachments/${photo.id}`)).status, 403);

  phone.queue(d, { kind: 'start' });
  const sig = randomUUID();
  phone.queue(d, { kind: 'sign', name: 'Jan Botha', signatureId: sig });
  assert.equal((await phone.sync()).results[1].outcome, 'retry', 'waits for the signature image');
  assert.equal((await upload('piet', d, 'signature', undefined, sig)).status, 200);
  assert.equal((await upload('piet', d, 'photo', 'Handed over')).status, 200);
  await phone.syncAll();
  const note = await delivery(d);
  assert.deepEqual([note.status, note.signed_by_name, note.attachments.length], ['signed', 'Jan Botha', 2]);
  j = await detail(job);
  assert.ok(j.events.some((e: any) => /Delivered to Laptop Fix CC by Piet, signed for by Jan Botha/.test(e.summary)));
  assert.equal(j.workshop_status, 'sent_out');

  const c = (await ok('office', 'POST', `/api/cards/${job}/deliveries`, body({ type: 'collect', assignedTo: h.users.sipho.id }))).id;
  const tech = new FakePhone(h.call, 'sipho');
  await tech.syncAll();
  assert.equal(tech.cards.get(c).delivery.type, 'collect', 'technicians get deliveries too');
  await ok('office', 'POST', `/api/cards/${job}/workshop`, { status: 'back_from_vendor' });
});

test('a driver sees nothing but their own deliveries', async () => {
  const job = await item();
  for (const [m, u] of [['GET', '/api/cards'], ['GET', '/api/deliveries'], ['GET', '/api/suppliers'], ['GET', '/api/bible?q=laptop'], ['GET', `/api/cards/${job}/similar`], ['GET', '/api/bench/jobs']] as const) {
    assert.equal((await h.call('piet', m, u)).status, 403, u);
  }
  const phone = new FakePhone(h.call, 'piet');
  phone.queue(job, { kind: 'note', text: 'x' });
  assert.equal((await phone.sync()).results[0].outcome, 'rejected');
  assert.equal((await upload('piet', job, 'photo', 'Before')).status, 403);
  assert.equal((await h.call('office', 'PATCH', `/api/cards/${job}`, { assignedTo: h.users.piet.id })).status, 400, 'jobs are not for drivers');
  assert.equal((await h.call('office', 'POST', `/api/cards/${job}/deliveries`, body({ assignedTo: h.users.gcdriver.id }))).status, 400, 'other company');
  assert.equal((await detail(job)).workshop_status, 'booked_in', 'a refused delivery changes nothing');
  assert.equal((await h.call('admin', 'PUT', `/api/users/${h.users.piet.id}/pin`, { pin: '4826' })).status, 404);
});

test('paper only: the office records who signed', async () => {
  const job = await item();
  const d = (await ok('office', 'POST', `/api/cards/${job}/deliveries`, body())).id;
  assert.deepEqual([(await delivery(d)).status, (await delivery(d)).requested_by_name], ['draft', 'Office']);
  assert.equal((await h.call('office', 'POST', `/api/cards/${job}/deliveries`, body())).status, 409, 'one open delivery at a time');
  await ok('office', 'POST', `/api/deliveries/${d}/signed`, { name: 'Jan' });
  assert.equal((await delivery(d)).signed_by_name, 'Jan');
  assert.equal((await h.call('office', 'POST', `/api/deliveries/${d}/cancel`)).status, 400);
});

test('moving a delivery to someone else, and cancelling it', async () => {
  const job = await item();
  const d = (await ok('office', 'POST', `/api/cards/${job}/deliveries`, body())).id;
  await ok('office', 'PATCH', `/api/deliveries/${d}`, { assignedTo: h.users.piet.id });
  const [a, b] = [new FakePhone(h.call, 'piet'), new FakePhone(h.call, 'lerato')];
  await a.syncAll();
  assert.ok(a.cards.has(d));
  await ok('office', 'PATCH', `/api/deliveries/${d}`, { assignedTo: h.users.lerato.id });
  await a.syncAll(); await b.syncAll();
  assert.deepEqual([a.cards.has(d), b.cards.has(d)], [false, true]);
  await ok('office', 'POST', `/api/deliveries/${d}/cancel`);
  await b.syncAll();
  assert.equal(b.cards.has(d), false);
  const j = await detail(job);
  assert.deepEqual([j.workshop_status, j.sent_out_at], ['booked_in', null], 'it never left');
  // Cancelling the job calls off a delivery nobody has started on.
  const d2 = (await ok('office', 'POST', `/api/cards/${job}/deliveries`, body())).id;
  await ok('office', 'POST', `/api/cards/${job}/cancel`, {});
  assert.equal((await delivery(d2)).status, 'cancelled');
});

test('deliveries are not counted or listed as jobs, and are not costed', async () => {
  const job = await item();
  const range = `from=${new Date(Date.now() - 864e5).toISOString()}&to=${new Date(Date.now() + 864e5).toISOString()}`;
  const count = async () => [(await ok('office', 'GET', '/api/cards?status=all')).length, (await ok('office', 'GET', `/api/reports/summary?${range}`)).totals.created];
  const was = await count();
  const d = (await ok('office', 'POST', `/api/cards/${job}/deliveries`, body())).id;
  await ok('office', 'POST', `/api/deliveries/${d}/signed`, { name: 'Jan' });
  assert.deepEqual(await count(), was);
  assert.ok(!(await ok('office', 'GET', '/api/bible?q=picture')).some((x: any) => x.id === d));
  assert.ok(!(await ok('office', 'GET', `/api/reports/jobs.csv?${range}`)).includes('-D1'));
  for (const [m, p] of [['POST', '/done'], ['PUT', '/costing'], ['PATCH', '']] as const) assert.equal((await h.call('office', m, `/api/cards/${d}${p}`, { lines: [] })).status, 400, p);
});

test('suppliers: typed ones are saved, saved details are not overwritten, names are unique', async () => {
  const job = await item();
  await ok('office', 'POST', `/api/cards/${job}/deliveries`, body({ supplier: { name: 'New Shop', phone: '1', address: 'A' } }));
  const job2 = await item();
  const d = (await ok('office', 'POST', `/api/cards/${job2}/deliveries`, body({ supplier: { name: 'new shop', phone: '2', address: 'B', contactName: 'Zed' } }))).id;
  assert.deepEqual([(await delivery(d)).contact_phone, (await delivery(d)).address], ['2', 'B']);
  const s = (await ok('office', 'GET', '/api/suppliers')).filter((x: any) => /new shop/i.test(x.name));
  assert.deepEqual(s.map((x: any) => [x.name, x.phone, x.contact_name, x.items_there]), [['New Shop', '1', 'Zed', 2]]);
  assert.equal((await h.call('office', 'POST', '/api/suppliers', { name: 'NEW SHOP' })).status, 409);
  await ok('office', 'PATCH', `/api/suppliers/${s[0].id}`, { active: false });
  const kept = (await ok('office', 'GET', '/api/suppliers?inactive=1')).find((x: any) => x.id === s[0].id);
  assert.deepEqual([kept.active, kept.phone], [false, '1'], 'removing one keeps its details');
});

test('a deleted job card still refuses edits', async () => {
  const job = await item();
  await ok('admin', 'DELETE', `/api/cards/${job}`, {});
  assert.equal((await h.call('admin', 'PATCH', `/api/cards/${job}`, { description: 'x' })).status, 400);
});

test('an address in parts is saved, printed in full, and sent to the phone without the unit', async () => {
  const place = { building: 'Unit 4', streetNo: '12', street: 'Voortrekker Rd', suburb: 'Oakdale', town: 'Bellville', postalCode: '7530' };
  const text = 'Unit 4, 12 Voortrekker Rd, Oakdale, Bellville, 7530';
  // Saved on one line before: giving the parts replaces it.
  const { id } = await ok('office', 'POST', '/api/suppliers', { name: 'Parts Place', phone: '1', address: 'Voortrekker Bellville' });
  const saved = async () => (await ok('office', 'GET', '/api/suppliers')).find((s: any) => s.id === id);
  const job = await item();
  const d = (await ok('office', 'POST', `/api/cards/${job}/deliveries`, body({ supplier: { name: 'parts place', phone: '1', place }, assignedTo: h.users.piet.id }))).id;
  assert.equal((await delivery(d)).address, text);
  assert.deepEqual([(await saved()).address, (await saved()).street_no, (await saved()).town], [text, '12', 'Bellville']);
  const phone = new FakePhone(h.call, 'piet');
  await phone.syncAll();
  assert.deepEqual([phone.cards.get(d).siteAddress, phone.cards.get(d).delivery.mapAddress], [text, '12 Voortrekker Rd, Oakdale, Bellville, 7530']);

  // A different address on one note leaves the saved one alone; editing the supplier changes all of it.
  const job2 = await item();
  await ok('office', 'POST', `/api/cards/${job2}/deliveries`, body({ supplier: { name: 'Parts Place', phone: '1', place: { street: 'Other St', town: 'Paarl' } } }));
  assert.equal((await saved()).address, text);
  await ok('office', 'PATCH', `/api/suppliers/${id}`, { phone: '2' });
  assert.equal((await saved()).address, text);
  await ok('office', 'PATCH', `/api/suppliers/${id}`, { place: { street: 'Other St', town: 'Paarl' } });
  assert.deepEqual([(await saved()).address, (await saved()).building, (await saved()).phone], ['Other St, Paarl', null, '2']);
});

test('upgrading keeps earlier send-outs and turns their repair shops into suppliers', async () => {
  const sql = await fs.readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '../migrations/011_suppliers_deliveries.sql'), 'utf8');
  const q = await h.db.connect();
  try {
    // Put the database back to how it was before this version, with old data in it.
    await q.query(`BEGIN; DELETE FROM job_cards; DELETE FROM user_companies; DELETE FROM devices; DELETE FROM users;
      ALTER TABLE job_cards DROP COLUMN parent_id, DROP COLUMN delivery_type, DROP COLUMN supplier_id, DROP COLUMN requested_by, DROP COLUMN status_before;
      DROP TABLE suppliers CASCADE; -- later tables point at it
      INSERT INTO pick_lists (list, value) VALUES ('repair_vendor', 'Tech Repairs CPT');
      INSERT INTO job_cards (company_id, job_no, kind, customer_name, description, workshop_status, status, repair_vendor, vendor_ref, sent_out_at) VALUES
        ('lanlink', 'LL-1', 'workshop', 'A', 'x', 'sent_out', 'started', 'tech repairs cpt ', 'RMA-1', now()),
        ('lanlink', 'LL-2', 'workshop', 'B', 'x', 'sent_out', 'started', 'Other Shop', NULL, now()),
        ('lanlink', 'LL-3', 'onsite', 'C', 'x', NULL, 'draft', NULL, NULL, NULL);`);
    await q.query(sql);
    const rows = (await q.query('SELECT j.job_no, j.workshop_status, j.repair_vendor, j.vendor_ref, s.name FROM job_cards j LEFT JOIN suppliers s ON s.id = j.supplier_id ORDER BY 1')).rows;
    assert.deepEqual(rows.map((r) => Object.values(r)), [
      ['LL-1', 'sent_out', 'tech repairs cpt ', 'RMA-1', 'Tech Repairs CPT'], ['LL-2', 'sent_out', 'Other Shop', null, 'Other Shop'], ['LL-3', null, null, null, null],
    ]);
  } finally { await q.query('ROLLBACK'); q.release(); }
});
