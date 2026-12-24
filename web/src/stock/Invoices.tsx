import { useEffect, useState } from 'react';
import { api, can, token } from '../api';
import { DropInput } from '../components/Dropdown';
import { dayhm } from '../format';
import { usePoll } from '../usePoll';
import { fullDay, units, warrantyLeft, warrantyName, WarrantySelect, type Choices, type StockIn } from './common';
import { AddInvoicePhotos, InvoicePhoto } from './InvoicePhotos';

/** Everything that was received, invoice by invoice. */
export function Invoices() {
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<string | null>(null);
  const { data, error, refresh } = usePoll(() => api<StockIn[]>('GET', `/api/stock/ins?q=${encodeURIComponent(q)}`), [q], 30000);
  return (
    <main className="pad">
      <h1>Supplier invoices</h1>
      <p className="mute">What was received, on which invoice, with its warranty and notes.</p>
      <div className="bar"><input type="search" aria-label="Search invoices" placeholder="Search supplier, invoice number, item, serial number or note" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      {error && <p className="err">{error}</p>}
      <ul className="outs wide">
        {(data ?? []).map((i) => (
          <li key={i.id}>
            <div className="row2"><b>{i.supplier_name ?? 'Supplier not filled in'}{i.reference && ` · invoice ${i.reference}`}</b>{i.invoice_date && <span>{fullDay(i.invoice_date)}</span>}</div>
            <p className="mute small">{i.ref_no} · received by {i.received_by_name}, {dayhm(i.received_at)}</p>
            {edit === i.id ? <Edit i={i} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); refresh(); }} onPhoto={refresh} /> : <>
              {i.note && <p className="pre">{i.note}</p>}
              <ul className="plain">{i.lines.map((l) => {
                const left = warrantyLeft(l);
                return <li key={l.id}>{units(l.qty, l.unit)} × <b>{l.name}</b>{l.serials.length > 0 && <span className="small"> ({l.serials.join(', ')})</span>}
                  <span className="small block">{warrantyName(l.warranty_months)}{left && <>, <span className={left.over ? 'why red' : ''}>{left.text}</span></>}{l.note && ` · ${l.note}`}</span></li>;
              })}</ul>
              {i.photos.length > 0 ? <div className="photos">{i.photos.map((p) => <InvoicePhoto key={p} id={p} token={token.get()} />)}</div> : <p className="why amber">No photo of the invoice</p>}
              {can('stock.manage') && <div className="actions"><button className="sm" onClick={() => setEdit(i.id)}>Change, or add a photo…</button></div>}
            </>}
          </li>
        ))}
      </ul>
      {data && !data.length && <p className="mute">{q ? 'Nothing matches.' : 'Nothing received yet. Use Stock > Receive.'}</p>}
    </main>
  );
}

function Edit({ i, onClose, onSaved, onPhoto }: { i: StockIn; onClose: () => void; onSaved: () => void; onPhoto: () => void }) {
  const [f, setF] = useState({ supplier: i.supplier_name ?? '', reference: i.reference ?? '', invoiceDate: i.invoice_date ?? '', note: i.note ?? '' });
  const [lines, setLines] = useState(i.lines.map((l) => ({ id: l.id, name: l.name, warranty: l.warranty_months?.toString() ?? '', note: l.note ?? '' })));
  const [choices, setChoices] = useState<Choices | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { api<Choices>('GET', '/api/stock/choices').then(setChoices, (e) => setErr(e.message)); }, []);
  const set = (id: string, p: object) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...p } : l)));
  return (
    <form className="sub" onSubmit={async (e) => {
      e.preventDefault(); setErr('');
      const name = f.supplier.trim().toLowerCase();
      // A supplier who is no longer active is not in the list, but stays linked while the name is not changed.
      const supplierId = choices?.suppliers.find((s) => s.name.toLowerCase() === name)?.id ?? (name === (i.supplier_name ?? '').toLowerCase() ? i.supplier_id : null);
      try {
        await api('PATCH', `/api/stock/ins/${i.id}`, { supplierId, supplierName: f.supplier, reference: f.reference, invoiceDate: f.invoiceDate || null, note: f.note, lines: lines.map((l) => ({ id: l.id, warrantyMonths: l.warranty === '' ? null : Number(l.warranty), note: l.note })) });
        onSaved();
      } catch (x) { setErr((x as Error).message); }
    }}>
      <div className="grid2">
        <div><label htmlFor="esu">Supplier</label><DropInput id="esu" value={f.supplier} onChange={(v) => setF({ ...f, supplier: v })} options={(choices?.suppliers ?? []).map((s) => s.name)} /></div>
        <div><label htmlFor="ere">Invoice number</label><input id="ere" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></div>
        <div><label htmlFor="eda">Invoice date</label><input id="eda" type="date" value={f.invoiceDate} onChange={(e) => setF({ ...f, invoiceDate: e.target.value })} /></div>
        <div><label htmlFor="eno">Note about the invoice</label><input id="eno" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></div>
      </div>
      {lines.map((l) => (
        <div key={l.id}><h4>{l.name}</h4>
          <div className="grid2">
            <div><label htmlFor={`w${l.id}`}>Warranty</label><WarrantySelect id={`w${l.id}`} value={l.warranty} onChange={(warranty) => set(l.id, { warranty })} /></div>
            <div><label htmlFor={`n${l.id}`}>Special notes</label><input id={`n${l.id}`} value={l.note} onChange={(e) => set(l.id, { note: e.target.value })} /></div>
          </div></div>
      ))}
      <h4>Photos of the invoice</h4>
      {i.photos.length > 0 && <div className="photos">{i.photos.map((p) => <InvoicePhoto key={p} id={p} token={token.get()} />)}</div>}
      <AddInvoicePhotos inId={i.id} token={token.get()} onAdded={onPhoto} />
      {err && <p className="err" role="alert">{err}</p>}
      <div className="actions"><button className="pri sm">Save</button><button type="button" className="sm" onClick={onClose}>Close</button></div>
    </form>
  );
}
