import { useState } from 'react';
import { api, type Me } from '../api';
import { ago, companyShort } from '../format';
import { usePoll } from '../usePoll';

interface User { id: string; name: string; email: string; phone: string | null; role: string; active: boolean; companies: string[] | null; last_seen_at: string | null }

export function Team({ me }: { me: Me }) {
  const { data, refresh } = usePoll(() => api<User[]>('GET', '/api/users'), [], 30000);
  const [f, setF] = useState({ name: '', email: '', phone: '', role: 'tech', password: '', lanlink: true, goconnect: false });
  const [msg, setMsg] = useState('');
  const admin = me.role === 'admin';
  return (
    <main className="pad team">
      <h1>Team</h1>
      <div className="scroll"><table>
        <thead><tr><th>Name</th><th>Role</th><th>Companies</th><th>Phone last synced</th>{admin && <th />}</tr></thead>
        <tbody>{(data ?? []).map((u) => (
          <tr key={u.id} className={u.active ? '' : 'mute'}>
            <td>{u.name}<br /><span className="mute small">{u.email}</span></td>
            <td>{u.role}</td>
            <td>{(u.companies ?? []).map(companyShort).join(', ')}</td>
            <td>{u.role === 'tech' ? ago(u.last_seen_at) : ''}</td>
            {admin && <td><button className="sm" onClick={async () => { await api('PATCH', `/api/users/${u.id}`, { active: !u.active }); refresh(); }}>{u.active ? 'Disable' : 'Enable'}</button></td>}
          </tr>
        ))}</tbody>
      </table></div>
      {admin && (
        <form className="panel addUser" onSubmit={async (e) => {
          e.preventDefault(); setMsg('');
          try {
            await api('POST', '/api/users', { name: f.name, email: f.email, phone: f.phone || undefined, role: f.role, password: f.password,
              companies: [f.lanlink && 'lanlink', f.goconnect && 'goconnect'].filter(Boolean) });
            setMsg(`Added ${f.name}. Give them their email and password to sign in.`);
            setF({ ...f, name: '', email: '', phone: '', password: '' }); refresh();
          } catch (x) { setMsg((x as Error).message); }
        }}>
          <h2>Add a person</h2>
          <div className="grid2">
            <div><label htmlFor="un">Name</label><input id="un" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></div>
            <div><label htmlFor="ue">Email</label><input id="ue" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required /></div>
            <div><label htmlFor="up">Mobile</label><input id="up" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
            <div><label htmlFor="ur">Role</label><select id="ur" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>
              <option value="tech">Technician</option><option value="office">Office</option><option value="admin">Admin</option></select></div>
            <div><label htmlFor="upw">Starting password</label><input id="upw" type="text" minLength={8} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required /></div>
            <div><span className="lbl">Works for</span>
              <label className="check"><input type="checkbox" checked={f.lanlink} onChange={(e) => setF({ ...f, lanlink: e.target.checked })} /> LAN Link</label>
              <label className="check"><input type="checkbox" checked={f.goconnect} onChange={(e) => setF({ ...f, goconnect: e.target.checked })} /> Go Connect</label></div>
          </div>
          <div className="actions"><button className="pri">Add person</button></div>
          {msg && <p role="status">{msg}</p>}
        </form>
      )}
    </main>
  );
}
