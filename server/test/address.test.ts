import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, test } from 'node:test';
import { setup } from './helpers.js';

const KEY = 'test-google-key';
let h: Awaited<ReturnType<typeof setup>>;
let off: Awaited<ReturnType<typeof setup>>;
before(async () => {
  [h, off] = await Promise.all([setup({ googleMapsKey: KEY }), setup()]);
  await Promise.all([h.addUser('office', 'office'), h.addUser('tech', 'tech'), off.addUser('office', 'office')]);
});
after(() => Promise.all([h.teardown(), off.teardown()]));

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const asked: { url: string; init: any }[] = [];
const googleSays = (status: number, body: unknown) => {
  asked.length = 0;
  globalThis.fetch = (async (url: any, init: any) => { asked.push({ url: String(url), init }); return new Response(JSON.stringify(body), { status }); }) as typeof fetch;
};
const session = randomUUID();

test('without a key the lookup is off and nothing is sent to Google', async () => {
  googleSays(200, {});
  assert.deepEqual((await off.call('office', 'GET', '/api/address')).body, { lookup: false });
  assert.equal((await off.call('office', 'GET', `/api/address/search?q=voortrekker&session=${session}`)).status, 400);
  assert.equal(asked.length, 0);
});

test('typing gives suggestions, and the key stays on the server', async () => {
  googleSays(200, { suggestions: [
    { placePrediction: { placeId: 'ChIJ_abc-1', text: { text: '12 Voortrekker Road, Bellville' }, structuredFormat: { mainText: { text: '12 Voortrekker Road' }, secondaryText: { text: 'Bellville, South Africa' } } } },
    { queryPrediction: { text: { text: 'voortrekker' } } },
  ] });
  const r = await h.call('office', 'GET', `/api/address/search?q=${encodeURIComponent('12 voor')}&session=${session}`);
  assert.deepEqual(r.body, [{ id: 'ChIJ_abc-1', main: '12 Voortrekker Road', rest: 'Bellville, South Africa' }]);
  assert.deepEqual(JSON.parse(asked[0].init.body), { input: '12 voor', includedRegionCodes: ['za'], languageCode: 'en', sessionToken: session });
  assert.equal(asked[0].init.headers['x-goog-api-key'], KEY);
  assert.ok(!asked[0].url.includes(KEY));
  assert.equal((await h.call('tech', 'GET', `/api/address/search?q=voortrekker&session=${session}`)).status, 403);
  googleSays(200, {});
  assert.deepEqual((await h.call('office', 'GET', `/api/address/search?q=zzzz&session=${session}`)).body, []);
});

test('a chosen address comes back in parts', async () => {
  const c = (longText: string, ...types: string[]) => ({ longText, types });
  googleSays(200, { addressComponents: [
    c('4', 'subpremise'), c('12', 'street_number'), c('Voortrekker Road', 'route'), c('Oakdale', 'sublocality_level_1', 'sublocality', 'political'),
    c('Bellville', 'locality', 'political'), c('City of Cape Town', 'administrative_area_level_2'), c('South Africa', 'country'), c('7530', 'postal_code'),
  ] });
  const r = await h.call('office', 'GET', `/api/address/place/ChIJ_abc-1?session=${session}`);
  assert.deepEqual(r.body, { building: 'Unit 4', streetNo: '12', street: 'Voortrekker Road', suburb: 'Oakdale', town: 'Bellville', postalCode: '7530' });
  assert.equal(asked[0].init.headers['x-goog-fieldmask'], 'addressComponents');
  assert.ok(asked[0].url.endsWith(`/places/ChIJ_abc-1?languageCode=en&sessionToken=${session}`));
  assert.notEqual((await h.call('office', 'GET', `/api/address/place/${encodeURIComponent('../x?y')}?session=${session}`)).status, 200);
});

test('when Google refuses or is unreachable, the office is told to type the address', async () => {
  googleSays(400, { error: { message: 'API key not valid' } });
  const r = await h.call('office', 'GET', `/api/address/search?q=voortrekker&session=${session}`);
  assert.equal(r.status, 502);
  assert.match(r.body.error, /Type the address/);
  globalThis.fetch = (async () => { throw new Error('offline'); }) as typeof fetch;
  assert.equal((await h.call('office', 'GET', `/api/address/search?q=voortrekker&session=${session}`)).status, 502);
});
