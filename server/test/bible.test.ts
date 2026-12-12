import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { setup } from './helpers.js';
import { toTsQuery } from '../src/bible.js';

let h: Awaited<ReturnType<typeof setup>>;
before(async () => {
  h = await setup();
  await h.addUser('office', 'office');
  await h.addUser('sipho', 'tech', ['lanlink']);
});
after(() => h.teardown());

async function repair(item: { make: string; model: string; type: string }, fault: string, found?: string, fix?: string) {
  const id = (await h.call('office', 'POST', '/api/cards', {
    companyId: 'lanlink', kind: 'workshop', customerName: 'Karoo Freight', description: fault, itemDescription: item.type, itemMake: item.make, itemModel: item.model,
  })).body.id;
  const r = await h.call('office', 'POST', `/api/cards/${id}/workshop`, { status: 'ready', ...(found ? { faultFound: found } : {}), ...(fix ? { resolution: fix } : {}) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return id;
}

describe('workshop bible', () => {
  test('search text is made safe', () => {
    assert.equal(toTsQuery("Mikrotik no-power ' & | !"), 'mikrotik:* & no:* & power:*');
    assert.equal(toTsQuery('!!!'), null);
  });

  test('past fixes can be found by make, model and fault words, with fixes first', async () => {
    const hap = { make: 'MikroTik', model: 'hAP ac2', type: 'Router' };
    const fixed = await repair(hap, 'No power, no lights', 'DC jack cracked on the board', 'Replaced DC jack');
    await repair(hap, 'Keeps rebooting'); // no fix recorded
    await repair({ make: 'Dell', model: 'Latitude 5420', type: 'Laptop' }, 'Will not charge', 'Charging port loose', 'Replaced charging port');
    const open = (await h.call('office', 'POST', '/api/cards', { companyId: 'lanlink', kind: 'workshop', customerName: 'X', description: 'No power', itemMake: 'MikroTik', itemDescription: 'Router' })).body.id;

    let r = (await h.call('office', 'GET', '/api/bible?q=mikro%20power')).body;
    assert.equal(r.length, 1);
    assert.equal(r[0].id, fixed);
    assert.equal(r[0].resolution, 'Replaced DC jack');

    r = (await h.call('office', 'GET', '/api/bible?make=mikrotik')).body;
    assert.equal(r.length, 2);
    assert.equal(r[0].id, fixed); // the one with a fix comes first
    assert.ok(!r.some((x: any) => x.id === open)); // unfinished jobs aren't in the bible

    r = (await h.call('office', 'GET', '/api/bible?q=charging')).body;
    assert.equal(r[0].item_make, 'Dell');

    // Technicians can look things up too (for the phone app)
    assert.equal((await h.call('sipho', 'GET', '/api/bible?q=jack')).body.length, 1);
  });

  test('a new booking shows similar past faults', async () => {
    const id = (await h.call('office', 'POST', '/api/cards', {
      companyId: 'lanlink', kind: 'workshop', customerName: 'Bayside', description: 'Router has no power at all', itemDescription: 'Router', itemMake: 'MikroTik', itemModel: 'hAP ac2',
    })).body.id;
    const s = (await h.call('office', 'GET', `/api/cards/${id}/similar`)).body;
    assert.ok(s.length >= 1);
    assert.equal(s[0].resolution, 'Replaced DC jack');
    assert.ok(!s.some((x: any) => x.id === id));
  });

  test('the fix can be added or edited on the card later', async () => {
    const id = await repair({ make: 'Ubiquiti', model: 'LiteBeam 5AC', type: 'Radio / wireless link' }, 'Link drops');
    await h.call('office', 'PATCH', `/api/cards/${id}`, { faultFound: 'Water in the RJ45 port', resolution: 'Dried, new boot and grease' });
    const r = (await h.call('office', 'GET', '/api/bible?q=water')).body;
    assert.equal(r[0].id, id);
  });
});
