// Attendance forecasts (Stage 13; AN-01, AN-04, AN-05, AN-06, D1-D5, U1-U8, M1).
//
// - Ownership: every event id comes from requireEventOrganiser (req.event.id); training events
//   are chosen here from the SAME organiser's completed events with the SAME real/synthetic
//   flag, starting before this event. The browser never supplies event ids.
// - Generation (U4): only when the organiser opens a Published event's analytics page, only if
//   the inputs changed (SHA-256 fingerprint), and at most once per 60 seconds per event. Python
//   is called before any transaction opens; the insert then takes the per-event advisory lock
//   and (through migration 011's trigger) the event row lock. Lock order: advisory, then row.
// - Freeze (U5): no forecast after the start or after the first check-in (enforced again by
//   the database). The frozen forecast is the latest one made before the start.
// - Forecast vs actual: written once, when the event is marked Completed, and only if a frozen
//   forecast exists. Nothing is ever fabricated (U8).
// - Python only ever receives event ids; it never sees personal or payment data.
import { createHash } from 'node:crypto';
import { ForecastUnavailable } from './client.js';

export const FORECAST_CODE_VERSION = 'stage13-forecast-v1';
export const GENERATION_INTERVAL_MS = 60_000;
export const MAX_TRAINING_EVENTS = 200;

const UNIQUE_VIOLATION = '23505';
const CHECK_VIOLATION = '23514';
const LOCK_NOT_AVAILABLE = '55P03';

// The per-event advisory lock taken before any report write (and before the event row lock).
export const lockEventReports = (trx, eventId) =>
  trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [eventId]);

const toInt = (value) => Number(value ?? 0);

const forecastDto = (row) => {
  if (!row) return null;
  const m = row.metrics;
  return {
    id: row.id,
    generatedAt: new Date(row.generated_at).toISOString(),
    modelVersion: row.model_version,
    method: m.method,
    training: m.training,
    inputs: m.inputs,
    expectedAttendance: m.expectedAttendance,
    expectedRate: m.expectedRate,
    expectedNoShowRate: m.expectedNoShowRate,
    range: m.range,
    validation: m.validation,
    explanation: m.explanation,
    warnings: m.warnings,
  };
};

const comparisonDto = (row) => {
  if (!row) return null;
  const { forecastReportId, ...rest } = row.metrics;
  return {
    id: row.id,
    forecastReportId,
    generatedAt: new Date(row.generated_at).toISOString(),
    ...rest,
  };
};

