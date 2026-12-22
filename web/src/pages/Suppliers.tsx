import { useState } from 'react';
import { api, can } from '../api';
import { AddressFields, blankPlace, placeOf } from '../components/AddressFields';
import { usePoll } from '../usePoll';

export interface Supplier {
  id: string; name: string; contact_name: string | null; phone: string | null; email: string | null; address: string | null; notes: string | null; active: boolean; items_there: number;
  building: string | null; street_no: string | null; street: string | null; suburb: string | null; town: string | null; postal_code: string | null;
}
const blank = { id: '', name: '', contactName: '', phone: '', email: '', notes: '', place: blankPlace };

/** Suppliers that repair items. Their details fill in by themselves when something is sent out. */
export function Suppliers() {
  const { data, error, refresh } = usePoll(() => api<Supplier[]>('GET', '/api/suppliers?inactive=1'), [], 30000);
  const [f, setF] = useState<typeof blank | null>(null);
  const [err, setErr] = useState('');
  const manage = can('customers.edit') || can('workshop.manage');
  const set = (k: Exclude<keyof typeof blank, 'place'>) => (e: { target: { value: string } }) => setF({ ...f!, [k]: e.target.value });
  const open = (s: Supplier) => { setErr(''); setF({ id: s.id, name: s.name, contactName: s.contact_name ?? '', phone: s.phone ?? '', email: s.email ?? '', notes: s.notes ?? '', place: placeOf(s) }); };
  const run = async (fn: () => Promise<unknown>) => { setErr(''); try { await fn(); setF(null); refresh(); } catch (e) { setErr((e as Error).message); } };
  return (
    <main className="pad">
      <div className="bar"><h1>Suppliers</h1>{manage && <button className="pri" onClick={() => { setErr(''); setF(blank); }}>Add a supplier</button>}</div>
      <p className="mute small">Used by both companies. The address and telephone number are printed on delivery notes.</p>
      {(error || err) && <p className="err" role="alert">{err || error}</p>}
      {f && (
        <form className="panel" style={{ maxWidth: 760, marginBottom: 16 }} onSubmit={(e) => { e.preventDefault(); const { id, ...b } = f; run(() => (id ? api('PATCH', `/api/suppliers/${id}`, b) : api('POST', '/api/suppliers', b))); }}>
          <h2>{f.id ? 'Edit supplier' : 'Add a supplier'}</h2>
          <div className="grid2">
            <div><label htmlFor="sn">Name</label><input id="sn" value={f.name} onChange={set('name')} required autoFocus /></div>
            <div><label htmlFor="sp">Telephone</label><input id="sp" inputMode="tel" value={f.phone} onChange={set('phone')} /></div>
            <div><label htmlFor="sc">Contact person</label><input id="sc" value={f.contactName} onChange={set('contactName')} /></div>
            <div><label htmlFor="se">Email</label><input id="se" type="email" value={f.email} onChange={set('email')} /></div>
          </div>
          <AddressFields id="sa" value={f.place} onChange={(up) => setF((old) => old && { ...old, place: up(old.place) })} />
          <label htmlFor="so">Notes (not printed)</label><textarea id="so" rows={2} value={f.notes} onChange={set('notes')} />
          <div className="actions"><button className="pri">Save</button><button type="button" onClick={() => setF(null)}>Cancel</button></div>
        </form>
      )}
      <div className="scroll"><table>
        <thead><tr><th>Name</th><th>Contact</th><th>Address</th><th>Items there now</th>{manage && <th />}</tr></thead>
        <tbody>{(data ?? []).map((s) => (
          <tr key={s.id} className={s.active ? '' : 'mute'}>
            <td>{s.name}{!s.active && ' (removed)'}</td>
            <td>{[s.contact_name, s.phone].filter(Boolean).join(' · ') || <span className="err small">No telephone yet</span>}{s.email && <><br /><span className="small mute">{s.email}</span></>}</td>
            <td>{s.address || <span className="err small">No address yet</span>}</td><td>{s.items_there || ''}</td>
            {manage && <td className="nowrap"><button className="sm" onClick={() => open(s)}>Edit</button>{' '}
              <button className="sm" onClick={() => run(() => api('PATCH', `/api/suppliers/${s.id}`, { active: !s.active }))}>{s.active ? 'Remove' : 'Restore'}</button></td>}
          </tr>
        ))}</tbody>
      </table></div>
      {data && !data.length && <p className="mute">No suppliers yet. You can also type a new one when sending an item out; it is saved here.</p>}
    </main>
  );
}
