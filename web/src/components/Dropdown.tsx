import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';

/** A choice, with an optional second line such as a part code or phone number (searched too). */
export type Option = string | { value: string; hint?: string | null };
const valueOf = (o: Option) => (typeof o === 'string' ? o : o.value);
const hintOf = (o: Option) => (typeof o === 'string' ? '' : o.hint ?? '');
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Split "Charger, Bag" into its parts. A choice that contains a comma itself stays in one piece. */
export function splitChoices(text: string, options: string[]) {
  const bits = text.split(',').map((s) => s.trim()).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < bits.length;) {
    let n = bits.length - i;
    while (n > 1 && !options.some((o) => same(o, bits.slice(i, i + n).join(', ')))) n--;
    out.push(bits.slice(i, i + n).join(', '));
    i += n;
  }
  return out;
}

/**
 * A text box with an arrow that opens a list of choices. Anything else can still be typed.
 * With `multi`, picking adds or removes a choice and the text holds them all, separated by commas.
 */
export function DropInput({ value, onChange, options, multi, id, label, placeholder, required, readOnly, inputMode, className, onEnter, onPick, footer }: {
  value: string; onChange: (v: string) => void; options: Option[]; multi?: boolean; id?: string; label?: string; placeholder?: string;
  required?: boolean; readOnly?: boolean; inputMode?: 'text' | 'decimal' | 'tel'; className?: string; onEnter?: () => void;
  /** For choices looked up elsewhere: they are shown as they come, and picking one calls this instead of filling in the text. */
  onPick?: (o: Option) => void; footer?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(false);
  const [at, setAt] = useState(-1);
  const [pos, setPos] = useState<CSSProperties>({});

  const picked = multi ? splitChoices(value, options.map(valueOf)) : [value];
  const isPicked = (o: Option) => picked.some((p) => same(p, valueOf(o)));
  // Opening shows every choice, also when something is filled in already. Typing narrows the list.
  const words = value.trim().toLowerCase();
  const shown = (typed && !multi && !onPick && words ? options.filter((o) => `${valueOf(o)} ${hintOf(o)}`.toLowerCase().includes(words)) : options).slice(0, 200);
  const visible = open && shown.length > 0;

  const show = () => { if (!readOnly && !open) { setTyped(false); setAt(-1); setOpen(true); } };
  const pick = (o: Option) => {
    const v = valueOf(o);
    if (onPick) { setOpen(false); onPick(o); }
    else if (multi) onChange((isPicked(o) ? picked.filter((p) => !same(p, v)) : [...picked, v]).join(', '));
    else { onChange(v); setOpen(false); }
  };

  // Fixed to the screen, so a scrolling form or table can't cut the list off.
  useLayoutEffect(() => {
    if (!visible) return;
    const place = () => {
      const r = box.current!.getBoundingClientRect();
      const below = innerHeight - r.bottom - 12;
      const up = below < 200 && r.top > below;
      const width = Math.min(Math.max(r.width, 180), innerWidth - 16);
      setPos({ left: Math.max(8, Math.min(r.left, innerWidth - width - 8)), width, maxHeight: Math.min(300, up ? r.top - 12 : below), ...(up ? { bottom: innerHeight - r.top + 4 } : { top: r.bottom + 4 }) });
    };
    place();
    addEventListener('scroll', place, true);
    addEventListener('resize', place);
    return () => { removeEventListener('scroll', place, true); removeEventListener('resize', place); };
  }, [visible]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  useEffect(() => { if (at >= 0) list.current?.children[at]?.scrollIntoView({ block: 'nearest' }); }, [at]);

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return show();
      if (shown.length) setAt((i) => (e.key === 'ArrowDown' ? (i + 1) % shown.length : (i <= 0 ? shown.length : i) - 1));
    } else if (e.key === 'Enter') {
      if (visible && shown[at]) { e.preventDefault(); pick(shown[at]); }
      else if (onEnter) { e.preventDefault(); setOpen(false); onEnter(); }
    } else if (e.key === 'Escape' && visible) {
      e.preventDefault(); // close the list, not the form around it
      e.stopPropagation();
      setOpen(false);
    } else if (e.key === 'Tab') setOpen(false);
  };

  return (
    <div className={`drop ${className ?? ''}`} ref={box}>
      <input ref={input} id={id} aria-label={label} role="combobox" aria-expanded={visible} aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={visible && at >= 0 ? `${listId}-${at}` : undefined} autoComplete="off" value={value} placeholder={placeholder}
        required={required} readOnly={readOnly} inputMode={inputMode} onClick={show} onKeyDown={onKey}
        onChange={(e) => { onChange(e.target.value); setTyped(true); setAt(-1); setOpen(true); }} />
      {!readOnly && <button type="button" className="dropBtn" tabIndex={-1} aria-label="Show choices" onMouseDown={(e) => e.preventDefault()}
        onClick={() => (open ? setOpen(false) : show())}><Arrow /></button>}
      {visible && (
        <ul ref={list} id={listId} className="dropList" role="listbox" aria-multiselectable={multi || undefined} style={pos} onMouseDown={(e) => e.preventDefault()}>
          {shown.map((o, i) => (
            <li key={`${valueOf(o)}-${i}`} id={`${listId}-${i}`} role="option" aria-selected={isPicked(o)} className={i === at ? 'at' : ''} onClick={() => pick(o)}>
              {multi && <span className="tick" aria-hidden>{isPicked(o) ? '✓' : ''}</span>}
              <span>{valueOf(o)}{hintOf(o) && <span className="mute small"> · {hintOf(o)}</span>}</span>
            </li>
          ))}
          {footer && <li role="presentation" className="foot">{footer}</li>}
        </ul>
      )}
    </div>
  );
}

const Arrow = () => <svg className="arrow" width="12" height="8" viewBox="0 0 12 8" aria-hidden><path d="M1 1.5l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="2" /></svg>;

/** A button in the top bar that opens a list of links or actions. */
export function Menu({ label, current, className, children }: { label: string; current?: boolean; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('focusin', away);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('focusin', away); };
  }, [open]);
  return (
    <div className={`menu ${className ?? ''}`} ref={box} onKeyDown={(e) => { if (e.key === 'Escape' && open) { setOpen(false); btn.current?.focus(); } }}>
      <button ref={btn} type="button" className="menuBtn" aria-expanded={open} aria-controls={id} data-current={current || undefined} onClick={() => setOpen(!open)}>{label}<Arrow /></button>
      {open && <div id={id} className="menuList" onClick={() => setOpen(false)}>{children}</div>}
    </div>
  );
}
