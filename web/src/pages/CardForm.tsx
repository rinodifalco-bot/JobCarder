import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { isoToLocal, localToIso } from '../format';

interface User { id: string; name: string; role: string; active: boolean; companies: string[] | null }
interface Customer { id: string; name: string; contact_name: string | null; phone: string | null; address: string | null }

export const JOB_TYPES = ['Network install', 'Network fault', 'CCTV', 'Wi-Fi', 'Telephony / PABX', 'Fibre / connectivity', 'Contract visit', 'Other'];

export function CardForm({ defaultCompany, onClose, onSaved }: { defaultCompany: string; onClose: () => void; onSaved: (id: string) => void }) {
  const dlg = useRef<HTMLDialogElement>(null);
  const [techs, setTechs] = useState<User[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const due = new Date(Date.now() + 3 * 3600000);
  due.setMinutes(0, 0, 0);
  const [f, setF] = useState({
    companyId: defaultCompany, jobType: JOB_TYPES[0], customerName: '', customerId: null as string | null, siteAddress: '', contactName: '',
    contactPhone: '', assignedTo: '', dueAt: isoToLocal(due.toISOString()), priority: 'normal', description: '',
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  useEffect(() => { dlg.current?.showModal(); }, []);
  useEffect(() => { api<User[]>('GET', '/api/users').then((u) => setTechs(u.filter((x) => x.role === 'tech' && x.active))); }, []);
  useEffect(() => {
    const t = setTimeout(() => {
      if (f.customerName.length >= 2) api<Customer[]>('GET', `/api/customers?companyId=${f.companyId}&q=${encodeURIComponent(f.customerName)}`).then(setCustomers);
    }, 250);
    return () => clearTimeout(t);
  }, [f.customerName, f.companyId]);

  const pickCustomer = (name: string) => {
    const c = customers.find((x) => x.name === name);
    setF(c ? { ...f, customerName: c.name, customerId: c.id, siteAddress: c.address ?? '', contactName: c.contact_name ?? '', contactPhone: c.phone ?? '' } : { ...f, customerName: name, customerId: null });
  };
  const eligible = techs.filter((t) => t.companies?.includes(f.companyId));

  async function save(send: boolean) {
    setErr('');
    if (!f.customerName.trim() || !f.description.trim()) return setErr('Customer and what needs doing are required.');
    if (send && !f.assignedTo) return setErr('Choose a technician to send it to, or save as a draft.');
    setBusy(true);
    try {
      let customerId = f.customerId;
      if (!customerId) {
        // New customer: keep them for next time.
        const c = await api<Customer>('POST', '/api/customers', { companyId: f.companyId, name: f.customerName.trim(), contactName: f.contactName || null, phone: f.contactPhone || null, address: f.siteAddress || null });
        customerId = c.id;
      }
      const r = await api<{ id: string }>('POST', '/api/cards', {
        companyId: f.companyId, jobType: f.jobType, customerId, customerName: f.customerName.trim(), siteAddress: f.siteAddress || null,
        contactName: f.contactName || null, contactPhone: f.contactPhone || null, assignedTo: f.assignedTo || null, dueAt: localToIso(f.dueAt),
        priority: f.priority, description: f.description.trim(), send,
      });
      onSaved(r.id);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={dlg} onClose={onClose} className="form">
      <form onSubmit={(e) => { e.preventDefault(); save(true); }}>
        <h2>New job card</h2>
        <div className="grid2">
          <div><label htmlFor="co">Company</label>
            <select id="co" value={f.companyId} onChange={(e) => setF({ ...f, companyId: e.target.value, assignedTo: '', customerId: null })}>
              <option value="lanlink">LAN Link Networking</option><option value="goconnect">Go Connect Communications</option>
            </select></div>
          <div><label htmlFor="type">Job type</label>
            <select id="type" value={f.jobType} onChange={set('jobType')}>{JOB_TYPES.map((t) => <option key={t}>{t}</option>)}</select></div>
          <div><label htmlFor="cust">Customer</label>
            <input id="cust" list="custs" autoComplete="off" value={f.customerName} onChange={(e) => pickCustomer(e.target.value)} required />
            <datalist id="custs">{customers.map((c) => <option key={c.id} value={c.name} />)}</datalist>
            {f.customerName && !f.customerId && <span className="mute small">New customer, will be saved</span>}</div>
          <div><label htmlFor="site">Site address</label><input id="site" value={f.siteAddress} onChange={set('siteAddress')} /></div>
          <div><label htmlFor="cn">Contact on site</label><input id="cn" value={f.contactName} onChange={set('contactName')} /></div>
          <div><label htmlFor="cp">Contact number</label><input id="cp" inputMode="tel" value={f.contactPhone} onChange={set('contactPhone')} /></div>
          <div><label htmlFor="tech">Technician</label>
            <select id="tech" value={f.assignedTo} onChange={set('assignedTo')}>
              <option value="">Not assigned yet</option>{eligible.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select></div>
          <div><label htmlFor="due">Due</label><input id="due" type="datetime-local" value={f.dueAt} onChange={set('dueAt')} /></div>
          <div><label htmlFor="pri">Priority</label>
            <select id="pri" value={f.priority} onChange={set('priority')}>{['low', 'normal', 'high', 'urgent'].map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}</select></div>
        </div>
        <label htmlFor="desc">What needs doing</label>
        <textarea id="desc" value={f.description} onChange={set('description')} required rows={4} />
        {err && <p className="err" role="alert">{err}</p>}
        <div className="actions">
          <button className="pri" disabled={busy}>Create and send to phone</button>
          <button type="button" disabled={busy} onClick={() => save(false)}>Save as draft</button>
          <button type="button" onClick={() => dlg.current?.close()}>Cancel</button>
        </div>
      </form>
    </dialog>
  );
}
