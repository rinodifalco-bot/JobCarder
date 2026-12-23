import { useState } from 'react';
import { api, can } from '../api';
import { ago, dayhm, goodsText, type Goods } from '../format';
import { Photo } from '../pages/CardDetail';

export interface Person { id: string; name: string; role: string; active: boolean; companies: string[] | null }
export interface Delivery {
  id: string; job_no: string; company_id: string; parent_id: string | null; parent_no: string; delivery_type: 'deliver' | 'collect'; status: string;
  supplier_name: string; contact_name: string | null; contact_phone: string | null; address: string | null; description: string; due_at: string | null;
  signed_at: string | null; signed_by_name: string | null; item_description: string | null; item_make: string | null; item_model: string | null;
  item_serial: string | null; item_accessories: string | null; item_condition: string | null; under_warranty: boolean | null; warranty_notes: string | null;
  vendor_ref: string | null; created_at: string; assigned_to: string | null; person_name: string | null; person_phone: string | null; person_last_seen: string | null;
  /** Goods sold from the storeroom, on their way to a customer (supplier_name is then the customer). */
  stock_out_id: string | null; goods: Goods[]; quote_no: string | null; file_no: string | null; invoice_no: string | null;
  requested_by_name: string | null; requested_by_phone: string | null; rag: string; reason: string;
  attachments: { id: string; kind: string; tag: string | null; taken_at: string }[];
  notes: { id: string; body: string; written_at: string; author: string | null }[];
}

const LABEL: Record<string, string> = { draft: 'On paper', sent: 'Sent to phone', received: 'On phone', opened: 'Seen', started: 'On the way', cancelled: 'Cancelled' };
export const deliveryStatus = (d: Delivery) => LABEL[d.status] ?? (d.delivery_type === 'deliver' ? 'Delivered' : 'Collected');
export const itemName = (d: { item_description: string | null; item_make: string | null; item_model: string | null }) => [d.item_description, d.item_make, d.item_model].filter(Boolean).join(' · ') || 'Item';

/** Drivers and technicians of a company who can take a delivery. */
export function PersonOptions({ people, companyId }: { people: Person[]; companyId: string }) {
  const of = (role: string) => people.filter((p) => p.role === role && p.active && p.companies?.includes(companyId));
  return (
    <>
      <option value="">Nobody, paper note only</option>
      {([['driver', 'Drivers'], ['tech', 'Technicians']] as const).map(([role, label]) => of(role).length > 0 && (
        <optgroup key={role} label={label}>{of(role).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>
      ))}
    </>
  );
}

/** Deliveries and collections, on the workshop job and on the Deliveries page. */
export function DeliveryList({ list, people, withJob, onChanged }: { list: Delivery[]; people: Person[]; withJob?: boolean; onChanged: () => void }) {
  return <ul className="cards deliveries">{list.map((d) => <Item key={d.id} d={d} people={people} withJob={withJob} onChanged={onChanged} />)}</ul>;
}

function Item({ d, people, withJob, onChanged }: { d: Delivery; people: Person[]; withJob?: boolean; onChanged: () => void }) {
  const [form, setForm] = useState<'signed' | 'cancel' | null>(null);
  const [name, setName] = useState(d.contact_name ?? '');
  const [err, setErr] = useState('');
  const open = !['signed', 'cancelled'].includes(d.status);
  const manage = open && (can('workshop.manage') || (!!d.stock_out_id && (can('cards.send') || can('stock.manage'))));
  const run = async (method: string, path: string, body: unknown) => {
    setErr('');
    try { await api(method, `/api/deliveries/${d.id}${path}`, body); setForm(null); onChanged(); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <li className={d.status === 'cancelled' ? 'mute' : ''}>
      <div className="row2">
        <span><b>{d.job_no}</b> · {d.delivery_type === 'deliver' ? 'Take to' : 'Collect from'} {d.supplier_name}</span>
        <span className="chip">{deliveryStatus(d)}</span>
      </div>
      {withJob && <p className="small">{d.stock_out_id ? `Sale${d.quote_no ? ` on quote ${d.quote_no}` : d.file_no ? `, file ${d.file_no}` : ''}: ${goodsText(d.goods)}` : <>{itemName(d)} · <a href={`#/jobs/${d.parent_id}`}>Open {d.parent_no}</a></>}</p>}
      {d.status === 'signed' && <p className="small">{d.delivery_type === 'deliver' ? 'Received' : 'Handed over'} and signed by <b>{d.signed_by_name}</b>, {dayhm(d.signed_at)}{d.person_name && ` · ${d.person_name}`}</p>}
      {open && d.due_at && <p className="small mute">Due {dayhm(d.due_at)}</p>}
      {(d.rag === 'red' || d.rag === 'amber') && open && <p className={`why ${d.rag}`}>{d.reason}{d.status === 'sent' && d.rag === 'red' && `. Phone last in touch ${ago(d.person_last_seen)}`}</p>}
      {d.notes.map((n) => <p key={n.id} className="small pre">{n.body} <span className="mute">({n.author}, {dayhm(n.written_at)})</span></p>)}
      {d.attachments.length > 0 && <div className="photos">{d.attachments.map((a) => <Photo key={a.id} id={a.id} label={`${a.kind === 'signature' ? 'Signature' : a.tag ?? 'Photo'} · ${dayhm(a.taken_at)}`} />)}</div>}
      {manage && (
        <div className="show"><label htmlFor={`who-${d.id}`}>Given to</label>
          <select id={`who-${d.id}`} value={d.assigned_to ?? ''} onChange={(e) => run('PATCH', '', { assignedTo: e.target.value || null })}><PersonOptions people={people} companyId={d.company_id} /></select></div>
      )}
      <div className="actions">
        <a className="btn" href={`#/delivery/${d.id}`}>{d.status === 'signed' ? 'Open signed note' : 'Print note'}</a>
        {manage && <button onClick={() => setForm('signed')}>Paper note is signed</button>}
        {manage && <button onClick={() => setForm('cancel')}>Cancel</button>}
      </div>
      {form === 'signed' && (
        <form className="sub" onSubmit={(e) => { e.preventDefault(); run('POST', '/signed', { name }); }}>
          <label htmlFor={`sg-${d.id}`}>Name of the person who signed the paper note</label>
          <input id={`sg-${d.id}`} value={name} onChange={(e) => setName(e.target.value)} required />
          <div className="actions"><button className="pri sm">Save</button><button type="button" className="sm" onClick={() => setForm(null)}>Back</button></div>
        </form>
      )}
      {form === 'cancel' && (
        <form className="sub" onSubmit={(e) => { e.preventDefault(); run('POST', '/cancel', {}); }}>
          <p>Cancel {d.job_no}?{d.stock_out_id && ' The goods stay on the list of what is taken out until they are brought back to the storeroom.'}{!d.stock_out_id && d.delivery_type === 'deliver' && !['started'].includes(d.status) && ' If the item has not left, it goes back to its previous workshop status.'}</p>
          <div className="actions"><button className="pri sm">Yes, cancel it</button><button type="button" className="sm" onClick={() => setForm(null)}>Keep it</button></div>
        </form>
      )}
      {err && <p className="err" role="alert">{err}</p>}
    </li>
  );
}
