import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addWorkdays, dayOf, workdaysSince } from '../src/dates.js';
import { customerDue, ragFor, supplierDue } from '../src/jobs.js';
import { FakePhone, setup } from './helpers.js';

let h: Awaited<ReturnType<typeof setup>>;
before(async () => {
  h = await setup();
  await h.addUser('office', 'office');
  await h.addUser('admin', 'admin');
  await h.addUser('sipho', 'tech');
});
after(() => h.teardown());

const ok = async (method: any, url: string, body?: unknown, who = 'office') => {
  const r = await h.call(who, method, url, body);
  assert.equal(r.status, 200, `${method} ${url}: ${JSON.stringify(r.body)}`);
  return r.body;
};
const bookIn = async (more = {}) => (await ok('POST', '/api/cards', { companyId: 'lanlink', kind: 'workshop', customerName: 'Bayside Dental', description: 'Dead', itemDescription: 'Laptop', ...more })).id as string;
const detail = (id: string) => ok('GET', `/api/cards/${id}`);
const today = dayOf(new Date());
const inList = async (list: 'suppliers' | 'customers' | 'later', id: string) => (await ok('GET', '/api/chase'))[list].some((c: any) => c.id === id);

test('working days skip the weekend and follow South African time', () => {
  assert.equal(addWorkdays('2026-12-18', 1), '2026-12-21'); // Friday to Monday
  assert.equal(addWorkdays('2026-12-22', 3), '2026-12-28'); // over Christmas
  assert.equal(addWorkdays('2027-03-25', 1), '2027-03-30'); // Good Friday and Family Day
  assert.equal(addWorkdays('2027-12-24', 1), '2027-12-28'); // Day of Goodwill on a Sunday
  assert.equal(workdaysSince('2026-12-18', '2026-12-22'), 2);
  assert.equal(workdaysSince('2026-12-19', '2026-12-20'), 0);
  assert.equal(workdaysSince('2026-12-22', '2026-12-22'), 0);
  assert.equal(dayOf(new Date('2026-12-22T22:30:00Z')), '2026-12-23');
});

test('traffic light: late suppliers and customers who heard nothing', () => {
  const now = new Date('2026-12-22T10:00:00Z');
  const at = (d: string) => new Date(`${d}T08:00:00Z`);
  const base = { kind: 'workshop', status: 'started' as const, due_at: null, sent_at: null, workshop_status: 'in_repair', booked_in_at: at('2026-12-17') };
  assert.match(ragFor(base, now).reason, /3 working days/);
  assert.equal(ragFor({ ...base, customer_updated_at: at('2026-12-18') }, now).rag, 'green');
  assert.equal(ragFor({ ...base, update_after_days: 5 }, now).rag, 'green');
  const out = { ...base, workshop_status: 'sent_out', customer_updated_at: at('2026-12-21'), sent_out_at: at('2026-12-18') };
  assert.equal(ragFor({ ...out, vendor_due: '2026-12-22', vendor_followup: '2026-12-23' }, now).rag, 'green');
  assert.match(ragFor({ ...out, vendor_due: '2026-12-21', vendor_followup: '2026-12-23' }, now).reason, /late/);
  // Asked already: still late, but nobody has to ask again until the follow-up date.
  assert.equal(supplierDue({ ...out, vendor_due: '2026-12-21', vendor_followup: '2026-12-23' }, now), null);
  assert.ok(supplierDue({ ...out, vendor_followup: '2026-12-22' }, now));
  assert.ok(supplierDue(out, now), 'sent out before this existed');
  const ready = { ...base, workshop_status: 'ready', ready_at: at('2026-12-22') };
  assert.match(customerDue({ ...ready, customer_updated_at: at('2026-12-21') }, now)!, /has not been told/);
  assert.equal(customerDue({ ...ready, customer_updated_at: now }, now), null);
});

