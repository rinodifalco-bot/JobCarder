import { useEffect, useRef, useState } from 'react';
import { companyShort, dayhm } from '../format';
import { stillOut, toNumber, units, where, type Api, type Out } from './common';

/** Put items back: find where they went out, say how many came back. */
export function BringBack({ api }: { api: Api }) {
  const [q, setQ] = useState('');
  const [outs, setOuts] = useState<Out[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; warning?: string | null } | null>(null);
  const [err, setErr] = useState('');
  const box = useRef<HTMLInputElement>(null);
  const latest = useRef(q); // an answer to an older search is dropped
  latest.current = q;
  const load = (enter = false) => api<Out[]>('GET', `/api/stock/outs?view=open&q=${encodeURIComponent(q.trim())}`).then((r) => {
    if (latest.current !== q) return;
    setOuts(r); setErr('');
    if (enter && r.length === 1) setOpen(r[0].id);
  }, (e) => setErr(e.message));
  useEffect(() => { const t = setTimeout(() => load(), 200); return () => clearTimeout(t); }, [q]);
  useEffect(() => { box.current?.focus(); }, []);
  return (
    <div className="stockBack">
      <input ref={box} className="scan" type="search" aria-label="Find what was taken" placeholder="Scan the item, or type a name, job, customer, quote or ST number" value={q}
        onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.currentTarget.select(); setMsg(null); load(true); } }} />
      {msg && <p role="status" className="ok">{msg.text}</p>}
      {msg?.warning && <p className="alert amber" role="alert">{msg.warning}</p>}
      {err && <p className="err" role="alert">{err}</p>}
      {outs && !outs.length && <p className="mute">{q ? 'Nothing that is still out matches.' : 'Nothing is out.'}</p>}
      <ul className="outs">
        {(outs ?? []).map((o) => (
          <li key={o.id}>
            <div className="row2"><b>{o.ref_no} · {where(o)}</b><span className={`chip ${o.company_id}`}>{companyShort(o.company_id)}</span></div>
            <p className="mute small">Taken by {o.taken_by_name}, {dayhm(o.taken_at)}</p>
            {open === o.id ? <Lines out={o} scanned={q.trim().toUpperCase()} api={api} onCancel={() => setOpen(null)} onDone={(text, warning) => { setMsg({ text, warning }); setOpen(null); setQ(''); load(); box.current?.focus(); }} />
              : <div className="row2"><span>{o.lines.filter((l) => stillOut(l) > 0).map((l) => `${units(stillOut(l), l.unit)} × ${l.name}`).join(', ')}</span><button className="sm" onClick={() => { setMsg(null); setOpen(o.id); }}>Bring back…</button></div>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Lines({ out, scanned, api, onDone, onCancel }: { out: Out; scanned: string; api: Api; onDone: (text: string, warning: string | null) => void; onCancel: () => void }) {
  const lines = out.lines.filter((l) => stillOut(l) > 0);
  const [qty, setQty] = useState<Record<string, string>>({});
  const key = (l: { id: string }, s: string) => `${l.id} ${s}`;
  const [serials, setSerials] = useState(() => lines.flatMap((l) => l.serials.filter((s) => s === scanned).map((s) => key(l, s))));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (all: boolean) => {
    const back = lines.map((l) => (l.serials.length
      ? { lineId: l.id, serials: l.serials.filter((s) => all || serials.includes(key(l, s))) }
      : { lineId: l.id, qty: all ? stillOut(l) : toNumber(qty[l.id] ?? '') })).filter((l) => ('serials' in l ? l.serials!.length : l.qty! > 0));
    if (!back.length) return setErr('Fill in how many came back.');
    setBusy(true); setErr('');
    try { const r = await api<{ back: string; warning: string | null }>('POST', `/api/stock/outs/${out.id}/return`, { lines: back }); onDone(`Back in the storeroom from ${out.ref_no}: ${r.back}`, r.warning); }
    catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <form onSubmit={(e) => { e.preventDefault(); save(false); }}>
      {lines.map((l) => (
        <div key={l.id} className="backLine">
          <span>{l.name}<span className="mute small"> · {units(stillOut(l), l.unit)} out</span></span>
          {l.serials.length ? <span>{l.serials.map((s) => <label key={s} className="check"><input type="checkbox" checked={serials.includes(key(l, s))} onChange={(e) => setSerials(e.target.checked ? [...serials, key(l, s)] : serials.filter((x) => x !== key(l, s)))} /> {s}</label>)}</span>
            : <input aria-label={`How many came back: ${l.name}`} placeholder="How many?" inputMode="decimal" value={qty[l.id] ?? ''} onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })} />}
        </div>
      ))}
      {err && <p className="err" role="alert">{err}</p>}
      <div className="actions"><button className="pri" disabled={busy}>Bring these back</button><button type="button" disabled={busy} onClick={() => save(true)}>Everything came back</button><button type="button" onClick={onCancel}>Cancel</button></div>
    </form>
  );
}
