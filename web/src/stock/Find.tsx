import { useEffect, useState } from 'react';
import { can, token as officeToken } from '../api';
import { companyShort, dayhm } from '../format';
import { fullDay, units, warrantyLeft, warrantyName, where, type Api, type Item, type Origin, type Scan } from './common';
import { InvoicePhoto } from './InvoicePhotos';
import { ItemScan } from './ItemScan';

/** Scan anything: what is it, which invoice did it come on, is it under warranty, where did it go? */
export function Find({ api, token }: { api: Api; token: string | null }) {
  const [hit, setHit] = useState<{ item: Item; serial?: string; status?: string } | null>(null);
  const [msg, setMsg] = useState('');
  const [n, setN] = useState(0);
  const onScan = (s: Scan) => {
    setN(n + 1);
    if (s.type === 'job') { setHit(null); return setMsg(`${s.job.job_no} is the job card for ${s.job.customer_name}, not an item.`); }
    setMsg(''); setHit({ item: s.item, serial: s.serial, status: s.status });
  };
  return (
    <div className="countIn">
      <p>Scan a barcode or serial number, or type a name.</p>
      <ItemScan api={api} label="Find an item" placeholder="Barcode, serial number or name" onScan={onScan} onUnknown={(c) => { setHit(null); setMsg(`${c} is not known. It was never received or counted in here.`); }} focusKey={n} />
      {msg && <p role="status">{msg}</p>}
      {hit && (
        <div className="panel">
          <h2>{hit.item.name}</h2>
          {hit.serial && <p>Serial number <b>{hit.serial}</b>{hit.status === 'in' ? ', in the storeroom' : hit.status === 'missing' ? ', not found at the last count' : ''}</p>}
          <p className="mute">{[hit.item.counted_at || hit.item.on_hand ? `${units(hit.item.on_hand, hit.item.unit)} in stock` : 'Not counted yet', hit.item.shelf && `shelf ${hit.item.shelf}`].filter(Boolean).join(' · ')}</p>
          <OriginOf key={`${hit.item.id} ${hit.serial} ${n}`} api={api} token={token} id={hit.item.id} serial={hit.serial} serialised={hit.item.serialised} />
        </div>
      )}
    </div>
  );
}

/** Supplier invoices, warranty and notes of an item, or of the one with this serial number. */
export function OriginOf({ api, token, id, serial, serialised }: { api: Api; token: string | null; id: string; serial?: string; serialised?: boolean }) {
  const [o, setO] = useState<Origin | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { api<Origin>('GET', `/api/stock/items/${id}/origin${serial ? `?serial=${encodeURIComponent(serial)}` : ''}`).then(setO, (e) => setErr(e.message)); }, []);
  if (!o) return <p className={err ? 'err' : 'mute'}>{err || 'Loading…'}</p>;
  return (
    <>
      {o.out && <p>Went out {dayhm(o.out.taken_at)}: <b>{where(o.out)}</b>, {companyShort(o.out.company_id)} ({o.out.ref_no}{o.out.invoice_no ? `, invoice ${o.out.invoice_no}` : ''})</p>}
      <h3>{serial ? 'Came from' : 'Supplier invoices'}</h3>
      {!o.ins.length && <p className="mute">{serial ? 'This one was counted in, not received from a supplier, so there is no invoice for it.' : 'Nothing received from a supplier yet.'}</p>}
      {!serial && serialised && o.ins.length > 1 && <p className="mute small">Scan the serial number to see which invoice that one came on.</p>}
      {o.ins.map((i) => {
        const left = warrantyLeft(i);
        return (
          <div key={i.id} className="origin">
            <p><b>{i.supplier_name ?? 'Supplier not filled in'}</b>{i.reference && <> · invoice <b>{i.reference}</b></>} · {fullDay(i.invoice_date ?? i.received_at)} <span className="mute small">({i.ref_no})</span></p>
            <p>{warrantyName(i.warranty_months)}{left && <>, <span className={left.over ? 'why red' : ''}>{left.text}</span></>}</p>
            {i.note && <p className="pre">{i.note}</p>}
            {i.in_note && <p className="pre mute">{i.in_note}</p>}
            {i.photos.length > 0 && <div className="photos">{i.photos.map((p) => <InvoicePhoto key={p} id={p} token={token} />)}</div>}
          </div>
        );
      })}
    </>
  );
}

/** Only people who may see what we paid get the page with the invoices. */
export const seesInvoices = () => !!officeToken.get() && (can('stock.manage') || can('accounts.capture') || can('costing.edit'));
