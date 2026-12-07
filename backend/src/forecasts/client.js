// HTTP client for the Python analytics service (ARC-08). Sends only event ids (UUIDs) and the
// shared token; the reply is validated with Zod before anything is stored. Never retries and
// never logs the token, the URL's secrets or response bodies.
import { z } from 'zod';

export const TIMEOUT_MS = 8000;

export class ForecastUnavailable extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'ForecastUnavailable';
    this.reason = reason;
  }
}

const rate = z.number().min(0).max(1);
const count = z.number().int().min(0);
const effect = z.strictObject({
  input: z.enum(['share_free', 'share_complimentary', 'weekend', 'evening', 'log_valid']),
  label: z.string().max(80),
  effect: z.number(),
});

// The service's reply (analytics/app/model.py forecast()).
export const forecastReplySchema = z.strictObject({
  eventId: z.uuid(),
  modelVersion: z.enum(['baseline-rate-v1', 'ridge-v1', 'prior-synthetic-v1']),
  method: z.enum(['baseline', 'ridge', 'synthetic_prior']),
  training: z.strictObject({
    source: z.enum(['own_real', 'own_synthetic', 'synthetic_prior']),
    events: count,
    // Only the reasons that occurred are listed (Zod 4: partialRecord for optional enum keys).
    excluded: z.partialRecord(
      z.enum(['cancelled', 'not_completed', 'no_check_in_data', 'no_tickets_at_start']),
      count,
    ),
  }),
  inputs: z.strictObject({
    validTickets: count,
    paid: count,
    free: count,
    complimentary: count,
    capacity: count,
    weekend: z.boolean(),
    evening: z.boolean(),
  }),
  expectedAttendance: count,
  expectedRate: rate.nullable(),
  expectedNoShowRate: rate.nullable(),
  range: z.strictObject({ level: z.literal(0.8), low: count, high: count }).nullable(),
  validation: z.strictObject({
    scheme: z.literal('time_ordered_event_level'),
    outOfSampleEvents: count,
    baselineMae: z.number().min(0).nullable(),
    ridgeMae: z.number().min(0).nullable(),
    ridgeRequiredImprovement: z.number(),
    chosen: z.enum(['baseline', 'ridge']),
  }),
  explanation: z
    .discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('regression'), effects: z.array(effect).max(5) }),
      z.strictObject({ kind: z.literal('historical_rate'), historicalRate: rate, events: count }),
    ])
    .nullable(),
  warnings: z.array(z.enum(['insufficient_history', 'range_unavailable', 'no_tickets_yet'])),
});

export function createAnalyticsClient(config, { fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
  return Object.freeze({
    async forecast({ eventId, trainingEventIds }) {
      let response;
      try {
        response = await fetchImpl(`${config.url}/v1/forecasts`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-Analytics-Token': config.token,
          },
          body: JSON.stringify({ eventId, trainingEventIds }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        throw new ForecastUnavailable(error?.name === 'TimeoutError' ? 'timeout' : 'unreachable');
      }
      if (response.status === 409) throw new ForecastUnavailable('event_not_forecastable');
      if (!response.ok) throw new ForecastUnavailable(`service_${response.status}`);
      let body;
      try {
        body = await response.json();
      } catch {
        throw new ForecastUnavailable('invalid_reply');
      }
      const parsed = forecastReplySchema.safeParse(body);
      if (!parsed.success || parsed.data.eventId !== eventId) {
        throw new ForecastUnavailable('invalid_reply');
      }
      return parsed.data;
    },
  });
}
