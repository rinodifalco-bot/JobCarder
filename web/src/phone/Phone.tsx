import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { api, token, type Me } from '../api';
import { dayhm, hm, STATUS_LABEL } from '../format';
import { atLeast, Engine, type JobView, type Snapshot } from './engine';
import { goodsText } from '../format';
import { Delivery, deliveryLabel } from './Delivery';
import { Job } from './Job';
import { Find } from '../stock/Find';
import type { Op } from './store';

/** The app for technicians and drivers. Jobs and deliveries are in one list; drivers only get deliveries. Runs in the phone's browser; everything is saved on the phone before it is sent (docs/SYNC.md). */
export function Phone({ me, hash, onSignOut }: { me: Me; hash: string; onSignOut: () => void }) {
  const [fail, setFail] = useState('');
  const engine = useMemo(() => new Engine({
    user: me,
    token: token.get,
    onSignedOut: (used) => {
      if (token.get() === used) token.clear();
      dispatchEvent(new Event('jobcarder:signed-out'));
    },
  }), [me.id]);
  useEffect(() => {
    let live = true;
    engine.open().then(() => { if (live) engine.start(); }, () => setFail('This browser can\'t save job cards. Use Chrome, not in an incognito tab, and check that the phone has free space.'));
    navigator.storage?.persist?.().catch(() => {}); // only offered on https
    return () => { live = false; engine.stop(); };
  }, [engine]);
  const s = useSyncExternalStore(engine.subscribe, engine.getSnapshot);
  const [section, id] = hash.split('/').filter(Boolean);
  useEffect(() => { scrollTo(0, 0); }, [hash]);

  if (fail) return <main className="ph"><p className="alert">{fail}</p><button onClick={onSignOut}>Sign out</button></main>;
  if (!s.ready) return null;
  const job = section === 'jobs' && id ? s.jobs.find((j) => j.id === id) : undefined;
  return (
    <div className="phApp">
      <SyncBar s={s} />
      <main className="ph">
        {section === 'updates' ? <Updates s={s} engine={engine} me={me} onSignOut={onSignOut} />
          : section === 'find' && me.role === 'tech' ? <><a className="btn" href="#/jobs">Back to my jobs</a><h1>Find an item</h1><Find api={api} token={token.get()} /></>
          : job?.delivery ? <Delivery key={job.id} job={job} info={job.delivery} engine={engine} me={me} />
          : job ? <Job key={job.id} job={job} engine={engine} me={me} />
          : id && section === 'jobs' ? <Gone s={s} id={id} />
          : <JobList s={s} me={me} />}
      </main>
    </div>
  );
}

const count = (n: number) => `${n} update${n === 1 ? '' : 's'}`;

/** Always visible: is my work with the office or not? */
function SyncBar({ s }: { s: Snapshot }) {
  const at = s.lastOk ? (new Date(s.lastOk).toDateString() === new Date().toDateString() ? hm(new Date(s.lastOk)) : dayhm(new Date(s.lastOk))) : null;
  const [cls, text] =
    s.conn === 'offline' ? ['off', s.waiting ? `Can't reach the office. ${count(s.waiting)} saved on this phone, not sent yet` : `Can't reach the office${at ? `. Last in touch ${at}` : ''}`]
    : s.conn === 'error' ? ['off', `Problem at the office server. ${s.waiting ? `${count(s.waiting)} saved on this phone, not sent yet` : 'Trying again shortly'}`]
    : s.waiting ? ['wait', s.busy ? `Sending ${count(s.waiting)}…` : `${count(s.waiting)} not sent yet`]
    : s.conn === 'ok' ? ['ok', `Everything is with the office · ${at}`]
    : ['wait', 'Connecting to the office…'];
  return (
    <header className="phTop">
      <a href="#/updates" className={`phBar ${cls}`} role="status"><span>{text}</span><span className="phMore">Details</span></a>
      {s.refused > 0 && <a href="#/updates" className="phBar off" role="alert"><span>The office refused {count(s.refused)}</span><span className="phMore">See why</span></a>}
    </header>
  );
}

function JobList({ s, me }: { s: Snapshot; me: Me }) {
  const by = (a: JobView, b: JobView) => (a.dueAt ?? '9').localeCompare(b.dueAt ?? '9') || a.jobNo.localeCompare(b.jobNo);
  const open = s.jobs.filter((j) => !atLeast(j.status, 'done')).sort(by);
  const done = s.jobs.filter((j) => j.status === 'done').sort(by);
  const signed = s.jobs.filter((j) => j.status === 'signed').sort((a, b) => (b.signedAt ?? '').localeCompare(a.signedAt ?? ''));
  return (
    <>
      <h1>Hi {me.name.split(' ')[0]}</h1>
      {me.role === 'tech' && <a className="btn" href="#/find">Find an item: warranty and supplier</a>}
      {!open.length && <p className="mute">{s.lastOk ? `No open ${me.role === 'driver' ? 'deliveries' : 'jobs'}. New ones appear here by themselves.` : 'Waiting for your list from the office.'}</p>}
      {open.map((j) => <JobRow key={j.id} j={j} />)}
      {done.length > 0 && <h2>Done, waiting for a signature</h2>}
      {done.map((j) => <JobRow key={j.id} j={j} />)}
      {signed.length > 0 && <details><summary>{me.role === 'driver' ? 'Finished' : 'Signed off'} ({signed.length})</summary>{signed.map((j) => <JobRow key={j.id} j={j} />)}</details>}
    </>
  );
}

