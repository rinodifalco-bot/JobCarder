import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { setup } from './helpers.js';

let h: Awaited<ReturnType<typeof setup>>;
before(async () => {
  h = await setup();
  await h.addUser('admin', 'admin');
  await h.addUser('office', 'office');
});
after(() => h.teardown());

describe('dropdown lists', () => {
  test('lists come with sensible choices, and only settings people can change them', async () => {
    const lists = (await h.call('office', 'GET', '/api/lists')).body;
    assert.ok(lists.item_make.includes('MikroTik'));
    assert.ok(lists.condition.length > 3);
    assert.deepEqual(lists.repair_vendor, []);
    assert.equal((await h.call('office', 'POST', '/api/lists/repair_vendor', { value: 'Tech Repairs CPT' })).status, 403);

    const add = await h.call('admin', 'POST', '/api/lists/repair_vendor', { value: 'Tech Repairs CPT' });
    assert.equal(add.status, 200);
    assert.equal((await h.call('admin', 'POST', '/api/lists/repair_vendor', { value: 'tech repairs cpt' })).status, 409);
    assert.equal((await h.call('admin', 'POST', '/api/lists/not_a_list', { value: 'x' })).status, 400);
    assert.deepEqual((await h.call('office', 'GET', '/api/lists')).body.repair_vendor, ['Tech Repairs CPT']);

    await h.call('admin', 'PATCH', `/api/lists/items/${add.body.id}`, { active: false });
    assert.deepEqual((await h.call('office', 'GET', '/api/lists')).body.repair_vendor, []);
    // Adding it again brings the removed one back rather than making a duplicate
    assert.equal((await h.call('admin', 'POST', '/api/lists/repair_vendor', { value: 'Tech Repairs CPT' })).body.id, add.body.id);
    const log = (await h.call('admin', 'GET', '/api/audit?action=list.')).body.entries;
    assert.ok(log.some((e: any) => e.label === 'Tech Repairs CPT'));
  });
});

describe('choices for the other form fields', () => {
  test('every list except repair shops starts with choices', async () => {
    const lists = (await h.call('office', 'GET', '/api/lists')).body;
    for (const [name, values] of Object.entries<string[]>(lists)) if (name !== 'repair_vendor') assert.ok(values.length > 2, name);
    const manage = (await h.call('admin', 'GET', '/api/lists/manage')).body;
    assert.deepEqual(Object.keys(manage.lists).sort(), Object.keys(lists).sort());
  });

  test('models booked in before are offered once, with their make', async () => {
    for (const itemModel of ['hAP ax2', 'HAP AX2']) {
      await h.call('office', 'POST', '/api/cards', { companyId: 'lanlink', kind: 'workshop', customerName: 'Karoo', description: 'x', itemDescription: 'Router', itemMake: 'MikroTik', itemModel });
    }
    const models = (await h.call('office', 'GET', '/api/item-models')).body;
    assert.equal(models.length, 1);
    assert.equal(models[0].make, 'MikroTik');
    assert.equal(models[0].model.toLowerCase(), 'hap ax2');
  });
});

describe('warranty and booking-in photos', () => {
  test('warranty is kept on a booked-in item and can be changed later', async () => {
    const card = (await h.call('office', 'POST', '/api/cards', {
      companyId: 'lanlink', kind: 'workshop', customerName: 'Karoo Freight', description: 'No power', itemDescription: 'Router', itemMake: 'MikroTik',
      underWarranty: true, warrantyNotes: 'Bought from Miro, invoice 4471, 2 years',
    })).body;
    let d = (await h.call('office', 'GET', `/api/cards/${card.id}`)).body;
    assert.equal(d.under_warranty, true);
    assert.equal(d.warranty_notes, 'Bought from Miro, invoice 4471, 2 years');
    await h.call('office', 'PATCH', `/api/cards/${card.id}`, { underWarranty: false, warrantyNotes: 'Expired in March' });
    d = (await h.call('office', 'GET', `/api/cards/${card.id}`)).body;
    assert.equal(d.under_warranty, false);
    const onsite = (await h.call('office', 'POST', '/api/cards', { companyId: 'lanlink', customerName: 'Bayside', description: 'Point' })).body;
    assert.equal((await h.call('office', 'GET', `/api/cards/${onsite.id}`)).body.under_warranty, null);
  });

  test('the office can add condition photos when booking an item in', async () => {
    const card = (await h.call('office', 'POST', '/api/cards', { companyId: 'lanlink', kind: 'workshop', customerName: 'Karoo', description: 'Cracked', itemDescription: 'Laptop' })).body;
    const jpg = Buffer.from('ffd8ffe000104a464946', 'hex');
    const r = await h.call('office', 'PUT', `/api/sync/attachments/${randomUUID()}`, jpg, {
      'content-type': 'image/jpeg', 'x-job-id': card.id, 'x-kind': 'photo', 'x-tag': encodeURIComponent('Booked in'), 'x-taken-at': new Date().toISOString(),
    });
    assert.equal(r.status, 200);
    const d = (await h.call('office', 'GET', `/api/cards/${card.id}`)).body;
    assert.equal(d.attachments[0].tag, 'Booked in');
    const log = (await h.call('admin', 'GET', `/api/audit?action=card.photo`)).body.entries;
    assert.equal(log[0].label, d.job_no);
  });
});
