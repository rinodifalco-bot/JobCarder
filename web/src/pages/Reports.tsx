import { useState } from 'react';
import { api, token } from '../api';
import type { CompanyFilter } from '../App';
import { usePoll } from '../usePoll';

interface Summary {
  totals: { created: number; completed: number; signed: number; on_time: number; with_due: number; open_now: number; overdue_now: number };
  technicians: { id: string; name: string; completed: number; on_time: number; with_due: number; avg_work_hours: number | null; open_now: number }[];
  jobTypes: { name: string; completed: number }[];
  customers: { name: string; completed: number }[];
  parts: { name: string; unit: string | null; qty: number; jobs: number }[];
  sync: { avg_pickup_min: number | null; slow_pickups: number; sent: number; late_updates: number; phone_updates: number };
  workshop: { booked_in: number; collected: number; sent_out: number; avg_turnaround_days: number | null; in_workshop_now: number };
}

const day = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const PRESETS: [string, string, () => [Date, Date]][] = [
  ['week', 'Last 7 days', () => { const t = day(new Date()); t.setDate(t.getDate() + 1); const f = new Date(t); f.setDate(f.getDate() - 7); return [f, t]; }],
  ['month', 'This month', () => { const n = new Date(); return [new Date(n.getFullYear(), n.getMonth(), 1), new Date(n.getFullYear(), n.getMonth() + 1, 1)]; }],
  ['last', 'Last month', () => { const n = new Date(); return [new Date(n.getFullYear(), n.getMonth() - 1, 1), new Date(n.getFullYear(), n.getMonth(), 1)]; }],
  ['year', 'This year', () => { const n = new Date(); return [new Date(n.getFullYear(), 0, 1), new Date(n.getFullYear() + 1, 0, 1)]; }],
];
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '–');

