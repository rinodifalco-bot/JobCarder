import { useEffect, useState } from 'react';
import { DropInput } from '../components/Dropdown';
import { uuid } from '../uuid';
import { fullDay, rowQty, rowsProblem, toNumber, toReceived, units, WarrantySelect, type Api, type Choices, type Item, type ReadInvoice, type ReadLine, type Row, type Scan, type StockIn } from './common';
import { AddInvoicePhotos, InvoicePhoto } from './InvoicePhotos';
import { Basket, ItemScan, SerialList } from './ItemScan';
import { Labels } from './Labels';

/** A barcode nobody knows: link it to an item, or add the item. Without a code, the new item gets a barcode of ours. */
export function NewItem({ api, code, name = '', onDone, onCancel }: { api: Api; code: string | null; name?: string; onDone: (i: Item) => void; onCancel: () => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [f, setF] = useState({ name, unit: '', shelf: '', serialised: false });
  const [err, setErr] = useState('');
  useEffect(() => { api<Item[]>('GET', '/api/stock/items').then(setItems, () => {}); document.getElementById('nin')?.focus(); }, []);
  const known = items.find((i) => i.name.toLowerCase() === f.name.trim().toLowerCase());
  return (
    <form className="panel newItem" onSubmit={async (e) => {
      e.preventDefault(); setErr('');
      try {
        let id = known?.id;
        if (!known) id = (await api<{ id: string }>('POST', '/api/stock/items', { ...f, barcode: code })).id;
        else if (code) await api('POST', `/api/stock/items/${known.id}/barcodes`, { code });
        onDone(await api<Item>('GET', `/api/stock/items/${id}`));
      } catch (x) { setErr((x as Error).message); }
    }}>
      <h3>{code ? `${code} is new. Which item is it?` : name ? 'Which item is it?' : 'New item without a barcode'}</h3>
      <label htmlFor="nin">Item</label>
      <DropInput id="nin" required value={f.name} onChange={(v) => setF({ ...f, name: v })} placeholder="Pick an item, or type the name of a new one" options={items.map((i) => ({ value: i.name, hint: i.code }))} />
      {f.name.trim() && !known && <>
        <div className="grid2">
          <div><label htmlFor="niu">Counted in</label><DropInput id="niu" value={f.unit} onChange={(v) => setF({ ...f, unit: v })} options={['each', 'm', 'box', 'roll', 'pack']} /></div>
          <div><label htmlFor="nis">Shelf</label><input id="nis" value={f.shelf} onChange={(e) => setF({ ...f, shelf: e.target.value })} /></div>
        </div>
        <label className="check"><input type="checkbox" checked={f.serialised} onChange={(e) => setF({ ...f, serialised: e.target.checked })} /> Each one has a serial number that we record</label>
      </>}
      {err && <p className="err" role="alert">{err}</p>}
      <div className="actions"><button className="pri">{known ? (code ? 'Link the barcode' : 'Use this item') : 'Add item'}</button><button type="button" onClick={onCancel}>Cancel</button></div>
    </form>
  );
}

const DRAFT = 'jobcarder.receiving';
interface Draft { id: string; rows: Row[]; f: { supplier: string; reference: string; invoiceDate: string; note: string }; photos: string[]; /** Lines of the invoice that are not matched with an item yet. */ todo?: ReadLine[] }
const empty = (): Draft => ({ id: uuid(), rows: [], f: { supplier: '', reference: '', invoiceDate: '', note: '' }, photos: [] });
const saved = (): Draft | null => { try { return JSON.parse(localStorage.getItem(DRAFT) ?? 'null'); } catch { return null; } };

/**
 * Goods from a supplier, on a phone or at the storeroom computer: photograph the invoice, scan what came on it. What was filled in is
 * kept in the browser until it is saved, because phones often close the page while their camera app is open.
 */
export function Receive({ api, token }: { api: Api; token: string | null }) {
  const [d, setD] = useState<Draft>(() => saved() ?? empty());
  const [resumed, setResumed] = useState(() => !!saved());
  const [choices, setChoices] = useState<Choices | null>(null);
  const [before, setBefore] = useState('');
  const [sending, setSending] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const { f, rows, photos, todo = [] } = d;
  const [reader, setReader] = useState(false);
  const [reading, setReading] = useState('');
  const [which, setWhich] = useState<ReadLine | null>(null);
  const [chosen, setChosen] = useState(0); // the scan box fetches the items again, as one may be new
  useEffect(() => { api<{ on: boolean }>('GET', '/api/stock/read-invoice').then((r) => setReader(r.on), () => {}); }, []);
  const set = (p: Partial<Draft['f']>) => { setMsg(''); setD((x) => ({ ...x, f: { ...x.f, ...p } })); };
  useEffect(() => { api<Choices>('GET', '/api/stock/choices').then(setChoices, (e) => setErr(e.message)); }, []);
  useEffect(() => {
    if (rows.length || photos.length || Object.values(f).some(Boolean)) localStorage.setItem(DRAFT, JSON.stringify(d));
    else localStorage.removeItem(DRAFT);
  }, [d]);
  const supplierId = choices?.suppliers.find((s) => s.name.toLowerCase() === f.supplier.trim().toLowerCase())?.id ?? null;

  /** The same invoice twice usually means the goods are being added twice. */
  const checkBefore = async (reference = '', from = '') => {
    setBefore('');
    const [no, supplier] = [(f.reference || reference).trim().toLowerCase(), (f.supplier || from).trim().toLowerCase()];
    if (!no) return;
    const same = (await api<StockIn[]>('GET', `/api/stock/ins?q=${encodeURIComponent(no)}`).catch(() => [])).find((i) => i.reference?.toLowerCase() === no && (i.supplier_name ?? '').toLowerCase() === supplier);
    if (same) setBefore(`Invoice ${same.reference} was already received on ${fullDay(same.received_at)} (${same.ref_no}). Only carry on if these are different goods.`);
  };
  const add = (i: Item) => setD((x) => (x.rows.some((r) => r.item.id === i.id) ? x : { ...x, rows: [...x.rows, { item: i, qty: i.serialised ? '' : '1', serials: [], warranty: i.warranty_months?.toString() ?? '' }] }));
  const fromInvoice = (x: Draft, i: Item, l: ReadLine): Draft => {
    const has = x.rows.find((r) => r.item.id === i.id);
    const expected = (has?.expected ?? 0) + l.qty; // the same item can be on two lines
    const known = { invoiceName: l.name, expected };
    const warranty = (l.warrantyMonths ?? i.warranty_months)?.toString() ?? '';
    return {
      ...x, todo: x.todo?.filter((t) => t !== l),
      // What was already scanned or typed stays. Without a serial number to scan, the amount on the invoice is filled in to be checked.
      rows: has ? x.rows.map((r) => (r === has ? { ...r, ...known, qty: r.expected !== undefined && toNumber(r.qty) === r.expected ? String(expected) : r.qty, warranty: r.warranty || warranty } : r))
        : [...x.rows, { item: i, qty: i.serialised ? '' : String(l.qty), serials: [], warranty, ...known }],
    };
  };
  const readInvoice = async () => {
    if (sending) return setErr('A photo is not with the office yet. Wait for it, or try it again.');
    setErr(''); setMsg(''); setReading('Reading the invoice. This can take up to a minute…');
    const draft = d.id;
    try {
      const r = await api<ReadInvoice>('POST', '/api/stock/read-invoice', { inId: draft });
      const items = new Map((await api<Item[]>('GET', '/api/stock/items')).map((i) => [i.id, i]));
      setD((x) => {
        if (x.id !== draft) return x;
        // Reading again starts the list again, but keeps what was scanned.
        let next: Draft = {
          ...x, todo: r.lines.filter((l) => !l.partId || !items.has(l.partId)), rows: x.rows.map((y) => ({ ...y, expected: undefined })),
          f: { ...x.f, supplier: x.f.supplier || (r.supplier ?? ''), reference: x.f.reference || (r.reference ?? ''), invoiceDate: x.f.invoiceDate || (r.invoiceDate ?? '') },
        };
        for (const l of r.lines) { const i = l.partId && items.get(l.partId); if (i) next = fromInvoice(next, i, l); }
        return next;
      });
      setReading(r.lines.length ? 'The invoice is filled in. Check the supplier, number and date against the photo, and the amounts against the goods.' : 'No goods were found on it. Fill them in below.');
      checkBefore(r.reference ?? undefined, r.supplier ?? undefined);
    } catch (e) { setReading(''); setErr((e as Error).message); }
  };
  const removePhoto = async (p: string) => {
    setErr('');
    try { await api('DELETE', `/api/stock/photos/${p}`); setD((x) => ({ ...x, photos: x.photos.filter((y) => y !== p) })); } catch (e) { setErr((e as Error).message); }
  };
  const clear = () => { setD(empty()); setResumed(false); setBefore(''); setErr(''); setReading(''); setWhich(null); };
  const save = async () => {
    const problem = todo.length ? 'Some lines of the invoice still have no item. Choose the item, or press Not stock.' : sending ? 'A photo is not with the office yet. Wait for it, or try it again.' : rowsProblem(rows);
    if (problem || busy) return setErr(problem);
    setBusy(true); setErr('');
    try {
      const r = await api<{ refNo: string }>('POST', '/api/stock/ins', { id: d.id, supplierId, supplierName: f.supplier, reference: f.reference, invoiceDate: f.invoiceDate || null, note: f.note, lines: toReceived(rows) });
      clear();
      setMsg(`${r.refNo} is saved: ${rows.map((x) => `${units(rowQty(x), x.item.unit)} × ${x.item.name}`).join(', ')}.`);
      scrollTo(0, 0);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <>
      {msg && <p className="ok" role="status">{msg}</p>}
      {resumed && <p className="alert amber row2"><span>This was not saved yet. Carry on where you were, or start again.</span>
        <button type="button" className="sm" onClick={async () => { for (const p of photos) await removePhoto(p); clear(); }}>Start again</button></p>}
      <div key={d.id} className="benchCols">
        <section>
          <h2>1. The supplier's invoice</h2>
          <AddInvoicePhotos inId={d.id} token={token} onBusy={setSending} onAdded={(p) => { setMsg(''); setD((x) => ({ ...x, photos: [...x.photos, p] })); }} />
          {photos.length > 0 && <div className="photos">{photos.map((p) => <div key={p}><InvoicePhoto id={p} token={token} /><button type="button" className="sm" onClick={() => removePhoto(p)}>Remove</button></div>)}</div>}
          {reader && photos.length > 0 && <div className="readInv"><button type="button" className="pri" disabled={reading.startsWith('Reading')} onClick={readInvoice}>Read the invoice for me</button>
            <span className="mute small">Sends the photos to Anthropic, the company behind Claude.</span></div>}
          {reading && <p role="status">{reading}</p>}
          <label htmlFor="rsu">Supplier</label>
          <DropInput id="rsu" value={f.supplier} onChange={(v) => set({ supplier: v })} placeholder="Choose or type a supplier" options={(choices?.suppliers ?? []).map((s) => s.name)} />
          <div className="grid2">
            <div><label htmlFor="rre">Invoice number</label><input id="rre" autoComplete="off" value={f.reference} onChange={(e) => set({ reference: e.target.value })} onBlur={() => checkBefore()} /></div>
            <div><label htmlFor="rda">Invoice date</label><input id="rda" type="date" value={f.invoiceDate} onChange={(e) => set({ invoiceDate: e.target.value })} /></div>
          </div>
          {before && <p className="alert amber" role="alert">{before}</p>}
          <label htmlFor="rno">Note about the whole invoice (optional)</label><input id="rno" autoComplete="off" value={f.note} onChange={(e) => set({ note: e.target.value })} />
        </section>
        <section>
          <h2>2. What came on it?</h2>
          {todo.length > 0 && <div className="panel">
            <h3>On the invoice, but which item is it?</h3>
            <p className="small">Choose once. The next invoice from this supplier is matched by itself.</p>
            <ul className="basket">{todo.map((l, n) => <li key={`${l.name} ${n}`}><div className="grow"><b>{l.qty} × {l.name}</b>
              {which === l && <NewItem api={api} code={null} name={l.name} onCancel={() => setWhich(null)} onDone={(i) => { setWhich(null); setChosen((c) => c + 1); setD((x) => fromInvoice(x, i, l)); }} />}</div>
              {which !== l && <span className="todoBtns"><button type="button" className="sm" onClick={() => setWhich(l)}>Choose item</button> <button type="button" className="sm" onClick={() => setD((x) => ({ ...x, todo: x.todo?.filter((t) => t !== l) }))}>Not stock</button></span>}</li>)}</ul>
          </div>}
          <Basket api={api} stockIn focusKey={chosen} rows={rows} setRows={(u) => { setMsg(''); setD((x) => ({ ...x, rows: u(x.rows) })); }} placeholder="Scan a barcode, or type a name"
            onUnknown={(code, done) => <NewItem key={code} api={api} code={code} onCancel={done} onDone={(i) => { add(i); done(); }} />}
            more={(r, setRow) => (<>
              {r.expected !== undefined && <span className={(rowQty(r) || 0) === r.expected ? 'small' : 'why amber'}>The invoice says {units(r.expected, r.item.unit)}{r.item.serialised && `, ${r.serials.length} scanned`} <span className="mute small">({r.invoiceName})</span></span>}
              <div className="grid2 inMore">
                <div><label htmlFor={`w${r.item.id}`}>Warranty</label><WarrantySelect id={`w${r.item.id}`} value={r.warranty ?? ''} onChange={(warranty) => setRow({ warranty })} /></div>
                <div><label htmlFor={`n${r.item.id}`}>Special notes</label><input id={`n${r.item.id}`} autoComplete="off" value={r.note ?? ''} onChange={(e) => setRow({ note: e.target.value })} /></div>
              </div></>
            )} />
          {err && <p className="err" role="alert">{err}</p>}
          <div className="actions"><button className="pri big" disabled={busy} onClick={save}>Add to stock</button></div>
        </section>
      </div>
    </>
  );
}

const RECENT_DAYS = 14;

/** Count what is on the shelf, one item at a time. Used to get all stock in the first time, and for checks after that. */
export function CountIn({ api, token }: { api: Api; token: string | null }) {
  const [item, setItem] = useState<Item | null>(null);
  const [qty, setQty] = useState('');
  const [serials, setSerials] = useState<string[]>([]);
  const [shelf, setShelf] = useState('');
  const [more, setMore] = useState(false);
  const [unknown, setUnknown] = useState<string | null | undefined>(); // null: a new item without a barcode
  const [last, setLast] = useState<{ item: Item; text: string } | null>(null);
  const [labels, setLabels] = useState<Item | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [n, setN] = useState(0);

  const start = (i: Item, serial?: string) => { setItem(i); setQty(''); setSerials(serial ? [serial] : []); setShelf(i.shelf ?? shelf); setMore(false); setErr(''); setUnknown(undefined); };
  const onScan = (s: Scan) => {
    if (s.type === 'job') return setErr(`${s.job.job_no} is a job card, not an item.`);
    const serial = s.item.serialised ? s.serial : undefined;
    if (serial && s.status === 'out') return setErr(`${s.item.name} ${serial} is out${s.refNo ? ` on ${s.refNo}` : ''}. Bring it back there first.`);
    if (!item) return start(s.item, serial);
    if (item.id !== s.item.id) return setErr(`Save the count of ${item.name} first.`);
    setErr('');
    if (serial) setSerials((x) => (x.includes(serial) ? x : [...x, serial]));
    else if (!item.serialised) setQty((x) => String((toNumber(x) || 0) + 1)); // counting by scanning every one
  };
  const onUnknown = (code: string, product?: boolean) => {
    setErr('');
    if (item?.serialised && !product) setSerials((x) => (x.includes(code) ? x : [...x, code]));
    else if (item) setErr(`Save the count of ${item.name} first.`);
    else setUnknown(code);
  };
  const save = async (none = false) => {
    if (!item || busy) return;
    const body = none ? { qty: 0 } : item.serialised ? { serials } : { qty: toNumber(qty) };
    if (!none && (item.serialised ? !serials.length : !(toNumber(qty) >= 0))) return setErr(item.serialised ? 'Scan the serial numbers.' : 'Fill in how many there are.');
    setBusy(true); setErr('');
    try {
      const r = await api<{ onHand: number; was: number }>('POST', `/api/stock/items/${item.id}/count`, { ...body, more: !none && more, shelf });
      const now = await api<Item>('GET', `/api/stock/items/${item.id}`);
      setLast({ item: now, text: `${item.name}: ${units(r.onHand, item.unit)} in stock.${item.counted_at && r.was !== r.onHand ? ` The books said ${units(r.was, item.unit)}.` : ''}` });
      setItem(null); setN(n + 1);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  if (labels) return <Labels api={api} token={token} items={[labels]} onClose={() => setLabels(null)} />;
  const recent = item?.counted_at && Date.now() - new Date(item.counted_at).getTime() < RECENT_DAYS * 86400000;
  return (
    <div className="countIn">
      <p>Go shelf by shelf. Scan an item, count it, save, and scan the next one.</p>
      <ItemScan api={api} label="Scan an item to count" placeholder={item?.serialised ? 'Scan the serial numbers' : 'Scan a barcode, or type a name'} onScan={onScan} onUnknown={onUnknown} paused={unknown !== undefined} focusKey={n} />
      {!item && unknown === undefined && <button type="button" className="sm noCode" onClick={() => { setErr(''); setUnknown(null); }}>Item without a barcode…</button>}
      {err && <p className="err" role="alert">{err}</p>}
      {unknown !== undefined && <NewItem key={unknown ?? 'none'} api={api} code={unknown} onCancel={() => { setUnknown(undefined); setN(n + 1); }} onDone={(i) => { start(i); if (i.serialised) setN(n + 1); }} />}
      {item && (
        <form className="panel" onSubmit={(e) => { e.preventDefault(); save(); }}>
          <h2>{item.name}</h2>
          {item.serialised ? <><p className="lbl">Serial numbers on the shelf: {serials.length}</p><SerialList serials={serials} onChange={setSerials} /></>
            : <><label htmlFor="cqt">How many are there?{item.unit && item.unit !== 'each' ? ` (${item.unit})` : ''}</label><input id="cqt" autoFocus autoComplete="off" inputMode="decimal" className="countQty" value={qty} onChange={(e) => setQty(e.target.value)} /></>}
          <label htmlFor="csh">Shelf</label><input id="csh" className="countQty" autoComplete="off" value={shelf} onChange={(e) => setShelf(e.target.value)} />
          {recent && <label className="check"><input type="checkbox" checked={more} onChange={(e) => setMore(e.target.checked)} /> This is more of it, on another shelf. Add it to the last count.</label>}
          <div className="actions"><button className="pri big" disabled={busy}>Save count</button>{item.serialised && <button type="button" disabled={busy} onClick={() => save(true)}>There are none</button>}<button type="button" onClick={() => { setItem(null); setErr(''); setN(n + 1); }}>Cancel</button></div>
        </form>
      )}
      {!item && last && <div className="panel" role="status"><p><b>{last.text}</b></p>
        <div className="actions">{last.item.barcodes.length > 0 && <button type="button" onClick={() => setLabels(last.item)}>Print a barcode label…</button>}</div></div>}
    </div>
  );
}
