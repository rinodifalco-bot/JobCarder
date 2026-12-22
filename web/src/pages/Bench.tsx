import { useCallback, useEffect, useRef, useState } from 'react';
import { imageUrl, uploadPhoto } from '../api';
import { dayhm, companyShort } from '../format';
import { DropInput } from '../components/Dropdown';
import { PhotoButtons } from '../components/PhotoButtons';
import { TextPick, warrantyText } from '../components/Pick';
import { WS_LABEL } from './Workshop';
import { Hit, type BibleHit } from './Bible';
import { Storeroom } from '../stock/Storeroom';

/**
 * Workshop bench: a shared PC or tablet in the workshop. Staff tap their name, type their PIN, and work on
 * workshop job cards without a phone. The bench is set up once by an administrator; the bench token lives in
 * this browser. People's sessions are kept in memory only, and end after a few idle minutes.
 */

/** The storeroom computer works the same way, with stock instead of jobs. */
const KINDS = {
  workshop: { key: 'jobcarder.bench', title: 'Workshop bench', ask: "Who's working?", setup: 'Set up this computer as a workshop bench', about: 'Workshop staff will then sign in here with their name and a PIN, without a phone.' },
  storeroom: { key: 'jobcarder.storeroom', title: 'Storeroom', ask: "Who's taking or bringing stock?", setup: 'Set up this computer for the storeroom', about: 'Everyone who takes stock will then sign in here with their name and a PIN.' },
};
type Kind = keyof typeof KINDS;
const IDLE_MS = 5 * 60000;
const HOURS = ['0.25', '0.5', '0.75', '1', '1.5', '2', '2.5', '3', '4', '5', '6', '7', '8'];
const STEPS = ['diagnosing', 'awaiting_parts', 'in_repair', 'ready'] as const;

interface Person { id: string; name: string; role: string; manage?: boolean }
interface Job {
  id: string; job_no: string; company_id: string; customer_name: string; item_description: string | null; item_make: string | null; item_model: string | null;
  workshop_status: string | null; due_at: string | null; booked_in_at: string | null; assigned_to: string | null; tech_name: string | null; under_warranty: boolean | null; my_timer: boolean;
}
interface Detail extends Job {
  contact_name: string | null; description: string; item_serial: string | null; item_accessories: string | null; item_condition: string | null; item_password: string | null;
  warranty_notes: string | null; status: string; repair_vendor: string | null; fault_found: string | null; resolution: string | null;
  notes: { id: string; body: string; written_at: string; author: string | null }[]; parts: { id: string; name: string; qty: number; unit: string | null }[];
  photos: { id: string; tag: string | null; taken_at: string }[]; time: { user_id: string; name: string; hours: number; running: boolean }[];
  myTimer: { job_id: string; started_at: string; elapsed_s: number } | null;
  loadedAt?: number;
}

class BenchError extends Error { constructor(public status: number, m: string) { super(m); } }

async function call<T = any>(method: string, url: string, body: unknown, headers: Record<string, string>): Promise<T> {
  const res = await fetch(url, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) throw new BenchError(res.status, data?.error ?? `Request failed (${res.status})`);
  return data as T;
}

const item = (j: { item_description: string | null; item_make: string | null; item_model: string | null }) => [j.item_description, j.item_make, j.item_model].filter(Boolean).join(' · ') || 'Item';
const hhmm = (ms: number) => { const m = Math.max(0, Math.floor(ms / 60000)); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };

