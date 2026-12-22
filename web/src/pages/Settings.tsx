import { useState } from 'react';
import { api, lists, token } from '../api';
import { usePoll } from '../usePoll';

export interface Company {
  id: string; name: string; job_prefix: string; next_job_no: number; brand_color: string; address: string | null; phone: string | null;
  email: string | null; website: string | null; vat_number: string | null; reg_number: string | null; card_terms: string | null; has_logo: boolean; label_width_mm: number; label_height_mm: number; update_after_days: number;
}
interface JobType { id: number; name: string; active: boolean }

export function Settings() {
  const { data: cos, refresh } = usePoll(() => api<Company[]>('GET', '/api/companies'), [], 60000);
  const { data: types, refresh: refreshTypes } = usePoll(() => api<JobType[]>('GET', '/api/job-types'), [], 60000);
  const [newType, setNewType] = useState('');
  return (
    <main className="pad settings">
      <h1>Settings</h1>
      <div className="split even">
        {(cos ?? []).map((c) => <CompanyForm key={c.id} c={c} onSaved={refresh} />)}
      </div>
      <section className="panel" style={{ marginTop: 16, maxWidth: 640 }}>
        <h2>Job types</h2>
        <p className="mute small">The list offered when creating a job card. Removing one keeps it on old job cards.</p>
        <ul className="cards">{(types ?? []).map((t) => (
          <li key={t.id} className={`row2 ${t.active ? '' : 'mute'}`}><span>{t.name}{!t.active && ' (removed)'}</span>
            <button className="sm" onClick={async () => { await api('PATCH', `/api/job-types/${t.id}`, { active: !t.active }); refreshTypes(); }}>{t.active ? 'Remove' : 'Restore'}</button></li>
        ))}</ul>
        <form className="row2" onSubmit={async (e) => { e.preventDefault(); if (!newType.trim()) return; await api('POST', '/api/job-types', { name: newType.trim() }); setNewType(''); refreshTypes(); }}>
          <input aria-label="New job type" placeholder="New job type" value={newType} onChange={(e) => setNewType(e.target.value)} />
          <button className="sm">Add</button>
        </form>
      </section>
      <Rates />
      <Benches />
      <Lists />
    </main>
  );
}

interface Rate { id: string; name: string; rate: number; active: boolean }

/** Labour rates by grade, used when costing a job. A change only affects jobs costed afterwards. */
function Rates() {
  const { data, refresh } = usePoll(() => api<Rate[]>('GET', '/api/labour-rates'), [], 60000);
  const [f, setF] = useState({ name: '', rate: '' });
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [err, setErr] = useState('');
  const run = async (fn: () => Promise<unknown>) => { setErr(''); try { await fn(); refresh(); } catch (x) { setErr((x as Error).message); } };
  return (
    <section className="panel" style={{ marginTop: 16, maxWidth: 640 }}>
      <h2>Labour rates</h2>
      <p className="mute small">Rand per hour, excluding VAT. Set each person's usual grade on the Team page. Changing a rate doesn't alter jobs that were already costed.</p>
      <ul className="cards">{(data ?? []).map((r) => (
        <li key={r.id} className={`row2 ${r.active ? '' : 'mute'}`}>
          <span>{r.name}{!r.active && ' (removed)'}</span>
          <span className="nowrap">R <input className="money" aria-label={`Rate for ${r.name}`} inputMode="decimal" value={edits[r.id] ?? String(r.rate)} onChange={(e) => setEdits({ ...edits, [r.id]: e.target.value })} /> /h{' '}
            {edits[r.id] !== undefined && edits[r.id] !== String(r.rate) && <button className="sm pri" onClick={() => run(async () => { await api('PATCH', `/api/labour-rates/${r.id}`, { rate: Number(edits[r.id]) }); setEdits({ ...edits, [r.id]: undefined as unknown as string }); })}>Save</button>}{' '}
            <button className="sm" onClick={() => run(() => api('PATCH', `/api/labour-rates/${r.id}`, { active: !r.active }))}>{r.active ? 'Remove' : 'Restore'}</button></span>
        </li>
      ))}</ul>
      <form className="row2" onSubmit={(e) => { e.preventDefault(); run(async () => { await api('POST', '/api/labour-rates', { name: f.name.trim(), rate: Number(f.rate) }); setF({ name: '', rate: '' }); }); }}>
        <input aria-label="Grade name" placeholder="Grade, e.g. Apprentice" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
        <input aria-label="Rand per hour" className="money" placeholder="R / hour" inputMode="decimal" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} required />
        <button className="sm">Add</button>
      </form>
      {err && <p className="err">{err}</p>}
    </section>
  );
}

