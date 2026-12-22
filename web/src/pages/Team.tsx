import { useEffect, useState } from 'react';
import { api, can, type Me, type Role } from '../api';
import { ago, companyShort } from '../format';
import { Combo, useLists } from '../components/Pick';
import { usePoll } from '../usePoll';

interface User {
  id: string; name: string; email: string; phone: string | null; role: Role; title: string | null; active: boolean;
  companies: string[] | null; last_seen_at: string | null; permissions: string[]; custom: boolean; labour_rate_id: string | null; has_pin: boolean;
}
interface PermInfo { permissions: Record<string, string>; presets: { name: string; role: 'admin' | 'office'; permissions: string[] }[]; roleDefaults: { office: string[] } }

const ROLE: Record<string, string> = { admin: 'Administrator', office: 'Office', tech: 'Technician', driver: 'Driver' };

type Form = {
  id?: string; name: string; email: string; phone: string; role: Role; title: string; password: string;
  lanlink: boolean; goconnect: boolean; permissions: string[]; active?: boolean; labourRateId: string;
};
const blank: Form = { name: '', email: '', phone: '', role: 'tech', title: '', password: '', lanlink: true, goconnect: false, permissions: [], labourRateId: '' };

export function Team({ me }: { me: Me }) {
  const { data, refresh } = usePoll(() => api<User[]>('GET', '/api/users'), [], 30000);
  const [info, setInfo] = useState<PermInfo | null>(null);
  const [f, setF] = useState<Form | null>(null);
  const [msg, setMsg] = useState('');
  const [pinFor, setPinFor] = useState<User | null>(null);
  const [pin, setPin] = useState('');
  const manage = can('users.manage');
  const L = useLists();
  const [rates, setRates] = useState<{ id: string; name: string; rate: number; active: boolean }[]>([]);
  useEffect(() => { api<PermInfo>('GET', '/api/permissions').then(setInfo); api('GET', '/api/labour-rates').then(setRates); }, []);

  const open = (u?: User) => {
    setMsg('');
    if (!u) return setF({ ...blank, permissions: info?.roleDefaults.office ?? [] });
    setF({ id: u.id, name: u.name, email: u.email, phone: u.phone ?? '', role: u.role, title: u.title ?? '', password: '',
      lanlink: !!u.companies?.includes('lanlink'), goconnect: !!u.companies?.includes('goconnect'), permissions: u.permissions, active: u.active, labourRateId: u.labour_rate_id ?? '' });
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!f) return;
    setMsg('');
    const companies = [f.lanlink && 'lanlink', f.goconnect && 'goconnect'].filter(Boolean);
    const body: Record<string, unknown> = { name: f.name, email: f.email, phone: f.phone || null, role: f.role, title: f.title || null, companies, labourRateId: f.labourRateId || null,
      ...(f.role === 'office' ? { permissions: f.permissions } : {}) };
    try {
      if (f.id) {
        if (f.password) body.password = f.password;
        await api('PATCH', `/api/users/${f.id}`, body);
        setMsg(`Saved ${f.name}.`);
      } else {
        await api('POST', '/api/users', { ...body, password: f.password });
        setMsg(`Added ${f.name}. Give them their email and password to sign in.`);
      }
      setF(null); refresh();
    } catch (x) { setMsg((x as Error).message); }
  };

  const officePresets = info?.presets.filter((p) => p.role === 'office') ?? [];
  const toggle = (p: string, on: boolean) => f && setF({ ...f, permissions: on ? [...f.permissions, p] : f.permissions.filter((x) => x !== p) });

  return (
    <main className="pad team">
      <div className="bar"><h1>Team</h1>{manage && <button className="pri" onClick={() => open()}>Add a person</button>}</div>
      {msg && !f && !pinFor && <p role="status">{msg}</p>}
      <div className="scroll"><table>
        <thead><tr><th>Name</th><th>Role</th><th>Companies</th><th>Can do</th><th>Phone last synced</th>{manage && <th />}</tr></thead>
        <tbody>{(data ?? []).map((u) => (
          <tr key={u.id} className={u.active ? '' : 'mute'}>
            <td>{u.name}{!u.active && ' (disabled)'}<br /><span className="mute small">{u.email}</span></td>
            <td>{ROLE[u.role]}{(u.title || u.labour_rate_id) && <><br /><span className="mute small">{[u.title, rates.find((r) => r.id === u.labour_rate_id)?.name].filter(Boolean).join(' · ')}</span></>}</td>
            <td>{(u.companies ?? []).map(companyShort).join(', ')}</td>
            <td className="small">{u.role === 'admin' ? 'Everything' : u.role === 'tech' ? (u.has_pin ? 'Phone app, workshop bench' : 'Phone app') : u.role === 'driver' ? 'Phone app, deliveries only' : `${u.permissions.length} of ${Object.keys(info?.permissions ?? {}).length} things${u.custom ? '' : ' (office default)'}`}</td>
            <td>{u.role === 'tech' || u.role === 'driver' ? ago(u.last_seen_at) : ''}</td>
            {manage && <td className="nowrap"><button className="sm" onClick={() => open(u)}>Edit</button>{' '}
              {u.id !== me.id && <button className="sm" onClick={async () => {
                try { await api('PATCH', `/api/users/${u.id}`, { active: !u.active }); refresh(); } catch (x) { setMsg((x as Error).message); }
              }}>{u.active ? 'Disable' : 'Enable'}</button>}{' '}
              {u.active && u.role !== 'driver' && (u.role !== 'office' || u.permissions.includes('workshop.manage')) && <button className="sm" onClick={() => { setPin(''); setMsg(''); setPinFor(u); }}>{u.has_pin ? 'Bench PIN…' : 'Set bench PIN'}</button>}</td>}
          </tr>
        ))}</tbody>
      </table></div>

      {pinFor && manage && (
        <form className="panel addUser" onSubmit={async (e) => {
          e.preventDefault();
          try { await api('PUT', `/api/users/${pinFor.id}/pin`, { pin }); setMsg(`Bench PIN set for ${pinFor.name}. Tell them the PIN; they tap their name on the workshop bench and type it.`); setPinFor(null); refresh(); }
          catch (x) { setMsg((x as Error).message); }
        }}>
          <h2>Workshop bench PIN for {pinFor.name}</h2>
          <p className="mute small">They use this PIN to sign in on the shared workshop PC or tablet, instead of a phone. 4 to 8 digits, not all the same and not 1234-style. Five wrong tries locks them out for 10 minutes.</p>
          <label htmlFor="pin">New PIN</label>
          <input id="pin" inputMode="numeric" autoComplete="off" pattern="[0-9]{4,8}" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} style={{ maxWidth: 200 }} />
          {msg && <p className="err">{msg}</p>}
          <div className="actions"><button className="pri" disabled={pin.length < 4}>Save PIN</button>
            {pinFor.has_pin && <button type="button" onClick={async () => { try { await api('DELETE', `/api/users/${pinFor.id}/pin`); setMsg(`Bench PIN removed for ${pinFor.name}.`); setPinFor(null); refresh(); } catch (x) { setMsg((x as Error).message); } }}>Remove PIN</button>}
            <button type="button" onClick={() => setPinFor(null)}>Cancel</button></div>
        </form>
      )}

      {f && manage && (
        <form className="panel addUser" onSubmit={save}>
          <h2>{f.id ? `Edit ${f.name}` : 'Add a person'}</h2>
          <div className="grid2">
            <div><label htmlFor="un">Name</label><input id="un" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></div>
            <div><label htmlFor="ue">Email</label><input id="ue" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required /></div>
            <div><label htmlFor="up">Mobile</label><input id="up" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
            <div><label htmlFor="ur">Role</label><select id="ur" value={f.role} disabled={f.id === me.id} onChange={(e) => setF({ ...f, role: e.target.value as Form['role'] })}>
              <option value="tech">Technician (phone app only)</option><option value="driver">Driver (phone app, only deliveries and collections)</option><option value="office">Office (choose what they can do)</option>
              {me.role === 'admin' && <option value="admin">Administrator (everything)</option>}</select></div>
            <Combo id="ut" label="Job title" placeholder="e.g. Capturer, Accounts" value={f.title} onChange={(v) => setF({ ...f, title: v })} options={L.job_title ?? []} />
            <div><label htmlFor="upw">{f.id ? 'New password (leave empty to keep)' : 'Starting password'}</label>
              <input id="upw" type="text" minLength={8} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required={!f.id} /></div>
            <div><label htmlFor="ugr">Labour grade (for costing)</label><select id="ugr" value={f.labourRateId} onChange={(e) => setF({ ...f, labourRateId: e.target.value })}>
              <option value="">None</option>{rates.filter((r) => r.active || r.id === f.labourRateId).map((r) => <option key={r.id} value={r.id}>{r.name} (R {r.rate}/h)</option>)}</select></div>
            <div><span className="lbl">Works for</span>
              <label className="check"><input type="checkbox" checked={f.lanlink} onChange={(e) => setF({ ...f, lanlink: e.target.checked })} /> LAN Link</label>
              <label className="check"><input type="checkbox" checked={f.goconnect} onChange={(e) => setF({ ...f, goconnect: e.target.checked })} /> Go Connect</label></div>
          </div>

          {f.role === 'office' && info && (
            <fieldset className="perms">
              <legend>What {f.name || 'this person'} can do</legend>
              <div className="presets"><label htmlFor="upre">Start from</label>
                <select id="upre" value={officePresets.find((p) => p.permissions.length === f.permissions.length && p.permissions.every((x) => f.permissions.includes(x)))?.name ?? ''}
                  onChange={(e) => { const p = officePresets.find((x) => x.name === e.target.value); if (p) setF({ ...f, permissions: p.permissions, title: f.title || (p.name === 'Office manager' || p.name === 'View only' ? '' : p.name) }); }}>
                  <option value="" disabled>Own choice of ticks</option>{officePresets.map((p) => <option key={p.name}>{p.name}</option>)}
                </select>
              </div>
              {Object.entries(info.permissions).map(([k, label]) => (
                <label key={k} className="check"><input type="checkbox" checked={f.permissions.includes(k)} onChange={(e) => toggle(k, e.target.checked)} /> {label}</label>
              ))}
              <p className="small mute">Everyone in the office can look at job cards, customers and parts. These ticks control what they can change.</p>
            </fieldset>
          )}
          {f.role === 'admin' && <p className="small mute">Administrators can do everything, including deleting job cards, changing settings and seeing the audit log.</p>}

          <div className="actions"><button className="pri">{f.id ? 'Save' : 'Add person'}</button><button type="button" onClick={() => setF(null)}>Cancel</button></div>
          {msg && <p role="status" className="err">{msg}</p>}
        </form>
      )}
    </main>
  );
}
