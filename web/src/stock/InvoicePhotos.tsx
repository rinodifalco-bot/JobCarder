import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../api';
import { PhotoButtons } from '../components/PhotoButtons';
import { shrinkPhoto } from '../photo';
import { uuid } from '../uuid';

/** A photo of a supplier's invoice; tap for full size. */
export function InvoicePhoto({ id, token }: { id: string; token: string | null }) {
  const [src, setSrc] = useState('');
  const [big, setBig] = useState(false);
  useEffect(() => {
    let url = '';
    let live = true;
    fetch(`/api/stock/photos/${id}`, { headers: { authorization: `Bearer ${token}` } }).then(async (r) => { if (r.ok) { url = URL.createObjectURL(await r.blob()); if (live) setSrc(url); else URL.revokeObjectURL(url); } }).catch(() => {});
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [id, token]);
  return <Picture src={src} big={big} setBig={setBig} />;
}

function Picture({ src, big, setBig }: { src: string; big: boolean; setBig: (b: boolean) => void }) {
  return (
    <>
      <button type="button" className="photo" onClick={() => src && setBig(true)}>{src ? <img src={src} alt="Supplier invoice" /> : <span className="ph" />}</button>
      {big && <dialog open className="viewer invoiceView" onClick={() => setBig(false)}><img src={src} alt="Supplier invoice" /><button type="button">Close</button></dialog>}
    </>
  );
}

interface Sending { id: string; blob: Blob; state: 'sending' | 'failed'; why?: string }

/**
 * Takes photos and sends each one straight away, so nothing is lost when the phone closes the page to open its camera app.
 * `onBusy` says whether a photo is still on its way or failed.
 */
export function AddInvoicePhotos({ inId, token, onAdded, onBusy }: { inId: string; token: string | null; onAdded: (id: string) => void; onBusy?: (busy: boolean) => void }) {
  const [list, setList] = useState<Sending[]>([]);
  const added = useRef(onAdded);
  added.current = onAdded;
  useEffect(() => { onBusy?.(list.length > 0); }, [list.length]);
  const send = async (id: string, blob: Blob) => {
    setList((l) => [...l.filter((x) => x.id !== id), { id, blob, state: 'sending' }]);
    try {
      const res = await fetch(`/api/stock/photos/${id}`, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': blob.type || 'image/jpeg', 'x-in-id': inId }, body: blob });
      if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => null))?.error ?? 'Not sent');
      added.current(id);
      setList((l) => l.filter((x) => x.id !== id));
    } catch (e) {
      const why = e instanceof ApiError ? e.message : 'No connection to the server.';
      setList((l) => l.map((x) => (x.id === id ? { ...x, state: 'failed', why } : x)));
    }
  };
  return (
    <>
      <div className="photoPick"><PhotoButtons onFiles={async (files) => { for (const f of files) await send(uuid(), await shrinkPhoto(f, undefined, 2200).catch(() => f)); }} /></div>
      {list.map((x) => (
        <p key={x.id} role="status" className={x.state === 'failed' ? 'err' : 'mute'}>{x.state === 'sending' ? 'Sending the photo…' : <>A photo was not sent. {x.why}{' '}
          <button type="button" className="sm" onClick={() => send(x.id, x.blob)}>Try again</button>{' '}<button type="button" className="sm" onClick={() => setList((l) => l.filter((y) => y.id !== x.id))}>Leave it out</button></>}</p>
      ))}
    </>
  );
}
