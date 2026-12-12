import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { FakePhone, setup } from './helpers.js';

let h: Awaited<ReturnType<typeof setup>>;
let rates: { id: string; name: string; rate: number }[];
let partId: string;
before(async () => {
  h = await setup();
  await h.addUser('admin', 'admin');
  await h.addUser('office', 'office');
  await h.addUser('accounts', 'office');
  await h.addUser('sipho', 'tech', ['lanlink']);
  await h.call('admin', 'PATCH', `/api/users/${h.users.accounts.id}`, { title: 'Accounts', permissions: ['accounts.capture', 'reports.view'] });
  rates = (await h.call('office', 'GET', '/api/labour-rates')).body;
  await h.call('admin', 'PATCH', `/api/users/${h.users.sipho.id}`, { labourRateId: rates.find((r) => r.name === 'Cabling technician')!.id });
  partId = (await h.call('admin', 'POST', '/api/parts', { name: 'Cat6 keystone jack', code: 'KJ6', sellPrice: 45 })).body.id;
});
after(() => h.teardown());

const ago = (m: number) => new Date(Date.now() - m * 60000);

async function finishedJob() {
  const id = (await h.call('office', 'POST', '/api/cards', { companyId: 'lanlink', customerName: 'Bayside Dental', description: '2 points', assignedTo: h.users.sipho.id, send: true })).body.id;
  await h.call('office', 'POST', `/api/cards/${id}/parts`, { partId, qty: 4 });
  const phone = new FakePhone(h.call, 'sipho');
  await phone.syncAll();
  phone.queue(id, { kind: 'start' }, ago(150));
  phone.queue(id, { kind: 'part', partId: randomUUID(), name: 'Cat6 cable (m)', qty: 30 }, ago(120));
  phone.queue(id, { kind: 'done' }, ago(0));
  await phone.sync();
  return id;
}

describe('labour rates', () => {
  test('start with the two grades Rino gave, and only settings people can change them', async () => {
    assert.deepEqual(rates.map((r) => [r.name, r.rate]), [['Cabling technician', 300], ['Senior technician', 1000]]);
    assert.equal((await h.call('office', 'POST', '/api/labour-rates', { name: 'Apprentice', rate: 150 })).status, 403);
    assert.equal((await h.call('admin', 'POST', '/api/labour-rates', { name: 'Apprentice', rate: 150 })).status, 200);
  });
});

