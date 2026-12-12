const KEY = 'jobcarder.token';

export interface Me { id: string; name: string; email: string; role: 'admin' | 'office' | 'tech'; title?: string | null; companies: string[]; permissions: string[] }

let current: Me | null = null;
export function setCurrentMe(me: Me | null) { current = me; }
/** May the signed-in person do this? The server checks too; this only hides buttons they can't use. */
export function can(perm: string) { return !!current?.permissions?.includes(perm); }

export const token = {
  get: () => localStorage.getItem(KEY),
  set: (t: string) => localStorage.setItem(KEY, t),
  clear: () => localStorage.removeItem(KEY),
};

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token.get() ? { authorization: `Bearer ${token.get()}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (res.status === 401 && url !== '/api/auth/login') {
    token.clear();
    window.dispatchEvent(new Event('jobcarder:signed-out'));
  }
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `Request failed (${res.status})`);
  return data as T;
}

/** Image URL with auth: images are fetched as blobs because <img> can't send a bearer token. */
export async function imageUrl(id: string): Promise<string> {
  const res = await fetch(`/api/attachments/${id}`, { headers: { authorization: `Bearer ${token.get()}` } });
  if (!res.ok) throw new ApiError(res.status, 'Image not available');
  return URL.createObjectURL(await res.blob());
}
