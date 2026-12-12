import { useEffect, useState } from 'react';
import { api } from '../api';

export interface CatalogPart { id: string; code: string | null; name: string; unit: string | null; category: string | null; active: boolean }
interface Kit { id: string; name: string; active: boolean; items: { name: string; qty: number }[] }

/** Add a catalogue part, a whole job kit, or a free-typed part to a job card. */
export function PartPicker({ onAdd }: { onAdd: (body: Record<string, unknown>) => Promise<unknown> | void }) {
  const [parts, setParts] = useState<CatalogPart[]>([]);
  const [kits, setKits] = useState<Kit[]>([]);
  const [text, setText] = useState('');
  const [qty, setQty] = useState('1');
  const [kit, setKit] = useState('');
  useEffect(() => {
    api<CatalogPart[]>('GET', '/api/parts').then(setParts);
    api<Kit[]>('GET', '/api/kits').then((k) => setKits(k.filter((x) => x.active)));
  }, []);
  const label = (p: CatalogPart) => (p.code ? `${p.name} (${p.code})` : p.name);
  const add = () => {
    const name = text.trim();
    if (!name) return;
    const match = parts.find((p) => label(p) === name || p.name === name);
    onAdd(match ? { partId: match.id, qty: Number(qty) || 1 } : { name, qty: Number(qty) || 1 });
    setText('');
    setQty('1');
  };
  return (
    <div className="picker">
      <div className="row2">
        <input list="partlist" aria-label="Part" placeholder="Part name or code" value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
        <datalist id="partlist">{parts.map((p) => <option key={p.id} value={label(p)} />)}</datalist>
        <input aria-label="Quantity" type="number" min="0.01" step="any" className="qty" value={qty} onChange={(e) => setQty(e.target.value)} />
        <button type="button" className="sm" onClick={add} disabled={!text.trim()}>Add part</button>
      </div>
      {kits.length > 0 && (
        <div className="row2">
          <select aria-label="Job kit" value={kit} onChange={(e) => setKit(e.target.value)}>
            <option value="">Add a job kit…</option>
            {kits.map((k) => <option key={k.id} value={k.id}>{k.name} ({k.items.map((i) => `${i.name} x${i.qty}`).join(', ')})</option>)}
          </select>
          <button type="button" className="sm" disabled={!kit} onClick={() => { onAdd({ kitId: kit }); setKit(''); }}>Add kit</button>
        </div>
      )}
      <p className="mute small">A name that isn't in the catalogue is added as typed.</p>
    </div>
  );
}
