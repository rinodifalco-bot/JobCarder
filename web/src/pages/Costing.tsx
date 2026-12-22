import { useEffect, useState } from 'react';
import { api, can } from '../api';
import { dayhm, STATUS_LABEL } from '../format';
import { DropInput } from '../components/Dropdown';
import { useLists, warrantyText } from '../components/Pick';

interface Rate { id: string; name: string; rate: number; active: boolean }
interface Person { id: string; name: string; role: string; active: boolean; labour_rate_id: string | null }
interface PartRow { id: string; name: string; part_code: string | null; qty: number; unit: string | null; unit_price: number | null; catalogue_price: number | null }
interface LineRow { id?: string; kind: 'labour' | 'other'; description: string; user_id: string | null; rate_id: string | null; qty: number; unit_price: number }
interface Data {
  card: {
    id: string; job_no: string; company_id: string; kind: string; status: string; customer_name: string; site_address: string | null; job_type: string | null;
    description: string; done_at: string | null; signed_by_name: string | null; item_description: string | null; item_make: string | null; item_model: string | null;
    under_warranty: boolean | null; warranty_notes: string | null; accounting_status: string; accounting_ref: string | null; costing_note: string | null;
    costed_at: string | null; costed_by_name: string | null; accounts_sent_at: string | null; accounts_sent_by_name: string | null;
    accounts_done_at: string | null; accounts_done_by_name: string | null; customer_accounting_ref: string | null; customer_vat_number: string | null;
  };
  parts: PartRow[]; lines: LineRow[];
  totals: { parts: number; labour: number; other: number; subtotal: number; vat: number; total: number; vatRate: number };
  hint: { phoneHours: number | null; techId: string | null; time?: { user_id: string; name: string; labour_rate_id: string | null; hours: number; running: boolean }[] };
}