describe('costing a finished job', () => {
  test('parts keep the catalogue price, labour uses the grade rate, totals include VAT', async () => {
    const id = await finishedJob();
    let c = (await h.call('office', 'GET', `/api/cards/${id}/costing`)).body;
    const jack = c.parts.find((p: any) => p.name === 'Cat6 keystone jack');
    const cable = c.parts.find((p: any) => p.name === 'Cat6 cable (m)');
    assert.equal(jack.unit_price, 45);
    assert.equal(cable.unit_price, null); // added on the phone, not in the catalogue
    assert.equal(c.hint.phoneHours, 2.5);

    // Can't send before it is costed
    assert.match((await h.call('office', 'POST', `/api/cards/${id}/costing/send`)).body.error, /Save the costing first/);
    assert.ok((await h.call('office', 'GET', '/api/accounts?status=uncosted')).body.some((c: any) => c.id === id));

    const cabling = rates.find((r) => r.name === 'Cabling technician')!;
    const senior = rates.find((r) => r.name === 'Senior technician')!;
    const r = await h.call('office', 'PUT', `/api/cards/${id}/costing`, {
      parts: [{ id: cable.id, unitPrice: 12.5 }],
      lines: [
        { kind: 'labour', userId: h.users.sipho.id, rateId: cabling.id, qty: 2.5 },
        { kind: 'labour', description: 'Senior: testing and sign-off', rateId: senior.id, qty: 0.5 },
        { kind: 'other', description: 'Call-out fee', qty: 1, unitPrice: 350 },
      ],
      note: 'Bill to head office',
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    c = r.body;
    // parts 4x45 + 30x12.5 = 555; labour 2.5x300 + 0.5x1000 = 1250; other 350
    assert.deepEqual(c.totals, { parts: 555, labour: 1250, other: 350, subtotal: 2155, vat: 323.25, total: 2478.25, vatRate: 15 });
    assert.equal(c.lines[0].description, 'Cabling technician: Sipho');
    assert.equal(c.card.accounting_status, 'ready');

    // A later rate change doesn't alter this job
    await h.call('admin', 'PATCH', `/api/labour-rates/${cabling.id}`, { rate: 350 });
    assert.equal((await h.call('office', 'GET', `/api/cards/${id}/costing`)).body.totals.labour, 1250);
    await h.call('admin', 'PATCH', `/api/labour-rates/${cabling.id}`, { rate: 300 });

    // Accounts can't edit costing; office sends it
    assert.equal((await h.call('accounts', 'PUT', `/api/cards/${id}/costing`, { lines: [] })).status, 403);
    assert.equal((await h.call('office', 'POST', `/api/cards/${id}/costing/send`)).status, 200);
    assert.equal((await h.call('office', 'PUT', `/api/cards/${id}/costing`, { lines: [] })).status, 400); // locked while with accounts

    const queue = (await h.call('accounts', 'GET', '/api/accounts?status=sent')).body;
    assert.equal(queue[0].id, id);
    assert.equal(queue[0].costing_total, 2478.25);
    assert.equal(queue[0].costing_note, 'Bill to head office');

    // Accounts sends it back, office fixes and resends, accounts captures it
    assert.equal((await h.call('accounts', 'POST', `/api/cards/${id}/costing/return`, { reason: 'Call-out is R300 for contract clients' })).status, 200);
    await h.call('office', 'PUT', `/api/cards/${id}/costing`, { parts: [], lines: [{ kind: 'other', description: 'Call-out fee', qty: 1, unitPrice: 300 }] });
    await h.call('office', 'POST', `/api/cards/${id}/costing/send`);
    assert.equal((await h.call('office', 'POST', `/api/cards/${id}/costing/captured`, { invoiceNo: 'INV-1' })).status, 403);
    assert.equal((await h.call('accounts', 'POST', `/api/cards/${id}/costing/captured`, { invoiceNo: 'INV-20931' })).status, 200);
    const done = (await h.call('accounts', 'GET', '/api/accounts?status=invoiced')).body;
    assert.equal(done[0].accounting_ref, 'INV-20931');
    const events = (await h.call('office', 'GET', `/api/cards/${id}`)).body.events.map((e: any) => e.kind);
    assert.ok(events.includes('costing_returned') && events.includes('invoiced'));
    const log = (await h.call('admin', 'GET', `/api/audit?entity=job_card&entityId=${id}&action=costing.save`)).body.entries;
    assert.match(log[0].changes.total.to, /^R /);
  });

  test('an unfinished job or unpriced parts cannot go to accounts', async () => {
    const id = (await h.call('office', 'POST', '/api/cards', { companyId: 'lanlink', customerName: 'X', description: 'y' })).body.id;
    await h.call('office', 'PUT', `/api/cards/${id}/costing`, { lines: [{ kind: 'other', description: 'Fee', qty: 1, unitPrice: 10 }] });
    assert.match((await h.call('office', 'POST', `/api/cards/${id}/costing/send`)).body.error, /Finish the job/);
    const done = await finishedJob();
    await h.call('office', 'PUT', `/api/cards/${done}/costing`, { lines: [{ kind: 'other', description: 'Fee', qty: 1, unitPrice: 10 }] });
    assert.match((await h.call('office', 'POST', `/api/cards/${done}/costing/send`)).body.error, /no price/);
    const uncosted = (await h.call('office', 'GET', '/api/accounts?status=uncosted')).body;
    assert.ok(!uncosted.some((c: any) => c.id === done)); // being costed, not "uncosted"
  });
});

describe('finishing a job in the office', () => {
  test('the office can mark an on-site job done without the phone, then cost it and send it to accounts', async () => {
    const id = (await h.call('office', 'POST', '/api/cards', { companyId: 'lanlink', customerName: 'Bayside Dental', description: '1 point', assignedTo: h.users.sipho.id, send: true })).body.id;
    const phone = new FakePhone(h.call, 'sipho');
    await phone.syncAll();
    assert.equal((await h.call('sipho', 'POST', `/api/cards/${id}/done`, {})).status, 403);
    assert.equal((await h.call('office', 'POST', `/api/cards/${id}/done`, { note: 'Sipho phoned it in' })).status, 200);
    const c = (await h.call('office', 'GET', `/api/cards/${id}`)).body;
    assert.equal(c.status, 'done');
    assert.equal(c.accounting_status, 'ready');
    assert.match((await h.call('office', 'POST', `/api/cards/${id}/done`, {})).body.error, /already done/);
    // The phone hears about it and a late "done" from the phone is harmless.
    await phone.syncAll();
    phone.queue(id, { kind: 'done' }, ago(0));
    await phone.sync();
    assert.equal((await h.call('office', 'GET', `/api/cards/${id}`)).body.status, 'done');
    await h.call('office', 'PUT', `/api/cards/${id}/costing`, { lines: [{ kind: 'other', description: 'Call-out', qty: 1, unitPrice: 450 }] });
    assert.equal((await h.call('office', 'POST', `/api/cards/${id}/costing/send`)).status, 200);
    const audit = (await h.call('admin', 'GET', '/api/audit?action=card.done')).body;
    assert.ok(JSON.stringify(audit).includes('Sipho phoned it in'));
    // Workshop items use "Ready for collection" instead.
    const ws = (await h.call('office', 'POST', '/api/cards', { companyId: 'lanlink', kind: 'workshop', customerName: 'X', description: 'y', itemDescription: 'Router' })).body.id;
    assert.match((await h.call('office', 'POST', `/api/cards/${ws}/done`, {})).body.error, /Ready for collection/);
  });
});