test('updating the customer is kept in the history and takes the job off the list', async () => {
  const id = await bookIn({ contactEmail: 'nadia@example.com', assignedTo: h.users.sipho.id, send: true });
  const phone = new FakePhone(h.call, 'sipho');
  await phone.syncAll();
  await ok('POST', `/api/cards/${id}/workshop`, { status: 'ready' });
  assert.ok(await inList('customers', id));
  await ok('POST', `/api/cards/${id}/customer-update`, { channel: 'whatsapp', text: 'Ready for collection', phone: '082 555 0100' });
  assert.ok(!(await inList('customers', id)));
  const d = await detail(id);
  assert.deepEqual([d.customer_email, d.contact_phone], ['nadia@example.com', '082 555 0100']);
  assert.match(d.events.find((e: any) => e.kind === 'customer_update').summary, /Office: message opened in WhatsApp/);
  await phone.syncAll();
  assert.equal(phone.cards.get(id).contactPhone, '082 555 0100', 'the new number reaches the technician too');
  // A number that is there already stays.
  await ok('POST', `/api/cards/${id}/customer-update`, { channel: 'whatsapp', phone: '083 000 0000' });
  assert.equal((await detail(id)).contact_phone, '082 555 0100');
  assert.equal((await h.call('sipho', 'POST', `/api/cards/${id}/customer-update`, { channel: 'phone' })).status, 403);
  assert.equal((await h.call('office', 'POST', `/api/cards/${id}/customer-update`, { channel: 'sms' })).status, 400);
});

test('chasing a supplier: dates when sent out, asking, and recording the answer', async () => {
  const id = await bookIn();
  assert.equal((await h.call('office', 'POST', `/api/cards/${id}/supplier-ask`, { channel: 'phone' })).status, 400, 'not at a supplier');
  await ok('POST', `/api/cards/${id}/deliveries`, { type: 'deliver', supplier: { name: 'Laptop Fix CC', phone: '021 555 0100', address: 'A' }, description: 'Dead', dueBack: '2099-01-05', followUp: today });
  let d = await detail(id);
  assert.deepEqual([d.vendor_due, d.vendor_followup, d.supplier_phone], ['2099-01-05', today, '021 555 0100']);
  assert.ok(await inList('suppliers', id));
  await ok('POST', `/api/cards/${id}/supplier-ask`, { channel: 'email', text: 'Status?', email: 'info@laptopfix.example' });
  d = await detail(id);
  assert.deepEqual([d.vendor_followup, d.supplier_email], [addWorkdays(today, 1), 'info@laptopfix.example']);
  assert.ok(!(await inList('suppliers', id)) && (await inList('later', id)));
  assert.equal((await h.call('office', 'POST', `/api/cards/${id}/supplier-reply`, { status: 'Waiting for parts', followUp: '2026-02-31' })).status, 400);
  await ok('POST', `/api/cards/${id}/supplier-reply`, { status: 'Waiting for parts', dueBack: '2099-02-01', followUp: '2099-01-20', note: 'Quoted R900' });
  d = await detail(id);
  assert.deepEqual([d.vendor_status, d.vendor_due, d.vendor_followup], ['Waiting for parts', '2099-02-01', '2099-01-20']);
  assert.ok(d.events.some((e: any) => /^Laptop Fix CC says: Waiting for parts, expected back .*Feb \(Office\)$/.test(e.summary)));
  assert.ok(d.notes.find((n: any) => /Quoted R900/.test(n.body)).internal);

  // Sent out a second time: the old answer and dates are gone.
  await ok('POST', `/api/cards/${id}/workshop`, { status: 'back_from_vendor' });
  assert.ok(!(await inList('later', id)));
  await ok('POST', `/api/cards/${id}/workshop`, { status: 'sent_out', vendor: 'Laptop Fix CC' });
  d = await detail(id);
  assert.deepEqual([d.vendor_status, d.vendor_due, d.vendor_followup], [null, null, addWorkdays(today, 3)]);
});

test('the number of days is set per company', async () => {
  assert.equal((await h.call('admin', 'PATCH', '/api/companies/goconnect', { updateAfterDays: 0 })).status, 400);
  await ok('PATCH', '/api/companies/goconnect', { updateAfterDays: 7 }, 'admin');
  const cos = await ok('GET', '/api/companies');
  assert.deepEqual(cos.map((c: any) => [c.id, c.update_after_days]).sort(), [['goconnect', 7], ['lanlink', 3]]);
});
