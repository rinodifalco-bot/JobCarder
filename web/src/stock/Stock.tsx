import { useEffect, useState } from 'react';
import type { CompanyFilter } from '../App';
import { api, can, token } from '../api';
import { companyShort, dayhm } from '../format';
import { DeliverGoods } from './DeliverGoods';
import { usePoll } from '../usePoll';
import { BringBack } from './BringBack';
import { CountIn, Receive } from './ComeIn';
import { stillOut, toNumber, units, where, type Item, type Out } from './common';
import { Find, OriginOf, seesInvoices } from './Find';
import { Invoices } from './Invoices';
import { Labels } from './Labels';
import { TakeOut } from './TakeOut';

/** The stock pages of the office app. */
export function Stock({ page, co }: { page: string; co: CompanyFilter }) {
  const manage = can('stock.manage');
  if (page === 'sales') return <Taken key="sales" co={co} first="uninvoiced" />;
  if (page === 'pod') return <Taken key="pod" co={co} first="nopod" />;
  if (page === 'out') return <main className="pad"><h1>Take out of the storeroom</h1><TakeOut api={api} /></main>;
  if (page === 'back') return <main className="pad"><h1>Bring back to the storeroom</h1><BringBack api={api} /></main>;
  if (page === 'receive' && manage) return <main className="pad"><h1>Receive stock</h1><Receive api={api} token={token.get()} /></main>;
  if (page === 'count' && manage) return <main className="pad"><h1 className="noprint">Count in</h1><CountIn api={api} token={token.get()} /></main>;
  if (page === 'find') return <main className="pad"><h1>Find an item</h1><Find api={api} token={token.get()} /></main>;
  if (page === 'invoices' && seesInvoices()) return <Invoices />;
  return <List manage={manage} />;
}

const SHOW = { all: 'All items', low: 'Running low', check: 'Needs a count', nobarcode: 'Without a barcode' };