export function Bench({ kind = 'workshop' }: { kind?: Kind }) {
  const K = KINDS[kind];
  const [benchToken, setBenchToken] = useState(() => localStorage.getItem(K.key));
  const [benchName, setBenchName] = useState('');
  const [people, setPeople] = useState<Person[] | null>(null);
  const [err, setErr] = useState('');
  const [who, setWho] = useState<Person | null>(null);
  const [session, setSession] = useState<{ token: string; user: Person } | null>(null);

  const loadPeople = useCallback(() => {
    if (!benchToken) return;
    call<{ bench: { name: string }; people: Person[] }>('GET', '/api/bench/people', undefined, { 'x-bench-token': benchToken })
      .then((r) => { setBenchName(r.bench.name); setPeople(r.people); setErr(''); })
      .catch((e: BenchError) => {
        if (e.status === 401) { localStorage.removeItem(K.key); setBenchToken(null); }
        setErr(e.message);
      });
  }, [benchToken]);
  useEffect(() => { loadPeople(); }, [loadPeople]);

  const signOut = useCallback(async (stopTimer = false) => {
    if (session && kind === 'workshop') await call('POST', '/api/bench/signout', { stopTimer }, { authorization: `Bearer ${session.token}` }).catch(() => {});
    setSession(null); setWho(null); loadPeople();
  }, [session, loadPeople]);

  // Sign out after a few minutes without anyone touching the screen. A running timer keeps going.
  useEffect(() => {
    if (!session) return;
    let t = setTimeout(() => signOut(false), IDLE_MS);
    const bump = () => { clearTimeout(t); t = setTimeout(() => signOut(false), IDLE_MS); };
    const evs = ['pointerdown', 'keydown', 'scroll'];
    evs.forEach((e) => addEventListener(e, bump, { passive: true }));
    return () => { clearTimeout(t); evs.forEach((e) => removeEventListener(e, bump)); };
  }, [session, signOut]);

  if (!benchToken) return <SetUp kind={kind} onDone={(t) => { localStorage.setItem(K.key, t); setBenchToken(t); }} note={err} />;
  if (session && kind === 'storeroom') return <Storeroom user={session.user} name={benchName} token={session.token} onSignOut={() => signOut()}
    api={(method, url, body) => call(method, url, body, { authorization: `Bearer ${session.token}` })} />;
  if (session) return <Working session={session} benchName={benchName} onSignOut={signOut} />;
  if (who) return <PinPad title={K.title} person={who} benchToken={benchToken} onBack={() => setWho(null)} onIn={setSession} />;
  return (
    <main className="bench">
      <header className="benchTop"><b>JobCarder</b> <span>{K.title}{benchName && benchName !== K.title ? ` · ${benchName}` : ''}</span></header>
      <h1>{K.ask}</h1>
      {err && <p className="err">{err}</p>}
      {people && !people.length && <p className="mute">Nobody has a PIN yet. The office sets PINs on the Team page.</p>}
      <div className="people">{(people ?? []).map((p) => <button key={p.id} onClick={() => setWho(p)}>{p.name}</button>)}</div>
    </main>
  );
}

function SetUp({ kind, onDone, note }: { kind: Kind; onDone: (benchToken: string) => void; note: string }) {
  const [f, setF] = useState({ email: '', password: '', name: KINDS[kind].title });
  const [err, setErr] = useState(note);
  return (
    <main className="bench narrow">
      <header className="benchTop"><b>JobCarder</b> <span>{KINDS[kind].title}</span></header>
      <h1>{KINDS[kind].setup}</h1>
      <p>{KINDS[kind].about} An administrator signs in once to set it up. Their sign-in isn't kept.</p>
      <form className="panel" onSubmit={async (e) => {
        e.preventDefault(); setErr('');
        try {
          const login = await call<{ token: string }>('POST', '/api/auth/login', { email: f.email, password: f.password }, {});
          const r = await call<{ benchToken: string }>('POST', '/api/benches', { name: f.name.trim(), kind }, { authorization: `Bearer ${login.token}` });
          onDone(r.benchToken);
        } catch (x) { setErr((x as Error).message); }
      }}>
        <label htmlFor="bn">Name for this computer</label><input id="bn" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
        <label htmlFor="be">Administrator email</label><input id="be" type="email" autoComplete="username" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required />
        <label htmlFor="bp">Password</label><input id="bp" type="password" autoComplete="current-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required />
        {err && <p className="err">{err}</p>}
        <div className="actions"><button className="pri">Set up</button></div>
      </form>
    </main>
  );
}

