import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { setup } from './helpers.js';

let h: Awaited<ReturnType<typeof setup>>;
let cable: string;
let router: string;
before(async () => {
  h = await setup();
  await h.addUser('admin', 'admin');
  await h.addUser('sales', 'office');
  await h.addUser('viewer', 'office');
  await h.addUser('thabo', 'tech');
  await h.db.query(`UPDATE users SET permissions = '{}' WHERE id = $1`, [h.users.viewer.id]);
  cable = (await ok('admin', 'POST', '/api/stock/items', { name: 'Cable', unit: 'm' })).id;
  router = (await ok('admin', 'POST', '/api/stock/items', { name: 'Router', serialised: true })).id;
});
after(() => h.teardown());

const ok = async (who: string, method: any, url: string, body?: unknown) => {
  const r = await h.call(who, method, url, body);
  assert.equal(r.status, 200, `${method} ${url}: ${JSON.stringify(r.body)}`);
  return r.body;
};
const PNG = Buffer.from('89504e47', 'hex');
const photo = (who: string, id: string, inId: string, type = 'image/png') => h.call(who, 'PUT', `/api/stock/photos/${id}`, PNG, { 'content-type': type, 'x-in-id': inId });
const receive = (lines: object[], more: object = {}) => ok('admin', 'POST', '/api/stock/ins', { id: randomUUID(), supplierName: 'Scoop', lines, ...more });
const origin = (who: string, item: string, serial?: string) => ok(who, 'GET', `/api/stock/items/${item}/origin${serial ? `?serial=${serial}` : ''}`);

test('a serial number leads back to its own invoice, warranty, notes and photo', async () => {
  const [id, pic] = [randomUUID(), randomUUID()];
  assert.equal((await photo('admin', pic, id)).body.result, 'stored', 'sent before the receipt is saved');
  assert.equal((await photo('admin', pic, id)).body.result, 'duplicate');
  await receive([{ partId: router, serials: ['r1', 'r2'], warrantyMonths: 24, note: 'Register online first' }, { partId: cable, qty: 305 }], { id, reference: 'INV-7', invoiceDate: '2026-08-31', note: 'Paid cash' });
  await receive([{ partId: router, serials: ['R3'], warrantyMonths: 0 }], { reference: 'INV-8' });

  const one = await origin('admin', router, 'r2');
  assert.deepEqual(one.ins.map((i: any) => [i.supplier_name, i.reference, i.invoice_date, i.warranty_months, i.warranty_until, i.note, i.in_note, i.photos]),
    [['Scoop', 'INV-7', '2026-08-31', 24, '2028-08-31', 'Register online first', 'Paid cash', [pic]]]);
  assert.equal(one.out, null);
  assert.deepEqual((await origin('admin', router)).ins.map((i: any) => i.reference), ['INV-8', 'INV-7']);
  assert.equal((await ok('admin', 'GET', `/api/stock/items/${router}`)).warranty_months, 0, 'offered the next time');
  assert.equal((await ok('admin', 'GET', `/api/stock/items/${cable}`)).warranty_months, null);

  const sale = { id: randomUUID(), destination: 'sale', companyId: 'lanlink', customerName: 'Karoo Freight', quoteNo: 'Q-1', lines: [{ partId: router, serials: ['R2'] }] };
  await ok('sales', 'POST', '/api/stock/outs', sale);
  const sold = await origin('thabo', router, 'R2');
  assert.deepEqual([sold.out.customer_name, sold.out.quote_no, sold.ins[0].reference], ['Karoo Freight', 'Q-1', 'INV-7']);
  assert.deepEqual(sold.ins[0].photos, [], 'technicians do not see what we paid');
});

test('the warranty runs from the invoice date, else the day it came in, and month ends are right', async () => {
  const until = async (months: number | null, invoiceDate?: string) => {
    const s = randomUUID().toUpperCase();
    await receive([{ partId: router, serials: [s], warrantyMonths: months }], { invoiceDate });
    return (await origin('admin', router, s)).ins[0].warranty_until;
  };
  assert.equal(await until(6, '2026-08-31'), '2027-02-28');
  assert.equal(await until(null, '2026-08-31'), null);
  assert.equal(await until(1200, '2026-08-31'), null, 'lifetime has no end');
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(new Date());
  assert.equal((await until(12)).slice(0, 4), String(Number(day.slice(0, 4)) + 1));
  assert.equal((await h.call('admin', 'POST', '/api/stock/ins', { id: randomUUID(), invoiceDate: '2026-02-30', lines: [{ partId: cable, qty: 1 }] })).status, 400);
});

