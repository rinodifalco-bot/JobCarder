import JsBarcode from 'jsbarcode';
import { useEffect, useRef, useState } from 'react';
import type { Api, Choices, Item } from './common';

function Barcode({ code }: { code: string }) {
  const svg = useRef<SVGSVGElement>(null);
  useEffect(() => { JsBarcode(svg.current, code, { format: 'CODE128', displayValue: false, margin: 0, height: 60 }); svg.current!.setAttribute('preserveAspectRatio', 'none'); }, [code]);
  return <svg ref={svg} role="img" aria-label={`Barcode ${code}`} />;
}

/** Barcode labels, one per page, for the label printer. The same size as the workshop labels. */
export function Labels({ api, items, onClose, token }: { api: Api; items: Item[]; onClose: () => void; token: string | null }) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [copies, setCopies] = useState(1);
  const [err, setErr] = useState('');
  useEffect(() => { api<Choices>('GET', '/api/stock/choices').then((c) => setSize({ w: c.companies[0].label_width_mm, h: c.companies[0].label_height_mm }), (e) => setErr(e.message)); }, []);
  const ready = items.filter((i) => i.barcodes.length);
  const n = Math.max(1, Math.min(200, copies || 1));
  if (!size) return <main className="pad">{err ? <p className="err">{err}</p> : <p className="mute">Loading…</p>}</main>;
  const zpl = async () => {
    try {
      const all = await Promise.all(ready.map(async (i) => {
        const r = await fetch(`/api/stock/items/${i.id}/label.zpl?copies=${n}`, { headers: { authorization: `Bearer ${token}` } });
        if (!r.ok) throw new Error('The label file could not be made');
        return r.text();
      }));
      const url = URL.createObjectURL(new Blob([all.join('\n')], { type: 'text/plain' }));
      Object.assign(document.createElement('a'), { href: url, download: 'stock-labels.zpl' }).click();
      URL.revokeObjectURL(url);
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div className="labelpage stockLabels">
      <style>{`@media print { @page { size: ${size.w}mm ${size.h}mm; margin: 0; } }`}</style>
      <div className="noprint bar">
        <button onClick={onClose}>← Back</button>
        <label className="inl">Labels each <input type="number" min={1} max={200} value={copies} onChange={(e) => setCopies(Number(e.target.value))} style={{ width: 90, flex: 'none' }} /></label>
        <button className="pri" onClick={() => print()}>Print</button>
        <button onClick={zpl}>Download ZPL file</button>
      </div>
      {err && <p className="noprint err">{err}</p>}
      <p className="noprint mute small">Label size {size.w} × {size.h} mm, as in Settings. Print at actual size, no scaling. Cable and small parts only need one label, on the shelf.</p>
      {ready.flatMap((i) => Array.from({ length: n }, (_, k) => (
        <div key={`${i.id}-${k}`} className={`label stock ${k ? 'copy' : ''}`} style={{ width: `${size.w}mm`, height: `${size.h}mm` }}>
          <b>{i.name}</b>
          <Barcode code={(i.barcodes.find((b) => b.own) ?? i.barcodes[0]).code} />
          <span>{(i.barcodes.find((b) => b.own) ?? i.barcodes[0]).code}{i.shelf ? ` · Shelf ${i.shelf}` : ''}</span>
        </div>
      )))}
    </div>
  );
}