function PinPad({ title, person, benchToken, onBack, onIn }: { title: string; person: Person; benchToken: string; onBack: () => void; onIn: (s: { token: string; user: Person }) => void }) {
  const [pin, setPin] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async (p = pin) => {
    if (p.length < 4 || busy) return;
    setBusy(true); setErr('');
    try { onIn(await call('POST', '/api/bench/login', { userId: person.id, pin: p }, { 'x-bench-token': benchToken })); }
    catch (e) { setErr((e as Error).message); setPin(''); } finally { setBusy(false); }
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) setPin((p) => (p.length < 8 ? p + e.key : p));
      else if (e.key === 'Backspace') setPin((p) => p.slice(0, -1));
      else if (e.key === 'Enter') go();
      else if (e.key === 'Escape') onBack();
    };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  });
  return (
    <main className="bench narrow">
      <header className="benchTop"><b>JobCarder</b> <span>{title}</span></header>
      <h1>{person.name}</h1>
      <p className="pinDots" aria-label={`${pin.length} digits entered`}>{pin.length ? '●'.repeat(pin.length) : 'Type your PIN'}</p>
      {err && <p className="err" role="alert">{err}</p>}
      <div className="pinpad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => <button key={d} onClick={() => setPin((p) => (p.length < 8 ? p + d : p))}>{d}</button>)}
        <button onClick={onBack} className="sm">Back</button>
        <button onClick={() => setPin((p) => (p.length < 8 ? p + '0' : p))}>0</button>
        <button className="pri" disabled={pin.length < 4 || busy} onClick={() => go()}>OK</button>
      </div>
      {pin.length > 0 && <button className="link dark" onClick={() => setPin('')}>Clear</button>}
    </main>
  );
}

function Working({ session, benchName, onSignOut }: { session: { token: string; user: Person }; benchName: string; onSignOut: (stopTimer?: boolean) => void }) {
  const auth = { authorization: `Bearer ${session.token}` };
  const api = <T = any,>(method: string, url: string, body?: unknown) => call<T>(method, url, body, auth);
  const [open, setOpen] = useState<string | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [q, setQ] = useState('');
  const [msg, setMsg] = useState('');
  const [confirmOut, setConfirmOut] = useState(false);
  const scan = useRef<HTMLInputElement>(null);

  const load = useCallback(() => { api<Job[]>('GET', `/api/bench/jobs?q=${encodeURIComponent(q)}`).then(setJobs, (e) => setMsg(e.message)); }, [q]);
  useEffect(() => { const t = setTimeout(load, 200); return () => clearTimeout(t); }, [load]);
  useEffect(() => { if (!open) scan.current?.focus(); }, [open]);
  const running = jobs.find((j) => j.my_timer);

  return (
    <main className="bench">
      <header className="benchTop">
        <b>JobCarder</b> <span>Workshop bench{benchName ? ` · ${benchName}` : ''}</span>
        <span className="grow" />
        <span>{session.user.name}</span>
        <button className="sm" onClick={() => (running ? setConfirmOut(true) : onSignOut(false))}>Sign out</button>
      </header>
      {confirmOut && (
        <div className="panel benchConfirm">
          <p>Your timer is running on <b>{running?.job_no}</b>.</p>
          <div className="actions"><button className="pri" onClick={() => onSignOut(true)}>Stop the timer and sign out</button>
            <button onClick={() => onSignOut(false)}>Keep it running and sign out</button><button onClick={() => setConfirmOut(false)}>Stay signed in</button></div>
        </div>
      )}
      {open ? <JobView id={open} api={api} token={session.token} me={session.user} onBack={() => { setOpen(null); load(); }} /> : (
        <>
          <input ref={scan} className="scan" type="search" aria-label="Scan a label or search" placeholder="Scan a job label, or type a job number, customer or item"
            value={q} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              const exact = jobs.find((j) => j.job_no.toLowerCase() === q.trim().toLowerCase()) ?? (jobs.length === 1 ? jobs[0] : null);
              if (exact) { setOpen(exact.id); setQ(''); } else setMsg(`No open workshop job matches "${q}".`);
            }} />
          {msg && <p className="mute" role="status">{msg}</p>}
          <div className="benchJobs">
            {jobs.map((j) => (
              <button key={j.id} className={`benchJob ${j.assigned_to === session.user.id ? 'mine' : ''}`} onClick={() => setOpen(j.id)}>
                <span className="row2"><b>{j.job_no}</b>{j.my_timer ? <span className="chip run">Timer running</span> : <span className={`chip ${j.company_id}`}>{companyShort(j.company_id)}</span>}</span>
                <span>{item(j)}</span>
                <span className="mute small">{j.customer_name} · {WS_LABEL[j.workshop_status ?? 'booked_in']}{j.tech_name ? ` · ${j.tech_name}` : ''}</span>
                {j.due_at && <span className="small">Promised {dayhm(j.due_at)}</span>}
              </button>
            ))}
          </div>
          {!jobs.length && <p className="mute">No open workshop jobs{q ? ' match' : ''}.</p>}
        </>
      )}
    </main>
  );
}

