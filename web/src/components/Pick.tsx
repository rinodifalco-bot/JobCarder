import { useEffect, useState } from 'react';
import { api, lists } from '../api';
import { DropInput } from './Dropdown';

export function useLists() {
  const [l, setL] = useState<Record<string, string[]>>({});
  useEffect(() => { lists().then(setL, () => {}); }, []);
  return l;
}

/** A labelled text box with a dropdown of choices. Anything else can still be typed. */
export function Combo({ id, label, ...rest }: { id: string; label: string } & Omit<Parameters<typeof DropInput>[0], 'id' | 'label' | 'multi'>) {
  return <div><label htmlFor={id}>{label}</label><DropInput id={id} {...rest} /></div>;
}

/** A dropdown where several choices can be ticked, e.g. accessories or condition. The text stays editable. */
export function MultiCombo({ id, label, ...rest }: { id: string; label: string } & Omit<Parameters<typeof DropInput>[0], 'id' | 'label' | 'multi'>) {
  return <div><label htmlFor={id}>{label}</label><DropInput id={id} multi {...rest} /></div>;
}

/** A larger text box with a dropdown of common phrases above it. Picking one adds it as a new line. */
export function TextPick({ id, label, value, onChange, options, choose, rows, placeholder, required }: {
  id: string; label: string; value: string; onChange: (v: string) => void; options: string[]; choose: string; rows: number; placeholder?: string; required?: boolean;
}) {
  return (
    <>
      <label htmlFor={id}>{label}</label>
      {options.length > 0 && (
        <select className="phrase" aria-label={`${label}: ${choose}`} value="" onChange={(e) => onChange(value.trim() ? `${value.trimEnd()}\n${e.target.value}` : e.target.value)}>
          <option value="" disabled>{choose}</option>{options.map((o) => <option key={o}>{o}</option>)}
        </select>
      )}
      <textarea id={id} rows={rows} value={value} placeholder={placeholder} required={required} onChange={(e) => onChange(e.target.value)} />
    </>
  );
}

/** Models booked in before, for the make that is filled in (or all of them when there is no make yet). */
export function useModels(make: string) {
  const [all, setAll] = useState<{ make: string | null; model: string }[]>([]);
  useEffect(() => { api<typeof all>('GET', '/api/item-models').then(setAll, () => {}); }, []);
  const m = make.trim().toLowerCase();
  return [...new Set(all.filter((x) => !m || x.make?.toLowerCase() === m).map((x) => x.model))];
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
