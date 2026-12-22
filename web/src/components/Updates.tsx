import { useState } from 'react';
import { api, can, type Me } from '../api';
import { ago, dayhm, showDay } from '../format';
import { customerMessage, looksLikeLandline, mailUrl, supplierMessage, whatsappNumber, whatsappUrl, type MessageJob } from '../messages';
import { Combo, useLists } from './Pick';

export interface UpdateJob extends MessageJob {
  id: string; repair_vendor: string | null; contact_phone: string | null; customer_email: string | null; supplier_phone: string | null; supplier_email: string | null;
  customer_updated_at: string | null; booked_in_at: string | null; sent_out_at: string | null; returned_at: string | null; ready_at: string | null;
  vendor_followup: string | null; vendor_status: string | null; vendor_replied_at: string | null;
}
type Act = (fn: () => Promise<unknown>, done: string) => void;

/** A message to check and send with WhatsApp or email. JobCarder opens it; the person presses send there. */
function Compose({ id, to, text: first, subject, phone: p, email: e, url, done, act }: {
  id: string; to: string; text: string; subject: string; phone: string | null; email: string | null; url: string; done: string; act: Act;
}) {
  const [text, setText] = useState(first);
  const [phone, setPhone] = useState(p ?? '');
  const [email, setEmail] = useState(e ?? '');
  const wa = whatsappNumber(phone);
  const mail = /^\S+@\S+\.\S+$/.test(email.trim()) ? email.trim() : null;
  const record = (channel: 'whatsapp' | 'email' | 'phone') => act(() => api('POST', url, {
    channel, text: channel === 'phone' ? '' : text, ...(channel !== 'email' && wa ? { phone: phone.trim() } : {}), ...(channel === 'email' ? { email: mail } : {}),
  }), done);
  return (
    <div className="compose">
      <label htmlFor={`${id}-t`}>Message to {to}</label>
      <textarea id={`${id}-t`} rows={11} value={text} onChange={(x) => setText(x.target.value)} />
      <div className="grid2">
        <div><label htmlFor={`${id}-p`}>Cellphone</label><input id={`${id}-p`} inputMode="tel" value={phone} onChange={(x) => setPhone(x.target.value)} />
          {wa && looksLikeLandline(wa) && <span className="mute small">This looks like a landline, so WhatsApp may not work.</span>}</div>
        <div><label htmlFor={`${id}-e`}>Email</label><input id={`${id}-e`} type="email" value={email} onChange={(x) => setEmail(x.target.value)} /></div>
      </div>
      <div className="actions">
        {wa ? <a className="btn pri" href={whatsappUrl(wa, text)} target="_blank" rel="noreferrer" onClick={() => record('whatsapp')}>WhatsApp</a> : <button type="button" disabled>WhatsApp</button>}
        {mail ? <a className="btn" href={mailUrl(mail, subject, text)} onClick={() => record('email')}>Email</a> : <button type="button" disabled>Email</button>}
        <button type="button" onClick={() => record('phone')}>I phoned them</button>
      </div>
      <p className="mute small">WhatsApp and Email open with the message filled in. Press send there.</p>
    </div>
  );
}

export function CustomerUpdate({ j, me, act, open }: { j: UpdateJob; me: Me; act: Act; open?: boolean }) {
  if (!can('cards.edit') && !can('workshop.manage')) return null;
  const st = j.workshop_status ?? '';
  // Moments the customer should hear about. Opens by itself until they have been told.
  const since = { booked_in: j.booked_in_at, sent_out: j.sent_out_at, back_from_vendor: j.returned_at, ready: j.ready_at }[st];
  const told = !since || (!!j.customer_updated_at && j.customer_updated_at >= since);
  if (st === 'collected') return null;
  return (
    <details className="upd" key={`${st}-${told}`} open={open || !told}>
      <summary><b>{told ? 'Update the customer' : 'Tell the customer'}</b> <span className="small mute">{j.customer_updated_at ? `last update ${ago(j.customer_updated_at)}` : 'no update sent yet'}</span></summary>
      <Compose key={`${st}-${j.vendor_due}`} id={`cu-${j.id}`} to={j.contact_name || j.customer_name} text={customerMessage(j, me.name)} subject={`${j.job_no}: your repair at ${j.company_name}`}
        phone={j.contact_phone} email={j.customer_email} url={`/api/cards/${j.id}/customer-update`} act={act} done="Saved in the job's history." />
    </details>
  );
}

export function SupplierChase({ j, me, act, open }: { j: UpdateJob; me: Me; act: Act; open?: boolean }) {
  const L = useLists();
  const blank = { status: '', dueBack: '', followUp: '', note: '' };
  const [f, setF] = useState<typeof blank | null>(null);
  if (j.workshop_status !== 'sent_out') return null;
  const manage = can('workshop.manage');
  const set = (k: keyof typeof blank) => (e: { target: { value: string } }) => setF({ ...f!, [k]: e.target.value });
  const id = (k: string) => `sr-${j.id}-${k}`;
  return (
    <div className="upd">
      <dl className="kv">
        <dt>Supplier says</dt><dd>{j.vendor_status ? <>{j.vendor_status} <span className="small mute">{dayhm(j.vendor_replied_at)}</span></> : 'Nothing yet'}</dd>
        <dt>Expected back</dt><dd>{j.vendor_due ? showDay(j.vendor_due) : 'No date yet'}</dd>
        <dt>Ask again</dt><dd>{j.vendor_followup ? showDay(j.vendor_followup) : 'No date yet'}</dd>
      </dl>
      {manage && !f && <button className="sm" onClick={() => setF({ ...blank, dueBack: j.vendor_due ?? '' })}>Record what the supplier said</button>}
      {f && (
        <form className="sub" onSubmit={(e) => { e.preventDefault(); act(() => api('POST', `/api/cards/${j.id}/supplier-reply`, { ...f, dueBack: f.dueBack || null, followUp: f.followUp || null }).then(() => setF(null)), 'Saved.'); }}>
          <h4>What did {j.repair_vendor} say?</h4>
          <Combo id={id('s')} label="Status" placeholder="Choose or type" value={f.status} onChange={(v) => setF({ ...f, status: v })} options={L.supplier_status ?? []} required />
          <div className="grid2">
            <div><label htmlFor={id('d')}>Expected back</label><input id={id('d')} type="date" value={f.dueBack} onChange={set('dueBack')} /></div>
            <div><label htmlFor={id('f')}>Ask again on (empty = in 3 working days)</label><input id={id('f')} type="date" value={f.followUp} onChange={set('followUp')} /></div>
          </div>
          <label htmlFor={id('n')}>Note, e.g. the quoted price (internal)</label><input id={id('n')} value={f.note} onChange={set('note')} />
          <div className="actions"><button className="pri sm">Save</button><button type="button" className="sm" onClick={() => setF(null)}>Cancel</button></div>
        </form>
      )}
      {manage && (
        <details open={open}>
          <summary><b>Ask {j.repair_vendor} for an update</b></summary>
          <Compose key={j.vendor_due} id={`su-${j.id}`} to={j.supplier_contact || j.repair_vendor || 'the supplier'} text={supplierMessage(j, me.name)} subject={`${j.job_no}${j.vendor_ref ? ` / ${j.vendor_ref}` : ''}: status of our repair`}
            phone={j.supplier_phone} email={j.supplier_email} url={`/api/cards/${j.id}/supplier-ask`} act={act} done="Saved in the job's history. It comes back on the Chase today list on the next working day." />
        </details>
      )}
    </div>
  );
}