function JobRow({ j }: { j: JobView }) {
  const late = j.dueAt && !atLeast(j.status, 'done') && new Date(j.dueAt).getTime() < Date.now();
  return (
    <a className="phJob" href={`#/jobs/${j.id}`} style={{ borderLeftColor: j.brandColor }}>
      <span className="phRow"><b>{j.delivery ? `${j.delivery.type === 'deliver' ? 'Take to' : 'Collect from'} ` : ''}{j.customerName}</b>
        {!atLeast(j.status, 'opened') ? <span className="chip phNew">New</span> : <span className="chip">{j.delivery ? deliveryLabel(j) : STATUS_LABEL[j.status]}</span>}</span>
      <span>{j.jobNo}{j.jobType ? ` · ${j.jobType}` : ''}{['high', 'urgent'].includes(j.priority) && <b className="err"> · {j.priority === 'urgent' ? 'Urgent' : 'High priority'}</b>}</span>
      {j.delivery && <span>{j.delivery.goods ? goodsText(j.delivery.goods) : [j.itemDescription, j.delivery.make, j.delivery.model].filter(Boolean).join(' ')}</span>}
      {(j.siteAddress || j.itemDescription) && <span className="mute">{j.kind === 'workshop' ? j.itemDescription : j.siteAddress}</span>}
      {j.dueAt && <span className={late ? 'err' : 'mute'}>{late ? 'Overdue, was due' : 'Due'} {dayhm(j.dueAt)}</span>}
      {j.waiting > 0 && <span className="phWaiting">{count(j.waiting)} not sent yet</span>}
    </a>
  );
}

function Gone({ s, id }: { s: Snapshot; id: string }) {
  const left = s.ops.filter((o) => o.jobId === id && o.state === 'waiting').length + s.files.filter((f) => f.jobId === id && f.state === 'waiting' && f.kind === 'photo').length;
  return (
    <>
      <h1>This is no longer on your phone</h1>
      <p>The office moved it to someone else or cancelled it. Work you already did on it is kept{left ? `, and the ${count(left)} still on this phone will be sent` : ''}.</p>
      <a className="btn" href="#/jobs">Back to my list</a>
    </>
  );
}

const opText = (o: Op) => ({ open: 'Opened the job', start: 'Started', done: 'Marked done', note: 'Note', sign: 'Signature' })[o.kind];

function Updates({ s, engine, me, onSignOut }: { s: Snapshot; engine: Engine; me: Me; onSignOut: () => void }) {
  const [leaving, setLeaving] = useState(false);
  const items = [
    ...s.ops.map((o) => ({ key: o.opId, jobNo: o.jobNo, what: opText(o.op), detail: o.op.kind === 'note' ? o.op.text : o.op.kind === 'sign' ? `Signed by ${o.op.name}` : '', at: o.clientTime, state: o.state, reason: o.reason })),
    ...s.files.filter((f) => f.state === 'refused' || (f.state === 'waiting' && f.kind === 'photo'))
      .map((f) => ({ key: f.id, jobNo: f.jobNo, what: f.kind === 'photo' ? `Photo (${f.tag})` : 'Signature image', detail: '', at: f.takenAt, state: f.state, reason: f.reason })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const refused = items.filter((i) => i.state === 'refused');
  const waiting = items.filter((i) => i.state !== 'refused');
  const list = (xs: typeof items) => (
    <ul className="phList">{xs.map((i) => (
      <li key={i.key}><b>{i.jobNo} · {i.what}</b>{i.detail && <span className="pre">{i.detail}</span>}<span className="mute">{dayhm(i.at)}</span>{i.reason && <span className="err">{i.reason}</span>}</li>
    ))}</ul>
  );
  return (
    <>
      <a className="btn" href="#/jobs">Back to my list</a>
      <h1>Updates to the office</h1>
      {s.error && <p className="err">{s.error}</p>}
      {refused.length > 0 && (
        <section>
          <h2>Refused by the office</h2>
          <p>These did not reach the job card. Tell the office if they matter, then clear them.</p>
          {list(refused)}
          <button className="phBig" onClick={() => engine.dismissRefused()}>I've read these, clear them</button>
        </section>
      )}
      {waiting.length > 0 ? (
        <section><h2>Not sent yet ({waiting.length})</h2><p>Safe on this phone. They are sent by themselves while the app is open.</p>{list(waiting)}</section>
      ) : <p>Nothing is waiting on this phone.</p>}
      <p className="mute">Last in touch with the office: {s.lastOk ? dayhm(new Date(s.lastOk)) : 'never'}</p>
      <button className="pri phBig" disabled={s.busy} onClick={() => engine.sync()}>{s.busy ? 'Checking…' : 'Try now'}</button>
      {leaving ? (
        <section className="phAsk">
          <p><b>{count(s.waiting)} not sent yet.</b> They stay on this phone and are sent when you sign in here again.</p>
          <button className="phBig" onClick={onSignOut}>Sign out anyway</button>
          <button className="pri phBig" onClick={() => setLeaving(false)}>Stay signed in</button>
        </section>
      ) : <button className="phBig" onClick={() => (s.waiting ? setLeaving(true) : onSignOut())}>Sign out {me.name}</button>}
    </>
  );
}
