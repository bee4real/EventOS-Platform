// Stage 13: analytics configuration and the HTTP client to the Python service (ARC-08).
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createAnalyticsClient, ForecastUnavailable } from './client.js';
import { AnalyticsConfigError, loadAnalyticsConfig } from './config.js';

const TOKEN = 'synthetic-test-token-0123456789abcdefghijklmnop';
const env = (overrides = {}) => ({
  ANALYTICS_URL: 'http://127.0.0.1:8000/',
  ANALYTICS_SERVICE_TOKEN: TOKEN,
  ...overrides,
});

describe('loadAnalyticsConfig', () => {
  it('accepts a URL and a long token, and keeps the token out of serialised output', () => {
    const config = loadAnalyticsConfig(env());
    expect(config.url).toBe('http://127.0.0.1:8000');
    expect(config.token).toBe(TOKEN);
    expect(JSON.stringify(config)).not.toContain(TOKEN);
    expect(Object.keys(config)).toEqual(['url']);
  });

  it.each([
    [{ ANALYTICS_URL: '' }, 'ANALYTICS_URL is missing'],
    [{ ANALYTICS_URL: 'ftp://x' }, 'http:// or https://'],
    [{ ANALYTICS_SERVICE_TOKEN: undefined }, 'ANALYTICS_SERVICE_TOKEN is missing'],
    [{ ANALYTICS_SERVICE_TOKEN: '<shared-secret-between-backend-and-analytics>' }, 'placeholder'],
    [{ ANALYTICS_SERVICE_TOKEN: 'too-short' }, 'at least 32'],
  ])('refuses %o without echoing values', (overrides, message) => {
    let error;
    try {
      loadAnalyticsConfig(env(overrides));
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(AnalyticsConfigError);
    expect(error.message).toContain(message);
    expect(error.message).not.toContain('too-short');
  });
});

const eventId = randomUUID();
const reply = (overrides = {}) => ({
  eventId,
  modelVersion: 'baseline-rate-v1',
  method: 'baseline',
  training: { source: 'own_real', events: 4, excluded: { cancelled: 1 } },
  inputs: {
    validTickets: 100,
    paid: 80,
    free: 20,
    complimentary: 0,
    capacity: 200,
    weekend: false,
    evening: true,
  },
  expectedAttendance: 78,
  expectedRate: 0.78,
  expectedNoShowRate: 0.22,
  range: null,
  validation: {
    scheme: 'time_ordered_event_level',
    outOfSampleEvents: 1,
    baselineMae: 3.5,
    ridgeMae: null,
    ridgeRequiredImprovement: 0.05,
    chosen: 'baseline',
  },
  explanation: { kind: 'historical_rate', historicalRate: 0.78, events: 4 },
  warnings: ['range_unavailable'],
  ...overrides,
});

const respond = (status, body) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe('createAnalyticsClient', () => {
  const config = loadAnalyticsConfig(env());

  it('sends only event ids and the token, and returns a validated reply', async () => {
    const fetchImpl = respond(200, reply());
    const training = [randomUUID(), randomUUID()];
    const result = await createAnalyticsClient(config, { fetchImpl }).forecast({
      eventId,
      trainingEventIds: training,
    });
    expect(result.expectedAttendance).toBe(78);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:8000/v1/forecasts');
    expect(init.headers['X-Analytics-Token']).toBe(TOKEN);
    expect(JSON.parse(init.body)).toEqual({ eventId, trainingEventIds: training });
  });

  it.each([
    [409, { error: 'event_not_forecastable' }, 'event_not_forecastable'],
    [401, { error: 'unauthorised' }, 'service_401'],
    [503, { error: 'database_unavailable' }, 'service_503'],
    [200, reply({ expectedRate: 1.5 }), 'invalid_reply'],
    [200, reply({ eventId: randomUUID() }), 'invalid_reply'],
    [200, { ...reply(), attendeeEmail: 'x@example.test' }, 'invalid_reply'],
  ])('maps HTTP %s to ForecastUnavailable(%s)', async (status, body, reason) => {
    const client = createAnalyticsClient(config, { fetchImpl: respond(status, body) });
    await expect(client.forecast({ eventId, trainingEventIds: [] })).rejects.toMatchObject({
      name: 'ForecastUnavailable',
      reason,
    });
  });

  it('times out instead of waiting forever, and reports an unreachable service', async () => {
    const hang = vi.fn(
      (_url, init) =>
        new Promise((_resolve, reject) =>
          init.signal.addEventListener('abort', () => reject(init.signal.reason)),
        ),
    );
    await expect(
      createAnalyticsClient(config, { fetchImpl: hang, timeoutMs: 20 }).forecast({
        eventId,
        trainingEventIds: [],
      }),
    ).rejects.toMatchObject({ reason: 'timeout' });
    const refused = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    await expect(
      createAnalyticsClient(config, { fetchImpl: refused }).forecast({
        eventId,
        trainingEventIds: [],
      }),
    ).rejects.toBeInstanceOf(ForecastUnavailable);
  });
});