function List({ manage }: { manage: boolean }) {
  const [q, setQ] = useState('');
  const [show, setShow] = useState<keyof typeof SHOW>('all');
  const [sel, setSel] = useState<string | null>(null);
  const [labels, setLabels] = useState<Item[] | null>(null);
  const { data, error, refresh } = usePoll(() => api<Item[]>('GET', `/api/stock/items?show=${show}&q=${encodeURIComponent(q)}`), [q, show], 30000);
  const [err, setErr] = useState('');
  if (labels) return <Labels api={api} token={token.get()} items={labels} onClose={() => setLabels(null)} />;
  const makeAll = async () => {
    setErr('');
    try { for (const i of data ?? []) if (!i.barcodes.length) await api('POST', `/api/stock/items/${i.id}/barcodes`, {}); setLabels((await api<Item[]>('GET', '/api/stock/items')).filter((i) => data!.some((d) => d.id === i.id))); }
    catch (e) { setErr((e as Error).message); }
  };
  return (
    <main className="pad">
      <h1>Stock</h1>
      <p className="mute">One storeroom for LAN Link and Go Connect. The amounts change when stock is received, counted, taken out or brought back.</p>
      <div className="split">
        <section>
          <div className="bar">
            <input type="search" aria-label="Search stock" placeholder="Search name, code, shelf or barcode" value={q} onChange={(e) => setQ(e.target.value)} />
            <select aria-label="Show" value={show} onChange={(e) => setShow(e.target.value as keyof typeof SHOW)}>{Object.entries(SHOW).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            {manage && show === 'nobarcode' && !!data?.length && <button onClick={makeAll}>Make barcodes and print</button>}
          </div>
          {(err || error) && <p className="err">{err || error}</p>}
          <div className="scroll"><table>
            <thead><tr><th>Item</th><th>Shelf</th><th className="num">In stock</th><th /></tr></thead>
            <tbody>{(data ?? []).map((i) => (
              <tr key={i.id}>
                <td>{i.name}{i.code && <><br /><span className="mute small">{i.code}</span></>}</td><td>{i.shelf}</td>
                <td className="num"><b>{i.counted_at || i.on_hand ? units(i.on_hand, i.unit) : ''}</b>{!i.counted_at ? <span className="mute small block">Not counted yet</span> : i.on_hand < 0 ? <span className="why amber block">Count it</span> : i.min_qty != null && i.on_hand <= i.min_qty ? <span className="why amber block">Low</span> : null}</td>
                <td className="nowrap"><button className="sm" aria-pressed={sel === i.id} onClick={() => setSel(i.id)}>Open</button></td>
              </tr>
            ))}</tbody>
          </table></div>
          {data && !data.length && <p className="mute">{q || show !== 'all' ? 'Nothing matches.' : 'No items yet. Use Stock > Count in to add what is on the shelves.'}</p>}
        </section>
        <section>{sel ? <Detail key={sel} id={sel} manage={manage} onChange={refresh} onLabel={(i) => setLabels([i])} /> : <p className="mute">Open an item to see where it went, its barcodes and serial numbers.</p>}</section>
      </div>
    </main>
  );
}

interface Move { id: string; kind: 'count' | 'receive' | 'take' | 'return'; qty: number; counted: number | null; serials: string[] | null; note: string | null; at: string; by_name: string | null; in_ref: string | null; supplier_name: string | null; reference: string | null; out_ref: string | null; destination: Out['destination'] | null; company_id: string | null; customer_name: string | null; quote_no: string | null; file_no: string | null; job_no: string | null; for_name: string | null }
type Full = Item & { moves: Move[]; serials: { serial: string; status: 'in' | 'missing' }[] };

function Detail({ id, manage, onChange, onLabel }: { id: string; manage: boolean; onChange: () => void; onLabel: (i: Item) => void }) {
  const [d, setD] = useState<Full | null>(null);
  const [f, setF] = useState({ shelf: '', minQty: '', serialised: false });
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const load = () => api<Full>('GET', `/api/stock/items/${id}`).then((x) => { setD(x); setF({ shelf: x.shelf ?? '', minQty: x.min_qty?.toString() ?? '', serialised: x.serialised }); }, (e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  const act = async (fn: () => Promise<unknown>, done: string) => { setErr(''); setMsg(''); try { await fn(); setMsg(done); await load(); onChange(); } catch (e) { setErr((e as Error).message); } };
  if (!d) return <p className="mute">{err || 'Loading…'}</p>;
  const text = (m: Move) => m.kind === 'count' ? `Counted: ${units(m.counted ?? 0, d.unit)}${m.qty ? ` (${m.qty > 0 ? '+' : ''}${m.qty})` : ''}`
    : m.kind === 'receive' ? `+${units(m.qty, d.unit)} received${m.supplier_name ? ` from ${m.supplier_name}` : ''}${m.reference ? `, ${m.reference}` : ''} (${m.in_ref})`
      : `${m.qty > 0 ? '+' : ''}${units(m.qty, d.unit)} ${m.kind === 'return' ? 'came back from' : 'for'} ${where(m as Move & { destination: Out['destination'] })} · ${companyShort(m.company_id!)} (${m.out_ref})`;
  const missing = d.serials.filter((s) => s.status === 'missing');
  const here = d.serials.filter((s) => s.status === 'in');
  return (
    <div className="panel">
      <h2>{d.name}</h2>
      <p><b>{d.counted_at || d.on_hand ? `${units(d.on_hand, d.unit)} in stock` : 'Not counted yet'}</b>{d.counted_at && <span className="mute"> · last counted {dayhm(d.counted_at)}</span>}</p>
      {d.serialised && here.length !== d.on_hand && <p className="why amber">{here.length} serial numbers are recorded. Count this item again to put that right.</p>}
      {here.length > 0 && <p className="small">Serial numbers in stock: {here.map((s) => s.serial).join(', ')}</p>}
      {missing.length > 0 && <p className="why red">Not found at the last count: {missing.map((s) => s.serial).join(', ')}</p>}

      <OriginOf api={api} token={token.get()} id={id} serialised={d.serialised} />

      <h3>Barcodes</h3>
      <ul className="plain">{d.barcodes.map((b) => <li key={b.code} className="row2"><span>{b.code} <span className="mute small">{b.own ? 'printed by us' : "the maker's"}</span></span>
        {manage && <button className="sm" onClick={() => act(() => api('DELETE', `/api/stock/items/${id}/barcodes/${encodeURIComponent(b.code)}`), `${b.code} removed.`)}>Remove</button>}</li>)}</ul>
      <div className="actions">
        {d.barcodes.length > 0 && <button className="sm" onClick={() => onLabel(d)}>Print label…</button>}
        {manage && !d.barcodes.some((b) => b.own) && <button className="sm" onClick={() => act(() => api('POST', `/api/stock/items/${id}/barcodes`, {}), 'Barcode made. Print its label.')}>Make our own barcode</button>}
      </div>
      {manage && <>
        <form className="row2" onSubmit={(e) => { e.preventDefault(); if (code.trim()) act(() => api('POST', `/api/stock/items/${id}/barcodes`, { code }).then(() => setCode('')), 'Barcode added.'); }}>
          <input aria-label="Maker's barcode" placeholder="Scan the maker's barcode" value={code} onChange={(e) => setCode(e.target.value)} /><button className="sm">Add</button>
        </form>
        <form onSubmit={(e) => { e.preventDefault(); const n = f.minQty.trim() ? toNumber(f.minQty) : null; if (n !== null && !(n >= 0)) return setErr('Fill in a number to warn at.'); act(() => api('PATCH', `/api/stock/items/${id}`, { shelf: f.shelf, minQty: n, serialised: f.serialised }), 'Saved.'); }}>
          <div className="grid2">
            <div><label htmlFor="dsh">Shelf</label><input id="dsh" value={f.shelf} onChange={(e) => setF({ ...f, shelf: e.target.value })} /></div>
            <div><label htmlFor="dmi">Warn when this many are left</label><input id="dmi" inputMode="decimal" value={f.minQty} onChange={(e) => setF({ ...f, minQty: e.target.value })} /></div>
          </div>
          <label className="check"><input type="checkbox" checked={f.serialised} onChange={(e) => setF({ ...f, serialised: e.target.checked })} /> Record the serial number of each one</label>
          <div className="actions"><button className="sm">Save</button></div>
        </form>
      </>}
      {msg && <p className="ok" role="status">{msg}</p>}
      {err && <p className="err" role="alert">{err}</p>}
      <h3>History</h3>
      {d.moves.length ? <ul className="tl">{d.moves.map((m) => <li key={m.id}>{text(m)}{m.serials && <span className="small"> · {m.serials.join(', ')}</span>}{m.note && <span className="small"> · {m.note}</span>}<small>{m.by_name} · {dayhm(m.at)}</small></li>)}</ul> : <p className="mute">Nothing yet.</p>}
    </div>
  );
}

const VIEWS = { uninvoiced: 'Sales not invoiced yet', nopod: 'Sales without a signed POD', vehicles: "In technicians' vehicles", all: 'Everything taken out' };
/** A sale waiting this many days for its invoice turns amber, then red. */
const AMBER = 3;
const RED = 7;

function Taken({ co, first }: { co: CompanyFilter; first: keyof typeof VIEWS }) {
  const [delivering, setDelivering] = useState<string | null>(null);
  const canDeliver = can('cards.send') || can('workshop.manage') || can('stock.manage');
  const [view, setView] = useState(first);
  const [q, setQ] = useState('');
  const { data, error, refresh } = usePoll(() => api<Out[]>('GET', `/api/stock/outs?view=${view}&q=${encodeURIComponent(q)}${co === 'all' ? '' : `&companyId=${co}`}`), [view, q, co], 15000);
  const canInvoice = can('accounts.capture') || can('costing.edit') || can('stock.manage');
  return (
    <main className="pad">
      <h1>Taken out of the storeroom</h1>
      <p className="mute">Sales take items on a quote, before there is an invoice. Each one stays listed until accounts fill in the invoice number, and until the customer signed for the goods (POD).</p>
      <div className="bar">
        <select aria-label="Show" value={view} onChange={(e) => setView(e.target.value as keyof typeof VIEWS)}>{Object.entries(VIEWS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <input type="search" aria-label="Search" placeholder="Search customer, quote, file, item or person" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {error && <p className="err">{error}</p>}
      <ul className="outs wide">
        {(data ?? []).map((o) => {
          const waiting = o.destination === 'sale' && !o.invoice_no && o.lines.some((l) => stillOut(l) > 0);
          const rag = !waiting ? '' : o.days >= RED ? 'red' : o.days >= AMBER ? 'amber' : '';
          return (
            <li key={o.id} className={rag}>
              <div className="row2"><b>{where(o)}</b><span className={`chip ${o.company_id}`}>{companyShort(o.company_id)}</span></div>
              <p>{o.lines.map((l) => `${units(l.qty, l.unit)} × ${l.name}${l.serials.length ? ` (${l.serials.join(', ')})` : ''}${l.returned ? `, ${l.returned >= l.qty ? 'all' : units(l.returned, l.unit)} back` : ''}`).join('; ')}</p>
              <p className="mute small">{o.ref_no} · {o.taken_by_name} · {dayhm(o.taken_at)}{o.note ? ` · ${o.note}` : ''}{o.job_id && <> · <a href={`#/jobs/${o.job_id}`}>Open the job card</a></>}</p>
              {rag && <p className={`why ${rag}`}>{o.days} days without an invoice</p>}
              {o.destination === 'sale' && o.delivery_id && <p>{o.delivery_status === 'signed' ? <>Received and signed by <b>{o.signed_by_name}</b>, {dayhm(o.signed_at)}</> : <>Delivery note {o.delivery_no}: {o.delivery_status === 'draft' ? 'on paper, not signed yet' : `with ${o.driver_name}, ${o.delivery_status === 'started' ? 'on the way' : 'not left yet'}`}</>}
                {' · '}<a href={`#/delivery/${o.delivery_id}`}>{o.delivery_status === 'signed' ? 'Open the signed POD' : 'Open the note'}</a></p>}
              {o.destination === 'sale' && !o.delivery_id && canDeliver && o.lines.some((l) => stillOut(l) > 0) && (delivering === o.id
                ? <DeliverGoods o={o} onClose={() => setDelivering(null)} onDone={() => { setDelivering(null); refresh(); }} />
                : <div className="actions"><button className="sm" onClick={() => setDelivering(o.id)}>Make delivery note…</button></div>)}
              {o.destination === 'sale' && (waiting || o.invoice_no) && <Invoice o={o} may={canInvoice} onSaved={refresh} />}
            </li>
          );
        })}
      </ul>
      {data && !data.length && <p className="mute">{q ? 'Nothing matches.' : view === 'uninvoiced' ? 'Every sale has its invoice.' : view === 'nopod' ? 'Every sale was signed for.' : 'Nothing here.'}</p>}
    </main>
  );
}

function Invoice({ o, may, onSaved }: { o: Out; may: boolean; onSaved: () => void }) {
  const [no, setNo] = useState('');
  const [err, setErr] = useState('');
  const save = async (invoiceNo: string) => { setErr(''); try { await api('POST', `/api/stock/outs/${o.id}/invoice`, { invoiceNo }); setNo(''); onSaved(); } catch (e) { setErr((e as Error).message); } };
  if (o.invoice_no) return <p>Invoice <b>{o.invoice_no}</b><span className="mute small"> · {o.invoiced_by_name}</span> {may && <button className="sm" onClick={() => save('')}>Undo</button>}{err && <span className="err"> {err}</span>}</p>;
  if (!may) return null;
  return (
    <form className="invoice" onSubmit={(e) => { e.preventDefault(); if (no.trim()) save(no); }}>
      <input aria-label={`Invoice number for ${o.ref_no}`} placeholder="Omnibooks invoice number" value={no} onChange={(e) => setNo(e.target.value)} /><button className="sm" disabled={!no.trim()}>Invoiced</button>
      {err && <span className="err">{err}</span>}
    </form>
  );
}
