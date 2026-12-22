import { useEffect, useState } from 'react';
import { warrantyText } from '../components/Pick';
import { api, imageUrl } from '../api';
import { dayhm } from '../format';
import type { Company } from './Settings';

interface Card {
  id: string; job_no: string; company_id: string; kind: string; customer_name: string; site_address: string | null; contact_name: string | null;
  contact_phone: string | null; job_type: string | null; description: string; due_at: string | null; created_at: string; tech_name: string | null;
  started_at: string | null; done_at: string | null; signed_at: string | null; signed_by_name: string | null; status: string;
  item_description: string | null; item_serial: string | null; item_make?: string | null; item_model?: string | null; item_condition?: string | null;
  under_warranty: boolean | null; warranty_notes: string | null;
  parts: { id: string; name: string; qty: number; unit: string | null; part_code: string | null }[];
  notes: { id: string; body: string; written_at: string; author: string | null; internal: boolean }[];
  attachments: { id: string; kind: string; tag: string | null; taken_at: string }[];
}

export function Img({ id, alt, className }: { id: string; alt: string; className?: string }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => { imageUrl(id).then(setSrc, () => {}); }, [id]);
  return src ? <img src={src} alt={alt} className={className} /> : null;
}

/** Customer copy of a job card, laid out for A4. Internal notes are left out. */
export function Print({ id }: { id: string }) {
  const [c, setC] = useState<Card | null>(null);
  const [co, setCo] = useState<Company | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    api<Card>('GET', `/api/cards/${id}`).then(async (card) => {
      setC(card);
      const cos = await api<Company[]>('GET', '/api/companies');
      setCo(cos.find((x) => x.id === card.company_id) ?? null);
    }, (e) => setErr(e.message));
  }, [id]);
  if (err) return <main className="pad"><p className="err">{err}</p></main>;
  if (!c || !co) return <main className="pad"><p className="mute">Loading…</p></main>;
  const notes = c.notes.filter((n) => !n.internal);
  const photos = c.attachments.filter((a) => a.kind === 'photo');
  const sig = c.attachments.find((a) => a.kind === 'signature');
  return (
    <div className="printwrap">
      <div className="noprint bar"><button className="pri" onClick={() => window.print()}>Print or save as PDF</button><a href={`#/jobs/${c.id}`}>Back to the job card</a></div>
      <article className="sheet" style={{ ['--brand' as string]: co.brand_color }}>
        <header className="sh">
          <div>{co.has_logo ? <img className="lg" src={`/api/companies/${co.id}/logo`} alt={co.name} /> : <h1>{co.name}</h1>}
            <p className="small">{[co.address, co.phone, co.email, co.website].filter(Boolean).join(' · ')}<br />
              {[co.vat_number && `VAT ${co.vat_number}`, co.reg_number && `Reg ${co.reg_number}`].filter(Boolean).join(' · ')}</p></div>
          <div className="no"><span>Job card</span><b>{c.job_no}</b><span className="small">{dayhm(c.created_at)}</span></div>
        </header>
        <section className="two">
          <div><h3>Customer</h3><p><b>{c.customer_name}</b><br />{c.site_address}<br />{[c.contact_name, c.contact_phone].filter(Boolean).join(' · ')}</p></div>
          <div><h3>Job</h3><p>{c.job_type}<br />Technician: {c.tech_name ?? '–'}<br />
            {c.started_at && <>Started {dayhm(c.started_at)}<br /></>}{c.done_at && <>Completed {dayhm(c.done_at)}</>}</p></div>
        </section>
        {(c.item_description || c.item_serial) && <section><h3>Item</h3><p>{[c.item_description, c.item_make, c.item_model].filter(Boolean).join(' · ')}{c.item_serial && ` · Serial ${c.item_serial}`}</p>{c.item_condition && <p>Condition when booked in: {c.item_condition}</p>}</section>}
        {(c.under_warranty !== null || c.warranty_notes) && <section><h3>Warranty</h3><p>{warrantyText(c.under_warranty)}{c.warranty_notes && ` · ${c.warranty_notes}`}</p></section>}
        <section><h3>Work requested</h3><p className="pre">{c.description}</p></section>
        {notes.length > 0 && <section><h3>Work done</h3>{notes.map((n) => <p key={n.id} className="pre">{n.body} <span className="small mute">({n.author}, {dayhm(n.written_at)})</span></p>)}</section>}
        {c.parts.length > 0 && <section><h3>Parts and materials</h3><table><thead><tr><th>Item</th><th>Code</th><th>Qty</th></tr></thead>
          <tbody>{c.parts.map((p) => <tr key={p.id}><td>{p.name}</td><td>{p.part_code}</td><td>{p.qty}{p.unit ? ` ${p.unit}` : ''}</td></tr>)}</tbody></table></section>}
        {photos.length > 0 && <section><h3>Photos</h3><div className="pgrid">{photos.map((p) => <figure key={p.id}><Img id={p.id} alt={p.tag ?? 'Photo'} /><figcaption>{p.tag} · {dayhm(p.taken_at)}</figcaption></figure>)}</div></section>}
        <section className="signoff">
          <h3>Customer sign-off</h3>
          {sig ? <><Img id={sig.id} alt="Signature" className="sg" /><p>{c.signed_by_name} · {c.signed_at && dayhm(c.signed_at)}</p></>
            : <div className="blank"><span>Name</span><span>Signature</span><span>Date</span></div>}
        </section>
        {co.card_terms && <footer className="terms small">{co.card_terms}</footer>}
      </article>
    </div>
  );
}
