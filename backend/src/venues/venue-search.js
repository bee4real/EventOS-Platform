// FB-03 venue search with OpenStreetMap data through Nominatim (free; ODbL data). Google
// Maps is not used (free/open-source restriction).
//
// The public nominatim.openstreetmap.org service has a usage policy that this module
// follows (https://operations.osmfoundation.org/policies/nominatim/):
//   - at most 1 request per second for the whole application (a single shared queue);
//   - no autocomplete: the organiser searches explicitly (button / Enter), never per keystroke;
//   - an identifying User-Agent; results are cached; attribution is shown in the interface.
// NOMINATIM_URL can point at a self-hosted Nominatim instead. Only the search text leaves
// EventOS — never any user or event data.
import express from 'express';
import { z } from 'zod';
import { requireOrganiserSide } from '../authz/event-access.js';
import { HttpError } from '../http/errors.js';

const DEFAULT_URL = 'https://nominatim.openstreetmap.org';
const USER_AGENT = 'EventOS/0.1 (university project; organiser venue search)';
const MIN_INTERVAL_MS = 1_100;
const TIMEOUT_MS = 6_000;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX = 500;

const querySchema = z.strictObject({
  q: z.string().trim().min(3, { error: 'type at least 3 characters' }).max(120),
});

const OSM_TYPES = { node: 'N', way: 'W', relation: 'R' };

export function createVenueSearch({
  fetchImpl = globalThis.fetch,
  baseUrl = process.env.NOMINATIM_URL || DEFAULT_URL,
  countryCodes = process.env.NOMINATIM_COUNTRY_CODES ?? 'ke',
  now = () => Date.now(),
} = {}) {
  const cache = new Map();
  let queue = Promise.resolve();
  let lastRequestAt = 0;

  // Serialises every outgoing request and spaces them at least MIN_INTERVAL_MS apart.
  const throttled = (task) => {
    const run = queue.then(async () => {
      const wait = lastRequestAt + MIN_INTERVAL_MS - now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      lastRequestAt = now();
      return task();
    });
    queue = run.catch(() => {});
    return run;
  };

  async function search(text) {
    const key = text.toLowerCase();
    const hit = cache.get(key);
    if (hit && hit.expiresAt > now()) return hit.results;

    const url = new URL('/search', baseUrl);
    url.search = new URLSearchParams({
      q: text,
      format: 'jsonv2',
      limit: '8',
      addressdetails: '0',
      ...(countryCodes ? { countrycodes: countryCodes } : {}),
    }).toString();

    const body = await throttled(async () => {
      const response = await fetchImpl(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`Nominatim answered ${response.status}`);
      return response.json();
    });

    const results = (Array.isArray(body) ? body : [])
      .filter((r) => OSM_TYPES[r.osm_type] && r.lat && r.lon)
      .map((r) => ({
        name: String(r.name || r.display_name.split(',')[0]).slice(0, 200),
        address: String(r.display_name).slice(0, 300),
        lat: Math.round(Number(r.lat) * 1e6) / 1e6,
        lon: Math.round(Number(r.lon) * 1e6) / 1e6,
        osmRef: `${OSM_TYPES[r.osm_type]}${String(r.osm_id).replace(/\D/g, '').slice(0, 15)}`,
      }));

    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(key, { results, expiresAt: now() + CACHE_TTL_MS });
    return results;
  }

  return Object.freeze({ search });
}

// GET /api/organiser/venues/search?q=... — organiser side only (it is an event-creation aid).
export function createVenueSearchRouter({ db, venueSearch = createVenueSearch() }) {
  const router = express.Router();
  router.get('/search', ...requireOrganiserSide(db, null), async (req, res) => {
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) throw new HttpError(400, 'validation_failed');
    try {
      res.json({
        results: await venueSearch.search(parsed.data.q),
        attribution: '© OpenStreetMap contributors',
      });
    } catch (error) {
      console.warn(`Venue search unavailable (${error?.name ?? 'error'}).`);
      throw new HttpError(503, 'venue_search_unavailable');
    }
  });
  return router;
}
