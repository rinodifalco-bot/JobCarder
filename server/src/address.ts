/**
 * Addresses in parts, and looking them up on Google (Places API, New) while someone types.
 *
 * The lookup is optional: without GOOGLE_MAPS_API_KEY the address is simply typed. The browser never sees the key; it asks
 * this server, which asks Google. Only what is typed in the search box is sent, nothing about jobs or customers.
 * https://developers.google.com/maps/documentation/places/web-service/place-autocomplete
 */
import type { FastifyInstance, FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import type { Config } from './config.js';
import { HttpError } from './jobs.js';
import type { Guards } from './perms.js';

const part = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
export const Place = z.object({ building: part(120), streetNo: part(20), street: part(200), suburb: part(100), town: part(100), postalCode: part(20) });
export type Place = z.infer<typeof Place>;

/** The columns of suppliers that hold the parts, in the order of placeValues(). */
export const PLACE_COLS = ['building', 'street_no', 'street', 'suburb', 'town', 'postal_code'] as const;
export const placeValues = (p: Place | null | undefined) => [p?.building, p?.streetNo, p?.street, p?.suburb, p?.town, p?.postalCode].map((v) => v ?? null);

const join = (...bits: (string | null)[]) => bits.filter(Boolean).join(', ') || null;
/** What navigation apps search for. */
export const mapAddress = (p: Place) => join([p.streetNo, p.street].filter(Boolean).join(' '), p.suburb, p.town, p.postalCode);
export const fullAddress = (p: Place) => join(p.building, mapAddress(p));

type Component = { longText?: string; types?: string[] };
export function fromGoogle(components: Component[]): Place {
  const get = (...types: string[]) => {
    for (const t of types) {
      const c = components.find((x) => x.types?.includes(t));
      if (c?.longText) return c.longText;
    }
    return null;
  };
  const town = get('locality', 'postal_town', 'administrative_area_level_3', 'administrative_area_level_2');
  const suburb = get('sublocality_level_1', 'sublocality', 'neighborhood');
  const unit = get('subpremise');
  return {
    building: [unit && (/^\w{1,5}$/.test(unit) ? `Unit ${unit}` : unit), get('premise')].filter(Boolean).join(', ') || null,
    streetNo: get('street_number'), street: get('route'), suburb: suburb === town ? null : suburb, town, postalCode: get('postal_code'),
  };
}

async function google(key: string, log: FastifyBaseLogger, url: string, init: RequestInit) {
  let why: unknown;
  try {
    const res = await fetch(`https://places.googleapis.com/v1/${url}`, {
      ...init, headers: { 'content-type': 'application/json', 'x-goog-api-key': key, ...init.headers }, signal: AbortSignal.timeout(6000),
    });
    const body = (await res.json()) as any;
    if (res.ok) return body;
    why = body?.error?.message ?? res.status;
  } catch (e) { why = e instanceof Error ? e.message : e; }
  log.warn({ why }, 'Google address lookup failed');
  throw new HttpError(502, "Google's address lookup is not working right now. Type the address in instead.");
}

export function registerAddress(app: FastifyInstance, cfg: Config, { office }: Guards) {
  const key = cfg.googleMapsKey;
  const need = () => { if (!key) throw new HttpError(400, 'Address lookup is not set up'); return key; };
  // One session is the typing plus the choice, which Google bills together.
  const session = z.string().uuid();

  app.get('/api/address', { preHandler: office }, async () => ({ lookup: !!key }));

  app.get('/api/address/search', { preHandler: office }, async (req) => {
    const p = z.object({ q: z.string().trim().min(3).max(200), session }).parse(req.query);
    const r = await google(need(), req.log, 'places:autocomplete', {
      method: 'POST', body: JSON.stringify({ input: p.q, includedRegionCodes: ['za'], languageCode: 'en', sessionToken: p.session }),
    });
    return ((r.suggestions ?? []) as any[]).filter((s) => s.placePrediction?.placeId).map(({ placePrediction: x }) => ({
      id: x.placeId, main: x.structuredFormat?.mainText?.text ?? x.text?.text ?? '', rest: x.structuredFormat?.secondaryText?.text ?? null,
    }));
  });

  app.get('/api/address/place/:id', { preHandler: office }, async (req) => {
    const { id } = z.object({ id: z.string().regex(/^[\w-]{5,300}$/) }).parse(req.params);
    const p = z.object({ session }).parse(req.query);
    const r = await google(need(), req.log, `places/${id}?languageCode=en&sessionToken=${p.session}`, { headers: { 'x-goog-fieldmask': 'addressComponents' } });
    return fromGoogle(r.addressComponents ?? []);
  });
}
