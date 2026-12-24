import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, test } from 'node:test';
import { setup } from './helpers.js';

const KEY = 'test-anthropic-key';
let h: Awaited<ReturnType<typeof setup>>;
let off: Awaited<ReturnType<typeof setup>>;
let cable: string;
before(async () => {
  [h, off] = await Promise.all([setup({ anthropicKey: KEY }), setup()]);
  await Promise.all([h.addUser('admin', 'admin'), h.addUser('office', 'office'), h.addUser('tech', 'tech'), off.addUser('admin', 'admin')]);
  await h.db.query(`INSERT INTO suppliers (name) VALUES ('Scoop Distribution')`);
  cable = (await h.call('admin', 'POST', '/api/stock/items', { name: 'Cat6 cable', code: 'CAB-6', unit: 'm' })).body.id;
});
after(() => Promise.all([h.teardown(), off.teardown()]));

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const asked: { url: string; headers: Headers; body: any }[] = [];
const answers = (status: number, body: unknown) => {
  asked.length = 0;
  globalThis.fetch = (async (url: any, init: any) => {
    asked.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-should-retry': 'false' } });
  }) as typeof fetch;
};
const says = (inv: object, stop = 'end_turn') => answers(200, {
  id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-6', stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
  content: [{ type: 'text', text: JSON.stringify({ isInvoice: true, supplier: null, number: null, date: null, lines: [], ...inv }) }],
});
const line = (description: string, quantity: number, more: object = {}) => ({ description, code: null, quantity, warrantyMonths: null, ...more });
const withPhoto = async (x = h) => {
  const inId = randomUUID();
  await x.call('admin', 'PUT', `/api/stock/photos/${randomUUID()}`, Buffer.from('89504e47', 'hex'), { 'content-type': 'image/png', 'x-in-id': inId });
  return inId;
};
const read = (inId: string, who = 'admin') => h.call(who, 'POST', '/api/stock/read-invoice', { inId });

test('without a key it is off and nothing is sent', async () => {
  says({});
  assert.deepEqual((await off.call('admin', 'GET', '/api/stock/read-invoice')).body, { on: false });
  assert.equal((await off.call('admin', 'POST', '/api/stock/read-invoice', { inId: await withPhoto(off) })).status, 400);
  assert.equal(asked.length, 0);
});

test('the photo is read, and matched with our supplier and items', async () => {
  says({ supplier: 'SCOOP DISTRIBUTION (PTY) LTD', number: ' INV-9 ', date: '2026-12-01', lines: [line('UTP cable solid 305m', 610, { code: 'cab-6' }), line('hAP ac2 router', 5, { warrantyMonths: 12 }), line('Returned', -1)] });
  const r = await read(await withPhoto());
  assert.deepEqual(r.body, { supplier: 'Scoop Distribution', reference: 'INV-9', invoiceDate: '2026-12-01', lines: [
    { name: 'UTP cable solid 305m', qty: 610, partId: cable, warrantyMonths: null }, { name: 'hAP ac2 router', qty: 5, partId: null, warrantyMonths: 12 },
  ] });
  assert.deepEqual(asked.map((a) => new URL(a.url).host), ['api.anthropic.com']);
  assert.equal(asked[0].headers.get('authorization'), `Bearer ${KEY}`);
  const sent = asked[0].body.messages[0].content;
  assert.deepEqual([sent.length, sent[0].source.media_type, sent[0].source.data], [2, 'image/png', Buffer.from('89504e47', 'hex').toString('base64')]);
  assert.ok(!JSON.stringify(asked[0].body).includes('Scoop'), 'our own lists stay here');
});

test('an item chosen once is matched on the next invoice, for that supplier only', async () => {
  const router = (await h.call('admin', 'POST', '/api/stock/items', { name: 'MikroTik hAP ac2' })).body.id;
  const inv = { supplier: 'Scoop Distribution', lines: [line('hAP  AC2 Router', 2)] };
  const receive = await h.call('admin', 'POST', '/api/stock/ins', { id: randomUUID(), supplierName: 'Scoop Distribution', lines: [{ partId: router, qty: 5, invoiceName: 'hAP ac2 router' }] });
  assert.equal(receive.status, 200);
  says(inv);
  assert.equal((await read(await withPhoto())).body.lines[0].partId, router);
  says({ ...inv, supplier: 'Someone Else' });
  assert.equal((await read(await withPhoto())).body.lines[0].partId, null);
});

test('a date that is not one is left empty, and a photo of something else is refused', async () => {
  says({ date: '2026-02-31' });
  assert.equal((await read(await withPhoto())).body.invoiceDate, null);
  says({ isInvoice: false });
  assert.equal((await read(await withPhoto())).status, 422);
});

test('failures say what to do, and never leak the key', async () => {
  for (const [status, match] of [[401, /check the key/], [500, /by hand/]] as const) {
    answers(status, { type: 'error', error: { type: 'x', message: `bad ${KEY}` } });
    const r = await read(await withPhoto());
    assert.equal(r.status, 502);
    assert.match(r.body.error, match);
    assert.ok(!r.body.error.includes(KEY));
  }
  says({ lines: [line('x', 1)] }, 'schema_enforcement_failed');
  assert.equal((await read(await withPhoto())).status, 502);
});

test('only with a photo, and only for people who may receive stock', async () => {
  says({});
  assert.equal((await read(randomUUID())).status, 400);
  const id = await withPhoto();
  for (const who of ['office', 'tech']) assert.equal((await read(id, who)).status, 403);
  assert.equal(asked.length, 0);
});
