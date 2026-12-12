import { useEffect, useState } from 'react';
import { api, can } from '../api';
import { ago, dayhm } from '../format';

interface Entry {
  id: number; at: string; user_id: string | null; user_name: string | null; action: string; entity: string | null; entity_id: string | null;
  label: string | null; summary: string; changes: Record<string, { from?: unknown; to?: unknown }> | null; ip: string | null; status: number | null;
}
interface Deleted { id: string; job_no: string; customer_name: string; description: string; deleted_at: string; deleted_by_name: string | null }

const AREAS: [string, string][] = [
  ['', 'Everything'], ['card.', 'Job cards'], ['card.delete', 'Deleted job cards'], ['card.edit', 'Job card edits'], ['workshop.', 'Workshop'],
  ['customer.', 'Customers'], ['part.', 'Parts'], ['user.', 'People and permissions'], ['settings.', 'Settings'], ['login', 'Sign-ins'],
];

const show = (v: unknown) => (v === null || v === undefined || v === '' ? '(empty)' : Array.isArray(v) ? v.join(', ') || '(none)' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const field = (k: string) => k.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();

function Changes({ c }: { c: Entry['changes'] }) {
  if (!c || !Object.keys(c).length) return null;
  return (
    <ul className="changes">
      {Object.entries(c).map(([k, v]) => (
        <li key={k}><b>{field(k)}</b>{' '}
          {'from' in v ? <><del>{show(v.from)}</del> <span aria-hidden="true">→</span><span className="sr"> changed to </span> <ins>{show(v.to)}</ins></> : <span>{show(v.to)}</span>}
        </li>
      ))}
    </ul>
  );
}

export function Audit() {
  const [tab, setTab] = useState<'log' | 'deleted'>('log');
  const [q, setQ] = useState('');
  const [area, setArea] = useState('');
  const [userId, setUserId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [rows, setRows] = useState<Entry[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const [deleted, setDeleted] = useState<Deleted[]>([]);
  const [err, setErr] = useState('');

  const params = (before?: number) => {
    const p = new URLSearchParams({ limit: '100' });
    if (q) p.set('q', q);
    if (area) p.set('action', area);
    if (userId) p.set('userId', userId);
    if (from) p.set('from', new Date(from).toISOString());
    if (to) p.set('to', new Date(new Date(to).getTime() + 86400000).toISOString());
    if (before) p.set('before', String(before));
    return p.toString();
  };
  const load = async (more = false) => {
    setErr('');
    try {
      const r = await api<{ entries: Entry[]; next: number | null }>('GET', `/api/audit?${params(more ? next ?? undefined : undefined)}`);
      setRows(more ? [...rows, ...r.entries] : r.entries);
      setNext(r.next);
    } catch (e) { setErr((e as Error).message); }
  };
  useEffect(() => { const t = setTimeout(() => load(), 250); return () => clearTimeout(t); }, [q, area, userId, from, to]);
  useEffect(() => { api<{ id: string; name: string }[]>('GET', '/api/users').then(setPeople); }, []);
  const loadDeleted = () => api<Deleted[]>('GET', '/api/cards-deleted').then(setDeleted, () => {});
  useEffect(() => { if (tab === 'deleted') loadDeleted(); }, [tab]);

  return (
    <main className="pad audit">
      <h1>Audit log</h1>
      <p className="mute small">Every change made in the office app: who did it, when, and what it said before and after. Entries can't be edited or removed, not even by an administrator. Work done on technicians' phones is in each job card's history.</p>
      <div className="actions" role="group" aria-label="Show">
        <button className={tab === 'log' ? 'pri' : ''} aria-pressed={tab === 'log'} onClick={() => setTab('log')}>Activity</button>
        {can('cards.delete') && <button className={tab === 'deleted' ? 'pri' : ''} aria-pressed={tab === 'deleted'} onClick={() => setTab('deleted')}>Deleted job cards</button>}
      </div>

      {tab === 'log' ? (
        <>
          <div className="bar" style={{ marginTop: 12 }}>
            <input type="search" aria-label="Search the audit log" placeholder="Search: job number, customer, wording, person" value={q} onChange={(e) => setQ(e.target.value)} />
            <select aria-label="Area" value={area} onChange={(e) => setArea(e.target.value)}>{AREAS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            <select aria-label="Person" value={userId} onChange={(e) => setUserId(e.target.value)}>
              <option value="">Anyone</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <label className="small">From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label className="small">To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          </div>
          {err && <p className="err">{err}</p>}
          <div className="scroll"><table>
            <thead><tr><th>When</th><th>Who</th><th>What</th><th>Details</th></tr></thead>
            <tbody>{rows.map((e) => (
              <tr key={e.id} className={e.status && e.status >= 400 ? 'refused' : ''}>
                <td className="nowrap">{dayhm(e.at)}<br /><span className="mute small">{ago(e.at)}</span></td>
                <td>{e.user_name ?? 'Unknown'}{e.ip && <><br /><span className="mute small">{e.ip}</span></>}</td>
                <td>{e.summary}{e.label && <> · {e.entity === 'job_card' && e.entity_id ? <a href={`#/jobs/${e.entity_id}`}>{e.label}</a> : <b>{e.label}</b>}</>}</td>
                <td><Changes c={e.changes} /></td>
              </tr>
            ))}</tbody>
          </table></div>
          {!rows.length && !err && <p className="mute">Nothing found.</p>}
          {next && <div className="actions"><button onClick={() => load(true)}>Show older</button></div>}
        </>
      ) : (
        <div className="scroll" style={{ marginTop: 12 }}><table>
          <thead><tr><th>Job</th><th>Customer</th><th>Deleted</th><th /></tr></thead>
          <tbody>{deleted.map((d) => (
            <tr key={d.id}>
              <td><a href={`#/jobs/${d.id}`}>{d.job_no}</a></td>
              <td>{d.customer_name}<br /><span className="mute small">{d.description.slice(0, 80)}</span></td>
              <td>{dayhm(d.deleted_at)} by {d.deleted_by_name ?? 'someone'}</td>
              <td><button className="sm" onClick={async () => { await api('POST', `/api/cards/${d.id}/restore`, {}); loadDeleted(); }}>Restore</button></td>
            </tr>
          ))}</tbody>
        </table>{!deleted.length && <p className="mute">No deleted job cards.</p>}</div>
      )}
    </main>
  );
}
