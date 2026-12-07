// Organiser analytics (Stage 12: FR-11, FR-12 measured figures, FR-13, FR-14; AN-02 to AN-04).
// Descriptive figures are calculated in PostgreSQL, through Express (Stage 12 D1).
//
// Data access: every figure is read from the analytics_* views of migration 006, the same
// narrow surface the read-only analytics role sees (no QR tokens, names, emails, phones or
// payment records). The only base-table read is the ownership lookup on `events`, scoped by
// the signed-in organiser's id from the session; the browser never supplies event ids. A
// single event's report is reached only through requireEventOrganiser (404 otherwise).
//
// Each report runs in one READ ONLY, REPEATABLE READ transaction, so all of its figures come
// from the same snapshot even while check-ins are arriving.
import {
  KIND,
  attendanceFigures,
  emptyKinds,
  fillSeries,
  findPeak,
  mean,
  rate,
  sumKinds,
  toInt,
} from './analytics.metrics.js';

export const TIME_ZONE = 'Africa/Nairobi';

// Interval start for a check-in time. Intervals are aligned to Nairobi clock time (a fixed
// +03:00 origin; Nairobi has no daylight saving), so 15-minute intervals start at :00, :15...
// in Nairobi. Bindings: interval minutes, then the timestamp column (identifier).
export const BUCKET_SQL =
  "date_bin(make_interval(mins => ?::int), ??, timestamptz '2000-01-01 00:00:00+03')";

// An organiser's overview covers at most this many events (newest first).
export const OVERVIEW_EVENT_LIMIT = 500;

