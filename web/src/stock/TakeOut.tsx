import { useEffect, useState } from 'react';
import { DropInput } from '../components/Dropdown';
import { uuid } from '../uuid';
import { rowQty, rowsProblem, toLines, units, type Api, type Choices, type Job, type Row } from './common';
import { Basket } from './ItemScan';

type Dest = 'job' | 'sale' | 'vehicle' | 'office';
const DEST: [Dest, string][] = [['job', 'A job'], ['sale', 'A sale'], ['vehicle', "A technician's vehicle"], ['office', 'Office use']];
const CO: [string, string][] = [['lanlink', 'LAN Link'], ['goconnect', 'Go Connect']];
const blank = { companyId: '', customer: '', quoteNo: '', fileNo: '', forUser: '', note: '' };

/** Take items out of the storeroom: scan them, say what they are for. */
export function TakeOut({ api, onDone }: { api: Api; onDone?: () => void }) {
  const [id, setId] = useState(uuid);
  const [rows, setRows] = useState<Row[]>([]);
  const [dest, setDest] = useState<Dest | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [f, setF] = useState(blank);
  const [choices, setChoices] = useState<Choices | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ refNo: string; rows: Row[]; sale: boolean } | null>(null);
  useEffect(() => { api<Choices>('GET', '/api/stock/choices').then(setChoices, (e) => setErr(e.message)); }, []);
  const set = (k: keyof typeof blank) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const problem = rowsProblem(rows) || (!dest ? 'Choose what it is for.' : dest === 'job' ? (job ? '' : 'Choose the job card.')
    : !f.companyId ? 'Choose LAN Link or Go Connect.'
      : dest === 'sale' ? (!f.customer.trim() ? 'Fill in the customer.' : !f.quoteNo.trim() && !f.fileNo.trim() ? 'Fill in the quote number or the file number.' : '')
        : dest === 'vehicle' && !f.forUser ? 'Choose whose vehicle.' : '');
  const save = async () => {
    if (problem || busy) return setErr(problem);
    setBusy(true); setErr('');
    try {
      const customerId = choices?.customers.find((c) => c.company_id === f.companyId && c.name.toLowerCase() === f.customer.trim().toLowerCase())?.id;
      const r = await api<{ refNo: string }>('POST', '/api/stock/outs', {
        id, destination: dest, companyId: f.companyId || undefined, jobId: dest === 'job' ? job?.id : null, customerId, customerName: f.customer, quoteNo: f.quoteNo, fileNo: f.fileNo,
        forUser: f.forUser || null, note: f.note, lines: toLines(rows),
      });
      setDone({ refNo: r.refNo, rows, sale: dest === 'sale' });
      setId(uuid()); setRows([]); setDest(null); setJob(null); setF(blank);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  if (done) return (
    <div className="panel stockDone" role="status">
      <h2>{done.refNo} is saved</h2>
      <ul className="plain">{done.rows.map((r) => <li key={r.item.id}>{units(rowQty(r), r.item.unit)} × {r.item.name}</li>)}</ul>
      <p>Bringing something back? Scan it, or search for {done.refNo}.</p>
      {done.sale && (onDone ? <p>If it must be delivered, the office makes the delivery note.</p> : <p><a href="#/stock/pod">Make the delivery note</a></p>)}
      <div className="actions">{onDone && <button className="pri big" onClick={onDone}>Finished, sign out</button>}<button className={onDone ? 'big' : 'pri'} onClick={() => setDone(null)}>Take something else</button></div>
    </div>
  );
  return (
    <div className="benchCols">
      <section>
        <h2>1. What are you taking?</h2>
        <Basket api={api} rows={rows} setRows={setRows} placeholder="Scan a barcode, or type a name" onJob={(j) => { setDest('job'); setJob(j); }} />
      </section>
      <section>
        <h2>2. What is it for?</h2>
        <div className="picks">{DEST.map(([k, l]) => <button key={k} type="button" aria-pressed={dest === k} onClick={() => setDest(k)}>{l}</button>)}</div>
        {dest === 'job' && <JobPick api={api} job={job} onPick={setJob} />}
        {dest && dest !== 'job' && <>
          <p className="lbl">Which company?</p>
          <div className="picks">{CO.map(([k, l]) => <button key={k} type="button" aria-pressed={f.companyId === k} onClick={() => setF({ ...f, companyId: k })}>{l}</button>)}</div>
        </>}
        {dest === 'sale' && <>
          <label htmlFor="scu">Customer</label>
          <DropInput id="scu" value={f.customer} onChange={(v) => setF({ ...f, customer: v })} placeholder="Choose or type a customer" options={(choices?.customers ?? []).filter((c) => !f.companyId || c.company_id === f.companyId).map((c) => c.name)} />
          <div className="grid2">
            <div><label htmlFor="squ">Quote number</label><input id="squ" autoComplete="off" value={f.quoteNo} onChange={set('quoteNo')} /></div>
            <div><label htmlFor="sfi">or file number</label><input id="sfi" autoComplete="off" value={f.fileNo} onChange={set('fileNo')} /></div>
          </div>
        </>}
        {dest === 'vehicle' && <>
          <label htmlFor="sve">Whose vehicle?</label>
          <select id="sve" value={f.forUser} onChange={set('forUser')}><option value="">Choose…</option>{choices?.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        </>}
        {dest && <><label htmlFor="sno">Note (optional)</label><input id="sno" autoComplete="off" value={f.note} onChange={set('note')} /></>}
        {err && <p className="err" role="alert">{err}</p>}
        <div className="actions"><button type="button" className="pri big" disabled={busy} onClick={save}>Take out</button></div>
      </section>
    </div>
  );
}

function JobPick({ api, job, onPick }: { api: Api; job: Job | null; onPick: (j: Job | null) => void }) {
  const [q, setQ] = useState('');
  const [jobs, setJobs] = useState<Job[]>([]);
  useEffect(() => { const t = setTimeout(() => { api<Job[]>('GET', `/api/stock/jobs?q=${encodeURIComponent(q)}`).then(setJobs, () => {}); }, 200); return () => clearTimeout(t); }, [q]);
  if (job) return <p className="chosen"><span><b>{job.job_no}</b> · {job.customer_name}<br /><span className="mute small">{job.description.slice(0, 120)}</span></span><button type="button" className="sm" onClick={() => onPick(null)}>Change</button></p>;
  const options = jobs.map((j) => ({ value: `${j.job_no} · ${j.customer_name}`, hint: [j.tech_name, j.description.slice(0, 60)].filter(Boolean).join(' · ') }));
  const pick = (j?: Job) => { if (j) { onPick(j); setQ(''); } };
  return <>
    <label htmlFor="sjo">Job card</label>
    <DropInput id="sjo" value={q} onChange={setQ} placeholder="Job number, customer or technician" options={options} onPick={(o) => pick(jobs[options.indexOf(o as (typeof options)[number])])}
      onEnter={() => pick(jobs.find((j) => j.job_no.toLowerCase() === q.trim().toLowerCase()) ?? (jobs.length === 1 ? jobs[0] : undefined))} />
    <p className="mute small">Or scan the label of the job. The items go onto the job card.</p>
  </>;
}
