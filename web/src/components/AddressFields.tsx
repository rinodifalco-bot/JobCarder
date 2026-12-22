import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { googleMapUrl } from '../maps';
import type { Supplier } from '../pages/Suppliers';
import { uuid } from '../uuid';
import { DropInput } from './Dropdown';

export const blankPlace = { building: '', streetNo: '', street: '', suburb: '', town: '', postalCode: '' };
export type Place = typeof blankPlace;

/** A saved address. One from before addresses had parts goes into the street box, so nothing is lost and it can be split up. */
export function placeOf(s: Supplier): Place {
  const parts = { building: s.building ?? '', streetNo: s.street_no ?? '', street: s.street ?? '', suburb: s.suburb ?? '', town: s.town ?? '', postalCode: s.postal_code ?? '' };
  return Object.values(parts).some(Boolean) ? parts : { ...blankPlace, street: s.address ?? '' };
}

interface Found { id: string; main: string; rest: string | null }

/** An address in parts. With a Google key on the server, a search box above it looks the address up and fills in the parts. */
export function AddressFields({ id, value, onChange, required }: { id: string; value: Place; onChange: (update: (old: Place) => Place) => void; required?: boolean }) {
  const [lookup, setLookup] = useState(false);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Found[]>([]);
  const [err, setErr] = useState('');
  const session = useRef(uuid());
  useEffect(() => { api<{ lookup: boolean }>('GET', '/api/address').then((r) => setLookup(r.lookup), () => {}); }, []);
  useEffect(() => {
    const text = q.trim();
    if (text.length < 3) { setFound([]); return; }
    let stale = false;
    const t = setTimeout(() => {
      api<Found[]>('GET', `/api/address/search?${new URLSearchParams({ q: text, session: session.current })}`)
        .then((r) => { if (!stale) { setFound(r); setErr(r.length ? '' : 'Google found nothing for that. Try the street and town, or type the address below.'); } }, (e) => { if (!stale) { setFound([]); setErr(e.message); } });
    }, 350);
    return () => { stale = true; clearTimeout(t); };
  }, [q]);

  const pick = async (f: Found) => {
    const typedNo = /^\d+[a-z]?(?=\s)/i.exec(q.trim())?.[0] ?? '';
    setErr('');
    try {
      const p = await api<Record<keyof Place, string | null>>('GET', `/api/address/place/${f.id}?session=${session.current}`);
      // Google doesn't know every street number; keep the one that was typed.
      onChange(() => ({ building: p.building ?? '', streetNo: p.streetNo ?? (p.street ? typedNo : ''), street: p.street ?? '', suburb: p.suburb ?? '', town: p.town ?? '', postalCode: p.postalCode ?? '' }));
      setQ('');
    } catch (e) { setErr((e as Error).message); }
    session.current = uuid();
  };

  const field = (k: keyof Place, label: string, need = false) => (
    <div><label htmlFor={`${id}-${k}`}>{label}</label>
      <input id={`${id}-${k}`} value={value[k]} required={need} autoComplete="off" onChange={(e) => { const v = e.target.value; onChange((old) => ({ ...old, [k]: v })); }} /></div>
  );
  const map = value.street && [`${value.streetNo} ${value.street}`.trim(), value.suburb, value.town].filter(Boolean).join(', ');
  return (
    <fieldset className="address">
      <legend>Address</legend>
      {lookup && <>
        <label htmlFor={`${id}-find`}>Look up on Google</label>
        <DropInput id={`${id}-find`} value={q} onChange={setQ} placeholder="Start typing the address or the business name" options={found.map((f) => ({ value: f.main, hint: f.rest }))}
          onPick={(o) => { const f = found.find((x) => typeof o !== 'string' && x.main === o.value && x.rest === o.hint); if (f) pick(f); }} footer={<span translate="no">Google Maps</span>} />
        {err && <p className="err small" role="alert">{err}</p>}
      </>}
      <div className="addressGrid">
        {field('streetNo', 'Street number')}{field('street', 'Street', required)}{field('building', 'Unit or building')}
        {field('suburb', 'Suburb')}{field('town', 'Town or city', required)}{field('postalCode', 'Postal code')}
      </div>
      {map && <p className="small"><a href={googleMapUrl(map)} target="_blank" rel="noreferrer">Check it on Google Maps</a></p>}
    </fieldset>
  );
}
