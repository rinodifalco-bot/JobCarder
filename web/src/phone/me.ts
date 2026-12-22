import type { Me } from '../api';

const KEY = 'jobcarder.phone.me';

/** The technician or driver who last used this phone, so the app can open without a connection. Office people aren't remembered. */
export const cachedMe = {
  get: (): Me | null => { try { return JSON.parse(localStorage.getItem(KEY) ?? 'null'); } catch { return null; } },
  set: (m: Me) => { if (m.role === 'tech' || m.role === 'driver') localStorage.setItem(KEY, JSON.stringify(m)); },
};
