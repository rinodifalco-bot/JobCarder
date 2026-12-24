import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError } from '../api';
import { DropInput } from '../components/Dropdown';
import { CameraScan } from './Camera';
import { units, type Api, type Item, type Row, type Scan } from './common';

/**
 * The box every stock screen starts with. A hand scanner types the code and presses Enter; without one, type part of a name
 * and pick from the list.
 */
export function ItemScan({ api, onScan, onUnknown, label, placeholder, focusKey, paused }: {
  api: Api; onScan: (s: Scan) => void;
  /** A code nobody has linked to an item yet. `product`: it is a shop barcode, so not a serial number (only the camera can tell). */
  onUnknown: (code: string, product?: boolean) => void; label: string; placeholder: string;
  /** The cursor goes back to this box when this changes. */
  focusKey?: unknown;
  /** The camera waits, because there is a question to answer first. */
  paused?: boolean;
}) {
  const [text, setText] = useState('');
  const [items, setItems] = useState<Item[]>([]);
  const [err, setErr] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const load = useCallback(() => { api<Item[]>('GET', '/api/stock/items').then(setItems, (e) => setErr(e.message)); }, []);
  const camera = useRef(false); // no keyboard over the picture while the camera is open
  useEffect(() => { load(); if (!camera.current) box.current?.querySelector('input')?.focus(); }, [focusKey, load]);

  const words = text.trim().toLowerCase();
  const shown = items.filter((i) => !words || `${i.name} ${i.code ?? ''} ${i.shelf ?? ''} ${i.barcodes.map((b) => b.code).join(' ')}`.toLowerCase().includes(words));
  const options = shown.map((i) => ({ value: i.name, hint: [i.code, i.shelf && `shelf ${i.shelf}`, i.counted_at ? `${units(i.on_hand, i.unit)} in stock` : 'not counted yet'].filter(Boolean).join(' · ') }));
  // Scans are looked up one after the other, so a quick second scan can't overtake the first.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const handlers = useRef({ onScan, onUnknown });
  handlers.current = { onScan, onUnknown };
  const enter = (code = text.trim(), product = false) => {
    if (!code) return;
    setText(''); setErr('');
    const named = items.filter((i) => i.name.toLowerCase() === code.toLowerCase());
    queue.current = queue.current.then(async () => {
      if (named.length === 1) return handlers.current.onScan({ type: 'item', item: named[0] });
      try { const s = await api<Scan>('GET', `/api/stock/scan?code=${encodeURIComponent(code)}`); handlers.current.onScan(s); }
      catch (e) { if ((e as ApiError).status === 404) handlers.current.onUnknown(code.toUpperCase(), product); else setErr((e as Error).message); }
    });
  };
  return (
    <div ref={box} className="stockScan">
      <DropInput label={label} placeholder={placeholder} value={text} onChange={setText} options={options} onEnter={() => enter()}
        onPick={(o) => { const i = shown[options.indexOf(o as (typeof options)[number])]; setText(''); setErr(''); if (i) onScan({ type: 'item', item: i }); }} />
      <CameraScan paused={paused} onCode={enter} onLive={(on) => { camera.current = on; }} />
      {err && <p className="err" role="alert">{err}</p>}
    </div>
  );
}

