// FB-03: OpenStreetMap venue search follows the Nominatim usage policy (one request per
// second for the whole app, identifying User-Agent, caching) and maps results safely.
import { describe, expect, it, vi } from 'vitest';
import { createVenueSearch } from './venue-search.js';
import { MEMBER_PERMISSIONS } from '../authz/permissions.js';
import { EVENT_CATEGORIES } from '../events/categories.js';
import { MEMBER_PERMISSIONS as MIGRATION_PERMISSIONS } from '../../migrations/20261115000013_access_model_activity_log.js';
import { EVENT_CATEGORIES as MIGRATION_CATEGORIES } from '../../migrations/20261115000014_profiles_media_presentation.js';

const result = (overrides = {}) => ({
  osm_type: 'node',
  osm_id: 12345,
  name: 'Synthetic Hall',
  display_name: 'Synthetic Hall, Synthetic Road, Nairobi, Kenya',
  lat: '-1.2863891',
  lon: '36.8172449',
  ...overrides,
});

const okFetch = (body) => vi.fn(async () => ({ ok: true, status: 200, json: async () => body }));

describe('venue search (FB-03)', () => {
  it('maps Nominatim results to name, address, rounded coordinates and an OSM reference', async () => {
    const fetchImpl = okFetch([result(), result({ osm_type: 'way', osm_id: 9, name: '' })]);
    const search = createVenueSearch({ fetchImpl, baseUrl: 'https://nominatim.example' });
    const results = await search.search('synthetic hall');
    expect(results).toEqual([
      {
        name: 'Synthetic Hall',
        address: 'Synthetic Hall, Synthetic Road, Nairobi, Kenya',
        lat: -1.286389,
        lon: 36.817245,
        osmRef: 'N12345',
      },
      expect.objectContaining({ name: 'Synthetic Hall', osmRef: 'W9' }),
    ]);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(String(url)).toContain('format=jsonv2');
    expect(String(url)).toContain('countrycodes=ke');
    expect(init.headers['User-Agent']).toMatch(/^EventOS\//);
  });

  it('drops malformed results and caches repeated searches', async () => {
    const fetchImpl = okFetch([result({ osm_type: 'unknown' }), result({ lat: null })]);
    const search = createVenueSearch({ fetchImpl });
    expect(await search.search('Hall')).toEqual([]);
    expect(await search.search('hall')).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('spaces requests at least one second apart across the whole application', async () => {
    const times = [];
    const fetchImpl = vi.fn(async () => {
      times.push(Date.now());
      return { ok: true, json: async () => [] };
    });
    const search = createVenueSearch({ fetchImpl });
    await Promise.all([search.search('one'), search.search('two'), search.search('three')]);
    expect(times).toHaveLength(3);
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(1_000);
    expect(times[2] - times[1]).toBeGreaterThanOrEqual(1_000);
  }, 10_000);

  it('reports upstream failures as errors (the route answers 503)', async () => {
    const search = createVenueSearch({
      fetchImpl: vi.fn(async () => ({ ok: false, status: 429 })),
    });
    await expect(search.search('anything')).rejects.toThrow(/429/);
  });
});

describe('lists frozen in migrations', () => {
  it('match the application constants', () => {
    expect([...MEMBER_PERMISSIONS]).toEqual(MIGRATION_PERMISSIONS);
    expect([...EVENT_CATEGORIES]).toEqual(MIGRATION_CATEGORIES);
  });
});
