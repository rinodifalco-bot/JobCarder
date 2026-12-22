/** Dates without a time, as 'YYYY-MM-DD'. The server's clock may run on UTC; the working day is South African. */
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg', year: 'numeric', month: '2-digit', day: '2-digit' });
export const dayOf = (d: Date) => fmt.format(d);
const next = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();

/** Easter Sunday (Gregorian calendar). */
function easter(y: number) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return Date.UTC(y, Math.floor(n / 31) - 1, (n % 31) + 1);
}
const FIXED = ['01-01', '03-21', '04-27', '05-01', '06-16', '08-09', '09-24', '12-16', '12-25', '12-26'];
const years = new Map<number, Set<string>>();
/** South African public holidays. One that falls on a Sunday moves to the Monday. One-off holidays such as election days are not in here. */
function holidays(y: number) {
  let set = years.get(y);
  if (!set) {
    const e = easter(y);
    set = new Set([-2, 1].map((n) => new Date(e + n * 86400000).toISOString().slice(0, 10)));
    for (const d of FIXED) set.add(weekday(`${y}-${d}`) === 0 ? next(`${y}-${d}`) : `${y}-${d}`);
    years.set(y, set);
  }
  return set;
}
const isWorkday = (day: string) => ![0, 6].includes(weekday(day)) && !holidays(Number(day.slice(0, 4))).has(day);

/** The date n working days (Monday to Friday, not public holidays) after a date. */
export function addWorkdays(day: string, n: number) {
  while (n > 0) { day = next(day); if (isWorkday(day)) n--; }
  return day;
}

/** Working days that have started since a date, not counting the date itself. */
export function workdaysSince(day: string, today: string) {
  let n = 0;
  // A job that was forgotten for years needn't be counted to the day.
  while (day < today && n < 500) { day = next(day); if (isWorkday(day)) n++; }
  return n;
}

export const showDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', timeZone: 'UTC' });
