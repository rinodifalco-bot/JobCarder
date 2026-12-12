import { useEffect, useState } from 'react';
import { api } from '../api';
import { dayhm } from '../format';
import { useLists } from '../components/Pick';

export interface BibleHit {
  id: string; job_no: string; kind: string; item_description: string | null; item_make: string | null; item_model: string | null; job_type: string | null;
  description: string; fault_found: string | null; resolution: string | null; repair_vendor: string | null; finished_at: string | null;
  customer_name: string; tech_name: string | null; parts: string | null; notes: { body: string; author: string | null; at: string }[] | null;
}

export function Hit({ h, compact }: { h: BibleHit; compact?: boolean }) {
  const item = [h.item_description, h.item_make, h.item_model].filter(Boolean).join(' · ') || h.job_type || 'Job';
  return (
    <article className={`hit ${h.resolution ? 'fixed' : ''}`}>
      <header><b>{item}</b> <a href={`#/jobs/${h.id}`} className="small">{h.job_no}</a> <span className="mute small">{dayhm(h.finished_at)}{h.tech_name ? ` · ${h.tech_name}` : ''}</span></header>
      <dl className="kv">
        <dt>Fault reported</dt><dd className="pre">{h.description}</dd>
        {h.fault_found && <><dt>What was wrong</dt><dd className="pre">{h.fault_found}</dd></>}
        <dt>What fixed it</dt><dd className="pre">{h.resolution ?? <span className="mute">No fix recorded{h.repair_vendor ? ` (sent to ${h.repair_vendor})` : ''}</span>}</dd>
        {h.parts && <><dt>Parts used</dt><dd>{h.parts}</dd></>}
      </dl>
      {!compact && h.notes && h.notes.length > 0 && (
        <details><summary className="small">Notes ({h.notes.length})</summary>
          <ul className="tl">{h.notes.map((n, i) => <li key={i}>{n.body}<small>{n.author} · {dayhm(n.at)}</small></li>)}</ul>
        </details>
      )}
    </article>
  );
}

export function Bible() {
  const [q, setQ] = useState('');
  const [make, setMake] = useState('');
  const [type, setType] = useState('');
  const [hits, setHits] = useState<BibleHit[] | null>(null);
  const L = useLists();
  useEffect(() => {
    if (!q.trim() && !make && !type) { setHits(null); return; }
    const t = setTimeout(() => {
      const p = new URLSearchParams({ q, ...(make ? { make } : {}), ...(type ? { itemType: type } : {}) });
      api<BibleHit[]>('GET', `/api/bible?${p}`).then(setHits, () => setHits([]));
    }, 250);
    return () => clearTimeout(t);
  }, [q, make, type]);

  return (
    <main className="pad bible">
      <h1>Workshop bible</h1>
      <p className="mute small">Search every finished job for a fault and see what fixed it last time. Searches the item, the fault, what was found, the fix and the notes. Jobs with a recorded fix come first.</p>
      <div className="bar">
        <input type="search" autoFocus aria-label="Search past faults" placeholder="e.g. hAP no power, Latitude not charging, NVR no video" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Make" value={make} onChange={(e) => setMake(e.target.value)}><option value="">Any make</option>{(L.item_make ?? []).map((m) => <option key={m}>{m}</option>)}</select>
        <select aria-label="Item type" value={type} onChange={(e) => setType(e.target.value)}><option value="">Any item</option>{(L.item_type ?? []).map((m) => <option key={m}>{m}</option>)}</select>
      </div>
      {hits === null ? <p className="mute">Type a fault, a make or a model to search.</p> : hits.length === 0 ? <p className="mute">Nothing found. Try fewer words.</p> : (
        <>
          <p className="small mute">{hits.length === 50 ? 'First 50 results' : `${hits.length} result(s)`}</p>
          <div className="hits">{hits.map((h) => <Hit key={h.id} h={h} />)}</div>
        </>
      )}
    </main>
  );
}
