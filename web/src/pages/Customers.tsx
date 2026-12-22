import { useState } from 'react';
import { api, can } from '../api';
import type { CompanyFilter } from '../App';
import { companyShort, dayhm, STATUS_LABEL } from '../format';
import { usePoll } from '../usePoll';
import { DropInput } from '../components/Dropdown';
import { useLists } from '../components/Pick';
import { CardForm } from './CardForm';

interface Row { id: string; company_id: string; name: string; contact_name: string | null; phone: string | null; site_count: number; open_jobs: number; active: boolean }
interface Site { id: string; name: string; address: string | null; contact_name: string | null; contact_phone: string | null; notes: string | null; active: boolean }
interface Contact { id: string; name: string; role: string | null; phone: string | null; email: string | null; active: boolean }
interface Detail extends Row {
  email: string | null; address: string | null; vat_number: string | null; notes: string | null;
  sites: Site[]; contacts: Contact[]; jobs: { id: string; job_no: string; status: string; job_type: string | null; created_at: string; tech_name: string | null }[];
}

export function Customers({ co, selected }: { co: CompanyFilter; selected: string | null }) {
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const params = new URLSearchParams({ q, ...(co !== 'all' ? { companyId: co } : {}) });
  const { data, refresh } = usePoll(() => api<Row[]>('GET', `/api/customers?${params}`), [co, q], 30000);
  return (
    <main className="jobs">
      <section className="listcol">
        <div className="bar">
          {can('customers.edit') && <button className="pri" onClick={() => setAdding(true)}>New customer</button>}
          <input type="search" aria-label="Search customers" placeholder="Search customers" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="list" role="list">
          {(data ?? []).map((c) => (
            <a key={c.id} href={`#/customers/${c.id}`} className={`row nobar ${selected === c.id ? 'sel' : ''}`} role="listitem">
              <span className="main"><b>{c.name}</b><span className="mute">{[c.contact_name, c.phone].filter(Boolean).join(' · ') || 'No contact yet'}</span>
                <span className="mute small">{c.site_count} site{c.site_count === 1 ? '' : 's'} · {c.open_jobs} open job{c.open_jobs === 1 ? '' : 's'}</span></span>
              <span className="tags"><span className={`chip ${c.company_id}`}>{companyShort(c.company_id)}</span></span>
            </a>
          ))}
          {data && !data.length && <p className="mute">No customers found.</p>}
        </div>
      </section>
      <section className="detailcol">
        {adding ? <CustomerEdit companyId={co === 'all' ? 'lanlink' : co} onDone={(id) => { setAdding(false); refresh(); if (id) location.hash = `#/customers/${id}`; }} />
          : selected ? <CustomerDetail id={selected} onChanged={refresh} /> : <div className="panel"><p>Pick a customer to see their sites, contacts and job history.</p></div>}
      </section>
    </main>
  );
}

function CustomerEdit({ companyId, existing, onDone }: { companyId: string; existing?: Detail; onDone: (id?: string) => void }) {
  const [f, setF] = useState({
    companyId: existing?.company_id ?? companyId, name: existing?.name ?? '', contactName: existing?.contact_name ?? '', phone: existing?.phone ?? '',
    email: existing?.email ?? '', address: existing?.address ?? '', vatNumber: existing?.vat_number ?? '', notes: existing?.notes ?? '',
  });
  const [err, setErr] = useState('');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <form className="panel" onSubmit={async (e) => {
      e.preventDefault(); setErr('');
      try {
        if (existing) { const { companyId: _c, ...rest } = f; await api('PATCH', `/api/customers/${existing.id}`, rest); onDone(existing.id); }
        else onDone((await api<{ id: string }>('POST', '/api/customers', f)).id);
      } catch (x) { setErr((x as Error).message); }
    }}>
      <h2>{existing ? `Edit ${existing.name}` : 'New customer'}</h2>
      <div className="grid2">
        {!existing && <div><label htmlFor="cco">Company</label><select id="cco" value={f.companyId} onChange={set('companyId')}>
          <option value="lanlink">LAN Link Networking</option><option value="goconnect">Go Connect Communications</option></select></div>}
        <div><label htmlFor="cname">Name</label><input id="cname" value={f.name} onChange={set('name')} required /></div>
        <div><label htmlFor="ccn">Main contact</label><input id="ccn" value={f.contactName} onChange={set('contactName')} /></div>
        <div><label htmlFor="cph">Phone</label><input id="cph" inputMode="tel" value={f.phone} onChange={set('phone')} /></div>
        <div><label htmlFor="cem">Email</label><input id="cem" type="email" value={f.email} onChange={set('email')} /></div>
        <div><label htmlFor="cvat">VAT number</label><input id="cvat" value={f.vatNumber} onChange={set('vatNumber')} /></div>
        <div><label htmlFor="cad">Address</label><input id="cad" value={f.address} onChange={set('address')} />{!existing && <span className="mute small">Also saved as the customer's main site</span>}</div>
      </div>
      <label htmlFor="cno">Notes</label><textarea id="cno" rows={3} value={f.notes} onChange={set('notes')} />
      {err && <p className="err">{err}</p>}
      <div className="actions"><button className="pri">Save</button><button type="button" onClick={() => onDone(existing?.id)}>Cancel</button></div>
    </form>
  );
}

