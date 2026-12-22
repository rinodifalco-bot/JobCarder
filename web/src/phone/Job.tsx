import { googleNavigateUrl, wazeUrl } from '../maps';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { imageUrl, type Me } from '../api';
import { DropInput } from '../components/Dropdown';
import { PhotoButton } from '../components/PhotoButtons';
import { dayhm, STATUS_LABEL } from '../format';
import { shrinkPhoto } from '../photo';
import { atLeast, type Engine, type JobView } from './engine';
import { SignaturePad, type PadHandle } from './SignaturePad';
import type { Op } from './store';

const TAGS = ['Before', 'During', 'After', 'Damage found'];

/** What is typed survives the browser closing the page, which Android may do while the camera is open. */
export function useDraftNote(jobId: string) {
  const key = `jobcarder.draft.${jobId}`;
  const [note, set] = useState(() => localStorage.getItem(key) ?? '');
  return [note, (v: string) => { set(v); if (v) localStorage.setItem(key, v); else localStorage.removeItem(key); }] as const;
}

/** Saving updates and photos on the phone, and telling the office the card was seen. */
export function useJobActions(j: JobView, engine: Engine, me: Me) {
  const [err, setErr] = useState('');
  const [photoBusy, setPhotoBusy] = useState('');
  // "Opened" tells the office the technician has seen the job.
  const isNew = !atLeast(j.status, 'opened');
  const opened = useRef(false);
  useEffect(() => { if (isNew && !opened.current) { opened.current = true; engine.act(j, { kind: 'open' }).catch(() => {}); } }, [isNew]);
  const act = async (...ops: Op[]) => {
    setErr('');
    try { await engine.act(j, ...ops); return true; } catch { setErr('The phone could not save this. Check that it has free space, then try again.'); return false; }
  };
  const addPhotos = async (files: File[], fromCamera: boolean, photoTag: string) => {
    setErr('');
    let bad = 0;
    for (const [i, f] of files.entries()) {
      setPhotoBusy(`Saving photo ${i + 1} of ${files.length}…`);
      // A gallery photo keeps the time it was taken, not the time it was added.
      const at = !fromCamera && f.lastModified > 0 && f.lastModified < Date.now() ? new Date(f.lastModified) : new Date();
      try { await engine.addPhoto(j, photoTag, at, await shrinkPhoto(f, `${j.jobNo} · ${photoTag} · ${stampTime(at)} · ${me.name}`)); } catch { bad++; }
    }
    setPhotoBusy('');
    if (bad) setErr(`${bad} photo${bad > 1 ? 's' : ''} could not be saved. Try again, or take ${bad > 1 ? 'them' : 'it'} with the camera button.`);
  };
  return { act, addPhotos, err, photoBusy };
}

