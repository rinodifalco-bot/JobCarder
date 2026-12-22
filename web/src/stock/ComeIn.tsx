import { useEffect, useState } from 'react';
import { DropInput } from '../components/Dropdown';
import { uuid } from '../uuid';
import { rowQty, rowsProblem, toLines, toNumber, units, type Api, type Choices, type Item, type Row, type Scan } from './common';
import { Basket, ItemScan, SerialList } from './ItemScan';
import { Labels } from './Labels';

/** A barcode nobody knows: link it to an item, or add the item. Without a code, the new item gets a barcode of ours. */
export function NewItem({ api, code, onDone, onCancel }: { api: Api; code: string | null; onDone: (i: Item) => void; onCancel: () => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [f, setF] = useState({ name: '', unit: '', shelf: '', serialised: false });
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
      <h3>{code ? `${code} is new. Which item is it?` : 'New item without a barcode'}</h3>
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

/** Goods from a supplier. */
export function Receive({ api }: { api: Api }) {
  const [id, setId] = useState(uuid);
  const [rows, setRows] = useState<Row[]>([]);
  const [f, setF] = useState({ supplier: '', reference: '', note: '' });
  const [choices, setChoices] = useState<Choices | null>(null);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<Choices>('GET', '/api/stock/choices').then(setChoices, (e) => setErr(e.message)); }, []);
  const add = (i: Item) => setRows((rs) => (rs.some((r) => r.item.id === i.id) ? rs : [...rs, { item: i, qty: i.serialised ? '' : '1', serials: [] }]));
  const save = async () => {
    const problem = rowsProblem(rows);
    if (problem || busy) return setErr(problem);
    setBusy(true); setErr('');
    try {
      const supplierId = choices?.suppliers.find((s) => s.name.toLowerCase() === f.supplier.trim().toLowerCase())?.id ?? null;
      const r = await api<{ refNo: string }>('POST', '/api/stock/ins', { id, supplierId, supplierName: f.supplier, reference: f.reference, note: f.note, lines: toLines(rows) });
      setMsg(`${r.refNo} is saved: ${rows.map((x) => `${units(rowQty(x), x.item.unit)} × ${x.item.name}`).join(', ')}.`);
      setId(uuid()); setRows([]); setF({ supplier: '', reference: '', note: '' });
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="benchCols">
      <section>
        <h2>1. What came in?</h2>
        <Basket key={id} api={api} stockIn rows={rows} setRows={(u) => { setMsg(''); setRows(u); }} placeholder="Scan a barcode, or type a name"
          onUnknown={(code, done) => <NewItem key={code} api={api} code={code} onCancel={done} onDone={(i) => { add(i); done(); }} />} />
      </section>
      <section>
        <h2>2. Where is it from?</h2>
        <label htmlFor="rsu">Supplier</label>
        <DropInput id="rsu" value={f.supplier} onChange={(v) => setF({ ...f, supplier: v })} placeholder="Choose or type a supplier" options={(choices?.suppliers ?? []).map((s) => s.name)} />
        <label htmlFor="rre">Their delivery note or invoice number</label><input id="rre" autoComplete="off" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} />
        <label htmlFor="rno">Note (optional)</label><input id="rno" autoComplete="off" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
        {err && <p className="err" role="alert">{err}</p>}
        {msg && <p className="ok" role="status">{msg}</p>}
        <div className="actions"><button className="pri big" disabled={busy} onClick={save}>Add to stock</button></div>
      </section>
    </div>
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
  const onUnknown = (code: string) => {
    setErr('');
    if (item?.serialised) setSerials((x) => (x.includes(code) ? x : [...x, code]));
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
      <ItemScan api={api} label="Scan an item to count" placeholder={item?.serialised ? 'Scan the serial numbers' : 'Scan a barcode, or type a name'} onScan={onScan} onUnknown={onUnknown} focusKey={n} />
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
