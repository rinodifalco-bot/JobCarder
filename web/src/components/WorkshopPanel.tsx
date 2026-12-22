import { useState } from 'react';
import { api, can } from '../api';
import { dayhm } from '../format';
import { WS_LABEL } from '../pages/Workshop';
import { Combo, TextPick, useLists, warrantyText } from './Pick';

export interface WorkshopFields {
  kind: string; workshop_status: string | null; item_description: string | null; item_make: string | null; item_model: string | null;
  item_serial: string | null; item_accessories: string | null; item_condition: string | null; item_password: string | null;
  repair_vendor: string | null; vendor_ref: string | null; booked_in_at: string | null; sent_out_at: string | null; ready_at: string | null;
  collected_at: string | null; collected_by_name: string | null; labels_printed: number; under_warranty: boolean | null; warranty_notes: string | null;
  fault_found: string | null; resolution: string | null;
}

/** What can happen next from each workshop status. */
const NEXT: Record<string, string[]> = {
  booked_in: ['diagnosing', 'in_repair', 'sent_out', 'ready'],
  diagnosing: ['awaiting_parts', 'in_repair', 'sent_out', 'ready'],
  awaiting_parts: ['in_repair', 'ready'],
  in_repair: ['awaiting_parts', 'sent_out', 'ready'],
  sent_out: ['back_from_vendor'],
  back_from_vendor: ['in_repair', 'ready'],
  ready: ['collected', 'in_repair'],
  collected: [],
};

export function WorkshopPanel({ c, act }: { c: WorkshopFields & { id: string; contact_name: string | null; customer_name: string }; act: (fn: () => Promise<unknown>, done: string) => void }) {
  const [form, setForm] = useState<string | null>(null);
  const [vendor, setVendor] = useState(c.repair_vendor ?? '');
  const [ref, setRef] = useState('');
  const [who, setWho] = useState('');
  const [note, setNote] = useState('');
  const L = useLists();
  const [found, setFound] = useState(c.fault_found ?? '');
  const [fix, setFix] = useState(c.resolution ?? '');
  const send = (status: string, extra: Record<string, string> = {}) =>
    act(() => api('POST', `/api/cards/${c.id}/workshop`, { status, ...(note.trim() ? { note: note.trim() } : {}), ...extra }).then(() => { setForm(null); setNote(''); }), `Now: ${WS_LABEL[status]}.`);
  const st = c.workshop_status ?? 'booked_in';
  return (
    <div className="ws">
      <p className="wsstatus"><b>{WS_LABEL[st]}</b>{st === 'sent_out' && c.repair_vendor ? ` at ${c.repair_vendor}${c.vendor_ref ? ` (ref ${c.vendor_ref})` : ''}` : ''}
        {st === 'collected' && c.collected_by_name ? ` by ${c.collected_by_name}, ${dayhm(c.collected_at)}` : ''}</p>
      <dl className="kv">
        <dt>Item</dt><dd>{[c.item_description, c.item_make, c.item_model].filter(Boolean).join(' · ') || '–'}{c.item_serial && <><br />Serial {c.item_serial}</>}</dd>
        <dt>Warranty</dt><dd>{warrantyText(c.under_warranty)}{c.warranty_notes && ` · ${c.warranty_notes}`}</dd>
        {c.item_accessories && <><dt>Left with it</dt><dd>{c.item_accessories}</dd></>}
        {c.item_condition && <><dt>Condition</dt><dd>{c.item_condition}</dd></>}
        {c.item_password && <><dt>Password</dt><dd>{c.item_password}</dd></>}
        <dt>Booked in</dt><dd>{dayhm(c.booked_in_at)}</dd>
      </dl>
      <div className="actions">
        {can('workshop.manage') && NEXT[st].map((s) => (
          <button key={s} className={s === 'ready' || s === 'collected' ? 'pri' : ''}
            onClick={() => (s === 'sent_out' || s === 'collected' || s === 'ready' ? setForm(s) : send(s))}>{WS_LABEL[s]}</button>
        ))}
        <a className="btn" href={`#/label/${c.id}`}>Print label{c.labels_printed ? ` (printed ${c.labels_printed}×)` : ''}</a>
      </div>
      {form === 'sent_out' && (
        <form className="sub" onSubmit={(e) => { e.preventDefault(); send('sent_out', { vendor, ...(ref ? { vendorRef: ref } : {}) }); }}>
          <h4>Send out for repair</h4>
          <div className="grid2">
            <Combo id="wv" label="Repair shop" value={vendor} onChange={setVendor} options={L.repair_vendor ?? []} required />
            <div><label htmlFor="wr">Their reference / RMA</label><input id="wr" value={ref} onChange={(e) => setRef(e.target.value)} /></div>
          </div>
          <label htmlFor="wn">Note (internal)</label><input id="wn" value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="actions"><button className="pri sm">Mark as sent out</button><button type="button" className="sm" onClick={() => setForm(null)}>Cancel</button></div>
        </form>
      )}
      {form === 'ready' && (
        <form className="sub" onSubmit={(e) => { e.preventDefault(); send('ready', { ...(found.trim() ? { faultFound: found.trim() } : {}), ...(fix.trim() ? { resolution: fix.trim() } : {}) }); }}>
          <h4>Ready for collection</h4>
          <p className="small mute">For the workshop bible, so the next person with this fault can look it up.</p>
          <TextPick id="wf" label="What was wrong" choose="Add a common cause…" options={L.finding ?? []} rows={2} value={found} onChange={setFound} placeholder="e.g. DC jack cracked on the board" />
          <TextPick id="wx" label="What fixed it" choose="Add a common fix…" options={L.fix ?? []} rows={2} value={fix} onChange={setFix} placeholder="e.g. Replaced DC jack and reflowed" />
          <div className="actions"><button className="pri sm">Mark as ready</button><button type="button" className="sm" onClick={() => setForm(null)}>Cancel</button></div>
        </form>
      )}
      {form === 'collected' && (
        <form className="sub" onSubmit={(e) => { e.preventDefault(); send('collected', { collectedBy: who }); }}>
          <h4>Hand over to the customer</h4>
          <Combo id="ww" label="Collected by" placeholder="Choose or type a name" value={who} onChange={setWho} required options={[...new Set([c.contact_name, c.customer_name, 'Courier'].filter((x): x is string => !!x))]} />
          <div className="actions"><button className="pri sm">Mark as collected</button><button type="button" className="sm" onClick={() => setForm(null)}>Cancel</button></div>
        </form>
      )}
    </div>
  );
}
