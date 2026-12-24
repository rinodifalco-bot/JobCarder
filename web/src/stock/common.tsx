import { today } from '../format';

/** Stock screens run in the office app and on the storeroom computer, which sign in differently, so they are handed the way to call the server. */
export type Api = <T = any>(method: string, url: string, body?: unknown) => Promise<T>;

export interface Item {
  id: string; code: string | null; name: string; category: string | null; unit: string | null; shelf: string | null; min_qty: number | null; serialised: boolean; warranty_months: number | null;
  on_hand: number; counted_at: string | null; barcodes: { code: string; own: boolean }[];
}
export interface Job { id: string; job_no: string; company_id: string; customer_name: string; description: string; tech_name?: string | null }
export type Scan = { type: 'item'; item: Item; serial?: string; status?: 'in' | 'out' | 'missing'; refNo?: string | null } | { type: 'job'; job: Job };
export interface Choices {
  customers: { id: string; name: string; company_id: string }[]; people: { id: string; name: string }[]; suppliers: { id: string; name: string }[];
  companies: { id: string; name: string; label_width_mm: number; label_height_mm: number }[];
}
export interface Out {
  id: string; ref_no: string; company_id: string; destination: 'job' | 'sale' | 'vehicle' | 'office'; job_id: string | null; job_no: string | null; customer_name: string | null;
  quote_no: string | null; file_no: string | null; note: string | null; taken_at: string; invoice_no: string | null; taken_by_name: string; for_name: string | null; invoiced_by_name: string | null; days: number;
  customer_id: string | null; delivery_id: string | null; delivery_no: string | null; delivery_status: string | null; signed_by_name: string | null; signed_at: string | null; driver_name: string | null;
  lines: { id: string; partId: string; name: string; unit: string | null; qty: number; returned: number; serials: string[] }[];
}
/** One item on a list being filled in. */
export interface Row { item: Item; qty: string; serials: string[]; /** Goods coming in: months of warranty ('' = not known) and special notes. */ warranty?: string; note?: string; /** When the invoice was read: what it calls this item, and how many it says. */ invoiceName?: string; expected?: number }

/** Something received from a supplier. */
export interface StockIn {
  id: string; ref_no: string; supplier_id: string | null; supplier_name: string | null; reference: string | null; invoice_date: string | null; note: string | null; received_at: string; received_by_name: string | null; photos: string[];
  lines: { id: string; partId: string; name: string; unit: string | null; qty: number; serials: string[]; warranty_months: number | null; warranty_until: string | null; note: string | null }[];
}
/** Where an item came from, and with a serial number, where it went. */
export interface Origin {
  ins: { id: string; ref_no: string; supplier_name: string | null; reference: string | null; invoice_date: string | null; received_at: string; in_note: string | null; qty: number; warranty_months: number | null; warranty_until: string | null; note: string | null; photos: string[] }[];
  out: (Pick<Out, 'ref_no' | 'destination' | 'company_id' | 'customer_name' | 'quote_no' | 'file_no' | 'invoice_no' | 'taken_at' | 'job_no' | 'for_name'>) | null;
}

const LIFETIME = 1200;
const YEARS = [1, 2, 3, 4, 5, 7, 10];
const MONTHS = [1, 3, 6, 18];
const period = (m: number) => (m === 0 ? 'No warranty' : m === LIFETIME ? 'Lifetime' : m % 12 ? `${m} month${m === 1 ? '' : 's'}` : `${m / 12} year${m === 12 ? '' : 's'}`);
export const warrantyName = (m: number | null) => (m === null ? 'Warranty not filled in' : m === 0 ? 'No warranty' : `${period(m)} warranty`);
const CHOICES = [0, ...MONTHS, ...YEARS.map((y) => y * 12)].sort((a, b) => a - b).concat(LIFETIME);
export function WarrantySelect({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return <select id={id} value={value} onChange={(e) => onChange(e.target.value)}><option value="">Not known</option>{CHOICES.map((m) => <option key={m} value={m}>{period(m)}</option>)}</select>;
}
export const fullDay = (d: string) => new Date(d.length === 10 ? `${d}T12:00:00` : d).toLocaleDateString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric' });
export const warrantyLeft = (w: { warranty_until: string | null }) => {
  if (!w.warranty_until) return null;
  const over = w.warranty_until < today();
  return { over, text: `${over ? 'ended' : 'until'} ${fullDay(w.warranty_until)}` };
};

export const toNumber = (s: string) => (s.trim() === '' ? NaN : Number(s.replace(',', '.')));
export const units = (n: number, unit: string | null | undefined) => `${n}${unit && unit !== 'each' ? ` ${unit}` : ''}`;
export const rowQty = (r: Row) => (r.item.serialised ? r.serials.length : toNumber(r.qty));
export const toLines = (rows: Row[]) => rows.map((r) => (r.item.serialised ? { partId: r.item.id, serials: r.serials } : { partId: r.item.id, qty: toNumber(r.qty) }));
export const toReceived = (rows: Row[]) => toLines(rows).map((l, n) => ({ ...l, warrantyMonths: rows[n].warranty ? Number(rows[n].warranty) : null, note: rows[n].note ?? '', invoiceName: rows[n].invoiceName }));
/** A supplier invoice as it was read from the photos. */
export interface ReadLine { name: string; qty: number; partId: string | null; warrantyMonths: number | null }
export interface ReadInvoice { supplier: string | null; reference: string | null; invoiceDate: string | null; lines: ReadLine[] }
/** What still has to be filled in before a list can be saved. */
export const rowsProblem = (rows: Row[]) => {
  if (!rows.length) return 'Scan at least one item.';
  const bad = rows.find((r) => !(rowQty(r) > 0));
  return bad ? (bad.item.serialised ? `Scan the serial number of ${bad.item.name}.` : `Fill in how many: ${bad.item.name}.`) : '';
};
export const stillOut = (l: { qty: number; returned: number }) => Math.round((l.qty - l.returned) * 100) / 100;
export const where = (o: Pick<Out, 'destination' | 'job_no' | 'customer_name' | 'for_name' | 'quote_no' | 'file_no'>) =>
  o.destination === 'job' ? `Job ${o.job_no} · ${o.customer_name}`
    : o.destination === 'sale' ? [`Sale · ${o.customer_name}`, o.quote_no && `quote ${o.quote_no}`, o.file_no && `file ${o.file_no}`].filter(Boolean).join(' · ')
      : o.destination === 'vehicle' ? `${o.for_name}'s vehicle` : 'Office use';
