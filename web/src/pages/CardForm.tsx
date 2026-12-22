import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { isoToLocal, localToIso } from '../format';
import { Combo, TextPick, useLists, Warranty } from '../components/Pick';

interface User { id: string; name: string; role: string; active: boolean; companies: string[] | null }
interface Customer { id: string; name: string; contact_name: string | null; phone: string | null; address: string | null }
interface Site { id: string; name: string; address: string | null; contact_name: string | null; contact_phone: string | null; active: boolean }

/** Existing card to edit. Company and customer can't change once created (job number and history belong to them). */
export interface EditCard {
  id: string; company_id: string; customer_id: string | null; customer_name: string; site_id: string | null; site_address: string | null;
  contact_name: string | null; contact_phone: string | null; job_type: string | null; description: string; priority: string;
  due_at: string | null; assigned_to: string | null; job_no: string; under_warranty: boolean | null; warranty_notes: string | null;
}

export function CardForm({ defaultCompany, onClose, onSaved, edit, preset }: {
  defaultCompany: string; onClose: () => void; onSaved: (id: string) => void; edit?: EditCard; preset?: { customerId: string; customerName: string; companyId: string };
}) {
  const dlg = useRef<HTMLDialogElement>(null);
  const [techs, setTechs] = useState<User[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [contacts, setContacts] = useState<{ id: string; name: string; phone: string | null; active: boolean }[]>([]);
  const [jobTypes, setJobTypes] = useState<string[]>([]);
  const [err, setErr] = useState('');
  const L = useLists();
  const [busy, setBusy] = useState(false);
  const due = new Date(Date.now() + 3 * 3600000);
  due.setMinutes(0, 0, 0);
  const [f, setF] = useState(edit ? {
    companyId: edit.company_id, jobType: edit.job_type ?? '', customerName: edit.customer_name, customerId: edit.customer_id, siteId: edit.site_id ?? '',
    siteAddress: edit.site_address ?? '', contactName: edit.contact_name ?? '', contactPhone: edit.contact_phone ?? '', assignedTo: edit.assigned_to ?? '',
    dueAt: isoToLocal(edit.due_at), priority: edit.priority, description: edit.description, underWarranty: edit.under_warranty, warrantyNotes: edit.warranty_notes ?? '',
  } : {
    companyId: preset?.companyId ?? defaultCompany, jobType: '', customerName: preset?.customerName ?? '', customerId: (preset?.customerId ?? null) as string | null, siteId: '',
    siteAddress: '', contactName: '', contactPhone: '', assignedTo: '', dueAt: isoToLocal(due.toISOString()), priority: 'normal', description: '',
    underWarranty: null as boolean | null, warrantyNotes: '',
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  useEffect(() => { dlg.current?.showModal(); }, []);
  useEffect(() => { api<User[]>('GET', '/api/users').then((u) => setTechs(u.filter((x) => x.role === 'tech' && x.active))); }, []);
  useEffect(() => {
    api<{ name: string; active: boolean }[]>('GET', '/api/job-types').then((t) => {
      const names = t.filter((x) => x.active).map((x) => x.name);
      setJobTypes(names);
      setF((cur) => (cur.jobType ? cur : { ...cur, jobType: names[0] ?? '' }));
    });
  }, []);
  useEffect(() => {
    if (!f.customerId) { setSites([]); setContacts([]); return; }
    api<{ sites: Site[]; contacts: typeof contacts }>('GET', `/api/customers/${f.customerId}`).then((c) => {
      setContacts(c.contacts.filter((x) => x.active));
      const active = c.sites.filter((x) => x.active);
      setSites(active);
      // One site: pick it straight away for a new card.
      if (!edit && active.length === 1) setF((cur) => (cur.siteId ? cur : fromSite(cur, active[0])));
    });
  }, [f.customerId]);
  useEffect(() => {
    const t = setTimeout(() => {
      // Once a customer is picked the dropdown offers all of them again, in case it was the wrong one.
      if (!edit && !preset) api<Customer[]>('GET', `/api/customers?companyId=${f.companyId}&q=${encodeURIComponent(f.customerId ? '' : f.customerName.trim())}`).then(setCustomers);
    }, 250);
    return () => clearTimeout(t);
  }, [f.customerId ? '' : f.customerName, f.companyId]);

  const pickCustomer = (name: string) => {
    const c = customers.find((x) => x.name === name);
    setF(c ? { ...f, customerName: c.name, customerId: c.id, siteId: '', siteAddress: c.address ?? '', contactName: c.contact_name ?? '', contactPhone: c.phone ?? '' } : { ...f, customerName: name, customerId: null, siteId: '' });
  };
  function fromSite(cur: typeof f, s: Site): typeof f {
    return { ...cur, siteId: s.id, siteAddress: s.address ?? cur.siteAddress, contactName: s.contact_name ?? cur.contactName, contactPhone: s.contact_phone ?? cur.contactPhone };
  }
  const eligible = techs.filter((t) => t.companies?.includes(f.companyId));

  async function save(send: boolean) {
    setErr('');
    if (!f.customerName.trim() || !f.description.trim()) return setErr('Customer and what needs doing are required.');
    if (send && !f.assignedTo) return setErr('Choose a technician to send it to, or save as a draft.');
    setBusy(true);
    try {
      if (edit) {
        await api('PATCH', `/api/cards/${edit.id}`, {
          jobType: f.jobType, siteId: f.siteId || null, siteAddress: f.siteAddress || null, contactName: f.contactName || null, contactPhone: f.contactPhone || null,
          assignedTo: f.assignedTo || null, dueAt: localToIso(f.dueAt), priority: f.priority, description: f.description.trim(),
          underWarranty: f.underWarranty, warrantyNotes: f.warrantyNotes || null,
        });
        return onSaved(edit.id);
      }
      let customerId = f.customerId;
      if (!customerId) {
        // New customer: keep them for next time.
        const c = await api<Customer>('POST', '/api/customers', { companyId: f.companyId, name: f.customerName.trim(), contactName: f.contactName || null, phone: f.contactPhone || null, address: f.siteAddress || null });
        customerId = c.id;
      }
      const r = await api<{ id: string }>('POST', '/api/cards', {
        companyId: f.companyId, jobType: f.jobType, customerId, siteId: f.siteId || null, customerName: f.customerName.trim(), siteAddress: f.siteAddress || null,
        contactName: f.contactName || null, contactPhone: f.contactPhone || null, assignedTo: f.assignedTo || null, dueAt: localToIso(f.dueAt),
        priority: f.priority, description: f.description.trim(), underWarranty: f.underWarranty, warrantyNotes: f.warrantyNotes || null, send,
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
      <form onSubmit={(e) => { e.preventDefault(); save(!edit); }}>
        <h2>{edit ? `Edit ${edit.job_no}` : 'New job card'}</h2>
        <div className="grid2">
          <div><label htmlFor="co">Company</label>
            <select id="co" value={f.companyId} disabled={!!edit} onChange={(e) => setF({ ...f, companyId: e.target.value, assignedTo: '', customerId: null })}>
              <option value="lanlink">LAN Link Networking</option><option value="goconnect">Go Connect Communications</option>
            </select></div>
          <div><label htmlFor="type">Job type</label>
            <select id="type" value={f.jobType} onChange={set('jobType')}>{[...new Set([...jobTypes, ...(f.jobType ? [f.jobType] : [])])].map((t) => <option key={t}>{t}</option>)}</select></div>
          <div><Combo id="cust" label="Customer" placeholder="Choose or type a new one" value={f.customerName} readOnly={!!edit || !!preset} onChange={pickCustomer} required
            options={customers.map((c) => ({ value: c.name, hint: c.contact_name }))} />
            {f.customerName && !f.customerId && <span className="mute small">New customer, will be saved</span>}</div>
          {sites.length > 0 && (
            <div><label htmlFor="siteSel">Site</label>
              <select id="siteSel" value={f.siteId} onChange={(e) => { const s = sites.find((x) => x.id === e.target.value); setF(s ? fromSite(f, s) : { ...f, siteId: '' }); }}>
                <option value="">Other address</option>{sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select></div>
          )}
          <div><label htmlFor="site">Site address</label><input id="site" value={f.siteAddress} onChange={set('siteAddress')} /></div>
          <Combo id="cn" label="Contact on site" value={f.contactName} options={contacts.map((p) => ({ value: p.name, hint: p.phone }))}
            onChange={(v) => { const p = contacts.find((x) => x.name === v); setF({ ...f, contactName: v, contactPhone: p?.phone ?? f.contactPhone }); }} />
          <div><label htmlFor="cp">Contact number</label><input id="cp" inputMode="tel" value={f.contactPhone} onChange={set('contactPhone')} /></div>
          <div><label htmlFor="tech">Technician</label>
            <select id="tech" value={f.assignedTo} onChange={set('assignedTo')}>
              <option value="">Not assigned yet</option>{eligible.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select></div>
          <div><label htmlFor="due">Due</label><input id="due" type="datetime-local" value={f.dueAt} onChange={set('dueAt')} /></div>
          <div><label htmlFor="pri">Priority</label>
            <select id="pri" value={f.priority} onChange={set('priority')}>{['low', 'normal', 'high', 'urgent'].map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}</select></div>
        </div>
        <TextPick id="desc" label="What needs doing" choose="Add a common job…" options={L.job_task ?? []} value={f.description} onChange={(v) => setF({ ...f, description: v })} required rows={4} />
        <Warranty value={f.underWarranty} notes={f.warrantyNotes} onChange={(v, n) => setF({ ...f, underWarranty: v, warrantyNotes: n })} />
        {err && <p className="err" role="alert">{err}</p>}
        <div className="actions">
          {edit ? <button className="pri" disabled={busy}>Save changes</button> : <>
            <button className="pri" disabled={busy}>Create and send to phone</button>
            <button type="button" disabled={busy} onClick={() => save(false)}>Save as draft</button></>}
          <button type="button" onClick={() => dlg.current?.close()}>Cancel</button>
        </div>
      </form>
    </dialog>
  );
}
