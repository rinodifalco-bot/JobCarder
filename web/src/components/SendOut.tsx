import { useEffect, useState } from 'react';
import { api, type Me } from '../api';
import { localToIso, today } from '../format';
import type { Supplier } from '../pages/Suppliers';
import { AddressFields, blankPlace, placeOf } from './AddressFields';
import { PersonOptions, type Person } from './DeliveryList';
import { Combo, MultiCombo, useLists } from './Pick';

interface Item {
  id: string; company_id: string; description: string; fault_found: string | null; repair_vendor: string | null; vendor_ref: string | null;
  item_accessories: string | null; item_condition: string | null;
}

/** Send an item to a supplier, or have it collected. Makes the delivery note and puts it on the driver's phone. */
export function SendOut({ c, type, me, people, onDone, onClose }: { c: Item; type: 'deliver' | 'collect'; me: Me; people: Person[]; onDone: (id: string, person: string | null) => void; onClose: () => void }) {
  const deliver = type === 'deliver';
  const L = useLists();
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [s, setS] = useState({ name: c.repair_vendor ?? '', contactName: '', phone: '', place: blankPlace });
  const [f, setF] = useState({
    assignedTo: '', requestedBy: me.id, due: '', dueBack: '', followUp: '', vendorRef: c.vendor_ref ?? '', note: '', accessories: c.item_accessories ?? '', condition: c.item_condition ?? '',
    description: deliver ? [c.description, c.fault_found && `Found so far: ${c.fault_found}`].filter(Boolean).join('\n') : 'Collect the repaired item. Check that everything that went along comes back.',
  });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const known = (name: string, list = suppliers) => list.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
  const pick = (name: string, list = suppliers) => {
    const x = known(name, list);
    setS((old) => {
      if (x) return { name, contactName: x.contact_name ?? '', phone: x.phone ?? '', place: placeOf(x) };
      // Typing over a saved supplier must not leave the old one's address behind.
      return known(old.name, list) ? { name, contactName: '', phone: '', place: blankPlace } : { ...old, name };
    });
  };
  useEffect(() => { api<Supplier[]>('GET', '/api/suppliers').then((x) => { setSuppliers(x); if (c.repair_vendor) pick(c.repair_vendor, x); }, (e) => setErr(e.message)); }, []);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const setSup = (k: 'contactName' | 'phone') => (e: { target: { value: string } }) => setS({ ...s, [k]: e.target.value });
  const person = people.find((p) => p.id === f.assignedTo)?.name ?? null;

  return (
    <form className="sub" onSubmit={async (e) => {
      e.preventDefault(); setErr(''); setBusy(true);
      try {
        const r = await api<{ id: string }>('POST', `/api/cards/${c.id}/deliveries`, {
          type, supplier: s, assignedTo: f.assignedTo || null, requestedBy: f.requestedBy || null, dueAt: localToIso(f.due), ...(deliver ? { dueBack: f.dueBack || null, followUp: f.followUp || null } : {}), description: f.description,
          accessories: f.accessories, condition: f.condition, vendorRef: f.vendorRef, note: f.note,
        });
        onDone(r.id, person);
      } catch (x) { setErr((x as Error).message); setBusy(false); }
    }}>
      <h4>{deliver ? 'Send out for repair' : 'Collect from the supplier'}</h4>
      <div className="grid2">
        <Combo id="wv" label="Supplier" placeholder="Choose or type a new one" value={s.name} onChange={pick} options={suppliers.map((x) => ({ value: x.name, hint: x.phone }))} required />
        <div><label htmlFor="wsp">Supplier's telephone</label><input id="wsp" inputMode="tel" value={s.phone} onChange={setSup('phone')} required /></div>
        <div><label htmlFor="wsc">Contact person</label><input id="wsc" value={s.contactName} onChange={setSup('contactName')} /></div>
      </div>
      <AddressFields id="wsa" value={s.place} onChange={(up) => setS((old) => ({ ...old, place: up(old.place) }))} required />
      <p className="small mute">{s.name.trim() && !known(s.name) ? 'New supplier: saved for next time.' : 'Changes here are for this note. Change the saved details under Contacts & parts > Suppliers.'}</p>
      <div className="grid2">
        <div><label htmlFor="wda">{deliver ? 'Who takes it' : 'Who collects it'}</label>
          <select id="wda" value={f.assignedTo} onChange={set('assignedTo')}><PersonOptions people={people} companyId={c.company_id} /></select></div>
        <div><label htmlFor="wdr">Requested by</label>
          <select id="wdr" value={f.requestedBy} onChange={set('requestedBy')}>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
        <div><label htmlFor="wdd">{deliver ? 'Deliver by' : 'Collect by'}</label><input id="wdd" type="datetime-local" value={f.due} onChange={set('due')} /></div>
        <div><label htmlFor="wr">Supplier's reference / RMA</label><input id="wr" value={f.vendorRef} onChange={set('vendorRef')} /></div>
        {deliver && <div><label htmlFor="web">Expected back from the supplier</label><input id="web" type="date" min={today()} value={f.dueBack} onChange={set('dueBack')} /></div>}
        {deliver && <div><label htmlFor="wfu">Ask for an update on (empty = in 3 working days)</label><input id="wfu" type="date" min={today()} value={f.followUp} onChange={set('followUp')} /></div>}
      </div>
      <label htmlFor="wdi">{deliver ? 'Fault, and what the supplier must do' : 'Instructions'}</label>
      <textarea id="wdi" rows={3} value={f.description} onChange={set('description')} required />
      <MultiCombo id="wdc" label={deliver ? 'Existing damage, printed on the note' : 'Damage it had when it was sent'} placeholder="e.g. Scratched, cracked screen" value={f.condition} onChange={(v) => setF({ ...f, condition: v })} options={L.condition ?? []} />
      <MultiCombo id="wdx" label={deliver ? 'Accessories going along' : 'Accessories to bring back'} placeholder="Tick or type" value={f.accessories} onChange={(v) => setF({ ...f, accessories: v })} options={L.accessory ?? []} />
      {deliver && <><label htmlFor="wn">Internal note (not printed)</label><input id="wn" value={f.note} onChange={set('note')} /></>}
      {err && <p className="err" role="alert">{err}</p>}
      <div className="actions"><button className="pri sm" disabled={busy}>{deliver ? 'Send out and print the note' : 'Arrange the collection'}</button><button type="button" className="sm" onClick={onClose}>Cancel</button></div>
    </form>
  );
}
