import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { setup } from './helpers.js';

let h: Awaited<ReturnType<typeof setup>>;
let cable: string; // counted by quantity
let router: string; // by serial number
before(async () => {
  h = await setup();
  await h.addUser('admin', 'admin');
  await h.addUser('sales', 'office');
  await h.addUser('thabo', 'tech');
  cable = (await ok('admin', 'POST', '/api/stock/items', { name: 'Cat6 cable', unit: 'm', shelf: 'A1' })).id;
  router = (await ok('admin', 'POST', '/api/stock/items', { name: 'hAP ac2', serialised: true, barcode: '0123456789012' })).id;
});
after(() => h.teardown());

async function ok(who: string, method: any, url: string, body?: unknown) {
  const r = await h.call(who, method, url, body);
  assert.equal(r.status, 200, `${method} ${url}: ${JSON.stringify(r.body)}`);
  return r.body;
}
async function refused(status: number, match: RegExp, who: string, method: any, url: string, body?: unknown) {
  const r = await h.call(who, method, url, body);
  assert.equal(r.status, status, JSON.stringify(r.body));
  assert.match(r.body.error, match);
}
const get = (id: string) => ok('sales', 'GET', `/api/stock/items/${id}`);
const onHand = async (id: string) => (await get(id)).on_hand;
const take = (lines: unknown[], more: object = {}) => ({ id: randomUUID(), destination: 'office', companyId: 'lanlink', lines, ...more });
const sale = (lines: unknown[], more: object = {}) => take(lines, { destination: 'sale', customerName: 'Karoo Freight', quoteNo: 'Q-77', ...more });
const outs = async (view: string, q = '') => ok('sales', 'GET', `/api/stock/outs?view=${view}&q=${q}`) as Promise<any[]>;
const newJob = async () => (await ok('sales', 'POST', '/api/cards', { companyId: 'goconnect', customerName: 'Vineyard', description: 'New point' })).id as string;
const jobParts = async (id: string) => (await ok('sales', 'GET', `/api/cards/${id}`)).parts.map((p: any) => [p.name, p.qty]);

describe('getting stock in', () => {
  test('only people with the stock permission may count, receive or add items', async () => {
    for (const who of ['sales', 'thabo']) {
      await refused(403, /./, who, 'POST', `/api/stock/items/${cable}/count`, { qty: 5 });
      await refused(403, /./, who, 'POST', '/api/stock/ins', { id: randomUUID(), lines: [{ partId: cable, qty: 5 }] });
      await refused(403, /./, who, 'POST', '/api/stock/items', { name: 'X' });
    }
  });

  test('barcodes: ours is made when there is none, and a maker code is found as 12 or 13 digits', async () => {
    const own = (await get(cable)).barcodes;
    assert.match(own[0].code, /^JC\d{6}$/);
    assert.equal((await ok('thabo', 'GET', `/api/stock/scan?code=${own[0].code.toLowerCase()}`)).item.id, cable);
    for (const c of ['0123456789012', '123456789012']) assert.equal((await ok('thabo', 'GET', `/api/stock/scan?code=${c}`)).item.id, router);
    await refused(409, /belongs to hAP ac2/, 'admin', 'POST', `/api/stock/items/${cable}/barcodes`, { code: '123456789012' });
    await refused(404, /not known/, 'thabo', 'GET', '/api/stock/scan?code=999');
  });

  test('a count sets the total, "more" adds another shelf, and receiving adds', async () => {
    assert.equal((await get(cable)).counted_at, null);
    await ok('admin', 'POST', `/api/stock/items/${cable}/count`, { qty: 100 });
    await ok('admin', 'POST', `/api/stock/items/${cable}/count`, { qty: 90 });
    await ok('admin', 'POST', `/api/stock/items/${cable}/count`, { qty: 10, more: true });
    assert.equal(await onHand(cable), 100);
    const body = { id: randomUUID(), supplierName: 'Cable World', reference: 'DN5', lines: [{ partId: cable, qty: 305 }] };
    const a = await ok('admin', 'POST', '/api/stock/ins', body);
    assert.deepEqual(await ok('admin', 'POST', '/api/stock/ins', body), a); // Save pressed twice
    assert.equal(await onHand(cable), 405);
  });

  test('serial numbers: needed, not twice, not the item barcode, and a count notices what is gone', async () => {
    const url = `/api/stock/items/${router}/count`;
    await refused(400, /Scan the serial/, 'admin', 'POST', url, { qty: 3 });
    await refused(400, /barcode of an item/, 'admin', 'POST', url, { serials: ['0123456789012'] });
    await ok('admin', 'POST', url, { serials: ['sn1', 'SN2', 'SN3'] });
    await refused(400, /already in stock/, 'admin', 'POST', '/api/stock/ins', { id: randomUUID(), lines: [{ partId: router, serials: ['SN1'] }] });
    assert.equal(await onHand(router), 3); // the refused receipt left nothing behind
    await ok('admin', 'POST', url, { serials: ['SN1', 'SN2'] });
    assert.deepEqual((await get(router)).serials, [{ serial: 'SN1', status: 'in' }, { serial: 'SN2', status: 'in' }, { serial: 'SN3', status: 'missing' }]);
    assert.equal(await onHand(router), 2);
    await ok('admin', 'POST', url, { serials: ['SN3'], more: true });
    assert.equal(await onHand(router), 3);
  });
});