function CustomerDetail({ id, onChanged }: { id: string; onChanged: () => void }) {
  const { data: c, refresh } = usePoll(() => api<Detail>('GET', `/api/customers/${id}`), [id], 30000);
  const [editing, setEditing] = useState(false);
  const [newJob, setNewJob] = useState(false);
  const L = useLists();
  const [site, setSite] = useState<Partial<Site> | null>(null);
  const [contact, setContact] = useState<Partial<Contact> | null>(null);
  if (!c) return <div className="panel"><p className="mute">Loading…</p></div>;
  if (editing) return <CustomerEdit companyId={c.company_id} existing={c} onDone={() => { setEditing(false); refresh(); onChanged(); }} />;
  const done = () => { refresh(); onChanged(); };
  return (
    <div className="panel detail">
      <span className={`chip ${c.company_id}`}>{companyShort(c.company_id)}</span>
      <h2>{c.name}{!c.active && <span className="mute"> (inactive)</span>}</h2>
      <dl className="kv">
        <dt>Contact</dt><dd>{[c.contact_name, c.phone, c.email].filter(Boolean).join(' · ') || '–'}</dd>
        <dt>Address</dt><dd>{c.address || '–'}</dd>
        {c.vat_number && <><dt>VAT number</dt><dd>{c.vat_number}</dd></>}
        {c.notes && <><dt>Notes</dt><dd className="pre">{c.notes}</dd></>}
      </dl>
      <div className="actions">
        {can('cards.create') && <button className="pri" onClick={() => setNewJob(true)}>New job card</button>}
        {can('customers.edit') && <button onClick={() => setEditing(true)}>Edit</button>}
        {can('customers.edit') && <button onClick={async () => { await api('PATCH', `/api/customers/${c.id}`, { active: !c.active }); done(); }}>{c.active ? 'Mark inactive' : 'Make active'}</button>}
      </div>

      <h3>Sites</h3>
      <ul className="cards">{c.sites.map((s) => (
        <li key={s.id} className={s.active ? '' : 'mute'}><b>{s.name}</b>{!s.active && ' (removed)'}<br />{s.address}<br />
          <span className="mute small">{[s.contact_name, s.contact_phone].filter(Boolean).join(' · ')}{s.notes ? ` · ${s.notes}` : ''}</span>
          {can('customers.edit') && <div className="actions"><button className="sm" onClick={() => setSite(s)}>Edit</button>
            <button className="sm" onClick={async () => { await api('PATCH', `/api/sites/${s.id}`, { active: !s.active }); done(); }}>{s.active ? 'Remove' : 'Restore'}</button></div>}</li>
      ))}</ul>
      {site ? <SubForm title={site.id ? 'Edit site' : 'Add a site'} fields={[['name', 'Site name', true], ['address', 'Address'], ['contact_name', 'Contact on site'], ['contact_phone', 'Contact number'], ['notes', 'Access notes']]}
        options={{ contact_name: c.contacts.filter((p) => p.active).map((p) => p.name) }}
        value={site} onCancel={() => setSite(null)} onSave={async (v) => {
          const body = { name: v.name, address: v.address, contactName: v.contact_name, contactPhone: v.contact_phone, notes: v.notes };
          if (site.id) await api('PATCH', `/api/sites/${site.id}`, body); else await api('POST', `/api/customers/${c.id}/sites`, body);
          setSite(null); done();
        }} /> : can('customers.edit') && <button className="sm" onClick={() => setSite({})}>Add a site</button>}

      <h3>Contacts</h3>
      <ul className="cards">{c.contacts.map((p) => (
        <li key={p.id} className={p.active ? '' : 'mute'}><b>{p.name}</b>{p.role ? ` · ${p.role}` : ''}<br /><span className="small">{[p.phone, p.email].filter(Boolean).join(' · ')}</span>
          {can('customers.edit') && <div className="actions"><button className="sm" onClick={() => setContact(p)}>Edit</button>
            <button className="sm" onClick={async () => { await api('PATCH', `/api/contacts/${p.id}`, { active: !p.active }); done(); }}>{p.active ? 'Remove' : 'Restore'}</button></div>}</li>
      ))}</ul>
      {contact ? <SubForm title={contact.id ? 'Edit contact' : 'Add a contact'} fields={[['name', 'Name', true], ['role', 'Role (e.g. Accounts)'], ['phone', 'Phone'], ['email', 'Email']]}
        options={{ role: L.contact_role ?? [] }}
        value={contact} onCancel={() => setContact(null)} onSave={async (v) => {
          const body = { name: v.name, role: v.role, phone: v.phone, email: v.email };
          if (contact.id) await api('PATCH', `/api/contacts/${contact.id}`, body); else await api('POST', `/api/customers/${c.id}/contacts`, body);
          setContact(null); done();
        }} /> : can('customers.edit') && <button className="sm" onClick={() => setContact({})}>Add a contact</button>}

      <h3>Job history</h3>
      {c.jobs.length ? <div className="scroll"><table><thead><tr><th>Job</th><th>Type</th><th>Technician</th><th>Status</th><th>Created</th></tr></thead>
        <tbody>{c.jobs.map((j) => <tr key={j.id}><td><a href={`#/jobs/${j.id}`}>{j.job_no}</a></td><td>{j.job_type}</td><td>{j.tech_name ?? '–'}</td><td>{STATUS_LABEL[j.status]}</td><td>{dayhm(j.created_at)}</td></tr>)}</tbody></table></div>
        : <p className="mute">No jobs yet.</p>}
      {newJob && <CardForm defaultCompany={c.company_id} preset={{ customerId: c.id, customerName: c.name, companyId: c.company_id }}
        onClose={() => setNewJob(false)} onSaved={(jid) => { setNewJob(false); location.hash = `#/jobs/${jid}`; }} />}
    </div>
  );
}