export function createForecastService({ db, client = null, now = () => new Date() }) {
  const loadEvent = (conn, eventId) =>
    conn('events')
      .where({ id: eventId })
      .first('id', 'organiser_id', 'status', 'starts_at', 'capacity', 'is_synthetic');

  const hasCheckIns = async (conn, eventId) =>
    Boolean(await conn('analytics_check_ins').where({ event_id: eventId }).first('id'));

  const isFrozen = async (conn, event) =>
    event.status !== 'published' ||
    now().getTime() >= new Date(event.starts_at).getTime() ||
    (await hasCheckIns(conn, event.id));

  // D3: the organiser's own completed events, same real/synthetic flag, earlier start.
  const trainingEventIds = async (conn, event) =>
    (
      await conn('events')
        .where({
          organiser_id: event.organiser_id,
          status: 'completed',
          is_synthetic: event.is_synthetic,
        })
        .where('starts_at', '<', event.starts_at)
        .whereNot({ id: event.id })
        .orderBy([{ column: 'starts_at', order: 'desc' }, 'id'])
        .limit(MAX_TRAINING_EVENTS)
        .select('id')
    ).map((row) => row.id);

  // Everything the forecast depends on, summarised; read from the analytics views.
  async function fingerprint(conn, event, ids) {
    const tickets = await conn('analytics_tickets')
      .where({ event_id: event.id })
      .whereNot({ status: 'cancelled' })
      .select('ticket_type_id', 'order_kind')
      .count({ n: '*' })
      .groupBy('ticket_type_id', 'order_kind')
      .orderBy(['ticket_type_id', 'order_kind']);
    const summary = ids.length
      ? await conn('analytics_events as e')
          .whereIn('e.id', ids)
          .select(
            'e.id',
            'e.status',
            'e.starts_at',
            conn.raw('(SELECT count(*) FROM analytics_tickets t WHERE t.event_id = e.id) AS t'),
            conn.raw(
              "(SELECT count(*) FROM analytics_tickets t WHERE t.event_id = e.id AND t.status = 'cancelled') AS x",
            ),
            conn.raw('(SELECT count(*) FROM analytics_check_ins c WHERE c.event_id = e.id) AS c'),
            conn.raw(
              '(SELECT count(*) FROM analytics_scan_attempts s WHERE s.event_id = e.id) AS s',
            ),
          )
          .orderBy('e.id')
      : [];
    const canonical = JSON.stringify({
      version: FORECAST_CODE_VERSION,
      event: [
        event.id,
        new Date(event.starts_at).toISOString(),
        event.capacity,
        event.is_synthetic,
      ],
      tickets: tickets.map((r) => [r.ticket_type_id, r.order_kind, toInt(r.n)]),
      training: summary.map((r) => [
        r.id,
        r.status,
        new Date(r.starts_at).toISOString(),
        toInt(r.t),
        toInt(r.x),
        toInt(r.c),
        toInt(r.s),
      ]),
    });
    return createHash('sha256').update(canonical).digest('hex');
  }

  const latest = (conn, eventId, stage) =>
    conn('analytics_reports')
      .where({ event_id: eventId, stage })
      .orderBy([
        { column: 'generated_at', order: 'desc' },
        { column: 'id', order: 'desc' },
      ])
      .first();

  // The frozen forecast: the latest one made before the event's (current) start time.
  const frozenForecast = (conn, event) =>
    conn('analytics_reports')
      .where({ event_id: event.id, stage: 'pre_event' })
      .where('generated_at', '<', event.starts_at)
      .orderBy([
        { column: 'generated_at', order: 'desc' },
        { column: 'id', order: 'desc' },
      ])
      .first();

  async function view(eventId) {
    const conn = db();
    const event = await loadEvent(conn, eventId);
    const frozen = await isFrozen(conn, event);
    const forecast = frozen
      ? await frozenForecast(conn, event)
      : await latest(conn, eventId, 'pre_event');
    return {
      eligible: event.status === 'published' && !frozen,
      frozen,
      forecast: forecastDto(forecast),
      comparison: comparisonDto(await latest(conn, eventId, 'post_event')),
      available: client !== null,
    };
  }

  // Generate a forecast if needed. Returns { generation, reason? }.
  async function generate(eventId) {
    const conn = db();
    const event = await loadEvent(conn, eventId);
    if (await isFrozen(conn, event)) return { generation: 'frozen' };

    const ids = await trainingEventIds(conn, event);
    const inputFingerprint = await fingerprint(conn, event, ids);
    const previous = await latest(conn, eventId, 'pre_event');
    if (previous?.metrics.inputFingerprint === inputFingerprint) return { generation: 'current' };
    if (
      previous &&
      now().getTime() - new Date(previous.generated_at).getTime() < GENERATION_INTERVAL_MS
    ) {
      return { generation: 'throttled' };
    }
    if (!client) return { generation: 'unavailable', reason: 'not_configured' };

    let result;
    try {
      result = await client.forecast({ eventId, trainingEventIds: ids });
    } catch (error) {
      if (!(error instanceof ForecastUnavailable)) throw error;
      if (error.reason === 'event_not_forecastable') return { generation: 'frozen' };
      console.warn(`Forecast unavailable (${error.reason}).`);
      return { generation: 'unavailable', reason: error.reason };
    }

    const forecast = { ...result };
    delete forecast.eventId;
    try {
      return await conn.transaction(async (trx) => {
        await trx.raw("SET LOCAL lock_timeout = '5s'");
        await lockEventReports(trx, eventId);
        // Re-check under the lock: a simultaneous request may have stored a forecast while
        // this one waited for the service (U4: at most one stored forecast a minute).
        const stored = await latest(trx, eventId, 'pre_event');
        if (stored?.metrics.inputFingerprint === inputFingerprint) return { generation: 'current' };
        if (
          stored &&
          now().getTime() - new Date(stored.generated_at).getTime() < GENERATION_INTERVAL_MS
        ) {
          return { generation: 'throttled' };
        }
        await trx('analytics_reports').insert({
          event_id: eventId,
          stage: 'pre_event',
          metrics: { ...forecast, inputFingerprint, codeVersion: FORECAST_CODE_VERSION },
          model_version: forecast.modelVersion,
          is_synthetic: event.is_synthetic,
        });
        return { generation: 'created' };
      });
    } catch (error) {
      if (error?.code === UNIQUE_VIOLATION) return { generation: 'current' };
      if (error?.code === CHECK_VIOLATION) return { generation: 'frozen' };
      if (error?.code === LOCK_NOT_AVAILABLE) return { generation: 'unavailable', reason: 'busy' };
      throw error;
    }
  }

  // Inside the "mark as Completed" transaction, after the status update. The caller has
  // already taken lockEventReports (before the event row lock). Writes nothing when no frozen
  // forecast exists. A failure here never blocks completing the event (savepoint).
  async function recordPostEvent(trx, eventId) {
    const event = await loadEvent(trx, eventId);
    const forecastRow = await frozenForecast(trx, event);
    if (!forecastRow) return null;
    const forecast = forecastRow.metrics;
    const [{ n: checkedIn }] = await trx('analytics_check_ins')
      .where({ event_id: eventId })
      .count({ n: '*' });
    const [{ n: validTickets }] = await trx('analytics_tickets')
      .where({ event_id: eventId })
      .whereNot({ status: 'cancelled' })
      .count({ n: '*' });
    const [{ n: lateTickets }] = await trx('analytics_tickets')
      .where({ event_id: eventId })
      .where('issued_at', '>', forecastRow.generated_at)
      .count({ n: '*' });
    const actual = toInt(checkedIn);
    const error = forecast.expectedAttendance - actual;
    const metrics = {
      forecastReportId: forecastRow.id,
      forecastGeneratedAt: new Date(forecastRow.generated_at).toISOString(),
      forecast: {
        expectedAttendance: forecast.expectedAttendance,
        range: forecast.range,
        method: forecast.method,
        modelVersion: forecastRow.model_version,
        trainingSource: forecast.training.source,
        trainingEvents: forecast.training.events,
      },
      actual: { checkedIn: actual, validTickets: toInt(validTickets) },
      error,
      absoluteError: Math.abs(error),
      percentageError: actual > 0 ? Math.round((Math.abs(error) / actual) * 10_000) / 10_000 : null,
      withinRange: forecast.range
        ? actual >= forecast.range.low && actual <= forecast.range.high
        : null,
      ticketsIssuedAfterForecast: toInt(lateTickets),
    };
    try {
      await trx.transaction((sp) =>
        sp('analytics_reports').insert({
          event_id: eventId,
          stage: 'post_event',
          metrics,
          model_version: forecastRow.model_version,
          is_synthetic: event.is_synthetic,
        }),
      );
    } catch (insertError) {
      console.warn(`Post-event report not stored (${insertError?.code ?? 'error'}).`);
      return null;
    }
    return metrics;
  }

  // Forecast accuracy across the given (already authorised) events: real and synthetic events
  // are never mixed, and own-history forecasts are kept apart from simulated-data fallbacks.
  async function accuracy(eventIds) {
    const empty = () => ({});
    const groups = { real: empty(), synthetic: empty() };
    if (eventIds.length === 0) return groups;
    const rows = await db()('analytics_reports')
      .whereIn('event_id', eventIds)
      .where({ stage: 'post_event' })
      .select('is_synthetic', 'metrics');
    const buckets = new Map();
    for (const { is_synthetic: synthetic, metrics } of rows) {
      const key = `${synthetic ? 'synthetic' : 'real'}:${metrics.forecast.trainingSource}`;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(metrics);
    }
    for (const [key, list] of buckets) {
      const [group, source] = key.split(':');
      const totalActual = list.reduce((s, m) => s + m.actual.checkedIn, 0);
      const totalAbs = list.reduce((s, m) => s + m.absoluteError, 0);
      const ranged = list.filter((m) => m.withinRange !== null);
      groups[group][source] = {
        events: list.length,
        mae: Math.round((totalAbs / list.length) * 100) / 100,
        wape: totalActual > 0 ? Math.round((totalAbs / totalActual) * 10_000) / 10_000 : null,
        bias: Math.round((list.reduce((s, m) => s + m.error, 0) / list.length) * 100) / 100,
        rangeEvents: ranged.length,
        withinRange: ranged.filter((m) => m.withinRange).length,
      };
    }
    return groups;
  }

  return Object.freeze({ view, generate, recordPostEvent, accuracy });
}
