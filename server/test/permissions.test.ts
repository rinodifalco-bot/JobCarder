import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { FakePhone, setup } from './helpers.js';

let h: Awaited<ReturnType<typeof setup>>;
before(async () => {
  h = await setup();
  await h.addUser('admin', 'admin');
  await h.addUser('office', 'office');
  await h.addUser('capturer', 'office');
  await h.addUser('sipho', 'tech', ['lanlink']);
  await h.call('admin', 'PATCH', `/api/users/${h.users.capturer.id}`, { title: 'Capturer', permissions: ['cards.create', 'cards.edit'] });
});
after(() => h.teardown());

const newCard = (extra: object = {}) => ({ companyId: 'lanlink', customerName: 'Bayside Dental', description: 'Replace switch', ...extra });

describe('permissions', () => {
  test('each person only gets what is ticked for them', async () => {
    const me = (await h.call('capturer', 'GET', '/api/me')).body;
    assert.deepEqual(me.permissions.sort(), ['cards.create', 'cards.edit']);
    const job = (await h.call('capturer', 'POST', '/api/cards', newCard())).body;
    assert.ok(job.id);
    assert.equal((await h.call('capturer', 'PATCH', `/api/cards/${job.id}`, { description: 'Replace 24-port switch' })).status, 200);
    assert.equal((await h.call('capturer', 'POST', `/api/cards/${job.id}/cancel`, {})).status, 403);
    assert.equal((await h.call('capturer', 'POST', '/api/customers', { companyId: 'lanlink', name: 'X' })).status, 403);
    assert.equal((await h.call('capturer', 'GET', '/api/reports/summary')).status, 403);
    assert.equal((await h.call('capturer', 'GET', '/api/audit')).status, 403);
    // Viewing is always allowed for office people
    assert.equal((await h.call('capturer', 'GET', `/api/cards/${job.id}`)).status, 200);
  });

  test('office defaults: no delete, settings, people or audit; admins can do everything', async () => {
    const job = (await h.call('office', 'POST', '/api/cards', newCard())).body;
    assert.equal((await h.call('office', 'DELETE', `/api/cards/${job.id}`)).status, 403);
    assert.equal((await h.call('office', 'PATCH', '/api/companies/lanlink', { phone: '021' })).status, 403);
    assert.equal((await h.call('office', 'POST', '/api/users', { name: 'A', email: 'a@x.co', role: 'office', password: 'password123', companies: ['lanlink'] })).status, 403);
    assert.equal((await h.call('office', 'GET', '/api/audit')).status, 403);
    assert.equal((await h.call('admin', 'GET', '/api/audit')).status, 200);
    // Technicians can't use the office API at all
    assert.equal((await h.call('sipho', 'GET', '/api/cards')).status, 403);
  });

  test('a change to permissions applies straight away, without signing in again', async () => {
    await h.call('admin', 'PATCH', `/api/users/${h.users.office.id}`, { permissions: ['cards.create', 'audit.view'] });
    assert.equal((await h.call('office', 'GET', '/api/audit')).status, 200);
    await h.call('admin', 'PATCH', `/api/users/${h.users.office.id}`, { permissions: null }); // back to role defaults
    assert.equal((await h.call('office', 'GET', '/api/audit')).status, 403);
  });

  test('the last administrator cannot be disabled, and nobody can disable themselves', async () => {
    assert.equal((await h.call('admin', 'PATCH', `/api/users/${h.users.admin.id}`, { active: false })).status, 400);
    await h.call('admin', 'PATCH', `/api/users/${h.users.office.id}`, { permissions: ['users.manage'] });
    const r = await h.call('office', 'PATCH', `/api/users/${h.users.admin.id}`, { role: 'office' });
    assert.equal(r.status, 403);
    await h.call('admin', 'PATCH', `/api/users/${h.users.office.id}`, { permissions: null });
  });
});

