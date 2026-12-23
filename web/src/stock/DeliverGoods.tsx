import { useEffect, useState } from 'react';
import { api } from '../api';
import { PersonOptions, type Person } from '../components/DeliveryList';
import { DropInput } from '../components/Dropdown';
import { localToIso } from '../format';
import type { Out } from './common';

interface Customer {
  contact_name: string | null; phone: string | null; address: string | null;
  sites: { name: string; address: string | null; contact_name: string | null; contact_phone: string | null; active: boolean }[];
  contacts: { name: string; phone: string | null; active: boolean }[];
}

/** Delivery note for a sale: where it goes and who takes it. With a driver it goes to their phone, where the customer signs. */
export function DeliverGoods({ o, onDone, onClose }: { o: Out; onDone: () => void; onClose: () => void }) {
  const [c, setC] = useState<Customer | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [f, setF] = useState({ address: '', contactName: '', contactPhone: '', assignedTo: '', due: '', note: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const sites = (c?.sites ?? []).filter((s) => s.active && s.address);
  const contacts = (c?.contacts ?? []).filter((x) => x.active);
  useEffect(() => {
    api<Person[]>('GET', '/api/users').then(setPeople, (e) => setErr(e.message));
    if (o.customer_id) api<Customer>('GET', `/api/customers/${o.customer_id}`).then((x) => {
      setC(x);
      const only = x.sites.filter((s) => s.active && s.address);
      const site = only.length === 1 ? only[0] : null; // with more than one, somebody has to choose
      setF((v) => ({ ...v, address: v.address || site?.address || (only.length ? '' : x.address ?? ''), contactName: v.contactName || site?.contact_name || x.contact_name || '', contactPhone: v.contactPhone || site?.contact_phone || x.phone || '' }));
    }, () => {});
  }, []);
  return (
    <form className="sub" onSubmit={async (e) => {
      e.preventDefault(); setErr(''); setBusy(true);
      try {
        const r = await api<{ id: string }>('POST', `/api/stock/outs/${o.id}/delivery`, { address: f.address, contactName: f.contactName, contactPhone: f.contactPhone, assignedTo: f.assignedTo || null, dueAt: localToIso(f.due), note: f.note });
        if (f.assignedTo) onDone(); else location.hash = `#/delivery/${r.id}`; // on paper: straight to the printer
      } catch (x) { setErr((x as Error).message); setBusy(false); }
    }}>
      <h4>Deliver to {o.customer_name}</h4>
      <label htmlFor="ga">Address</label>
      <DropInput id="ga" required value={f.address} placeholder={sites.length > 1 ? 'Choose a site or type an address' : 'Type the address'} options={sites.map((s) => ({ value: s.address!, hint: s.name }))}
        onChange={(v) => { const s = sites.find((x) => x.address === v); setF({ ...f, address: v, ...(s?.contact_name ? { contactName: s.contact_name } : {}), ...(s?.contact_phone ? { contactPhone: s.contact_phone } : {}) }); }} />
      <div className="grid2">
        <div><label htmlFor="gc">Ask for</label><DropInput id="gc" value={f.contactName} options={contacts.map((x) => ({ value: x.name, hint: x.phone }))} onChange={(v) => { const x = contacts.find((y) => y.name === v); setF({ ...f, contactName: v, ...(x?.phone ? { contactPhone: x.phone } : {}) }); }} /></div>
        <div><label htmlFor="gp">Telephone</label><input id="gp" inputMode="tel" value={f.contactPhone} onChange={set('contactPhone')} /></div>
        <div><label htmlFor="gw">Who takes it</label><select id="gw" value={f.assignedTo} onChange={set('assignedTo')}><PersonOptions people={people} companyId={o.company_id} /></select></div>
        <div><label htmlFor="gd">Deliver by</label><input id="gd" type="datetime-local" value={f.due} onChange={set('due')} /></div>
      </div>
      <label htmlFor="gn">Instructions (optional, printed on the note)</label><input id="gn" value={f.note} onChange={set('note')} />
      {err && <p className="err" role="alert">{err}</p>}
      <div className="actions"><button className="pri sm" disabled={busy}>{f.assignedTo ? "Send to the driver's phone" : 'Make the note and print it'}</button><button type="button" className="sm" onClick={onClose}>Cancel</button></div>
    </form>
  );
}