/** A list of scanned items with how many of each. Scanning the same barcode again adds one. */
export function Basket({ api, rows, setRows, onJob, onUnknown, stockIn, placeholder, focusKey, more }: {
  api: Api; rows: Row[]; setRows: (f: (r: Row[]) => Row[]) => void; onJob?: (s: Extract<Scan, { type: 'job' }>['job']) => void;
  /** Shown when a code is unknown, e.g. to add a new item. */
  onUnknown?: (code: string, done: () => void) => ReactNode;
  /** Goods coming in: a serial number must not be in stock yet. Otherwise it must not be out already. */
  stockIn?: boolean; placeholder: string; focusKey?: unknown;
  /** Extra fields under each item. */
  more?: (r: Row, set: (p: Partial<Row>) => void) => ReactNode;
}) {
  const [msg, setMsg] = useState('');
  const [bad, setBad] = useState('');
  const [unknown, setUnknown] = useState('');
  const [n, setN] = useState(0);
  const now = useRef(rows);
  now.current = rows;
  /** The last scanned item, if it needs serial numbers: the next unknown code is one. */
  const waiting = useRef<string | null>(null);
  const change = (f: (r: Row[]) => Row[]) => { now.current = f(now.current); setRows(f); };

  const addSerial = (item: Item, serial: string) => {
    const row = now.current.find((r) => r.item.id === item.id);
    if (row?.serials.includes(serial)) return setBad(`${serial} is already on the list.`);
    change((rs) => (rs.some((r) => r.item.id === item.id) ? rs.map((r) => (r.item.id === item.id ? { ...r, serials: [...r.serials, serial] } : r)) : [...rs, { item, qty: '1', serials: [serial], warranty: item.warranty_months?.toString() ?? '' }]));
    waiting.current = item.id;
    setMsg(`${item.name}, serial ${serial}`);
  };
  const onScan = (s: Scan) => {
    setMsg(''); setBad(''); setUnknown('');
    if (s.type === 'job') { if (onJob) { onJob(s.job); setMsg(`Job ${s.job.job_no}`); } else setBad(`${s.job.job_no} is a job card, not an item.`); return; }
    const { item, serial } = s;
    if (serial && item.serialised) {
      if (s.status === 'out') return setBad(`${item.name} ${serial} is already out${s.refNo ? ` on ${s.refNo}` : ''}. Bring it back there first.`);
      if (stockIn && s.status === 'in') return setBad(`${item.name} ${serial} is already in stock.`);
      return addSerial(item, serial);
    }
    waiting.current = item.serialised ? item.id : null;
    change((rs) => {
      const row = rs.find((r) => r.item.id === item.id);
      if (!row) return [...rs, { item, qty: '1', serials: [], warranty: item.warranty_months?.toString() ?? '' }];
      // The amount on the supplier's invoice is already filled in, so scanning the item only confirms it.
      return item.serialised || row.expected !== undefined ? rs : rs.map((r) => (r === row ? { ...r, qty: String((Number(r.qty.replace(',', '.')) || 0) + 1) } : r));
    });
    setMsg(item.serialised ? `${item.name}: now scan the serial number.` : item.name);
  };
  const unknownCode = (code: string, product?: boolean) => {
    setMsg(''); setBad('');
    const row = now.current.find((r) => r.item.id === waiting.current);
    if (row && !(product && onUnknown)) addSerial(row.item, code);
    else if (onUnknown) setUnknown(code);
    else setBad(`${code} is not known yet. Pick the item from the list by name, and ask the storeroom to add its barcode.`);
  };

  return (
    <div>
      <ItemScan api={api} label="Scan an item" placeholder={placeholder} onScan={onScan} onUnknown={unknownCode} paused={!!unknown} focusKey={`${focusKey} ${n}`} />
      <p role="status" className={bad ? 'err' : 'ok small'}>{bad || msg}</p>
      {unknown && onUnknown?.(unknown, () => { setUnknown(''); setN(n + 1); })}
      {rows.length > 0 && (
        <ul className="basket">
          {rows.map((r) => {
            const set = (p: Partial<Row>) => change((rs) => rs.map((x) => (x.item.id === r.item.id ? { ...x, ...p } : x)));
            const many = r.item.serialised ? r.serials.length : Number(r.qty.replace(',', '.'));
            return (
              <li key={r.item.id}>
                <div className="grow"><b>{r.item.name}</b>
                  <span className="mute small">{[r.item.shelf && `Shelf ${r.item.shelf}`, r.item.counted_at ? `${units(r.item.on_hand, r.item.unit)} in stock` : 'Not counted yet'].filter(Boolean).join(' · ')}</span>
                  {!stockIn && r.item.counted_at && many > r.item.on_hand && <span className="why amber">The books say there are only {units(r.item.on_hand, r.item.unit)}. You can still take it; it will be recounted.</span>}
                  {r.item.serialised && <SerialList serials={r.serials} onChange={(serials) => set({ serials })} />}
                  {more?.(r, set)}
                </div>
                {!r.item.serialised && <span className="qtyBox"><input aria-label={`How many: ${r.item.name}`} inputMode="decimal" value={r.qty} onChange={(e) => set({ qty: e.target.value })} onFocus={(e) => e.target.select()}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setN(n + 1); } }} />{r.item.unit && r.item.unit !== 'each' ? ` ${r.item.unit}` : ''}</span>}
                <button type="button" className="sm" onClick={() => { if (waiting.current === r.item.id) waiting.current = null; change((rs) => rs.filter((x) => x.item.id !== r.item.id)); }}>Remove</button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Scanned serial numbers, with a box to type one that won't scan. */
export function SerialList({ serials, onChange }: { serials: string[]; onChange: (s: string[]) => void }) {
  const [typed, setTyped] = useState('');
  const add = () => { const s = typed.trim().toUpperCase(); if (s && !serials.includes(s)) onChange([...serials, s]); setTyped(''); };
  return (
    <div className="serials">
      {serials.map((s) => <span key={s} className="chip">{s}<button type="button" aria-label={`Remove serial ${s}`} onClick={() => onChange(serials.filter((x) => x !== s))}>×</button></span>)}
      <input aria-label="Serial number" placeholder={serials.length ? 'Another serial number' : 'Scan the serial number'} value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} onBlur={add} />
    </div>
  );
}