export const rand = (n: number) => `R ${n.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const ACC_LABEL: Record<string, string> = { none: 'Not costed', ready: 'Being costed', sent: 'With accounts', invoiced: 'Captured in Omnibooks' };
/** 'ready' only means the job is finished until someone saves a costing. */
export const accLabel = (status: string, costedAt: string | null | undefined) => (status === 'ready' && !costedAt ? 'Not costed' : ACC_LABEL[status]);
const num = (s: string) => (s.trim() === '' ? NaN : Number(s.replace(',', '.')));

type EditLine = { kind: 'labour' | 'other'; description: string; userId: string; rateId: string; qty: string; price: string };

export function Costing({ id }: { id: string }) {
  const [d, setD] = useState<Data | null>(null);
  const [rates, setRates] = useState<Rate[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [lines, setLines] = useState<EditLine[]>([]);
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [backReason, setBackReason] = useState('');
  const [busy, setBusy] = useState(false);
  const L = useLists();
  const [prefilled, setPrefilled] = useState(false);

  const load = (fresh?: Data) => {
    const apply = (x: Data) => {
      setD(x);
      setPrices(Object.fromEntries(x.parts.map((p) => [p.id, String(p.unit_price ?? p.catalogue_price ?? '')])));
      setNote(x.card.costing_note ?? '');
      setLines(x.lines.map((l) => ({ kind: l.kind, description: l.description, userId: l.user_id ?? '', rateId: l.rate_id ?? '', qty: String(l.qty), price: String(l.unit_price) })));
    };
    if (fresh) apply(fresh); else api<Data>('GET', `/api/cards/${id}/costing`).then(apply, (e) => setErr(e.message));
  };
  useEffect(() => { load(); }, [id]);
  useEffect(() => {
    api<Rate[]>('GET', '/api/labour-rates').then(setRates);
    api<Person[]>('GET', '/api/users').then(setPeople);
  }, []);

  // A first labour line from the phone's times, so the office only has to check it.
  useEffect(() => {
    if (prefilled || !d || d.lines.length || lines.length || d.card.costed_at) return;
    // Time logged on the workshop bench: one labour line per person, rounded to the quarter hour.
    if (d.hint.time?.length) {
      if (!rates.length) return;
      setPrefilled(true);
      setLines(d.hint.time.map((t) => {
        const rate = rates.find((r) => r.id === t.labour_rate_id);
        const qty = Math.max(0.25, Math.round(t.hours * 4) / 4);
        return { kind: 'labour' as const, description: '', userId: t.user_id, rateId: rate?.id ?? '', qty: String(qty), price: rate ? String(rate.rate) : '' };
      }));
      return;
    }
    if (!d.hint.techId) return;
    const tech = people.find((p) => p.id === d.hint.techId);
    if (!tech) return;
    setPrefilled(true);
    const rate = rates.find((r) => r.id === tech.labour_rate_id);
    setLines([{ kind: 'labour', description: '', userId: tech.id, rateId: rate?.id ?? '', qty: d.hint.phoneHours ? String(d.hint.phoneHours) : '', price: rate ? String(rate.rate) : '' }]);
  }, [d, people, rates]);

  if (err && !d) return <main className="pad"><p className="err">{err}</p></main>;
  if (!d) return <main className="pad"><p className="mute">Loading…</p></main>;
  const c = d.card;
  const locked = c.accounting_status === 'sent' || c.accounting_status === 'invoiced' || !can('costing.edit');
  const finished = ['done', 'signed'].includes(c.status);

  // Live totals while editing (the server works them out again when saving).
  const pTotal = d.parts.reduce((s, p) => s + p.qty * (num(prices[p.id] ?? '') || 0), 0);
  const lTotal = (k: string) => lines.filter((l) => l.kind === k).reduce((s, l) => s + (num(l.qty) || 0) * (num(l.price) || 0), 0);
  const sub = pTotal + lTotal('labour') + lTotal('other');
  const vat = Math.round(sub * d.totals.vatRate) / 100;
  const missing = d.parts.filter((p) => isNaN(num(prices[p.id] ?? ''))).length;

  const setLine = (i: number, patch: Partial<EditLine>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const pickRate = (i: number, rateId: string) => { const r = rates.find((x) => x.id === rateId); setLine(i, { rateId, price: r ? String(r.rate) : lines[i].price }); };
  const pickPerson = (i: number, userId: string) => {
    const p = people.find((x) => x.id === userId);
    const r = rates.find((x) => x.id === p?.labour_rate_id);
    setLine(i, { userId, ...(r ? { rateId: r.id, price: String(r.rate) } : {}) });
  };

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setErr(''); setMsg(''); setBusy(true);
    try { await fn(); setMsg(done); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const save = () => run(async () => {
    const body = {
      parts: d.parts.map((p) => ({ id: p.id, unitPrice: isNaN(num(prices[p.id] ?? '')) ? null : num(prices[p.id]) })),
      lines: lines.filter((l) => l.qty.trim()).map((l) => ({
        kind: l.kind, description: l.description.trim(), userId: l.userId || null, rateId: l.rateId || null, qty: num(l.qty),
        ...(l.price.trim() ? { unitPrice: num(l.price) } : {}),
      })),
      note: note.trim() || null,
    };
    if (body.lines.some((l) => isNaN(l.qty) || ('unitPrice' in l && isNaN(l.unitPrice!)))) throw new Error('Check the hours, quantities and prices: one of them is not a number.');
    load(await api<Data>('PUT', `/api/cards/${id}/costing`, body));
  }, 'Saved.');

  return (
    <main className="pad costing">
      <div className="noprint"><a href={`#/jobs/${c.id}`}>← Back to {c.job_no}</a></div>
      <div className="dhead">
        <h1>Costing · {c.job_no}</h1>
        <span className={`accst ${c.accounting_status}`}>{accLabel(c.accounting_status, c.costed_at)}</span>
      </div>
      <p><b>{c.customer_name}</b>{c.customer_accounting_ref && <> · Omnibooks account {c.customer_accounting_ref}</>}{c.customer_vat_number && <> · VAT {c.customer_vat_number}</>}<br />
        {[c.job_type, c.site_address].filter(Boolean).join(' · ')}<br />
        <span className="mute">Job status: {STATUS_LABEL[c.status] ?? c.status}{c.done_at && `, done ${dayhm(c.done_at)}`}{c.signed_by_name && `, signed by ${c.signed_by_name}`}</span></p>
      {c.kind === 'workshop' && <p>{[c.item_description, c.item_make, c.item_model].filter(Boolean).join(' · ')} · {warrantyText(c.under_warranty)}{c.warranty_notes && ` (${c.warranty_notes})`}</p>}
      <p className="pre small">{c.description}</p>
      {!finished && <p className="alert amber">The job isn't finished yet. You can start the costing, but it can only go to accounts once the job is done. {c.kind === 'workshop' ? <>Mark it <b>Ready for collection</b> in the workshop box on the job card.</> : <>Use <b>Mark job done</b> on the <a href={`#/jobs/${id}`}>job card</a>.</>}</p>}
        {finished && !locked && !c.costed_at && <p className="mute small">Next: fill in the prices and click <b>Save costing</b>. Then <b>Send to accounts</b> appears.</p>}
      {c.accounting_status === 'sent' && <p className="alert amber">Sent to accounts by {c.accounts_sent_by_name} {dayhm(c.accounts_sent_at)}. It can't be changed unless accounts send it back.</p>}
      {c.accounting_status === 'invoiced' && <p className="alert ok">Captured in Omnibooks by {c.accounts_done_by_name} {dayhm(c.accounts_done_at)}. Invoice {c.accounting_ref}.</p>}

      <h2>Parts</h2>
      {d.parts.length ? (
        <div className="scroll"><table>
          <thead><tr><th>Part</th><th className="num">Qty</th><th className="num">Price each (excl. VAT)</th><th className="num">Amount</th></tr></thead>
          <tbody>{d.parts.map((p) => (
            <tr key={p.id}>
              <td>{p.name}{p.part_code && <span className="mute small"> · {p.part_code}</span>}{p.unit_price === null && p.catalogue_price !== null && !locked && <span className="mute small block">Catalogue price filled in</span>}</td>
              <td className="num">{p.qty}{p.unit ? ` ${p.unit}` : ''}</td>
              <td className="num">{locked ? rand(p.unit_price ?? 0) : <input aria-label={`Price for ${p.name}`} className={`money ${isNaN(num(prices[p.id] ?? '')) ? 'bad' : ''}`} inputMode="decimal" value={prices[p.id] ?? ''} onChange={(e) => setPrices({ ...prices, [p.id]: e.target.value })} />}</td>
              <td className="num">{rand(p.qty * (num(prices[p.id] ?? '') || 0))}</td>
            </tr>
          ))}</tbody>
        </table></div>
      ) : <p className="mute">No parts on this job.</p>}

      {(['labour', 'other'] as const).map((kind) => (
        <section key={kind}>
          <h2>{kind === 'labour' ? 'Labour' : 'Other charges'}</h2>
          {kind === 'labour' && !!d.hint.time?.length && <p className="mute small">Time logged on the workshop bench: {d.hint.time.map((t) => `${t.name} ${t.hours.toFixed(2)} h${t.running ? ' (timer still running)' : ''}`).join(', ')}.</p>}
          {kind === 'labour' && d.hint.phoneHours !== null && !d.hint.time?.length && <p className="mute small">The technician's phone shows {d.hint.phoneHours} h from start to done.</p>}
          <div className="scroll"><table>
            <thead><tr>{kind === 'labour' ? <><th>Who</th><th>Grade</th><th className="num">Hours</th><th className="num">Rate per hour</th></> : <><th>Description</th><th className="num">Qty</th><th className="num">Price each</th></>}<th className="num">Amount</th>{!locked && <th />}</tr></thead>
            <tbody>{lines.map((l, i) => l.kind !== kind ? null : (
              <tr key={i}>
                {kind === 'labour' ? <>
                  <td>{locked ? l.description : <select aria-label="Who did the work" value={l.userId} onChange={(e) => pickPerson(i, e.target.value)}>
                    <option value="">Choose…</option>{people.filter((p) => p.active || p.id === l.userId).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}</td>
                  <td>{locked ? rates.find((r) => r.id === l.rateId)?.name ?? '' : <select aria-label="Grade" value={l.rateId} onChange={(e) => pickRate(i, e.target.value)}>
                    <option value="">Choose…</option>{rates.filter((r) => r.active || r.id === l.rateId).map((r) => <option key={r.id} value={r.id}>{r.name} ({rand(r.rate)}/h)</option>)}</select>}</td>
                </> : <td>{locked ? l.description : <DropInput label="Description" placeholder="Call-out fee, travel…" value={l.description} onChange={(v) => setLine(i, { description: v })} options={L.charge ?? []} />}</td>}
                <td className="num">{locked ? l.qty : <input aria-label={kind === 'labour' ? 'Hours' : 'Quantity'} className="money" inputMode="decimal" value={l.qty} onChange={(e) => setLine(i, { qty: e.target.value })} />}</td>
                <td className="num">{locked ? rand(num(l.price) || 0) : <input aria-label="Price" className="money" inputMode="decimal" value={l.price} onChange={(e) => setLine(i, { price: e.target.value })} />}</td>
                <td className="num">{rand((num(l.qty) || 0) * (num(l.price) || 0))}</td>
                {!locked && <td><button className="sm" aria-label="Remove line" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</button></td>}
              </tr>
            ))}</tbody>
          </table></div>
          {!locked && <button className="sm" onClick={() => setLines([...lines, { kind, description: '', userId: '', rateId: '', qty: kind === 'other' ? '1' : '', price: '' }])}>{kind === 'labour' ? 'Add labour' : 'Add a charge'}</button>}
        </section>
      ))}

      <table className="totals">
        <tbody>
          <tr><th>Parts</th><td>{rand(pTotal)}</td></tr>
          <tr><th>Labour</th><td>{rand(lTotal('labour'))}</td></tr>
          <tr><th>Other</th><td>{rand(lTotal('other'))}</td></tr>
          <tr><th>Subtotal (excl. VAT)</th><td>{rand(sub)}</td></tr>
          <tr><th>VAT {d.totals.vatRate}%</th><td>{rand(vat)}</td></tr>
          <tr className="grand"><th>Total</th><td>{rand(sub + vat)}</td></tr>
        </tbody>
      </table>

      <label htmlFor="cnote">Note for accounts</label>
      {locked ? <p>{c.costing_note || '–'}</p> : <input id="cnote" placeholder="e.g. Bill to head office, use contract rate" value={note} onChange={(e) => setNote(e.target.value)} />}
      {missing > 0 && !locked && <p className="err">{missing} part(s) still need a price.</p>}
      {err && <p className="err" role="alert">{err}</p>}
      {msg && <p className="mute" role="status">{msg}</p>}

      <div className="actions noprint">
        {!locked && <button className="pri" disabled={busy} onClick={save}>Save costing</button>}
        {!locked && c.accounting_status === 'ready' && c.costed_at && finished && (
          <button disabled={busy} onClick={() => run(async () => { await api('POST', `/api/cards/${id}/costing/send`); load(); }, 'Sent to accounts.')}>Send to accounts</button>
        )}
        <button onClick={() => window.print()}>Print</button>
      </div>
      {!locked && c.accounting_status === 'ready' && <p className="mute small noprint">Save your changes before sending. Once sent, accounts capture it in Omnibooks and mark it done here.</p>}

      {c.accounting_status === 'sent' && (can('accounts.capture') || can('costing.edit')) && (
        <div className="panel noprint" style={{ marginTop: 16 }}>
          {can('accounts.capture') && (
            <form className="row2" onSubmit={(e) => { e.preventDefault(); run(async () => { await api('POST', `/api/cards/${id}/costing/captured`, { invoiceNo }); load(); }, 'Marked as captured.'); }}>
              <input aria-label="Omnibooks invoice number" placeholder="Omnibooks invoice number" value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} required />
              <button className="pri" disabled={busy}>Captured in Omnibooks</button>
            </form>
          )}
          <form className="row2" style={{ marginTop: 8 }} onSubmit={(e) => { e.preventDefault(); run(async () => { await api('POST', `/api/cards/${id}/costing/return`, { reason: backReason }); setBackReason(''); load(); }, 'Sent back for changes.'); }}>
            <DropInput label="What needs changing" placeholder="What needs changing?" value={backReason} onChange={setBackReason} options={L.return_reason ?? []} required />
            <button disabled={busy}>Send back for changes</button>
          </form>
        </div>
      )}
      {c.costed_at && <p className="mute small">Last costed by {c.costed_by_name} {dayhm(c.costed_at)}.</p>}
    </main>
  );
}
