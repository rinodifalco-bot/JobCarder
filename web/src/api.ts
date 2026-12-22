import { shrinkPhoto } from './photo';
import { uuid } from './uuid';

const KEY = 'jobcarder.token';

export type Role = 'admin' | 'office' | 'tech' | 'driver';
export interface Me { id: string; name: string; email: string; role: Role; title?: string | null; companies: string[]; permissions: string[] }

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
export async function imageUrl(id: string, authToken = token.get()): Promise<string> {
  const res = await fetch(`/api/attachments/${id}`, { headers: { authorization: `Bearer ${authToken}` } });
  if (!res.ok) throw new ApiError(res.status, 'Image not available');
  return URL.createObjectURL(await res.blob());
}

/** Shrink a photo to at most 1600 px on its long side (phone photos are 4-12 MB) and upload it to a job card. */
export async function uploadPhoto(jobId: string, file: File, tag: string, authToken = token.get()): Promise<void> {
  // Send the original if the browser can't resize it.
  const blob: Blob = await shrinkPhoto(file).catch(() => file);
  const res = await fetch(`/api/sync/attachments/${uuid()}`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${authToken}`, 'content-type': blob.type || 'image/jpeg', 'x-job-id': jobId, 'x-kind': 'photo',
      'x-tag': encodeURIComponent(tag), 'x-taken-at': new Date().toISOString(),
    },
    body: blob,
  });
  if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => null))?.error ?? 'Photo upload failed');
}

let listsCache: Promise<Record<string, string[]>> | null = null;
/** The admin-editable dropdown lists. Cached for the page; Settings clears it after a change. */
export function lists(fresh = false) {
  if (!listsCache || fresh) listsCache = api<Record<string, string[]>>('GET', '/api/lists').catch((e) => { listsCache = null; throw e; });
  return listsCache;
}
