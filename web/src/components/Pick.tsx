import { useEffect, useId, useState } from 'react';
import { lists } from '../api';

export function useLists() {
  const [l, setL] = useState<Record<string, string[]>>({});
  useEffect(() => { lists().then(setL, () => {}); }, []);
  return l;
}

/** A text box with a dropdown of choices from a list. Anything else can still be typed. */
export function Combo({ id, label, value, onChange, options, placeholder, required }: {
  id: string; label: string; value: string; onChange: (v: string) => void; options: string[]; placeholder?: string; required?: boolean;
}) {
  const listId = useId();
  return (
    <div><label htmlFor={id}>{label}</label>
      <input id={id} list={listId} autoComplete="off" value={value} placeholder={placeholder} required={required} onChange={(e) => onChange(e.target.value)} />
      <datalist id={listId}>{options.map((o) => <option key={o} value={o} />)}</datalist></div>
  );
}

/** Tap choices to add them to a comma-separated text, e.g. accessories or condition. The text stays editable. */
export function Chips({ id, label, value, onChange, options, placeholder }: {
  id: string; label: string; value: string; onChange: (v: string) => void; options: string[]; placeholder?: string;
}) {
  const parts = value.split(',').map((s) => s.trim()).filter(Boolean);
  const has = (o: string) => parts.some((p) => p.toLowerCase() === o.toLowerCase());
  const toggle = (o: string) => onChange((has(o) ? parts.filter((p) => p.toLowerCase() !== o.toLowerCase()) : [...parts, o]).join(', '));
  return (
    <div className="chipsField"><label htmlFor={id}>{label}</label>
      <input id={id} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      {options.length > 0 && <div className="chips" role="group" aria-label={`${label}: quick choices`}>
        {options.map((o) => <button type="button" key={o} className="chipBtn" aria-pressed={has(o)} onClick={() => toggle(o)}>{o}</button>)}
      </div>}
    </div>
  );
}

/** Under warranty: yes / no / not known. */
export function Warranty({ value, notes, onChange }: { value: boolean | null; notes: string; onChange: (v: boolean | null, notes: string) => void }) {
  return (
    <div className="grid2">
      <div><label htmlFor="wty">Under warranty?</label>
        <select id="wty" value={value === null ? '' : value ? 'yes' : 'no'} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value === 'yes', notes)}>
          <option value="">Not known</option><option value="yes">Yes, under warranty</option><option value="no">No, not under warranty</option>
        </select></div>
      <div><label htmlFor="wtyn">Warranty details</label>
        <input id="wtyn" placeholder="Supplier, invoice number, expiry" value={notes} onChange={(e) => onChange(value, e.target.value)} /></div>
    </div>
  );
}

export const warrantyText = (v: boolean | null | undefined) => (v === true ? 'Under warranty' : v === false ? 'Not under warranty' : 'Not known');
