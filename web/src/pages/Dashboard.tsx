import { useEffect, useState } from 'react';
import { api } from '../api';
import type { CompanyFilter } from '../App';
import { ago, companyShort, hm, isOnline, STATUS_LABEL } from '../format';
import { usePoll } from '../usePoll';

interface Dash {
  cards: { id: string; job_no: string; company_id: string; kind: string; parent_id: string | null; customer_name: string; status: string; tech_name: string | null; assigned_to: string | null; rag: 'red' | 'amber' | 'green' | 'grey'; reason: string }[];
  techs: { id: string; name: string; last_seen_at: string | null }[];
  signedToday: number;
}

export function Dashboard({ co }: { co: CompanyFilter }) {
  const { data } = usePoll(() => api<Dash>('GET', `/api/dashboard${co !== 'all' ? `?companyId=${co}` : ''}`), [co], 15000);
  const [tv, setTv] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 30000); return () => clearInterval(t); }, []);
  useEffect(() => { document.body.classList.toggle('tv', tv); return () => document.body.classList.remove('tv'); }, [tv]);
  if (!data) return <main className="pad"><p className="mute">Loading…</p></main>;

  const by = (k: string) => data.cards.filter((c) => c.rag === k);
  const red = by('red');
  const col = (k: 'red' | 'amber' | 'green', title: string) => (
    <div className={`col ${k}`}>
      <h2>{title}<span>{by(k).length}</span></h2>
      {by(k).map((c) => (
        <a key={c.id} className="dcard" href={c.kind === 'delivery' && !c.parent_id ? '#/deliveries' : `#/jobs/${c.parent_id ?? c.id}`}>
          <b>{c.customer_name}</b> <span className={`chip ${c.company_id}`}>{companyShort(c.company_id)}</span>
          <br />{c.job_no} · {c.tech_name ?? (c.kind === 'delivery' ? 'On paper' : 'Unassigned')} · {STATUS_LABEL[c.status]}
          <span className="why">{c.reason}</span>
        </a>
      ))}
      {!by(k).length && <p className="mute">Nothing here.</p>}
    </div>
  );
  return (
    <main className="pad dashboard">
      <div className="dhead">
        <h1>{red.length ? `${red.length} job${red.length > 1 ? 's need' : ' needs'} attention now` : 'All jobs on track'}</h1>
        <span className="clock">{hm(new Date())}</span>
        <button onClick={() => { setTv(!tv); if (!tv) document.documentElement.requestFullscreen?.().catch(() => {}); else if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); }}>
          {tv ? 'Exit TV mode' : 'TV mode'}
        </button>
      </div>
      <div className="dash">{col('red', 'Red')}{col('amber', 'Amber')}{col('green', 'Green')}</div>
      <div className="techs">
        {data.techs.map((t) => {
          const mine = data.cards.filter((c) => c.assigned_to === t.id);
          return (
            <div key={t.id} className="tech"><b>{t.name}</b><br />
              <span className="mute small"><span className={`dot ${isOnline(t.last_seen_at) ? 'on' : 'off'}`} /> {isOnline(t.last_seen_at) ? 'Phone online' : `Phone last seen ${ago(t.last_seen_at)}`}</span>
              <br />{mine.length} open · {mine.filter((c) => c.rag === 'red').length} red</div>
          );
        })}
        <div className="tech"><b>Signed off today</b><br /><span className="clock">{data.signedToday}</span></div>
      </div>
    </main>
  );
}
