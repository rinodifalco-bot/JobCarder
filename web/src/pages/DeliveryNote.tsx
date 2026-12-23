import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api } from '../api';
import type { Delivery } from '../components/DeliveryList';
import { warrantyText } from '../components/Pick';
import { Img } from './Print';
import { GoodsList } from '../components/GoodsList';
import type { Company } from './Settings';

type Full = Delivery & { item_photos: { id: string; tag: string | null; taken_at: string }[] };
const date = (d: string) => new Date(d).toLocaleString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

/** Delivery or collection note for the driver, laid out for A4. On a supplier's note the customer's name is left out: the supplier doesn't need it. */
export function DeliveryNote({ id }: { id: string }) {
  const [d, setD] = useState<Full | null>(null);
  const [co, setCo] = useState<Company | null>(null);
  const [qr, setQr] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    (async () => {
      const [x, cos] = await Promise.all([api<Full>('GET', `/api/deliveries/${id}`), api<Company[]>('GET', '/api/companies')]);
      setQr(await QRCode.toDataURL(x.parent_no, { margin: 0, width: 300, errorCorrectionLevel: 'M' })); // scans like the item's label
      setCo(cos.find((c) => c.id === x.company_id) ?? null);
      setD(x);
    })().catch((e) => setErr(e.message));
  }, [id]);
  if (err) return <main className="pad"><p className="err">{err}</p></main>;
  if (!d || !co) return <main className="pad"><p className="mute">Loading…</p></main>;
  const deliver = d.delivery_type === 'deliver';
  const goods = d.stock_out_id ? d.goods : null;
  const signature = d.attachments.find((a) => a.kind === 'signature');
  const handover = d.attachments.filter((a) => a.kind === 'photo');
  const line = (label: string, name?: string | null) => <div className="blank" key={label}><span>{label}{name && `: ${name}`}</span><span>Signature</span><span>Date and time</span></div>;
  return (
    <div className="printwrap">
      <div className="noprint bar"><button className="pri" onClick={() => window.print()}>Print or save as PDF</button>{d.parent_id ? <a href={`#/jobs/${d.parent_id}`}>Back to the job card</a> : <a href="#/deliveries">Back to deliveries</a>}
        {d.status !== 'signed' && <span className="small">Print two: one stays with the {goods ? 'customer' : 'supplier'}, one comes back signed.</span>}</div>
      <article className="sheet note" style={{ ['--brand' as string]: co.brand_color }}>
        <header className="sh">
          <div>{co.has_logo ? <img className="lg" src={`/api/companies/${co.id}/logo`} alt={co.name} /> : <h1>{co.name}</h1>}
            <p className="small">{[co.address, co.phone, co.email].filter(Boolean).join(' · ')}</p></div>
          <div className="noteNo"><div className="no"><span>{deliver ? 'Delivery note' : 'Collection note'}{d.status === 'cancelled' && ' (cancelled)'}</span><b>{d.job_no}</b><span className="small">{date(d.created_at)}</span></div>
            <img src={qr} alt={`QR code for ${d.parent_no}`} /></div>
        </header>
        <section className="two">
          <div><h3>{deliver ? 'Deliver to' : 'Collect from'}</h3><p className="big"><b>{d.supplier_name}</b><br />{d.address}<br />{d.contact_phone && <>Tel {d.contact_phone}<br /></>}{d.contact_name && `Ask for ${d.contact_name}`}</p></div>
          <div><h3>Requested by</h3><p><b>{d.requested_by_name}</b>, {co.name}{(d.requested_by_phone || co.phone) && <><br />Tel {d.requested_by_phone || co.phone}</>}</p>
            <p>Driver: <b>{d.person_name ?? '____________________'}</b>{d.person_phone && ` · ${d.person_phone}`}{d.due_at && <><br />{deliver ? 'Deliver' : 'Collect'} by: <b>{date(d.due_at)}</b></>}</p></div>
        </section>
        {goods && <section><h3>Goods</h3>
          <p>{[d.quote_no && `Quote ${d.quote_no}`, d.file_no && `File ${d.file_no}`, d.invoice_no && `Invoice ${d.invoice_no}`, `Our reference ${d.parent_no}`].filter(Boolean).join(' · ')}</p>
          <GoodsList goods={goods} />{d.description && <p className="pre">{d.description}</p>}</section>}
        {!goods && <><section><h3>Equipment</h3>
          <table><tbody>
            <tr><th>Item</th><td>{[d.item_description, d.item_make, d.item_model].filter(Boolean).join(' ') || '–'}</td><th>Serial number</th><td>{d.item_serial || '–'}</td></tr>
            <tr><th>Our job number</th><td>{d.parent_no}</td><th>Supplier's reference</th><td>{d.vendor_ref || '–'}</td></tr>
            <tr><th>Accessories</th><td>{d.item_accessories || 'None'}</td><th>Warranty</th><td>{warrantyText(d.under_warranty)}{d.warranty_notes && ` · ${d.warranty_notes}`}</td></tr>
          </tbody></table></section>
        <section><h3>{deliver ? 'Fault, and what must be done' : 'Instructions'}</h3><p className="pre">{d.description}</p></section>
        <section><h3>{deliver ? 'Existing damage before it left us' : 'Damage it had when we sent it'}</h3><p className="pre"><b>{d.item_condition || 'None recorded'}</b></p>
          <p>{deliver ? 'Anything else noticed on receipt' : 'Anything else noticed on collection'}: <span className="fill" /></p></section>
        {d.item_photos.length > 0 && <section><h3>Condition when it was booked in</h3><div className="pgrid">{d.item_photos.slice(0, 4).map((p) => <figure key={p.id}><Img id={p.id} alt={p.tag ?? 'Photo'} /><figcaption>{p.tag} · {date(p.taken_at)}</figcaption></figure>)}</div></section>}</>}
        <section className="signoff"><h3>{goods ? 'Received by the customer' : deliver ? 'Received by the supplier' : 'Handed over by the supplier'}</h3>
          {d.status === 'signed' ? (
            <>{signature && <Img id={signature.id} alt="Signature" className="sg" />}<p><b>{d.signed_by_name}</b> · {d.signed_at && date(d.signed_at)}{!signature && ' · signed on paper'}</p>
              {handover.length > 0 && <div className="pgrid">{handover.slice(0, 4).map((p) => <figure key={p.id}><Img id={p.id} alt={p.tag ?? 'Photo'} /><figcaption>{p.tag} · {date(p.taken_at)}</figcaption></figure>)}</div>}</>
          ) : (
            <><p>{goods ? 'All the goods above were received in good order.' : `The equipment and accessories above were ${deliver ? 'received' : 'handed over'} in the condition described.`}</p>{line(goods ? 'Name, for the customer' : 'Name, for the supplier')}{line('Driver', d.person_name)}</>
          )}
        </section>
      </article>
    </div>
  );
}