export function Job({ job: j, engine, me }: { job: JobView; engine: Engine; me: Me }) {
  const [note, setNote] = useDraftNote(j.id);
  const [tag, setTag] = useState('');
  const { act, addPhotos, err, photoBusy } = useJobActions(j, engine, me);
  const [finishing, setFinishing] = useState(false);
  const [signing, setSigning] = useState(false);
  const started = atLeast(j.status, 'started');
  const done = atLeast(j.status, 'done');
  const workshop = j.kind === 'workshop';
  const photoTag = tag || (started ? 'After' : 'Before');

  const noteOps = (): Op[] => (note.trim() ? [{ kind: 'note', text: note.trim() }] : []);
  if (signing) return (
    <Sign j={j} engine={engine} title="Please sign for this work" onClose={() => setSigning(false)}>
      <p className="pre phDesc">{j.description}</p>
      {j.parts.length > 0 && <p>Parts used: {j.parts.map((p) => `${p.name} × ${p.qty}`).join(', ')}</p>}
    </Sign>
  );
  const photos = j.attachments.filter((a) => a.kind === 'photo');
  const signature = j.attachments.find((a) => a.kind === 'signature');
  return (
    <>
      <a className="btn" href="#/jobs">Back to my jobs</a>
      <div className="phHead">
        <span className="chip" style={{ background: j.brandColor, color: '#fff' }}>{j.companyName}</span>
        <h1>{j.customerName}</h1>
        <p>{j.jobNo} · <b>{STATUS_LABEL[j.status]}</b>{j.dueAt && ` · due ${dayhm(j.dueAt)}`}{['high', 'urgent'].includes(j.priority) && <b className="err"> · {j.priority === 'urgent' ? 'Urgent' : 'High priority'}</b>}</p>
      </div>
      <DirectionsAndCall j={j} />
      {j.siteAddress && <p className="mute">{j.siteAddress}</p>}
      {workshop && <p><b>{j.itemDescription}</b>{j.itemSerial && ` · serial ${j.itemSerial}`}</p>}
      {j.underWarranty && <p><span className="chip wty">Under warranty</span></p>}
      <p className="pre phDesc">{j.description}</p>

      {workshop && !done && <p className="phHint">This is a workshop job. Add notes and photos here, and change its status at the workshop bench.</p>}
      {!workshop && !started && <button className="pri phBig" onClick={() => act({ kind: 'start' })}>Start job</button>}
      {err && <p className="err" role="alert">{err}</p>}

      <h2>Photos</h2>
      {j.status !== 'signed' && (
        <>
          <label htmlFor="pt">What does the photo show?</label>
          <select id="pt" value={photoTag} onChange={(e) => setTag(e.target.value)}>{TAGS.map((t) => <option key={t}>{t}</option>)}</select>
          <div className="phTwo">
            <PhotoButton label="Take photo" camera className="pri" disabled={!!photoBusy} onFiles={(f) => addPhotos(f, true, photoTag)} />
            <PhotoButton label="From gallery" disabled={!!photoBusy} onFiles={(f) => addPhotos(f, false, photoTag)} />
          </div>
          {photoBusy && <p className="mute" role="status">{photoBusy}</p>}
        </>
      )}
      {photos.length ? <div className="photos phPhotos">{photos.map((p) => <Picture key={p.id} a={p} engine={engine} label={`${p.tag ?? 'Photo'} · ${dayhm(p.taken_at)}`} />)}</div> : <p className="mute">No photos yet.</p>}

      <Notes j={j} note={note} setNote={setNote} act={act} placeholder="What did you find, and what did you do?" />

      {j.parts.length > 0 && <><h2>Parts</h2><ul className="phList">{j.parts.map((p) => <li key={p.id}>{p.name} × {p.qty}{p.unit && p.unit !== 'each' ? ` ${p.unit}` : ''}</li>)}</ul></>}

      {!workshop && started && !done && (finishing ? (
        <section className="phAsk">
          <p><b>Is the job finished?</b> The office will see it as done.{note.trim() && ' The note you typed is sent too.'}</p>
          {!photos.some((p) => p.tag === 'After') && <p>There is no "After" photo of the finished work yet.</p>}
          <button className="pri phBig" onClick={async () => { if (await act(...noteOps(), { kind: 'done' })) { setNote(''); setFinishing(false); } }}>Yes, job done</button>
          <button className="phBig" onClick={() => setFinishing(false)}>Not yet</button>
        </section>
      ) : <button className="pri phBig phDone" onClick={() => setFinishing(true)}>Job done</button>)}
      {!workshop && j.status === 'done' && <button className="pri phBig phDone" onClick={() => { setSigning(true); scrollTo(0, 0); }}>Customer signs on this phone</button>}
      {signature && <><h2>Signed by {j.signedByName}</h2><div className="phSig"><Picture a={signature} engine={engine} label={signature.waiting ? 'Signature' : `Signed ${dayhm(signature.taken_at)}`} /></div></>}
    </>
  );
}

export function DirectionsAndCall({ j }: { j: JobView }) {
  const goTo = j.kind === 'workshop' ? null : j.delivery?.mapAddress || j.siteAddress;
  if (!j.contactPhone && !goTo) return null;
  return (
    <div className="phLinks">
      {j.contactPhone && <a className="btn" href={`tel:${j.contactPhone.replace(/[^\d+]/g, '')}`}>Call {j.contactName || j.contactPhone}</a>}
      {goTo && <a className="btn" target="_blank" rel="noreferrer" href={wazeUrl(goTo)}>Go with Waze</a>}
      {goTo && <a className="btn" target="_blank" rel="noreferrer" href={googleNavigateUrl(goTo)}>Go with Google Maps</a>}
    </div>
  );
}