interface BenchRow { id: string; name: string; kind: 'workshop' | 'storeroom'; created_by_name: string | null; created_at: string; last_seen_at: string | null; revoked_at: string | null }

/** Shared workshop PCs or tablets where technicians sign in with a PIN instead of using a phone. */
function Benches() {
  const { data, refresh } = usePoll(() => api<BenchRow[]>('GET', '/api/benches'), [], 60000);
  const [err, setErr] = useState('');
  const url = (k: string) => `${location.origin}${location.pathname}#/${k}`;
  return (
    <section className="panel" style={{ marginTop: 16, maxWidth: 640 }}>
      <h2>Workshop and storeroom computers</h2>
      <p className="mute small">On the shared PC or tablet, open <b>{url('bench')}</b> for the workshop or <b>{url('storeroom')}</b> for the storeroom, and sign in once with an admin account. People then tap their name and type their PIN (set on the Team page). Switch one off here if the device is lost or replaced.</p>
      {!data?.length ? <p className="mute">None set up yet.</p> : (
        <ul className="cards">{data.map((b) => (
          <li key={b.id} className={`row2 ${b.revoked_at ? 'mute' : ''}`}>
            <span>{b.name} · {b.kind === 'storeroom' ? 'storeroom' : 'workshop'}{b.revoked_at && ' (switched off)'}<br /><span className="small mute">Set up {new Date(b.created_at).toLocaleDateString('en-ZA')}{b.created_by_name ? ` by ${b.created_by_name}` : ''}{b.last_seen_at ? ` · last used ${new Date(b.last_seen_at).toLocaleString('en-ZA', { dateStyle: 'short', timeStyle: 'short' })}` : ''}</span></span>
            <button className="sm" onClick={async () => { setErr(''); try { await api('PATCH', `/api/benches/${b.id}`, { revoked: !b.revoked_at }); refresh(); } catch (x) { setErr((x as Error).message); } }}>{b.revoked_at ? 'Switch on' : 'Switch off'}</button>
          </li>
        ))}</ul>
      )}
      {err && <p className="err">{err}</p>}
    </section>
  );
}

interface ListItem { id: string; list: string; value: string; active: boolean }

