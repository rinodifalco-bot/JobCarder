import { useState } from 'react';
import { api, can } from '../api';
import type { CatalogPart } from '../components/PartPicker';
import { Combo, useLists } from '../components/Pick';
import { usePoll } from '../usePoll';

interface Part extends CatalogPart { cost_price: number | null; sell_price: number | null }
interface Kit { id: string; name: string; description: string | null; active: boolean; items: { partId: string; name: string; unit: string | null; qty: number }[] }

const blank = { code: '', name: '', category: '', unit: '', costPrice: '', sellPrice: '' };

export function Parts() {
  const [q, setQ] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const { data: parts, refresh } = usePoll(() => api<Part[]>('GET', `/api/parts?q=${encodeURIComponent(q)}${showInactive ? '&inactive=1' : ''}`), [q, showInactive], 60000);
  const { data: kits, refresh: refreshKits } = usePoll(() => api<Kit[]>('GET', '/api/kits'), [], 60000);
  const [f, setF] = useState<typeof blank & { id?: string }>(blank);
  const [err, setErr] = useState('');
  const [kit, setKit] = useState<{ id?: string; name: string; description: string; items: { partId: string; qty: number }[] } | null>(null);
  const num = (s: string) => (s.trim() === '' ? null : Number(s));
  const set = (k: keyof typeof blank) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const allParts = parts ?? [];
  const L = useLists();
  const choices = (list: string, used: (string | null)[]) => [...new Set([...(L[list] ?? []), ...used.filter((x): x is string => !!x)])];

  return (
    <main className="pad parts">
      <h1>Parts and job kits</h1>
      <p className="mute">The catalogue technicians and the office pick from. Prices are stored for the future accounting link and aren't shown to technicians.</p>
      <div className="split">
        <section>
          <div className="bar">
            <input type="search" aria-label="Search parts" placeholder="Search name, code or category" value={q} onChange={(e) => setQ(e.target.value)} />
            <label className="check"><input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show removed</label>
          </div>
          <div className="scroll"><table>
            <thead><tr><th>Part</th><th>Category</th><th>Unit</th><th>Sell</th><th /></tr></thead>
            <tbody>{allParts.map((p) => (
              <tr key={p.id} className={p.active ? '' : 'mute'}>
                <td>{p.name}{p.code && <><br /><span className="mute small">{p.code}</span></>}</td><td>{p.category}</td><td>{p.unit}</td>
                <td>{p.sell_price != null ? `R ${p.sell_price.toFixed(2)}` : ''}</td>
                <td className="nowrap">{can('parts.edit') && <>
                  <button className="sm" onClick={() => setF({ id: p.id, code: p.code ?? '', name: p.name, category: p.category ?? '', unit: p.unit ?? '', costPrice: p.cost_price?.toString() ?? '', sellPrice: p.sell_price?.toString() ?? '' })}>Edit</button>{' '}
                  <button className="sm" onClick={async () => { await api('PATCH', `/api/parts/${p.id}`, { active: !p.active }); refresh(); }}>{p.active ? 'Remove' : 'Restore'}</button></>}
                </td>
              </tr>
            ))}</tbody>
          </table></div>
          {parts && !allParts.length && <p className="mute">No parts yet. Add your common stock items on the right.</p>}
        </section>
        <section>
          {can('parts.edit') && <form className="panel" onSubmit={async (e) => {
            e.preventDefault(); setErr('');
            const body = { code: f.code, name: f.name, category: f.category, unit: f.unit, costPrice: num(f.costPrice), sellPrice: num(f.sellPrice) };
            try { if (f.id) await api('PATCH', `/api/parts/${f.id}`, body); else await api('POST', '/api/parts', body); setF(blank); refresh(); refreshKits(); }
            catch (x) { setErr((x as Error).message); }
          }}>
            <h2>{f.id ? 'Edit part' : 'Add a part'}</h2>
            <div className="grid2">
              <div><label htmlFor="pn">Name</label><input id="pn" value={f.name} onChange={set('name')} required /></div>
              <div><label htmlFor="pc">Code</label><input id="pc" value={f.code} onChange={set('code')} /></div>
              <Combo id="pcat" label="Category" value={f.category} onChange={(v) => setF({ ...f, category: v })} options={choices('part_category', allParts.map((p) => p.category))} />
              <Combo id="pu" label="Unit" placeholder="each, m, box" value={f.unit} onChange={(v) => setF({ ...f, unit: v })} options={choices('part_unit', allParts.map((p) => p.unit))} />
              <div><label htmlFor="pcp">Cost price (R)</label><input id="pcp" type="number" step="0.01" min="0" value={f.costPrice} onChange={set('costPrice')} /></div>
              <div><label htmlFor="psp">Sell price (R)</label><input id="psp" type="number" step="0.01" min="0" value={f.sellPrice} onChange={set('sellPrice')} /></div>
            </div>
            {err && <p className="err">{err}</p>}
            <div className="actions"><button className="pri">{f.id ? 'Save part' : 'Add part'}</button>{f.id && <button type="button" onClick={() => setF(blank)}>Cancel</button>}</div>
          </form>}

          <div className="panel" style={{ marginTop: 16 }}>
            <h2>Job kits</h2>
            <p className="mute small">A kit adds a set of parts in one go, e.g. everything for one network point.</p>
            <ul className="cards">{(kits ?? []).map((k) => (
              <li key={k.id} className={k.active ? '' : 'mute'}><b>{k.name}</b>{!k.active && ' (removed)'}<br />
                <span className="small">{k.items.map((i) => `${i.name} x${i.qty}${i.unit ? ' ' + i.unit : ''}`).join(', ')}</span>
                {can('parts.edit') && <div className="actions"><button className="sm" onClick={() => setKit({ id: k.id, name: k.name, description: k.description ?? '', items: k.items.map((i) => ({ partId: i.partId, qty: i.qty })) })}>Edit</button>
                  <button className="sm" onClick={async () => { await api('PATCH', `/api/kits/${k.id}`, { active: !k.active }); refreshKits(); }}>{k.active ? 'Remove' : 'Restore'}</button></div>}</li>
            ))}</ul>
            {kit ? (
              <form className="sub" onSubmit={async (e) => {
                e.preventDefault(); setErr('');
                const items = kit.items.filter((i) => i.partId && i.qty > 0);
                try { if (kit.id) await api('PATCH', `/api/kits/${kit.id}`, { name: kit.name, description: kit.description, items }); else await api('POST', '/api/kits', { name: kit.name, description: kit.description, items }); setKit(null); refreshKits(); }
                catch (x) { setErr((x as Error).message); }
              }}>
                <label htmlFor="kn">Kit name</label><input id="kn" value={kit.name} onChange={(e) => setKit({ ...kit, name: e.target.value })} required />
                {kit.items.map((it, i) => (
                  <div className="row2" key={i}>
                    <select aria-label="Part" value={it.partId} onChange={(e) => setKit({ ...kit, items: kit.items.map((x, j) => (j === i ? { ...x, partId: e.target.value } : x)) })}>
                      <option value="">Choose a part…</option>{allParts.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                    <input aria-label="Quantity" className="qty" type="number" min="0.01" step="any" value={it.qty} onChange={(e) => setKit({ ...kit, items: kit.items.map((x, j) => (j === i ? { ...x, qty: Number(e.target.value) } : x)) })} />
                    <button type="button" className="sm" onClick={() => setKit({ ...kit, items: kit.items.filter((_, j) => j !== i) })}>Remove</button>
                  </div>
                ))}
                <div className="actions">
                  <button type="button" className="sm" onClick={() => setKit({ ...kit, items: [...kit.items, { partId: '', qty: 1 }] })}>Add a line</button>
                  <button className="pri sm">Save kit</button><button type="button" className="sm" onClick={() => setKit(null)}>Cancel</button>
                </div>
              </form>
            ) : can('parts.edit') && <button className="sm" disabled={!allParts.length} onClick={() => setKit({ name: '', description: '', items: [{ partId: '', qty: 1 }] })}>New kit</button>}
          </div>
        </section>
      </div>
    </main>
  );
}
