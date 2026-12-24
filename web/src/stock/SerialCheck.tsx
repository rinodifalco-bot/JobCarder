import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { companyShort } from '../format';
import { fullDay, warrantyLeft, warrantyName, where, type Origin } from './common';

type Hit = { name: string; status: 'in' | 'out' | 'missing'; supplier_name: string | null; reference: string | null; invoice_date: string | null; received_at: string | null; warranty_months: number | null; warranty_until: string | null; note: string | null }
  & (NonNullable<Origin['out']> | { ref_no: null });
export interface Known { name: string; underWarranty: boolean | null; warrantyNotes: string }

/** Looks a serial number up in the stock records while an item is booked in: did we supply it, and is it still under warranty? */
export function SerialCheck({ serial, onKnown }: { serial: string; onKnown: (k: Known | null) => void }) {
  const [hits, setHits] = useState<Hit[] | null>(null);
  const tell = useRef(onKnown);
  tell.current = onKnown;
  const s = serial.trim();
  useEffect(() => {
    let live = true;
    setHits(null);
    if (s.length < 3) { tell.current(null); return; }
    const t = setTimeout(() => api<Hit[]>('GET', `/api/stock/serials/${encodeURIComponent(s)}`).then((r) => {
      if (!live) return;
      setHits(r);
      const h = r.length === 1 ? r[0] : null; // the same number on two kinds of items: a person has to choose
      const left = h && warrantyLeft(h);
      tell.current(h && {
        name: h.name,
        underWarranty: h.warranty_months === null ? null : h.warranty_months > 0 && !left?.over,
        warrantyNotes: h.warranty_months === null ? '' : [h.supplier_name, h.reference && `invoice ${h.reference}`, left ? left.text : warrantyName(h.warranty_months)].filter(Boolean).join(', '),
      });
    }, () => {}), 400); // booking in goes on without this
    return () => { live = false; clearTimeout(t); };
  }, [s]);
  if (!hits) return null;
  if (!hits.length) return <p className="mute small" role="status">This serial number is not in our stock records, so we can't tell whether we supplied it.</p>;
  return (
    <div className="panel" role="status">
      {hits.map((h, i) => {
        const left = warrantyLeft(h);
        return (
          <div key={i}>
            <p><b>{h.name}</b>{h.ref_no !== null ? <> was supplied by {companyShort(h.company_id)} on {fullDay(h.taken_at)}: {where(h)}{h.invoice_no && `, invoice ${h.invoice_no}`} ({h.ref_no}).</> : <span className="why amber"> is in our records, but not as sold. Check the serial number.</span>}</p>
            <p>{h.warranty_months === null ? "We did not fill in the supplier's warranty for it." : <>Supplier: <b className={left?.over ? 'why red' : ''}>{warrantyName(h.warranty_months)}{left && `, ${left.text}`}</b></>}
              {h.supplier_name && <> ({h.supplier_name}{h.reference && `, invoice ${h.reference}`})</>}</p>
            {h.note && <p className="pre">{h.note}</p>}
          </div>
        );
      })}
    </div>
  );
}
