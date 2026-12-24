import { useEffect, useRef, useState } from 'react';
import { api, can, uploadPhoto } from '../api';
import { PhotoButtons } from '../components/PhotoButtons';
import { Combo, MultiCombo, TextPick, useLists, useModels, Warranty } from '../components/Pick';
import { CameraScan } from '../stock/Camera';
import { SerialCheck, type Known } from '../stock/SerialCheck';
import type { CompanyFilter } from '../App';
import { companyShort, dayhm, isoToLocal, localToIso } from '../format';
import { usePoll } from '../usePoll';
import type { CardRow } from './Jobs';

export const WS_LABEL: Record<string, string> = {
  booked_in: 'Booked in', diagnosing: 'Diagnosing', awaiting_parts: 'Waiting for parts', in_repair: 'In repair',
  sent_out: 'Sent out for repair', back_from_vendor: 'Back from supplier', ready: 'Ready for collection', collected: 'Collected',
};
const COLS: [string, string, string[]][] = [
  ['in', 'Booked in', ['booked_in']],
  ['repair', 'In repair', ['diagnosing', 'awaiting_parts', 'in_repair', 'back_from_vendor']],
  ['out', 'At a supplier', ['sent_out']],
  ['ready', 'Ready for collection', ['ready']],
];

type Row = CardRow & { workshop_status: string; item_make: string | null; item_model: string | null; item_description: string | null; repair_vendor: string | null; booked_in_at: string | null; under_warranty: boolean | null };

export function Workshop({ co }: { co: CompanyFilter }) {
  const [q, setQ] = useState('');
  const [booking, setBooking] = useState(false);
  const params = new URLSearchParams({ kind: 'workshop', status: 'open', ...(co !== 'all' ? { companyId: co } : {}) });
  const { data } = usePoll(() => api<Row[]>('GET', `/api/cards?${params}`), [co]);
  const rows = (data ?? []).filter((c) => !q || `${c.job_no} ${c.customer_name} ${c.item_make ?? ''} ${c.item_model ?? ''}`.toLowerCase().includes(q.toLowerCase()));
  const item = (c: Row) => [c.item_make, c.item_model].filter(Boolean).join(' ') || c.item_description || 'Item';

  return (
    <main className="pad workshop">
      <div className="dhead">
        <h1>Workshop</h1>
        <div className="bar" style={{ margin: 0, flex: '1 1 400px' }}>
          <input type="search" aria-label="Search or scan a label" placeholder="Search, or scan a label" value={q} autoFocus
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={async (e) => {
              // A barcode scanner types the job number and presses Enter: jump straight to that job.
              if (e.key !== 'Enter' || !q.trim()) return;
              const found = await api<CardRow[]>('GET', `/api/cards?status=all&q=${encodeURIComponent(q.trim())}`);
              const exact = found.find((c) => c.job_no.toLowerCase() === q.trim().toLowerCase());
              if (exact) location.hash = `#/jobs/${exact.id}`;
            }} />
          {can('cards.create') && <button className="pri" onClick={() => setBooking(true)}>Book in an item</button>}
          <a className="btn" href="#/bench" title="The screen for the shared workshop PC or tablet">Open bench screen</a>
        </div>
      </div>
      <div className="board">
        {COLS.map(([k, title, sts]) => {
          const list = rows.filter((c) => sts.includes(c.workshop_status));
          return (
            <section key={k} className="col">
              <h2>{title}<span>{list.length}</span></h2>
              {list.map((c) => (
                <a key={c.id} href={`#/jobs/${c.id}`} className="dcard">
                  <b>{c.job_no}</b> <span className={`chip ${c.company_id}`}>{companyShort(c.company_id)}</span>{c.under_warranty && <> <span className="chip wty">Warranty</span></>}<br />
                  {c.customer_name}<br /><span className="mute small">{item(c)} · in {dayhm(c.booked_in_at)}</span>
                  {sts.length > 1 || c.workshop_status === 'sent_out' ? <span className="small block">{WS_LABEL[c.workshop_status]}{c.repair_vendor && c.workshop_status === 'sent_out' ? `: ${c.repair_vendor}` : ''}</span> : null}
                  {c.rag !== 'green' && <span className={`why ${c.rag}`}>{c.reason}</span>}
                </a>
              ))}
              {!list.length && <p className="mute">Nothing here.</p>}
            </section>
          );
        })}
      </div>
      {booking && <BookIn defaultCompany={co === 'all' ? 'lanlink' : co} onClose={() => setBooking(false)} onSaved={(id) => { location.hash = `#/label/${id}`; }} />}
    </main>
  );
}