export function Notes({ j, note, setNote, act, placeholder }: { j: JobView; note: string; setNote: (v: string) => void; act: (...ops: Op[]) => Promise<boolean>; placeholder: string }) {
  return (
    <>
      <h2>Notes</h2>
      {j.notes.length > 0 && <ul className="phList">{j.notes.map((n) => (
        <li key={n.id}><span className="pre">{n.body}</span><span className="mute">{n.author} · {dayhm(n.written_at)}{n.internal && ' · internal, not for the customer'}</span>{n.waiting && <span className="phWaiting">Not sent yet</span>}</li>
      ))}</ul>}
      {j.status !== 'signed' && (
        <>
          <textarea aria-label="Add a note" rows={3} maxLength={5000} placeholder={placeholder} value={note} onChange={(e) => setNote(e.target.value)} />
          <button className="phBig" disabled={!note.trim()} onClick={async () => { if (await act({ kind: 'note', text: note.trim() })) setNote(''); }}>Save note</button>
        </>
      )}
    </>
  );
}

const stampTime = (d: Date) => d.toLocaleString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

export function Picture({ a, engine, label }: { a: JobView['attachments'][number]; engine: Engine; label: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [big, setBig] = useState(false);
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (shown.current) return; // already showing this phone's own copy
    let live = true;
    const load = async () => {
      const b = a.local ? await engine.localImage(a.id) : null;
      const url = b ? URL.createObjectURL(b) : await imageUrl(a.id);
      if (live) { shown.current = url; setSrc(url); } else URL.revokeObjectURL(url);
    };
    load().catch(() => {});
    return () => { live = false; };
  }, [a.id, a.local]);
  useEffect(() => () => { if (shown.current) { URL.revokeObjectURL(shown.current); shown.current = null; } }, []);
  return (
    <>
      <button className="photo" onClick={() => src && setBig(true)}>
        {src ? <img src={src} alt={label} /> : <span className="ph" />}<span>{label}</span>{a.waiting && <span className="phWaiting">Not sent yet</span>}
      </button>
      {big && src && <dialog open className="viewer" onClick={() => setBig(false)}><img src={src} alt={label} /><p>{label}</p><button>Close</button></dialog>}
    </>
  );
}

/** Handed to the customer, so it shows the work and nothing internal. */
/** The customer, or whoever receives a delivery, signs on this phone. `children` is what they sign for. */
export function Sign({ j, engine, title, children, onClose }: { j: JobView; engine: Engine; title: string; children: ReactNode; onClose: () => void }) {
  const [name, setName] = useState('');
  const [empty, setEmpty] = useState(true);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const pad = useRef<PadHandle>(null);
  const save = async () => {
    setBusy(true);
    setErr('');
    try { await engine.sign(j, name.trim(), await pad.current!.png()); onClose(); } catch { setErr('The phone could not save the signature. Check that it has free space, then try again.'); setBusy(false); }
  };
  return (
    <>
      <button onClick={onClose}>Cancel</button>
      <div className="phHead"><span className="chip" style={{ background: j.brandColor, color: '#fff' }}>{j.companyName}</span><h1>{title}</h1><p>{j.jobNo} · {j.customerName}</p></div>
      {children}
      <label htmlFor="sn">Your name</label>
      <DropInput id="sn" value={name} onChange={setName} options={j.contactName ? [j.contactName] : []} placeholder="Choose or type your name" />
      <label>Signature</label>
      <SignaturePad ref={pad} onEmpty={setEmpty} />
      <button className="sm" disabled={empty} onClick={() => pad.current?.clear()}>Clear and sign again</button>
      {err && <p className="err" role="alert">{err}</p>}
      <button className="pri phBig" disabled={busy || empty || !name.trim()} onClick={save}>Accept and sign</button>
      {(empty || !name.trim()) && <p className="mute">Fill in your name and sign in the box.</p>}
    </>
  );
}