const readSnapshot = (knex, work) =>
  knex.transaction(async (trx) => {
    await trx.raw('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    return work(trx);
  });

const toIso = (value) => (value ? new Date(value).toISOString() : null);

const eventDto = (row) => ({
  id: row.id,
  title: row.title,
  venue: row.venue,
  startsAt: toIso(row.starts_at),
  endsAt: toIso(row.ends_at),
  capacity: row.capacity,
  status: row.status,
  isSynthetic: row.is_synthetic,
});

const EVENT_COLUMNS = [
  'id',
  'title',
  'venue',
  'starts_at',
  'ends_at',
  'capacity',
  'status',
  'is_synthetic',
];

// Valid (status valid or checked_in) and cancelled ticket counts by kind, keyed by `key`.
function ticketTotals(rows, key) {
  const totals = new Map();
  for (const row of rows) {
    const id = row[key];
    if (!totals.has(id)) totals.set(id, { valid: emptyKinds(), cancelled: 0 });
    const entry = totals.get(id);
    const n = toInt(row.n);
    // FB-12: an upgraded original was replaced by its upgraded ticket; counting both would
    // count one person twice.
    if (row.status === 'upgraded') continue;
    if (row.status === 'cancelled') entry.cancelled += n;
    else entry.valid[KIND[row.order_kind]] += n;
  }
  return totals;
}

const ticketSummary = (entry = { valid: emptyKinds(), cancelled: 0 }) => ({
  valid: sumKinds(entry.valid),
  sold: entry.valid.paid,
  free: entry.valid.free,
  complimentary: entry.valid.complimentary,
  cancelled: entry.cancelled,
});

export function createAnalyticsService({ db }) {
  // One event's report. `eventId` must come from requireEventOrganiser (req.event.id).
  async function eventReport(eventId, { intervalMinutes }) {
    return readSnapshot(db(), async (trx) => {
      const event = await trx('analytics_events')
        .where({ id: eventId })
        .first(...EVENT_COLUMNS);
      if (!event) return null;

      const types = await trx('analytics_ticket_types')
        .where({ event_id: eventId })
        .select(
          'id',
          'name',
          'price_kes',
          'is_public',
          'quantity_total',
          'quantity_issued',
          'quantity_reserved',
        )
        .orderBy([{ column: 'price_kes', order: 'desc' }, 'name']);

      const ticketRows = await trx('analytics_tickets')
        .where({ event_id: eventId })
        .select('ticket_type_id', 'order_kind', 'status')
        .count({ n: '*' })
        .groupBy('ticket_type_id', 'order_kind', 'status');

      // Revenue: confirmed paid orders only (counted per order, so a duplicate charge on the
      // same order never adds revenue; PAY-12). Free and complimentary orders are excluded.
      const revenueRows = await trx('analytics_event_revenue')
        .where({ event_id: eventId })
        .select('ticket_type_id', 'paid_orders', 'revenue_kes');

      // FB-16: cash recorded by gate staff — reported separately, never as confirmed revenue.
      const cashRows = await trx('analytics_event_cash')
        .where({ event_id: eventId })
        .select('ticket_type_id', 'cash_orders', 'cash_tickets', 'cash_kes');

      const waivedRows = await trx('analytics_orders')
        .where({ event_id: eventId, kind: 'complimentary', status: 'confirmed' })
        .select('ticket_type_id')
        .sum({ waived: 'waived_kes' })
        .groupBy('ticket_type_id');

      // Attendance comes from actual check-in records (never from ticket counts or forecasts).
      const checkInRows = await trx('analytics_check_ins as c')
        .join('analytics_tickets as t', function joinTicket() {
          this.on('t.id', 'c.ticket_id').andOn('t.event_id', 'c.event_id');
        })
        .where('c.event_id', eventId)
        .select('t.ticket_type_id', 't.order_kind')
        .count({ n: '*' })
        .groupBy('t.ticket_type_id', 't.order_kind');

      const span = await trx('analytics_check_ins')
        .where({ event_id: eventId })
        .min({ first: 'checked_in_at' })
        .max({ last: 'checked_in_at' })
        .first();

      const bucketRows = await trx('analytics_check_ins')
        .where({ event_id: eventId })
        .select(
          trx.raw(`${BUCKET_SQL} AS bucket`, [intervalMinutes, 'checked_in_at']),
          'entrance_label',
        )
        .count({ n: '*' })
        .groupBy('bucket', 'entrance_label')
        .orderBy('bucket');

      const hourRows = await trx('analytics_check_ins')
        .where({ event_id: eventId })
        .select(trx.raw(`${BUCKET_SQL} AS bucket`, [60, 'checked_in_at']))
        .count({ n: '*' })
        .groupBy('bucket');

      const rejectedRows = await trx('analytics_scan_attempts')
        .where({ event_id: eventId })
        .whereNot({ outcome: 'accepted' })
        .select('outcome')
        .count({ n: '*' })
        .groupBy('outcome')
        .orderBy('outcome');

      return buildEventReport({
        event,
        types,
        ticketRows,
        revenueRows,
        cashRows,
        waivedRows,
        checkInRows,
        span,
        bucketRows,
        hourRows,
        rejectedRows,
        intervalMinutes,
      });
    });
  }

  // The organiser's events (never drafts), optionally limited to a start-date range in
  // Nairobi time. Event ids come from the session's organiser id, never from the request.
  async function overview(organiserId, { from, to } = {}) {
    return readSnapshot(db(), async (trx) => {
      const owned = trx('events')
        .where({ organiser_id: organiserId })
        .whereNot({ status: 'draft' })
        .select('id')
        .orderBy([{ column: 'starts_at', order: 'desc' }, 'id'])
        .limit(OVERVIEW_EVENT_LIMIT + 1);
      if (from)
        owned.whereRaw('starts_at >= (?::date)::timestamp AT TIME ZONE ?', [from, TIME_ZONE]);
      if (to)
        owned.whereRaw('starts_at < (?::date + 1)::timestamp AT TIME ZONE ?', [to, TIME_ZONE]);
      const ownedIds = (await owned).map((row) => row.id);
      const truncated = ownedIds.length > OVERVIEW_EVENT_LIMIT;
      const ids = ownedIds.slice(0, OVERVIEW_EVENT_LIMIT);
      if (ids.length === 0) return buildOverview({ events: [], truncated: false });

      const events = await trx('analytics_events')
        .whereIn('id', ids)
        .select(...EVENT_COLUMNS)
        .orderBy([{ column: 'starts_at', order: 'desc' }, 'id']);
      const ticketRows = await trx('analytics_tickets')
        .whereIn('event_id', ids)
        .select('event_id', 'order_kind', 'status')
        .count({ n: '*' })
        .groupBy('event_id', 'order_kind', 'status');
      const revenueRows = await trx('analytics_event_revenue')
        .whereIn('event_id', ids)
        .select('event_id')
        .sum({ revenue: 'revenue_kes' })
        .groupBy('event_id');
      const waivedRows = await trx('analytics_orders')
        .whereIn('event_id', ids)
        .where({ kind: 'complimentary', status: 'confirmed' })
        .select('event_id')
        .sum({ waived: 'waived_kes' })
        .groupBy('event_id');
      const checkInRows = await trx('analytics_check_ins')
        .whereIn('event_id', ids)
        .select('event_id')
        .count({ n: '*' })
        .groupBy('event_id');

      const tickets = ticketTotals(ticketRows, 'event_id');
      const revenue = new Map(revenueRows.map((r) => [r.event_id, toInt(r.revenue)]));
      const waived = new Map(waivedRows.map((r) => [r.event_id, toInt(r.waived)]));
      const checkedIn = new Map(checkInRows.map((r) => [r.event_id, toInt(r.n)]));

      return buildOverview({
        truncated,
        events: events.map((row) => {
          const summary = ticketSummary(tickets.get(row.id));
          return {
            ...eventDto(row),
            tickets: summary,
            capacityUsed: rate(summary.valid, row.capacity),
            ...attendanceFigures({
              valid: summary.valid,
              checkedIn: checkedIn.get(row.id) ?? 0,
              completed: row.status === 'completed',
            }),
            grossKes: revenue.get(row.id) ?? 0,
            complimentaryValueKes: waived.get(row.id) ?? 0,
          };
        }),
      });
    });
  }

  // The organiser dashboard's summary of the last 30 days (rolling, up to `now`): events
  // created, tickets issued (every kind: paid, free, complimentary, gate) and gross revenue
  // with the same definition as the reports (confirmed paid orders only, by confirmation
  // time; gate cash, free and complimentary orders excluded).
  async function pastMonth(organiserId, now = new Date()) {
    const since = new Date(now.getTime() - PAST_MONTH_DAYS * 24 * 60 * 60 * 1000);
    return readSnapshot(db(), async (trx) => {
      const owned = trx('events').where({ organiser_id: organiserId }).select('id');
      const [events] = await trx('events')
        .where({ organiser_id: organiserId })
        .where('created_at', '>=', since)
        .count({ n: '*' });
      const [tickets] = await trx('tickets')
        .whereIn('event_id', owned)
        .where('issued_at', '>=', since)
        .count({ n: '*' });
      const [revenue] = await trx('orders')
        .whereIn('event_id', owned)
        .where({ kind: 'purchase', status: 'confirmed' })
        .where('total_kes', '>', 0)
        .where('confirmed_at', '>=', since)
        .sum({ kes: 'total_kes' });
      return {
        from: since.toISOString(),
        to: now.toISOString(),
        eventsCreated: toInt(events.n),
        ticketsIssued: toInt(tickets.n),
        grossRevenueKes: toInt(revenue.kes),
      };
    });
  }

  return { eventReport, overview, pastMonth };
}

const PAST_MONTH_DAYS = 30;

function buildEventReport(data) {
  const { event, types, intervalMinutes } = data;
  const tickets = ticketTotals(data.ticketRows, 'ticket_type_id');
  const revenue = new Map(
    data.revenueRows.map((r) => [
      r.ticket_type_id,
      { kes: toInt(r.revenue_kes), orders: toInt(r.paid_orders) },
    ]),
  );
  const waived = new Map(data.waivedRows.map((r) => [r.ticket_type_id, toInt(r.waived)]));
  const cash = new Map(
    (data.cashRows ?? []).map((r) => [
      r.ticket_type_id,
      { kes: toInt(r.cash_kes), tickets: toInt(r.cash_tickets) },
    ]),
  );

  const checkedInByType = new Map();
  const checkedInByKind = emptyKinds();
  for (const row of data.checkInRows) {
    const n = toInt(row.n);
    checkedInByType.set(row.ticket_type_id, (checkedInByType.get(row.ticket_type_id) ?? 0) + n);
    checkedInByKind[KIND[row.order_kind]] += n;
  }

  const ticketTypes = types.map((type) => {
    const summary = ticketSummary(tickets.get(type.id));
    return {
      id: type.id,
      name: type.name,
      priceKes: type.price_kes,
      isPublic: type.is_public,
      quantityTotal: type.quantity_total,
      ...summary,
      heldInCheckout: type.quantity_reserved,
      remaining: Math.max(type.quantity_total - type.quantity_issued - type.quantity_reserved, 0),
      checkedIn: checkedInByType.get(type.id) ?? 0,
      revenueKes: revenue.get(type.id)?.kes ?? 0,
      paidOrders: revenue.get(type.id)?.orders ?? 0,
      complimentaryValueKes: waived.get(type.id) ?? 0,
      cashRecordedKes: cash.get(type.id)?.kes ?? 0,
      cashTickets: cash.get(type.id)?.tickets ?? 0,
    };
  });

  const validByKind = emptyKinds();
  for (const entry of tickets.values()) {
    for (const kind of Object.keys(validByKind)) validByKind[kind] += entry.valid[kind];
  }
  const total = (field) => ticketTypes.reduce((sum, type) => sum + type[field], 0);
  const valid = sumKinds(validByKind);
  const checkedIn = sumKinds(checkedInByKind);
  const completed = event.status === 'completed';

  // Arrival intervals, with per-entrance counts aligned to the overall series (arrays, not
  // objects keyed by label: labels are free text typed by gate staff).
  const entranceLabels = [...new Set(data.bucketRows.map((r) => r.entrance_label))].sort((a, b) =>
    a.localeCompare(b),
  );
  const perEntrance = new Map(entranceLabels.map((label) => [label, new Map()]));
  for (const row of data.bucketRows) {
    perEntrance.get(row.entrance_label).set(new Date(row.bucket).getTime(), toInt(row.n));
  }
  const { series, sparse } = fillSeries(
    data.bucketRows.map((r) => ({ bucket: r.bucket, count: toInt(r.n) })),
    intervalMinutes,
  );
  const hourly = fillSeries(
    data.hourRows.map((r) => ({ bucket: r.bucket, count: toInt(r.n) })),
    60,
  );

  const entrances = entranceLabels.map((label) => {
    const counts = perEntrance.get(label);
    const points = series.map((p) => ({ ...p, count: counts.get(Date.parse(p.start)) ?? 0 }));
    const entranceTotal = [...counts.values()].reduce((a, b) => a + b, 0);
    return {
      label,
      total: entranceTotal,
      share: rate(entranceTotal, checkedIn),
      peak: findPeak(points),
    };
  });

  const rejected = data.rejectedRows.map((r) => ({ outcome: r.outcome, count: toInt(r.n) }));

  return {
    event: eventDto(event),
    tickets: {
      valid,
      sold: validByKind.paid,
      free: validByKind.free,
      complimentary: validByKind.complimentary,
      cancelled: total('cancelled'),
      heldInCheckout: total('heldInCheckout'),
      capacityUsed: rate(valid, event.capacity),
    },
    revenue: {
      grossKes: total('revenueKes'),
      paidOrders: total('paidOrders'),
      complimentaryValueKes: total('complimentaryValueKes'),
      // Recorded by gate staff; not verified by EventOS and not part of grossKes.
      cashRecordedKes: total('cashRecordedKes'),
    },
    ticketTypes,
    attendance: {
      ...attendanceFigures({ valid, checkedIn, completed }),
      byKind: Object.fromEntries(
        Object.keys(validByKind).map((kind) => [
          kind,
          {
            valid: validByKind[kind],
            checkedIn: checkedInByKind[kind],
            attendanceRate: rate(checkedInByKind[kind], validByKind[kind]),
          },
        ]),
      ),
    },
    arrivals: {
      intervalMinutes,
      firstCheckInAt: toIso(data.span?.first),
      lastCheckInAt: toIso(data.span?.last),
      sparse,
      series: series.map((p) => ({
        ...p,
        byEntrance: entranceLabels.map(
          (label) => perEntrance.get(label).get(Date.parse(p.start)) ?? 0,
        ),
      })),
      peak: findPeak(series),
      peakHour: findPeak(hourly.series),
    },
    entrances,
    rejectedScans: { total: rejected.reduce((sum, r) => sum + r.count, 0), byOutcome: rejected },
  };
}

// Totals are kept separate for real and synthetic events (AN-06) and never mixed. Averages
// cover Completed events with tickets only (cancelled events are listed, not averaged).
function buildOverview({ events, truncated }) {
  const group = (synthetic) => {
    const list = events.filter((e) => e.isSynthetic === synthetic);
    const completed = list.filter((e) => e.status === 'completed');
    const sum = (pick) => list.reduce((total, e) => total + pick(e), 0);
    return {
      events: list.length,
      completedEvents: completed.length,
      cancelledEvents: list.filter((e) => e.status === 'cancelled').length,
      validTickets: sum((e) => e.tickets.valid),
      soldTickets: sum((e) => e.tickets.sold),
      freeTickets: sum((e) => e.tickets.free),
      complimentaryTickets: sum((e) => e.tickets.complimentary),
      checkedIn: sum((e) => e.checkedIn),
      grossKes: sum((e) => e.grossKes),
      complimentaryValueKes: sum((e) => e.complimentaryValueKes),
      averageAttendanceRate: mean(completed.map((e) => e.attendanceRate)),
      averageNoShowRate: mean(completed.map((e) => e.noShowRate)),
    };
  };
  return { events, totals: { real: group(false), synthetic: group(true) }, truncated };
}