/** Every other dropdown in the app. Removed choices stay on old job cards. */
function Lists() {
  const { data, refresh } = usePoll(() => api<{ lists: Record<string, string>; items: ListItem[] }>('GET', '/api/lists/manage'), [], 60000);
  const [adding, setAdding] = useState<Record<string, string>>({});
  const [which, setWhich] = useState('');
  const [err, setErr] = useState('');
  const done = () => { refresh(); lists(true); };
  return (
    <section style={{ marginTop: 16 }}>
      <h2>Dropdown lists</h2>
      <p className="mute small">The choices offered in the forms. People can still type something that isn't in the list.</p>
      <div className="show"><label htmlFor="whichlist">List to change</label>
        <select id="whichlist" value={which} onChange={(e) => { setWhich(e.target.value); setErr(''); }}>
          <option value="">Choose a list…</option>{Object.entries(data?.lists ?? {}).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
        </select></div>
      {err && <p className="err">{err}</p>}
      <div className="split even">
        {Object.entries(data?.lists ?? {}).filter(([k]) => k === which).map(([key, title]) => {
          const items = (data?.items ?? []).filter((i) => i.list === key);
          return (
            <div className="panel" key={key}>
              <h3>{title}</h3>
              <ul className="cards">{items.map((i) => (
                <li key={i.id} className={`row2 ${i.active ? '' : 'mute'}`}><span>{i.value}{!i.active && ' (removed)'}</span>
                  <button className="sm" aria-label={`${i.active ? 'Remove' : 'Restore'} ${i.value}`} onClick={async () => { await api('PATCH', `/api/lists/items/${i.id}`, { active: !i.active }); done(); }}>{i.active ? 'Remove' : 'Restore'}</button></li>
              ))}</ul>
              {!items.length && <p className="mute small">Nothing yet.</p>}
              <form className="row2" onSubmit={async (e) => {
                e.preventDefault(); setErr('');
                const v = (adding[key] ?? '').trim(); if (!v) return;
                try { await api('POST', `/api/lists/${key}`, { value: v }); setAdding({ ...adding, [key]: '' }); done(); } catch (x) { setErr((x as Error).message); }
              }}>
                <input aria-label={`Add to ${title}`} placeholder="Add a choice" value={adding[key] ?? ''} onChange={(e) => setAdding({ ...adding, [key]: e.target.value })} />
                <button className="sm">Add</button>
              </form>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function CompanyForm({ c, onSaved }: { c: Company; onSaved: () => void }) {
  const [f, setF] = useState({
    name: c.name, address: c.address ?? '', phone: c.phone ?? '', email: c.email ?? '', website: c.website ?? '', vatNumber: c.vat_number ?? '',
    regNumber: c.reg_number ?? '', cardTerms: c.card_terms ?? '', brandColor: c.brand_color, nextJobNo: String(c.next_job_no), labelWidthMm: String(c.label_width_mm), labelHeightMm: String(c.label_height_mm), updateAfterDays: String(c.update_after_days),
  });
  const [msg, setMsg] = useState('');
  const [logoV, setLogoV] = useState(0);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const id = (k: string) => `${c.id}-${k}`;
  return (
    <form className="panel" onSubmit={async (e) => {
      e.preventDefault(); setMsg('');
      try {
        const { nextJobNo, labelWidthMm, labelHeightMm, updateAfterDays, ...rest } = f;
        await api('PATCH', `/api/companies/${c.id}`, { ...rest, labelWidthMm: Number(labelWidthMm), labelHeightMm: Number(labelHeightMm), updateAfterDays: Number(updateAfterDays), ...(Number(nextJobNo) !== c.next_job_no ? { nextJobNo: Number(nextJobNo) } : {}) });
        setMsg('Saved.'); onSaved();
      } catch (x) { setMsg((x as Error).message); }
    }}>
      <h2 style={{ borderLeft: `6px solid ${f.brandColor}`, paddingLeft: 10 }}>{c.name}</h2>
      <div className="logo">
        {c.has_logo ? <img key={logoV} src={`/api/companies/${c.id}/logo?v=${logoV}`} alt={`${c.name} logo`} /> : <span className="mute small">No logo yet</span>}
        <label className="filebtn">{c.has_logo ? 'Change logo' : 'Upload logo'}
          <input type="file" accept="image/png,image/jpeg,image/webp" onChange={async (e) => {
            const file = e.target.files?.[0]; if (!file) return;
            if (file.size > 1024 * 1024) { setMsg('Logo must be under 1 MB.'); return; }
            const res = await fetch(`/api/companies/${c.id}/logo`, { method: 'PUT', headers: { authorization: `Bearer ${token.get()}`, 'content-type': file.type }, body: file });
            setMsg(res.ok ? 'Logo saved.' : 'Logo upload failed.'); setLogoV((v) => v + 1); onSaved();
          }} /></label>
      </div>
      <div className="grid2">
        <div><label htmlFor={id('n')}>Company name</label><input id={id('n')} value={f.name} onChange={set('name')} required /></div>
        <div><label htmlFor={id('c')}>Brand colour</label><input id={id('c')} type="color" value={f.brandColor} onChange={set('brandColor')} /></div>
        <div><label htmlFor={id('p')}>Phone</label><input id={id('p')} value={f.phone} onChange={set('phone')} /></div>
        <div><label htmlFor={id('e')}>Email</label><input id={id('e')} type="email" value={f.email} onChange={set('email')} /></div>
        <div><label htmlFor={id('w')}>Website</label><input id={id('w')} value={f.website} onChange={set('website')} /></div>
        <div><label htmlFor={id('v')}>VAT number</label><input id={id('v')} value={f.vatNumber} onChange={set('vatNumber')} /></div>
        <div><label htmlFor={id('r')}>Registration number</label><input id={id('r')} value={f.regNumber} onChange={set('regNumber')} /></div>
        <div><label htmlFor={id('j')}>Next job number ({c.job_prefix}-…)</label><input id={id('j')} type="number" min="1" value={f.nextJobNo} onChange={set('nextJobNo')} />
          <span className="mute small">Set this to carry on from your Odyssey numbers.</span></div>
        <div><label htmlFor={id('lw')}>Workshop label width (mm)</label><input id={id('lw')} type="number" min="20" max="150" value={f.labelWidthMm} onChange={set('labelWidthMm')} /></div>
        <div><label htmlFor={id('lh')}>Workshop label height (mm)</label><input id={id('lh')} type="number" min="10" max="150" value={f.labelHeightMm} onChange={set('labelHeightMm')} /></div>
        <div><label htmlFor={id('ud')}>Update workshop customers every (working days)</label><input id={id('ud')} type="number" min="1" max="30" value={f.updateAfterDays} onChange={set('updateAfterDays')} />
          <span className="mute small">A job turns amber when the customer hasn't heard from you for this long.</span></div>
      </div>
      <label htmlFor={id('a')}>Address</label><textarea id={id('a')} rows={2} value={f.address} onChange={set('address')} />
      <label htmlFor={id('t')}>Terms printed on the job card</label><textarea id={id('t')} rows={3} value={f.cardTerms} onChange={set('cardTerms')} />
      <div className="actions"><button className="pri">Save {c.name}</button></div>
      {msg && <p role="status">{msg}</p>}
    </form>
  );
}