function SubForm({ title, fields, options = {}, value, onSave, onCancel }: {
  title: string; fields: [string, string, boolean?][]; options?: Record<string, string[]>; value: Record<string, any>; onSave: (v: Record<string, string | null>) => Promise<void>; onCancel: () => void;
}) {
  const [v, setV] = useState<Record<string, string>>(Object.fromEntries(fields.map(([k]) => [k, value[k] ?? ''])));
  const [err, setErr] = useState('');
  return (
    <form className="sub" onSubmit={async (e) => {
      e.preventDefault(); setErr('');
      try { await onSave(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x.trim() || null]))); } catch (x) { setErr((x as Error).message); }
    }}>
      <h4>{title}</h4>
      <div className="grid2">{fields.map(([k, l, req]) => (
        <div key={k}><label htmlFor={`sf-${k}`}>{l}</label>{options[k]?.length
          ? <DropInput id={`sf-${k}`} value={v[k]} required={!!req} options={options[k]} onChange={(x) => setV({ ...v, [k]: x })} />
          : <input id={`sf-${k}`} value={v[k]} required={!!req} onChange={(e) => setV({ ...v, [k]: e.target.value })} />}</div>
      ))}</div>
      {err && <p className="err">{err}</p>}
      <div className="actions"><button className="pri sm">Save</button><button type="button" className="sm" onClick={onCancel}>Cancel</button></div>
    </form>
  );
}
