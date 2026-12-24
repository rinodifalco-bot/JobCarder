import { useEffect, useRef, useState } from 'react';
import { PhotoButton } from '../components/PhotoButtons';
import type { Found } from './barcodes';

/** Browsers only give a page live video over https. Without it, a photo of the barcode works too. */
const LIVE = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
/** The same barcode counts again only after it was out of sight for this long. */
const AGAIN_MS = 1500;
/** The part of the picture that is looked at, around the line in the middle. */
const BAND = 0.5;

/** Reads barcodes with the phone's camera, for people without a hand scanner. */
export function CameraScan({ onCode, paused, onLive }: { onCode: (code: string, product: boolean) => void; paused?: boolean; onLive: (on: boolean) => void }) {
  const [on, setOn] = useState(false);
  const [err, setErr] = useState('');
  const [choose, setChoose] = useState<Found[]>([]);
  const [busy, setBusy] = useState(false);
  const live = (v: boolean) => { setOn(v); onLive(v); };
  const take = (c: Found) => { setChoose([]); onCode(c.code, c.product); };

  const fromPhoto = async (file: File) => {
    setErr(''); setChoose([]); setBusy(true);
    try {
      const found = await (await import('./barcodes')).codesInPhoto(file);
      if (!found.length) setErr('No barcode found in that photo. Hold the phone about a hand away, wait until it is sharp, and try again.');
      else if (found.length === 1) take(found[0]);
      else setChoose(found);
    } catch { setErr('That photo could not be read. Try again.'); } finally { setBusy(false); }
  };

  return (
    <div className="camScan">
      {on ? <Live paused={paused} onCode={onCode} onFail={(m) => { setErr(m); live(false); }} /> : null}
      {on ? <button type="button" onClick={() => live(false)}>Close the camera</button>
        : LIVE ? <button type="button" className="touchOnly" onClick={() => { setErr(''); setChoose([]); live(true); }}>Scan with the camera</button>
          : <PhotoButton label={busy ? 'Reading…' : 'Photograph the barcode'} camera className="touchOnly" disabled={busy} onFiles={(f) => fromPhoto(f[0])} />}
      {choose.length > 0 && <div role="group" aria-label="Barcodes in the photo"><p>There are {choose.length} barcodes in that photo. Which one do you want?</p>
        <div className="picks">{choose.map((c) => <button key={c.code} type="button" onClick={() => take(c)}>{c.code}</button>)}</div></div>}
      {err && <p className="err" role="alert">{err}</p>}
    </div>
  );
}

function Live({ onCode, paused, onFail }: { onCode: (code: string, product: boolean) => void; paused?: boolean; onFail: (message: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const now = useRef({ onCode, paused, onFail });
  now.current = { onCode, paused, onFail };
  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer = 0;
    const seen = new Map<string, number>(); // when each code that was already used was last in sight
    let last = '';
    (async () => {
      const [{ findCodes }, s] = await Promise.all([
        import('./barcodes'),
        navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } }),
      ]);
      if (stopped) return s.getTracks().forEach((t) => t.stop());
      stream = s;
      const v = video.current!;
      v.srcObject = s;
      await v.play();
      const c = document.createElement('canvas');
      const g = c.getContext('2d', { willReadFrequently: true })!;
      const look = async () => {
        if (stopped) return;
        if (v.videoWidth && !now.current.paused) {
          c.width = v.videoWidth;
          c.height = Math.round(v.videoHeight * BAND);
          g.drawImage(v, 0, Math.round((v.videoHeight - c.height) / 2), c.width, c.height, 0, 0, c.width, c.height);
          const mid = c.height / 2;
          const found = await findCodes(g.getImageData(0, 0, c.width, c.height));
          if (stopped) return;
          const t = Date.now();
          for (const f of found) if (seen.has(f.code)) seen.set(f.code, t);
          for (const [code, at] of seen) if (t - at > AGAIN_MS) seen.delete(code);
          // A box has several barcodes on it, so only the one on the line counts, and only when it is read twice running.
          const hit = found.find((f) => f.top <= mid && f.bottom >= mid && !seen.has(f.code));
          if (hit && hit.code === last) {
            seen.set(hit.code, t);
            navigator.vibrate?.(80);
            now.current.onCode(hit.code, hit.product);
          }
          last = hit?.code ?? '';
        }
        timer = window.setTimeout(() => look().catch(() => now.current.onFail('The barcode reader stopped. Open the camera again.')), 120);
      };
      await look();
    })().catch((e: Error) => {
      if (stopped) return;
      now.current.onFail(e.name === 'NotAllowedError' ? 'The camera is blocked. Allow the camera for this page in the browser settings.' : 'The camera could not be opened. Type the code instead.');
    });
    return () => { stopped = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, []);
  return <div className="camView"><video ref={video} muted playsInline aria-label="Camera" /><span className="camLine" /><p>{paused ? 'Waiting' : 'Hold the line over one barcode'}</p></div>;
}