interface Customer { id: string; name: string; contact_name: string | null; phone: string | null; email: string | null }

function BookIn({ defaultCompany, onClose, onSaved }: { defaultCompany: string; onClose: () => void; onSaved: (id: string) => void }) {
  const dlg = useRef<HTMLDialogElement>(null);
  const due = new Date(Date.now() + 3 * 86400000);
  due.setHours(16, 0, 0, 0);
  const [f, setF] = useState({
    companyId: defaultCompany, customerName: '', customerId: null as string | null, contactName: '', contactPhone: '', contactEmail: '', itemDescription: '', itemMake: '',
    itemModel: '', itemSerial: '', itemAccessories: '', itemCondition: '', itemPassword: '', description: '', dueAt: isoToLocal(due.toISOString()),
    underWarranty: null as boolean | null, warrantyNotes: '',
  });
  const L = useLists();
  const [photos, setPhotos] = useState<File[]>([]);
  const [thumbs, setThumbs] = useState<string[]>([]);
  useEffect(() => { const u = photos.map((p) => URL.createObjectURL(p)); setThumbs(u); return () => u.forEach(URL.revokeObjectURL); }, [photos]);
  const [status, setStatus] = useState('');
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [contacts, setContacts] = useState<{ id: string; name: string; phone: string | null; active: boolean }[]>([]);
  const models = useModels(f.itemMake);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  useEffect(() => { dlg.current?.showModal(); }, []);
  useEffect(() => {
    const t = setTimeout(() => { api<Customer[]>('GET', `/api/customers?companyId=${f.companyId}&q=${encodeURIComponent(f.customerId ? '' : f.customerName.trim())}`).then(setCustomers); }, 250);
    return () => clearTimeout(t);
  }, [f.customerId ? '' : f.customerName, f.companyId]);
  useEffect(() => {
    if (!f.customerId) { setContacts([]); return; }
    api<{ contacts: typeof contacts }>('GET', `/api/customers/${f.customerId}`).then((c) => setContacts(c.contacts.filter((x) => x.active)));
  }, [f.customerId]);
  const pick = (name: string) => {
    const c = customers.find((x) => x.name === name);
    setF(c ? { ...f, customerName: c.name, customerId: c.id, contactName: c.contact_name ?? f.contactName, contactPhone: c.phone ?? f.contactPhone, contactEmail: c.email ?? f.contactEmail } : { ...f, customerName: name, customerId: null });
  };
  // What the serial number told us is filled in, unless somebody already filled in something else.
  const filled = useRef<Known>({ name: '', underWarranty: null, warrantyNotes: '' });
  const known = (k: Known | null) => {
    const was = filled.current;
    const now = filled.current = k ?? { name: '', underWarranty: null, warrantyNotes: '' };
    setF((x) => ({
      ...x,
      ...(!x.itemDescription || x.itemDescription === was.name ? { itemDescription: now.name } : {}),
      ...(x.underWarranty === was.underWarranty && x.warrantyNotes === was.warrantyNotes ? { underWarranty: now.underWarranty, warrantyNotes: now.warrantyNotes } : {}),
    }));
  };
  return (
    <dialog ref={dlg} onClose={onClose} className="form">
      <form onSubmit={async (e) => {
        e.preventDefault(); setErr(''); setBusy(true);
        try {
          let customerId = f.customerId;
          if (!customerId) customerId = (await api<{ id: string }>('POST', '/api/customers', { companyId: f.companyId, name: f.customerName.trim(), contactName: f.contactName || null, phone: f.contactPhone || null, email: f.contactEmail.trim() || null })).id;
          const r = await api<{ id: string }>('POST', '/api/cards', {
            companyId: f.companyId, kind: 'workshop', jobType: 'Workshop repair', customerId, customerName: f.customerName.trim(), contactName: f.contactName || null,
            contactPhone: f.contactPhone || null, contactEmail: f.contactEmail.trim() || null, description: f.description.trim(), dueAt: localToIso(f.dueAt), itemDescription: f.itemDescription || null,
            itemMake: f.itemMake || null, itemModel: f.itemModel || null, itemSerial: f.itemSerial || null, itemAccessories: f.itemAccessories || null,
            itemCondition: f.itemCondition || null, itemPassword: f.itemPassword || null, underWarranty: f.underWarranty, warrantyNotes: f.warrantyNotes || null,
          });
          let failed = 0;
          for (let i = 0; i < photos.length; i++) {
            setStatus(`Uploading photo ${i + 1} of ${photos.length}…`);
            await uploadPhoto(r.id, photos[i], 'Booked in').catch(() => { failed++; });
          }
          if (failed) window.alert(`${failed} photo(s) did not upload. Add them again from the job card.`);
          onSaved(r.id);
        } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
      }}>
        <h2>Book in an item</h2>
        <label htmlFor="bsn">Serial number</label><input id="bsn" autoComplete="off" placeholder="Scan or type it to check the warranty" value={f.itemSerial} onChange={set('itemSerial')}
          onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); /* a hand scanner ends with Enter */ }} />
        <CameraScan onCode={(c) => setF((x) => ({ ...x, itemSerial: c }))} onLive={() => {}} />
        <SerialCheck serial={f.itemSerial} onKnown={known} />
        <div className="grid2">
          <div><label htmlFor="bco">Company</label><select id="bco" value={f.companyId} onChange={(e) => setF({ ...f, companyId: e.target.value, customerId: null })}>
            <option value="lanlink">LAN Link Networking</option><option value="goconnect">Go Connect Communications</option></select></div>
          <Combo id="bcu" label="Customer" placeholder="Choose or type a new one" value={f.customerName} onChange={pick} required options={customers.map((c) => ({ value: c.name, hint: c.contact_name }))} />
          <Combo id="bcn" label="Brought in by" value={f.contactName} options={contacts.map((p) => ({ value: p.name, hint: p.phone }))}
            onChange={(v) => { const p = contacts.find((x) => x.name === v); setF({ ...f, contactName: v, contactPhone: p?.phone ?? f.contactPhone }); }} />
          <div><label htmlFor="bcp">Contact number</label><input id="bcp" inputMode="tel" value={f.contactPhone} onChange={set('contactPhone')} /></div>
          <div><label htmlFor="bce">Contact email</label><input id="bce" type="email" value={f.contactEmail} onChange={set('contactEmail')} /></div>
          <Combo id="bid" label="Item" placeholder="Laptop, router, NVR…" value={f.itemDescription} onChange={(v) => setF({ ...f, itemDescription: v })} options={L.item_type ?? []} required />
          <Combo id="bmk" label="Make" value={f.itemMake} onChange={(v) => setF({ ...f, itemMake: v })} options={L.item_make ?? []} />
          <Combo id="bmd" label="Model" value={f.itemModel} onChange={(v) => setF({ ...f, itemModel: v })} options={models} />
          <div><label htmlFor="bpw">Password (if given)</label><input id="bpw" autoComplete="off" value={f.itemPassword} onChange={set('itemPassword')} /></div>
          <div><label htmlFor="bdu">Promised by</label><input id="bdu" type="datetime-local" value={f.dueAt} onChange={set('dueAt')} /></div>
        </div>
        <MultiCombo id="bac" label="Accessories left with it" placeholder="Tick or type" value={f.itemAccessories} onChange={(v) => setF({ ...f, itemAccessories: v })} options={L.accessory ?? []} />
        <MultiCombo id="bcd" label="Condition when booked in" placeholder="Tick or type" value={f.itemCondition} onChange={(v) => setF({ ...f, itemCondition: v })} options={L.condition ?? []} />
        <span className="lbl">Photos of its condition</span>
        <div className="photoPick">
          <PhotoButtons onFiles={(files) => setPhotos((p) => [...p, ...files])} />
          <div className="thumbs">{thumbs.map((t, i) => <img key={t} src={t} alt={`Condition photo ${i + 1}`} />)}</div>
          {photos.length > 0 && <button type="button" className="sm" onClick={() => setPhotos([])}>Clear photos</button>}
        </div>
        <Warranty value={f.underWarranty} notes={f.warrantyNotes} onChange={(v, n) => setF({ ...f, underWarranty: v, warrantyNotes: n })} />
        <TextPick id="bds" label="Fault reported" choose="Add a common fault…" options={L.fault ?? []} rows={3} value={f.description} onChange={(v) => setF({ ...f, description: v })} required />
        {err && <p className="err">{err}</p>}
        {busy && status && <p className="mute" role="status">{status}</p>}
        <div className="actions"><button className="pri" disabled={busy}>Book in and print label</button><button type="button" onClick={() => dlg.current?.close()}>Cancel</button></div>
      </form>
    </dialog>
  );
}