describe('taking stock out and bringing it back', () => {
  test('a sale needs a customer and a quote or file number, and stays on the list until invoiced', async () => {
    const line = [{ partId: cable, qty: 5 }];
    await refused(400, /quote number or a file number/, 'sales', 'POST', '/api/stock/outs', sale(line, { quoteNo: ' ' }));
    await refused(400, /customer/, 'sales', 'POST', '/api/stock/outs', sale(line, { customerName: '' }));
    await refused(400, /LAN Link or Go Connect/, 'sales', 'POST', '/api/stock/outs', sale(line, { companyId: undefined }));
    const body = sale(line);
    const s = await ok('sales', 'POST', '/api/stock/outs', body);
    assert.equal((await ok('sales', 'POST', '/api/stock/outs', body)).refNo, s.refNo); // pressed twice
    assert.equal(await onHand(cable), 400);
    assert.deepEqual((await outs('uninvoiced')).map((o) => [o.ref_no, o.quote_no, o.taken_by_name]), [[s.refNo, 'Q-77', 'Sales']]);
    await refused(403, /./, 'thabo', 'POST', `/api/stock/outs/${s.id}/invoice`, { invoiceNo: 'INV1' });
    await ok('sales', 'POST', `/api/stock/outs/${s.id}/invoice`, { invoiceNo: 'INV1' });
    assert.equal((await outs('uninvoiced')).length, 0);
    const lineId = (await outs('all', s.refNo))[0].lines[0].id;
    assert.match((await ok('sales', 'POST', `/api/stock/outs/${s.id}/return`, { lines: [{ lineId, qty: 5 }] })).warning, /invoice INV1/);
  });

  test('a sale that all came back needs no invoice, and no more than was taken can come back', async () => {
    const s = await ok('sales', 'POST', '/api/stock/outs', sale([{ partId: cable, qty: 10 }], { quoteNo: '', fileNo: 'F9' }));
    const lineId = (await outs('open', 'F9'))[0].lines[0].id;
    await ok('thabo', 'POST', `/api/stock/outs/${s.id}/return`, { lines: [{ lineId, qty: 4 }] });
    await refused(400, /Only 6/, 'thabo', 'POST', `/api/stock/outs/${s.id}/return`, { lines: [{ lineId, qty: 7 }] });
    assert.equal((await outs('uninvoiced')).length, 1);
    await ok('thabo', 'POST', `/api/stock/outs/${s.id}/return`, { lines: [{ lineId, qty: 6 }] });
    assert.equal((await outs('uninvoiced')).length, 0);
    assert.equal(await onHand(cable), 405);
  });

  test('for a job: it lands on the job card, comes off when returned, and the office cannot just delete it', async () => {
    const jobId = await newJob();
    const s = await ok('thabo', 'POST', '/api/stock/outs', take([{ partId: cable, qty: 30 }, { partId: router, serials: ['SN1'] }], { destination: 'job', jobId, companyId: 'lanlink' }));
    assert.deepEqual((await jobParts(jobId)).sort(), [['Cat6 cable', 30], ['hAP ac2', 1]]);
    const o = (await outs('open', s.refNo))[0];
    assert.equal(o.company_id, 'goconnect'); // the job decides who pays
    const [c, r] = ['Cat6 cable', 'hAP ac2'].map((n) => o.lines.find((l: any) => l.name === n));
    assert.deepEqual(r.serials, ['SN1']);
    const row = (await ok('sales', 'GET', `/api/cards/${jobId}`)).parts[0].id;
    await refused(400, new RegExp(s.refNo), 'sales', 'DELETE', `/api/cards/${jobId}/parts/${row}`);
    await refused(400, /not out on/, 'thabo', 'POST', `/api/stock/outs/${s.id}/return`, { lines: [{ lineId: r.id, serials: ['SN2'] }] });
    await ok('thabo', 'POST', `/api/stock/outs/${s.id}/return`, { lines: [{ lineId: c.id, qty: 12.5 }, { lineId: r.id, serials: ['SN1'] }] });
    assert.deepEqual(await jobParts(jobId), [['Cat6 cable', 17.5]]);
    assert.equal(await onHand(router), 3);
    assert.equal(await onHand(cable), 387.5);
  });

  test('not for a cancelled job or one that is with accounts', async () => {
    const line = [{ partId: cable, qty: 1 }];
    const a = await newJob();
    await h.db.query(`UPDATE job_cards SET accounting_status = 'sent' WHERE id = $1`, [a]);
    await refused(400, /with accounts/, 'thabo', 'POST', '/api/stock/outs', take(line, { destination: 'job', jobId: a }));
    const b = await newJob();
    await ok('sales', 'POST', `/api/cards/${b}/cancel`, {});
    await refused(400, /cancelled/, 'thabo', 'POST', '/api/stock/outs', take(line, { destination: 'job', jobId: b }));
  });

  test('a serial number that is out cannot be taken, counted or received again', async () => {
    const s = await ok('thabo', 'POST', '/api/stock/outs', take([{ partId: router, serials: ['SN2'] }], { destination: 'vehicle', forUser: h.users.thabo.id }));
    const again = new RegExp(`already out on ${s.refNo}`);
    await refused(400, again, 'sales', 'POST', '/api/stock/outs', sale([{ partId: router, serials: ['SN2'] }]));
    await refused(400, again, 'admin', 'POST', `/api/stock/items/${router}/count`, { serials: ['SN2'] });
    const scan = await ok('sales', 'GET', '/api/stock/scan?code=sn2');
    assert.deepEqual([scan.item.id, scan.status, scan.refNo], [router, 'out', s.refNo]);
    assert.deepEqual((await outs('vehicles')).map((o) => o.for_name), ['Thabo']);
    assert.equal((await outs('open', 'SN2')).length, 1);
    await refused(400, /whose vehicle/, 'sales', 'POST', '/api/stock/outs', take([{ partId: cable, qty: 1 }], { destination: 'vehicle', forUser: h.users.sales.id }));
  });

  test('taking more than the books say goes through and asks for a count', async () => {
    const id = (await ok('admin', 'POST', '/api/stock/items', { name: 'Faceplate' })).id;
    await ok('admin', 'POST', `/api/stock/items/${id}/count`, { qty: 2 });
    await ok('admin', 'PATCH', `/api/stock/items/${id}`, { shelf: 'B2', minQty: 2, serialised: false });
    assert.deepEqual((await ok('sales', 'GET', '/api/stock/items?show=low')).map((i: any) => i.name), ['Faceplate']);
    assert.equal((await ok('sales', 'GET', '/api/stock/items?show=check')).length, 0);
    await ok('sales', 'POST', '/api/stock/outs', take([{ partId: id, qty: 3 }]));
    assert.deepEqual((await ok('sales', 'GET', '/api/stock/items?show=check')).map((i: any) => [i.name, i.on_hand]), [['Faceplate', -1]]);
  });

  test('two people taking and counting at the same time lose nothing', async () => {
    const start = await onHand(cable);
    await Promise.all(Array.from({ length: 8 }, (_, i) => ok(i % 2 ? 'sales' : 'thabo', 'POST', '/api/stock/outs', take([{ partId: cable, qty: 1 }]))));
    assert.equal(await onHand(cable), start - 8);
    const same = sale([{ partId: router, serials: ['SN3'] }]);
    const r = await Promise.all([same, { ...same, id: randomUUID() }].map((b) => h.call('sales', 'POST', '/api/stock/outs', b)));
    assert.deepEqual(r.map((x) => x.status).sort(), [200, 400]);
  });

  test('history cannot be changed, and the audit log names the items', async () => {
    await assert.rejects(h.db.query('DELETE FROM stock_moves'), /append-only/);
    const log = (await ok('admin', 'GET', '/api/audit?action=stock.take')).entries;
    assert.ok(log.some((e: any) => e.summary === 'Took stock out for a job' && /Cat6 cable x30; hAP ac2 x1 \(SN1\)/.test(e.changes.lines.to) && /^ST-/.test(e.label)));
  });
});