function Bars({ rows }: { rows: { name: string; value: number; note?: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <p className="mute">Nothing in this period.</p>;
  return <div className="bars">{rows.map((r) => (
    <div key={r.name} className="bar1"><span className="bn">{r.name}</span><span className="bt"><span style={{ width: `${(r.value / max) * 100}%` }} /></span><b>{r.value}</b>{r.note && <span className="mute small">{r.note}</span>}</div>
  ))}</div>;
}

export function Reports({ co }: { co: CompanyFilter }) {
  const [preset, setPreset] = useState('month');
  const [custom, setCustom] = useState<[string, string]>(() => { const [f, t] = PRESETS[1][2](); const e = new Date(t); e.setDate(e.getDate() - 1); return [ymd(f), ymd(e)]; });
  const [from, to] = preset === 'custom'
    ? [new Date(`${custom[0]}T00:00`), (() => { const t = new Date(`${custom[1]}T00:00`); t.setDate(t.getDate() + 1); return t; })()]
    : PRESETS.find((p) => p[0] === preset)![2]();
  const qs = new URLSearchParams({ from: from.toISOString(), to: to.toISOString(), ...(co !== 'all' ? { companyId: co } : {}) });
  const { data: s, error } = usePoll(() => api<Summary>('GET', `/api/reports/summary?${qs}`), [qs.toString()], 60000);

  const csv = async () => {
    const res = await fetch(`/api/reports/jobs.csv?${qs}`, { headers: { authorization: `Bearer ${token.get()}` } });
    const url = URL.createObjectURL(await res.blob());
    Object.assign(document.createElement('a'), { href: url, download: `jobcarder-jobs-${ymd(from)}.csv` }).click();
    URL.revokeObjectURL(url);
  };

  return (
    <main className="pad reports">
      <div className="dhead">
        <h1>Reports</h1>
        <div className="seg light" role="group" aria-label="Period">
          {PRESETS.map(([k, l]) => <button key={k} aria-pressed={preset === k} onClick={() => setPreset(k)}>{l}</button>)}
          <button aria-pressed={preset === 'custom'} onClick={() => setPreset('custom')}>Custom</button>
        </div>
      </div>
      {preset === 'custom' && <div className="bar"><label className="inl">From <input type="date" value={custom[0]} onChange={(e) => setCustom([e.target.value, custom[1]])} /></label>
        <label className="inl">To <input type="date" value={custom[1]} onChange={(e) => setCustom([custom[0], e.target.value])} /></label></div>}
      {error && <p className="err">{error}</p>}
      {s && (
        <>
          <div className="figs">
            <div><span>Completed</span><b>{s.totals.completed}</b><span className="mute small">{s.totals.created} created</span></div>
            <div><span>On time</span><b>{pct(s.totals.on_time, s.totals.with_due)}</b><span className="mute small">of jobs with a due date</span></div>
            <div><span>Signed off</span><b>{s.totals.signed}</b></div>
            <div><span>Open now</span><b>{s.totals.open_now}</b><span className={s.totals.overdue_now ? 'why red' : 'mute small'}>{s.totals.overdue_now} overdue</span></div>
          </div>

          <section className="panel">
            <h2>Technicians</h2>
            <div className="scroll"><table>
              <thead><tr><th>Technician</th><th>Completed</th><th>On time</th><th>Average time on site</th><th>Open now</th></tr></thead>
              <tbody>{s.technicians.map((t) => <tr key={t.id}><td>{t.name}</td><td>{t.completed}</td><td>{pct(t.on_time, t.with_due)}</td>
                <td>{t.avg_work_hours != null ? `${t.avg_work_hours.toFixed(1)} h` : '–'}</td><td>{t.open_now}</td></tr>)}</tbody>
            </table></div>
          </section>

          <div className="split even">
            <section className="panel"><h2>Completed by job type</h2><Bars rows={s.jobTypes.map((r) => ({ name: r.name, value: r.completed }))} /></section>
            <section className="panel"><h2>Top customers</h2><Bars rows={s.customers.map((r) => ({ name: r.name, value: r.completed }))} /></section>
          </div>

          <div className="split even">
            <section className="panel">
              <h2>Parts used</h2>
              {s.parts.length ? <div className="scroll"><table><thead><tr><th>Part</th><th>Quantity</th><th>Jobs</th></tr></thead>
                <tbody>{s.parts.map((p) => <tr key={p.name + p.unit}><td>{p.name}</td><td>{p.qty}{p.unit ? ` ${p.unit}` : ''}</td><td>{p.jobs}</td></tr>)}</tbody></table></div>
                : <p className="mute">No parts on jobs completed in this period.</p>}
            </section>
            <section className="panel">
              <h2>Sync health</h2>
              <p className="mute small">Whether job cards reach phones quickly and technicians' updates reach the office.</p>
              <dl className="kv">
                <dt>Average time to reach a phone</dt><dd>{s.sync.avg_pickup_min != null ? `${s.sync.avg_pickup_min.toFixed(1)} min` : '–'}</dd>
                <dt>Took over 15 min</dt><dd>{s.sync.slow_pickups} of {s.sync.sent}</dd>
                <dt>Updates from phones that arrived late</dt><dd>{s.sync.late_updates} of {s.sync.phone_updates} <span className="mute small">(over 10 min, usually no signal)</span></dd>
              </dl>
              <h2 style={{ marginTop: 16 }}>Workshop</h2>
              <dl className="kv">
                <dt>Booked in</dt><dd>{s.workshop.booked_in}</dd>
                <dt>Sent out</dt><dd>{s.workshop.sent_out}</dd>
                <dt>Collected</dt><dd>{s.workshop.collected}</dd>
                <dt>Average turnaround</dt><dd>{s.workshop.avg_turnaround_days != null ? `${s.workshop.avg_turnaround_days.toFixed(1)} days` : '–'}</dd>
                <dt>In the workshop now</dt><dd>{s.workshop.in_workshop_now}</dd>
              </dl>
            </section>
          </div>
          <div className="actions"><button onClick={csv}>Download job list for Excel (CSV)</button></div>
        </>
      )}
    </main>
  );
}