describe('deleting job cards', () => {
  test('a deleted card disappears from lists and the phone, and can be restored', async () => {
    const job = (await h.call('admin', 'POST', '/api/cards', newCard({ assignedTo: h.users.sipho.id, send: true }))).body;
    const phone = new FakePhone(h.call, 'sipho');
    await phone.sync();
    assert.ok(phone.cards.has(job.id));

    assert.equal((await h.call('admin', 'DELETE', `/api/cards/${job.id}`, { reason: 'Duplicate' })).status, 200);
    const list = (await h.call('admin', 'GET', '/api/cards?status=all')).body;
    assert.ok(!list.some((c: any) => c.id === job.id));
    await phone.sync();
    assert.ok(!phone.cards.has(job.id));
    assert.equal((await h.call('admin', 'PATCH', `/api/cards/${job.id}`, { description: 'x' })).status, 400);
    const deleted = (await h.call('admin', 'GET', '/api/cards-deleted')).body;
    assert.equal(deleted[0].id, job.id);
    assert.equal(deleted[0].deleted_by_name, 'Admin');

    assert.equal((await h.call('admin', 'POST', `/api/cards/${job.id}/restore`, {})).status, 200);
    await phone.sync();
    assert.ok(phone.cards.has(job.id));
  });
});

describe('audit log', () => {
  test('edits are logged with the wording before and after', async () => {
    const job = (await h.call('office', 'POST', '/api/cards', newCard({ description: 'Install 4 points' }))).body;
    await h.call('office', 'PATCH', `/api/cards/${job.id}`, { description: 'Install 6 points', priority: 'high' });
    const log = (await h.call('admin', 'GET', `/api/audit?entity=job_card&entityId=${job.id}`)).body.entries;
    const edit = log.find((e: any) => e.action === 'card.edit');
    assert.equal(edit.user_name, 'Office');
    assert.match(edit.label, /^LL-/);
    assert.deepEqual(edit.changes.description, { from: 'Install 4 points', to: 'Install 6 points' });
    assert.deepEqual(edit.changes.priority, { from: 'normal', to: 'high' });
    await h.call('office', 'PATCH', `/api/cards/${job.id}`, { assignedTo: h.users.sipho.id });
    const log2 = (await h.call('admin', 'GET', `/api/audit?entity=job_card&entityId=${job.id}&action=card.edit`)).body.entries;
    assert.deepEqual(log2[0].changes.assigned_to, { from: null, to: 'Sipho' });
    const create = log.find((e: any) => e.action === 'card.create');
    assert.equal(create.changes.description.to, 'Install 4 points');
  });

  test('deletes, refused attempts and sign-ins are logged; passwords never are', async () => {
    const job = (await h.call('admin', 'POST', '/api/cards', newCard())).body;
    await h.call('office', 'DELETE', `/api/cards/${job.id}`);
    await h.call('admin', 'DELETE', `/api/cards/${job.id}`, { reason: 'Customer cancelled by phone' });
    await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'office@test.local', password: 'wrong-password' } });
    await h.call('admin', 'POST', '/api/users', { name: 'Thandi', email: 'thandi@test.local', role: 'office', password: 'secret-pass-99', companies: ['lanlink'] });

    const all = (await h.call('admin', 'GET', '/api/audit?limit=200')).body.entries;
    const del = all.find((e: any) => e.action === 'card.delete' && e.status === 200 && e.entity_id === job.id);
    assert.equal(del.user_name, 'Admin');
    assert.equal(del.changes.reason.to, 'Customer cancelled by phone');
    assert.ok(del.changes.deleted_at.to);
    const tried = all.find((e: any) => e.action === 'card.delete' && e.status === 403 && e.entity_id === job.id);
    assert.equal(tried.user_name, 'Office');
    assert.match(tried.summary, /^Tried: Deleted job card/);
    assert.ok(all.some((e: any) => e.action === 'login.failed' && e.label === 'office@test.local'));
    assert.ok(all.some((e: any) => e.action === 'login' && e.user_name === 'Office'));
    assert.ok(!JSON.stringify(all).includes('secret-pass-99'));
    const search = (await h.call('admin', 'GET', '/api/audit?q=thandi')).body.entries;
    assert.equal(search[0].action, 'user.create');
  });

  test('the log cannot be changed or deleted', async () => {
    await assert.rejects(h.db.query('DELETE FROM audit_log'), /append-only/);
    await assert.rejects(h.db.query(`UPDATE audit_log SET summary = 'nothing happened'`), /append-only/);
  });
});