describe('the storeroom computer', () => {
  test('anyone with a PIN signs in, and that sign-in only works for stock', async () => {
    const { benchToken } = await ok('admin', 'POST', '/api/benches', { name: 'Storeroom', kind: 'storeroom' });
    for (const [who, pin] of [['admin', '7391'], ['sales', '4821']]) await ok('admin', 'PUT', `/api/users/${h.users[who].id}/pin`, { pin });
    const at = async (method: any, url: string, headers: Record<string, string>, payload?: any) => {
      const r = await h.app.inject({ method, url, headers, payload });
      return { status: r.statusCode, body: r.json() };
    };
    const people = (await at('GET', '/api/bench/people', { 'x-bench-token': benchToken })).body;
    assert.equal(people.bench.kind, 'storeroom');
    assert.deepEqual(people.people.map((p: any) => p.name), ['Admin', 'Sales']);
    const login = async (who: string, pin: string) => (await at('POST', '/api/bench/login', { 'x-bench-token': benchToken }, { userId: h.users[who].id, pin })).body;
    const boss = await login('admin', '7391');
    assert.equal(boss.user.manage, true);
    assert.equal((await login('sales', '4821')).user.manage, false);
    const auth = { authorization: `Bearer ${boss.token}` };
    assert.equal((await at('GET', '/api/stock/items', auth)).status, 200);
    for (const url of ['/api/users', '/api/cards', '/api/audit', '/api/me']) assert.equal((await at('GET', url, auth)).status, 403, url);
    assert.equal((await at('POST', '/api/sync', auth, {})).status, 403);
  });
});