function Photo({ id, token, label }: { id: string; token: string; label: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [big, setBig] = useState(false);
  useEffect(() => { let u: string | null = null; imageUrl(id, token).then((x) => { u = x; setSrc(x); }, () => {}); return () => { if (u) URL.revokeObjectURL(u); }; }, [id]);
  return (
    <>
      <button className="photo" onClick={() => setBig(true)} aria-label={`Open ${label}`}>{src ? <img src={src} alt={label} /> : <span className="ph" />}<span>{label}</span></button>
      {big && src && <dialog open className="viewer" onClick={() => setBig(false)}><img src={src} alt={label} /><p>{label}</p><button onClick={() => setBig(false)}>Close</button></dialog>}
    </>
  );
}

function JobView({ id, api, token, me, onBack }: { id: string; api: <T = any>(m: string, u: string, b?: unknown) => Promise<T>; token: string; me: Person; onBack: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [similar, setSimilar] = useState<BibleHit[]>([]);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');
  const [fix, setFix] = useState<{ found: string; fix: string } | null>(null);
  const [readyForm, setReadyForm] = useState(false);
  const [hours, setHours] = useState('');
  const [partQ, setPartQ] = useState('');
  const [partQty, setPartQty] = useState('1');
  const [parts, setParts] = useState<{ id: string; name: string; code: string | null; unit: string | null }[]>([]);
  const [tag, setTag] = useState('During');
  const [L, setL] = useState<Record<string, string[]>>({});
  const [now, setNow] = useState(Date.now());

  const load = useCallback(() => api<Detail>('GET', `/api/bench/jobs/${id}`).then((x) => { setD({ ...x, loadedAt: Date.now() }); setFix((f) => f ?? { found: x.fault_found ?? '', fix: x.resolution ?? '' }); }, (e) => setErr(e.message)), [id]);
  useEffect(() => { load(); api<BibleHit[]>('GET', `/api/cards/${id}/similar`).then(setSimilar, () => {}); }, [id]);
  useEffect(() => { api<Record<string, string[]>>('GET', '/api/bench/lists').then(setL, () => {}); }, []);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 15000); return () => clearInterval(t); }, []);
  useEffect(() => { const t = setTimeout(() => { api('GET', `/api/bench/parts?q=${encodeURIComponent(partQ)}`).then(setParts, () => {}); }, 200); return () => clearTimeout(t); }, [partQ]);

  const act = async (fn: () => Promise<unknown>, done: string) => {
    setErr(''); setMsg('');
    try { await fn(); setMsg(done); await load(); } catch (e) { setErr((e as Error).message); }
  };
  if (!d) return <p className="mute">{err || 'Loading…'}</p>;
  const st = d.workshop_status ?? 'booked_in';
  const timerHere = d.myTimer?.job_id === d.id;
  const total = d.time.reduce((s, t) => s + t.hours, 0);

  return (
    <div className="benchJobView">
      <div className="row2"><button className="sm" onClick={onBack}>← All jobs</button>{msg && <span className="ok small" role="status">{msg}</span>}</div>
      {err && <p className="err" role="alert">{err}</p>}
      <h1>{d.job_no} · {item(d)}</h1>
      <p>{d.customer_name}{d.contact_name ? ` (${d.contact_name})` : ''} · <b>{WS_LABEL[st]}</b>{d.tech_name ? ` · ${d.tech_name}` : ' · not taken yet'}
        {d.under_warranty && <> · <span className="chip wty">Warranty</span></>}</p>

      <div className="benchCols">
        <section>
          <h2>Fault reported</h2>
          <p className="pre big">{d.description}</p>
          <dl className="kv">
            {d.item_serial && <><dt>Serial</dt><dd>{d.item_serial}</dd></>}
            {d.item_condition && <><dt>Condition</dt><dd>{d.item_condition}</dd></>}
            {d.item_accessories && <><dt>Left with it</dt><dd>{d.item_accessories}</dd></>}
            {d.item_password && <><dt>Password</dt><dd>{d.item_password}</dd></>}
            <dt>Warranty</dt><dd>{warrantyText(d.under_warranty)}{d.warranty_notes ? ` · ${d.warranty_notes}` : ''}</dd>
            <dt>Booked in</dt><dd>{dayhm(d.booked_in_at)}{d.due_at ? ` · promised ${dayhm(d.due_at)}` : ''}</dd>
          </dl>
          {d.photos.length > 0 && <div className="photos">{d.photos.map((p) => <Photo key={p.id} id={p.id} token={token} label={`${p.tag ?? 'Photo'} · ${dayhm(p.taken_at)}`} />)}</div>}
          <div className="photoPick">
            <select aria-label="Photo type" value={tag} onChange={(e) => setTag(e.target.value)} style={{ width: 'auto' }}>{['Booked in', 'Before', 'During', 'After', 'Damage found'].map((t) => <option key={t}>{t}</option>)}</select>
            <PhotoButtons onFiles={async (files) => {
              await act(async () => {
                if (d.assigned_to !== me.id && me.role === 'tech') await api('POST', `/api/bench/jobs/${id}/take`, {});
                for (const f of files) await uploadPhoto(id, f, tag, token);
              }, `${files.length} photo(s) added.`);
            }} />
          </div>
          {similar.length > 0 && (
            <details className="similar" open>
              <summary><b>Similar past faults ({similar.length})</b> <span className="small mute">from the workshop bible</span></summary>
              {similar.map((h) => <Hit key={h.id} h={h} compact />)}
            </details>
          )}
        </section>

        <section>
          <h2>Time</h2>
          <div className="actions">
            {timerHere
              ? <button className="pri big" onClick={() => act(() => api('POST', `/api/bench/jobs/${id}/time/stop`, {}), 'Timer stopped.')}>Stop timer · {hhmm(d.myTimer!.elapsed_s * 1000 + now - (d.loadedAt ?? now))}</button>
              : <button className="pri big" onClick={() => act(async () => { const r = await api<{ stoppedOn: string | null }>('POST', `/api/bench/jobs/${id}/time/start`, {}); if (r.stoppedOn) setTimeout(() => setMsg(`Timer started. Your timer on ${r.stoppedOn} was stopped.`)); }, 'Timer started.')}>Start timer</button>}
          </div>
          <form className="row2" onSubmit={(e) => { e.preventDefault(); const h = Number(hours.replace(',', '.')); if (h > 0) act(() => api('POST', `/api/bench/jobs/${id}/time`, { hours: h }).then(() => setHours('')), `${h} h added.`); }}>
            <DropInput label="Hours worked" inputMode="decimal" placeholder="Or add hours, e.g. 1.5" value={hours} onChange={setHours} options={HOURS} />
            <button className="sm">Add time</button>
          </form>
          {d.time.length > 0 && <p className="small">{d.time.map((t) => `${t.name} ${t.hours.toFixed(2)} h${t.running ? ' (running)' : ''}`).join(' · ')} · total {total.toFixed(2)} h</p>}

          <h2>Status</h2>
          {st === 'sent_out' ? <p className="mute">At {d.repair_vendor ?? 'a supplier'}. The office books it back in when it returns.</p> : (
            <div className="actions">
              {STEPS.filter((s) => s !== st).map((s) => (
                <button key={s} className={s === 'ready' ? 'pri' : ''} onClick={() => (s === 'ready' ? setReadyForm(true) : act(() => api('POST', `/api/bench/jobs/${id}/status`, { status: s }), `Now: ${WS_LABEL[s]}.`))}>{WS_LABEL[s]}</button>
              ))}
            </div>
          )}

          <h2>Diagnosis and fix</h2>
          {fix && (
            <form onSubmit={(e) => {
              e.preventDefault();
              if (readyForm) act(() => api('POST', `/api/bench/jobs/${id}/status`, { status: 'ready', faultFound: fix.found.trim() || undefined, resolution: fix.fix.trim() || undefined }).then(() => setReadyForm(false)), 'Ready for collection. The office has been told.');
              else act(() => api('PATCH', `/api/bench/jobs/${id}/fix`, { faultFound: fix.found.trim() || null, resolution: fix.fix.trim() || null }), 'Saved.');
            }}>
              {readyForm && <p className="alert amber">Before marking it ready: what was wrong and what fixed it? This goes into the workshop bible.</p>}
              <TextPick id="bff" label="What was wrong" choose="Add a common cause…" options={L.finding ?? []} rows={2} value={fix.found} onChange={(v) => setFix({ ...fix, found: v })} placeholder="e.g. DC jack cracked on the board" />
              <TextPick id="bfx" label="What fixed it" choose="Add a common fix…" options={L.fix ?? []} rows={2} value={fix.fix} onChange={(v) => setFix({ ...fix, fix: v })} placeholder="e.g. Replaced DC jack" required={readyForm} />
              <div className="actions">
                {readyForm ? <><button className="pri">Mark ready for collection</button><button type="button" onClick={() => setReadyForm(false)}>Cancel</button></> : <button>Save</button>}
              </div>
            </form>
          )}

          <h2>Parts used</h2>
          {d.parts.length > 0 && <ul className="plain">{d.parts.map((p) => <li key={p.id}>{p.name} × {p.qty}{p.unit ? ` ${p.unit}` : ''}</li>)}</ul>}
          <form className="row2" onSubmit={(e) => {
            e.preventDefault();
            const hit = parts.find((p) => p.name.toLowerCase() === partQ.trim().toLowerCase() || (p.code ?? '').toLowerCase() === partQ.trim().toLowerCase());
            const qty = Number(partQty.replace(',', '.'));
            if (!partQ.trim() || !(qty > 0)) return;
            act(() => api('POST', `/api/bench/jobs/${id}/parts`, hit ? { partId: hit.id, qty } : { name: partQ.trim(), qty }).then(() => { setPartQ(''); setPartQty('1'); }), 'Part added.');
          }}>
            <DropInput label="Part" placeholder="Choose or type a part" value={partQ} onChange={setPartQ} options={parts.map((p) => ({ value: p.name, hint: p.code }))} />
            <input aria-label="Quantity" className="qty" inputMode="decimal" value={partQty} onChange={(e) => setPartQty(e.target.value)} />
            <button className="sm">Add part</button>
          </form>

          <h2>Notes</h2>
          {d.notes.length > 0 && <ul className="tl">{d.notes.map((n) => <li key={n.id}>{n.body}<small>{n.author} · {dayhm(n.written_at)}</small></li>)}</ul>}
          <form onSubmit={(e) => { e.preventDefault(); if (note.trim()) act(() => api('POST', `/api/bench/jobs/${id}/notes`, { body: note.trim() }).then(() => setNote('')), 'Note added.'); }}>
            <textarea aria-label="Add a note" rows={2} placeholder="What you tested, what you're waiting for…" value={note} onChange={(e) => setNote(e.target.value)} />
            <div className="actions"><button className="sm" disabled={!note.trim()}>Add note</button></div>
          </form>
        </section>
      </div>
    </div>
  );
}
