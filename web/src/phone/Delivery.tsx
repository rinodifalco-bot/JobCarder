import { useState } from 'react';
import type { Me } from '../api';
import { PhotoButton } from '../components/PhotoButtons';
import { dayhm, goodsText } from '../format';
import { GoodsList } from '../components/GoodsList';
import { atLeast, type Engine, type JobView } from './engine';
import { DirectionsAndCall, Notes, Picture, Sign, useDraftNote, useJobActions } from './Job';
import type { DeliveryInfo } from './store';

export const deliveryLabel = (j: { status: string; delivery?: DeliveryInfo | null }) =>
  j.status === 'signed' ? (j.delivery?.type === 'collect' ? 'Collected' : 'Delivered') : j.status === 'started' ? 'On the way' : 'To do';

/** Taking an item to a supplier or collecting it, for drivers and technicians. */
export function Delivery({ job: j, info: d, engine, me }: { job: JobView; info: DeliveryInfo; engine: Engine; me: Me }) {
  const deliver = d.type === 'deliver';
  const goods = d.goods;
  const started = atLeast(j.status, 'started');
  const signed = j.status === 'signed';
  const [note, setNote] = useDraftNote(j.id);
  const [signing, setSigning] = useState(false);
  const [damage, setDamage] = useState(false);
  const { act, addPhotos, err, photoBusy } = useJobActions(j, engine, me);
  const tag = damage ? 'Damage found' : started ? 'Handed over' : 'Picked up';
  const photos = j.attachments.filter((a) => a.kind === 'photo');
  const signature = j.attachments.find((a) => a.kind === 'signature');
  const item = [j.itemDescription, d.make, d.model].filter(Boolean).join(' ') || 'Item';

  if (signing) return (
    <Sign j={j} engine={engine} title={goods ? 'Please sign for these goods' : deliver ? 'Please sign for this equipment' : 'Please sign: equipment handed over'} onClose={() => setSigning(false)}>
      {goods ? <><GoodsList goods={goods} /><p>By signing you confirm that you received everything on this list.</p></> : <>
        <p><b>{item}</b>{j.itemSerial && ` · serial ${j.itemSerial}`}</p>
        <p>Accessories: {d.accessories || 'none'}</p>
        <p>Existing damage: {d.condition || 'none recorded'}</p>
      </>}
    </Sign>
  );
  return (
    <>
      <a className="btn" href="#/jobs">Back to my {me.role === 'driver' ? 'deliveries' : 'jobs'}</a>
      <div className="phHead">
        <span className="chip" style={{ background: j.brandColor, color: '#fff' }}>{j.companyName}</span>
        <h1>{deliver ? 'Take to' : 'Collect from'} {j.customerName}</h1>
        <p>{j.jobNo} · <b>{deliveryLabel(j)}</b>{j.dueAt && ` · due ${dayhm(j.dueAt)}`}</p>
      </div>
      <DirectionsAndCall j={j} />
      {j.siteAddress && <p className="mute">{j.siteAddress}</p>}
      {goods && <GoodsList goods={goods} />}
      <dl className="kv">
        {goods && d.quoteNo && <><dt>Quote</dt><dd>{d.quoteNo}</dd></>}
        {goods && d.fileNo && <><dt>File</dt><dd>{d.fileNo}</dd></>}
        {!goods && <><dt>Item</dt><dd><b>{item}</b>{j.itemSerial && <><br />Serial {j.itemSerial}</>}</dd>
        <dt>Accessories</dt><dd>{d.accessories || 'None'}</dd>
        <dt>Damage</dt><dd>{d.condition || 'None recorded'}</dd></>}
        {j.underWarranty && <><dt>Warranty</dt><dd>Under warranty</dd></>}
        {d.vendorRef && <><dt>Supplier's ref</dt><dd>{d.vendorRef}</dd></>}
        <dt>Asked by</dt><dd>{d.requestedBy}{d.requestedByPhone && <> · <a href={`tel:${d.requestedByPhone.replace(/[^\d+]/g, '')}`}>{d.requestedByPhone}</a></>}</dd>
      </dl>
      <p className="pre phDesc">{j.description}</p>
      {d.itemPhotos.length > 0 && <details><summary>Photos from when it was booked in ({d.itemPhotos.length})</summary><div className="photos phPhotos">{d.itemPhotos.map((p) => <Picture key={p.id} a={{ ...p, kind: 'photo' }} engine={engine} label={`${p.tag} · ${dayhm(p.taken_at)}`} />)}</div></details>}

      {!started && <button className="pri phBig" onClick={() => act({ kind: 'start' })}>{goods ? 'I have the goods' : deliver ? 'I have the item' : 'I am on my way'}</button>}
      {err && <p className="err" role="alert">{err}</p>}

      <h2>Photos</h2>
      {!signed && (
        <>
          <p className="mute">{started ? goods ? 'Take one of the goods where you leave them.' : 'Take one of the equipment when it is handed over.' : deliver ? 'Take one before you leave, so there is no argument about damage.' : 'Take one at the supplier before you leave.'}</p>
          <label className="check"><input type="checkbox" checked={damage} onChange={(e) => setDamage(e.target.checked)} /> These photos show new damage</label>
          <div className="phTwo">
            <PhotoButton label="Take photo" camera className="pri" disabled={!!photoBusy} onFiles={(f) => addPhotos(f, true, tag)} />
            <PhotoButton label="From gallery" disabled={!!photoBusy} onFiles={(f) => addPhotos(f, false, tag)} />
          </div>
          {photoBusy && <p className="mute" role="status">{photoBusy}</p>}
        </>
      )}
      {photos.length ? <div className="photos phPhotos">{photos.map((p) => <Picture key={p.id} a={p} engine={engine} label={`${p.tag ?? 'Photo'} · ${dayhm(p.taken_at)}`} />)}</div> : <p className="mute">No photos yet.</p>}

      <Notes j={j} note={note} setNote={setNote} act={act} placeholder={goods ? 'e.g. Nobody there, will try again tomorrow' : 'e.g. Supplier was closed, will try again tomorrow'} />

      {started && !signed && <button className="pri phBig phDone" onClick={async () => {
        // A note still in the box goes along, so it can't be forgotten.
        if (note.trim()) { if (!(await act({ kind: 'note', text: note.trim() }))) return; setNote(''); }
        setSigning(true); scrollTo(0, 0);
      }}>{goods ? 'Customer signs on this phone' : deliver ? 'Receiver signs on this phone' : 'Supplier signs on this phone'}</button>}
      {signature && <><h2>Signed by {j.signedByName}</h2><div className="phSig"><Picture a={signature} engine={engine} label={signature.waiting ? 'Signature' : `Signed ${dayhm(signature.taken_at)}`} /></div></>}
      {signed && !deliver && <p className="phHint">Bring the item back to the office workshop. The office books it in there.</p>}
    </>
  );
}
