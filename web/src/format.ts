export const STATUS_LABEL: Record<string, string> = {
  draft: 'Draft', sent: 'Sent', received: 'On phone', opened: 'Opened', started: 'Started', done: 'Done', signed: 'Signed off', cancelled: 'Cancelled',
};
export const STEPS = ['sent', 'received', 'opened', 'started', 'done', 'signed'];
const ORDER = ['draft', ...STEPS];
export const reached = (status: string, step: string) => status !== 'cancelled' && ORDER.indexOf(status) >= ORDER.indexOf(step);

const tf = new Intl.DateTimeFormat('en-ZA', { hour: '2-digit', minute: '2-digit', hour12: false });
export const hm = (d: string | Date) => tf.format(new Date(d));

export function dayhm(d: string | Date | null | undefined): string {
  if (!d) return 'no due date';
  const x = new Date(d);
  const n = new Date();
  const day = (o: number) => { const t = new Date(n); t.setDate(n.getDate() + o); return t.toDateString(); };
  const label = x.toDateString() === day(0) ? 'Today' : x.toDateString() === day(1) ? 'Tomorrow' : x.toDateString() === day(-1) ? 'Yesterday'
    : x.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' });
  return `${label} ${hm(x)}`;
}

export function ago(d: string | Date | null | undefined): string {
  if (!d) return 'never';
  const m = Math.round((Date.now() - new Date(d).getTime()) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 60 * 24) return `${Math.floor(m / 60)} h ${m % 60} min ago`;
  return `${Math.floor(m / 1440)} days ago`;
}

export const dur = (ms: number) => { const m = Math.round(ms / 60000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };

/** A phone counts as online if it synced in the last 2 minutes (it syncs every 30 s while the app is open). */
export const isOnline = (lastSeen: string | null | undefined) => !!lastSeen && Date.now() - new Date(lastSeen).getTime() < 2 * 60000;

export const companyShort = (id: string) => (id === 'lanlink' ? 'LAN Link' : id === 'goconnect' ? 'Go Connect' : id);

/** <input type="datetime-local"> value to ISO (local time). */
export const localToIso = (v: string) => (v ? new Date(v).toISOString() : null);
export function isoToLocal(d: string | null | undefined) {
  if (!d) return '';
  const x = new Date(d);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}T${p(x.getHours())}:${p(x.getMinutes())}`;
}

/** Dates without a time, as 'YYYY-MM-DD'. */
export const today = () => isoToLocal(new Date().toISOString()).slice(0, 10);
export const showDay = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString('en-ZA', { day: 'numeric', month: 'long' });

export interface Goods { name: string; unit: string | null; qty: number; serials: string[] }
export const goodsText = (g: Goods[]) => g.map((x) => `${x.qty}${x.unit && x.unit !== 'each' ? ` ${x.unit}` : ''} × ${x.name}`).join(', ');
