import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { FakePhone, setup } from './helpers.js';

let h: Awaited<ReturnType<typeof setup>>;
before(async () => {
  h = await setup();
  await h.addUser('office', 'office');
  await h.addUser('admin', 'admin');
  await h.addUser('sipho', 'tech', ['lanlink']);
});
after(() => h.teardown());

describe('customers and sites', () => {
  test('a new customer with an address gets a main site, and more sites and contacts can be added', async () => {
    const c = (await h.call('office', 'POST', '/api/customers', { companyId: 'lanlink', name: 'Bayside Dental', address: '14 Marine Dr', contactName: 'Nadia', phone: '021 555 0141' })).body;
    await h.call('office', 'POST', `/api/customers/${c.id}/sites`, { name: 'Branch: Bellville', address: '2 Voortrekker Rd' });
    await h.call('office', 'POST', `/api/customers/${c.id}/contacts`, { name: 'Accounts', role: 'Accounts', email: 'acc@example.com' });
    const d = (await h.call('office', 'GET', `/api/customers/${c.id}`)).body;
    assert.deepEqual(d.sites.map((s: any) => s.name).sort(), ['Branch: Bellville', 'Main site']);
    assert.equal(d.contacts.length, 1);

    const site = d.sites.find((s: any) => s.name === 'Branch: Bellville');
    await h.call('office', 'PATCH', `/api/sites/${site.id}`, { active: false });
    const list = (await h.call('office', 'GET', '/api/customers?q=bayside')).body;
    assert.equal(list[0].site_count, 1);
  });

  test('a job card can be linked to a site and shows in the customer history', async () => {
    const c = (await h.call('office', 'POST', '/api/customers', { companyId: 'lanlink', name: 'Karoo Freight', address: 'Unit 7' })).body;
    const site = (await h.call('office', 'GET', `/api/customers/${c.id}`)).body.sites[0];
    const job = (await h.call('office', 'POST', '/api/cards', { companyId: 'lanlink', customerId: c.id, siteId: site.id, customerName: c.name, siteAddress: site.address, description: 'Switch' })).body;
    const d = (await h.call('office', 'GET', `/api/customers/${c.id}`)).body;
    assert.equal(d.jobs[0].id, job.id);
    assert.equal((await h.call('office', 'GET', `/api/cards/${job.id}`)).body.site_id, site.id);
  });
});

describe('parts catalogue and kits', () => {
  test('parts and kits can be set up, and a kit adds all its parts to a job card', async () => {
    const cable = (await h.call('office', 'POST', '/api/parts', { code: 'CAT6-305', name: 'Cat6 UTP cable', unit: 'm', category: 'Cable', sellPrice: 12.5 })).body;
    const jack = (await h.call('office', 'POST', '/api/parts', { code: 'KJ6', name: 'Cat6 keystone jack', unit: 'each' })).body;
    const dup = await h.call('office', 'POST', '/api/parts', { code: 'cat6-305', name: 'Duplicate' });
    assert.equal(dup.status, 409);
    const kit = (await h.call('office', 'POST', '/api/kits', { name: 'Network point', items: [{ partId: cable.id, qty: 30 }, { partId: jack.id, qty: 2 }] })).body;
    const kits = (await h.call('office', 'GET', '/api/kits')).body;
    assert.equal(kits.find((k: any) => k.id === kit.id).items.length, 2);

    const job = (await h.call('office', 'POST', '/api/cards', { companyId: 'lanlink', customerName: 'X', description: 'Y', assignedTo: h.users.sipho.id, send: true })).body;
    const phone = new FakePhone(h.call, 'sipho');
    await phone.syncAll();
    const r = await h.call('office', 'POST', `/api/cards/${job.id}/parts`, { kitId: kit.id });
    assert.equal(r.body.added, 2);
    await h.call('office', 'POST', `/api/cards/${job.id}/parts`, { name: 'Cable ties', qty: 10 });
    await phone.syncAll();
    assert.equal(phone.cards.get(job.id).parts.length, 3, 'office parts reach the phone');

    const d = (await h.call('office', 'GET', `/api/cards/${job.id}`)).body;
    const ties = d.parts.find((p: any) => p.name === 'Cable ties');
    await h.call('office', 'DELETE', `/api/cards/${job.id}/parts/${ties.id}`);
    await phone.syncAll();
    assert.equal(phone.cards.get(job.id).parts.length, 2, 'removal reaches the phone');
  });
});

describe('office notes and edits', () => {
  test('an office note and an edit reach the technician', async () => {
    const job = (await h.call('office', 'POST', '/api/cards', { companyId: 'lanlink', customerName: 'X', description: 'Y', assignedTo: h.users.sipho.id, send: true })).body;
    const phone = new FakePhone(h.call, 'sipho');
    await phone.syncAll();
    await h.call('office', 'POST', `/api/cards/${job.id}/notes`, { body: 'Gate code is with reception', internal: true });
    await h.call('office', 'PATCH', `/api/cards/${job.id}`, { priority: 'urgent', siteAddress: 'New address' });
    await phone.syncAll();
    const c = phone.cards.get(job.id);
    assert.equal(c.notes[0].body, 'Gate code is with reception');
    assert.equal(c.notes[0].internal, true);
    assert.equal(c.priority, 'urgent');
    assert.equal(c.siteAddress, 'New address');
  });
});

describe('job types', () => {
  test('admins can add job types, office staff cannot', async () => {
    assert.equal((await h.call('office', 'POST', '/api/job-types', { name: 'Solar backup' })).status, 403);
    assert.equal((await h.call('admin', 'POST', '/api/job-types', { name: 'Solar backup' })).status, 200);
    const types = (await h.call('office', 'GET', '/api/job-types')).body;
    assert.ok(types.some((t: any) => t.name === 'Solar backup'));
  });
});
