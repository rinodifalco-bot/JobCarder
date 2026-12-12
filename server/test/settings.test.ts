import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setup } from './helpers.js';

let h: Awaited<ReturnType<typeof setup>>;
before(async () => {
  h = await setup();
  await h.addUser('office', 'office');
  await h.addUser('admin', 'admin');
});
after(() => h.teardown());

test('admins can set company details, office staff cannot', async () => {
  assert.equal((await h.call('office', 'PATCH', '/api/companies/lanlink', { phone: '021 555 0100' })).status, 403);
  const r = await h.call('admin', 'PATCH', '/api/companies/lanlink', { address: '1 Main Rd', vatNumber: '4123456789', cardTerms: 'Thank you.' });
  assert.equal(r.status, 200);
  const co = (await h.call('office', 'GET', '/api/companies')).body.find((c: any) => c.id === 'lanlink');
  assert.equal(co.vat_number, '4123456789');
  assert.equal(co.has_logo, false);
});

test('the next job number can carry on from the old system but never clash', async () => {
  assert.equal((await h.call('admin', 'PATCH', '/api/companies/goconnect', { nextJobNo: 5200 })).status, 200);
  const job = (await h.call('office', 'POST', '/api/cards', { companyId: 'goconnect', customerName: 'X', description: 'Y' })).body;
  assert.equal((await h.call('office', 'GET', `/api/cards/${job.id}`)).body.job_no, 'GC-5200');
  const clash = await h.call('admin', 'PATCH', '/api/companies/goconnect', { nextJobNo: 5100 });
  assert.equal(clash.status, 400);
});

test('a logo can be uploaded and fetched', async () => {
  const png = Buffer.from('89504e470d0a1a0a0000', 'hex');
  const up = await h.call('admin', 'PUT', '/api/companies/lanlink/logo', png, { 'content-type': 'image/png' });
  assert.equal(up.status, 200);
  const res = await h.app.inject({ method: 'GET', url: '/api/companies/lanlink/logo' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'image/png');
});