test('invoices are found by number, item, note or serial number, and mistakes can be put right', async () => {
  const find = (q: string) => ok('sales', 'GET', `/api/stock/ins?q=${encodeURIComponent(q)}`) as Promise<any[]>;
  for (const q of ['inv-7', 'register online', 'r1']) assert.deepEqual((await find(q)).map((i) => i.reference), ['INV-7'], q);
  const i = (await find('INV-7'))[0];
  const lines = i.lines.map((l: any) => ({ id: l.id, warrantyMonths: l.name === 'Cable' ? 12 : l.warranty_months, note: l.note }));
  const body = { supplierName: 'Scoop', reference: 'INV-70', invoiceDate: '2026-09-01', note: null, lines };
  assert.equal((await h.call('sales', 'PATCH', `/api/stock/ins/${i.id}`, body)).status, 403);
  await ok('admin', 'PATCH', `/api/stock/ins/${i.id}`, body);
  const now = (await find('INV-70'))[0];
  assert.deepEqual([now.invoice_date, now.note, now.lines.map((l: any) => [l.name, l.warranty_until, l.note])], ['2026-09-01', null, [['Cable', '2027-09-01', null], ['Router', '2028-09-01', 'Register online first']]]);
  const other = (await find('INV-8'))[0];
  assert.equal((await h.call('admin', 'PATCH', `/api/stock/ins/${other.id}`, body)).status, 400, 'lines of another invoice');
});

test('photos: only for people who may see prices, and fixed once the receipt is saved', async () => {
  const [id, a, b] = [randomUUID(), randomUUID(), randomUUID()];
  for (const who of ['thabo', 'sales']) assert.equal((await photo(who, a, id)).status, 403);
  assert.equal((await photo('admin', a, id, 'text/html')).status, 415);
  await photo('admin', a, id);
  await photo('admin', b, id);
  await ok('admin', 'DELETE', `/api/stock/photos/${a}`);
  assert.deepEqual(await fs.readdir(path.join(h.dataDir, 'files', 'stock', id)), [`${b}.png`]);
  await receive([{ partId: cable, qty: 1 }], { id });
  assert.equal((await h.call('admin', 'DELETE', `/api/stock/photos/${b}`)).status, 409);
  const status = async (who: string, url: string) => (await h.call(who, 'GET', url)).status;
  assert.deepEqual([await status('sales', `/api/stock/photos/${b}`), await status('thabo', `/api/stock/photos/${b}`), await status('viewer', `/api/stock/photos/${b}`), await status('viewer', '/api/stock/ins'), await status('admin', `/api/stock/photos/${a}`)], [200, 403, 403, 403, 404]);
});

test('booking-in: a serial number tells whether we sold it and whether the warranty still runs', async () => {
  const check = async (s: string, who = 'sales') => h.call(who, 'GET', `/api/stock/serials/${s}`);
  await receive([{ partId: router, serials: ['BK1', 'BK2'], warrantyMonths: 24, note: 'Swap at the counter' }], { reference: 'INV-90', invoiceDate: '2026-11-30' });
  const sale = await ok('sales', 'POST', '/api/stock/outs', { id: randomUUID(), destination: 'sale', companyId: 'goconnect', customerName: 'Vineyard', quoteNo: 'Q-90', lines: [{ partId: router, serials: ['BK1'] }] });
  const [sold] = (await check('bk1')).body;
  assert.deepEqual([sold.name, sold.status, sold.ref_no, sold.company_id, sold.customer_name, sold.supplier_name, sold.reference, sold.warranty_months, sold.warranty_until, sold.note],
    ['Router', 'out', sale.refNo, 'goconnect', 'Vineyard', 'Scoop', 'INV-90', 24, '2028-11-30', 'Swap at the counter']);
  const [here] = (await check('BK2')).body;
  assert.deepEqual([here.status, here.ref_no], ['in', null]);
  await ok('admin', 'POST', `/api/stock/items/${router}/count`, { serials: ['COUNTED'], more: true });
  assert.deepEqual((await check('COUNTED')).body.map((x: any) => [x.supplier_name, x.warranty_months]), [[null, null]]);
  assert.deepEqual((await check('NOPE')).body, []);
  assert.equal((await check('BK1', 'thabo')).status, 403);
});
