import { useState } from 'react';
import { api, can, type Me } from '../api';
import type { CompanyFilter } from '../App';
import { companyShort, dayhm, STATUS_LABEL } from '../format';
import { usePoll } from '../usePoll';
import { CardDetail } from './CardDetail';
import { CardForm } from './CardForm';

export interface CardRow {
  id: string; job_no: string; company_id: string; kind: string; customer_name: string; site_address: string | null; job_type: string | null;
  priority: string; status: string; due_at: string | null; sent_at: string | null; assigned_to: string | null; tech_name: string | null;
  tech_last_seen: string | null; rag: 'red' | 'amber' | 'green' | 'grey'; reason: string;
}

const PRI: Record<string, number> = { red: 0, amber: 1, grey: 2, green: 3 };

export function Jobs({ co, selected, me }: { co: CompanyFilter; selected: string | null; me: Me }) {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('open');
  const [creating, setCreating] = useState(false);
  const params = new URLSearchParams({ status, q, ...(co !== 'all' ? { companyId: co } : {}) });
  const { data, error, refresh } = usePoll(() => api<CardRow[]>('GET', `/api/cards?${params}`), [co, q, status]);
  const rows = [...(data ?? [])].sort((a, b) => PRI[a.rag] - PRI[b.rag] || (a.due_at ?? '9').localeCompare(b.due_at ?? '9'));

  return (
    <main className="jobs">
      <section className="listcol">
        <div className="bar">
          {can('cards.create') && <button className="pri" onClick={() => setCreating(true)}>New job card</button>}
          <input type="search" placeholder="Search customer, job number or technician" aria-label="Search" value={q} onChange={(e) => setQ(e.target.value)} />
          <select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="open">Open jobs</option>
            <option value="all">All jobs</option>
            {Object.entries(STATUS_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
        {error && <p className="err">Could not load job cards: {error}</p>}
        <div className="list" role="list">
          {rows.map((c) => (
            <a key={c.id} href={`#/jobs/${c.id}`} className={`row ${selected === c.id ? 'sel' : ''}`} role="listitem">
              <span className={`rag ${c.rag}`} aria-hidden />
              <span className="main">
                <b>{c.job_no} · {c.customer_name}</b>
                <span className="mute">{c.job_type ?? 'Job'} · {c.tech_name ?? 'Unassigned'} · due {dayhm(c.due_at)}</span>
                {(c.rag === 'red' || c.rag === 'amber') && <span className={`why ${c.rag}`}>{c.reason}</span>}
              </span>
              <span className="tags">
                <span className={`chip ${c.company_id}`}>{companyShort(c.company_id)}</span>
                <span className="chip">{STATUS_LABEL[c.status]}</span>
              </span>
            </a>
          ))}
          {data && !rows.length && <p className="mute">No job cards here yet. Create one with New job card.</p>}
        </div>
        <p className="mute small">Sorted by urgency. Red means overdue, or not on the technician's phone 15 minutes after sending.</p>
      </section>
      <section className="detailcol">
        {selected ? <CardDetail id={selected} onChanged={refresh} me={me} /> : <div className="panel"><p>Pick a job card to see its details and sync history.</p></div>}
      </section>
      {creating && (
        <CardForm
          defaultCompany={co === 'all' ? (me.companies[0] ?? 'lanlink') : co}
          onClose={() => setCreating(false)}
          onSaved={(id) => { setCreating(false); refresh(); location.hash = `#/jobs/${id}`; }}
        />
      )}
    </main>
  );
}
