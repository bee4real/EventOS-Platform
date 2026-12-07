// FB-10 printable event report: header details, a safe file name and the financial
// reconciliation. Figures come from recorded payments and orders only. EventOS does not
// record refunds made outside it, and receives no Safaricom fee data: those lines are shown
// as "not recorded", never estimated. Pending payments, refund obligations, cash recorded by
// gate staff and the face value of complimentary tickets are kept apart from revenue.
import { HttpError } from '../http/errors.js';

const ORDINAL = (d) => {
  const rem100 = d % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${d}th`;
  return `${d}${{ 1: 'st', 2: 'nd', 3: 'rd' }[d % 10] ?? 'th'}`;
};

// Characters Windows, macOS and Linux refuse or treat specially in file names, control
// characters, and trailing dots/spaces are removed; length is bounded.
export function safeFileName(text) {
  return (
    text
      .replace(/[<>:"/\\|?*]/g, ' ')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[. ]+$/g, '')
      .slice(0, 150) || 'Event Report by EventOS'
  );
}

// "2026 October 14th, The Hive, The Alchemist, Event Report by EventOS" (Nairobi date).
export function reportFileName({ startsAt, title, venue }) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).formatToParts(startsAt);
  const get = (type) => parts.find((p) => p.type === type).value;
  const date = `${get('year')} ${get('month')} ${ORDINAL(Number(get('day')))}`;
  return safeFileName(`${date}, ${title}, ${venue}, Event Report by EventOS`);
}

const toInt = (v) => Number(v ?? 0);

export function createReportService({ db }) {
  return Object.freeze({
    async report(eventId) {
      const knex = db();
      const event = await knex('events as e')
        .join('users as u', 'u.id', 'e.organiser_id')
        .leftJoin('organiser_profiles as p', 'p.organiser_id', 'e.organiser_id')
        .where('e.id', eventId)
        .first(
          'e.title',
          'e.venue',
          'e.venue_address',
          'e.starts_at',
          'e.ends_at',
          'e.status',
          'e.is_synthetic',
          'u.full_name',
          'p.display_name',
        );
      if (!event) throw new HttpError(404, 'not_found');

      const [money] = (
        await knex.raw(
          `SELECT
             (SELECT COALESCE(sum(a.amount_kes), 0) FROM payment_attempts a JOIN orders o ON o.id = a.order_id
               WHERE o.event_id = ? AND a.status = 'succeeded')::bigint AS received,
             (SELECT count(*) FROM payment_attempts a JOIN orders o ON o.id = a.order_id
               WHERE o.event_id = ? AND a.status = 'succeeded')::int AS received_count,
             (SELECT COALESCE(sum(a.amount_kes), 0) FROM payment_attempts a JOIN orders o ON o.id = a.order_id
               WHERE o.event_id = ? AND a.status = 'succeeded' AND a.refund_due)::bigint AS owed_back,
             (SELECT count(*) FROM payment_attempts a JOIN orders o ON o.id = a.order_id
               WHERE o.event_id = ? AND a.status = 'succeeded' AND a.refund_due)::int AS owed_back_count,
             (SELECT COALESCE(sum(total_kes), 0) FROM orders
               WHERE event_id = ? AND kind IN ('purchase', 'upgrade') AND status = 'confirmed')::bigint AS confirmed,
             (SELECT COALESCE(sum(total_kes), 0) FROM orders
               WHERE event_id = ? AND kind = 'upgrade' AND status = 'confirmed')::bigint AS upgrades,
             (SELECT COALESCE(sum(total_kes), 0) FROM orders
               WHERE event_id = ? AND kind IN ('purchase', 'upgrade') AND status = 'pending_payment'
                 AND expires_at > now())::bigint AS pending,
             (SELECT count(*) FROM orders
               WHERE event_id = ? AND kind IN ('purchase', 'upgrade') AND status = 'pending_payment'
                 AND expires_at > now())::int AS pending_count,
             (SELECT COALESCE(sum(total_kes), 0) FROM orders WHERE event_id = ? AND kind = 'gate_cash')::bigint AS cash,
             (SELECT COALESCE(sum(seats), 0) FROM orders WHERE event_id = ? AND kind = 'gate_cash')::int AS cash_tickets,
             (SELECT COALESCE(sum(list_price_kes * quantity), 0) FROM orders
               WHERE event_id = ? AND kind = 'complimentary')::bigint AS waived,
             (SELECT COALESCE(sum(seats), 0) FROM orders WHERE event_id = ? AND kind = 'complimentary')::int AS waived_tickets,
             (SELECT count(*) FROM check_ins WHERE event_id = ? AND method = 'lookup')::int AS lookup_admissions`,
          Array(13).fill(eventId),
        )
      ).rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, toInt(v)])));

      // Only RECORDED deductions are deducted. EventOS records neither refunds paid outside it nor
      // Safaricom fees, so both are null and the net equals gross: the reconciliation is
      // incomplete and is never presented as final net revenue.
      const refundsRecorded = null;
      const feesRecorded = null;
      const netAfterKnown = money.received - (refundsRecorded ?? 0) - (feesRecorded ?? 0);
      return {
        header: {
          eventName: event.title,
          organiserName: event.display_name ?? event.full_name,
          startsAt: event.starts_at.toISOString(),
          endsAt: event.ends_at ? event.ends_at.toISOString() : null,
          venue: event.venue,
          venueAddress: event.venue_address,
          status: event.status,
          isSynthetic: event.is_synthetic,
        },
        fileName: reportFileName({ startsAt: event.starts_at, title: event.title, venue: event.venue }),
        reconciliation: {
          complete: false, // refunds paid and fees are not recorded in EventOS
          grossCollectionsKes: money.received,
          grossCollectionsCount: money.received_count,
          refundsRecordedKes: refundsRecorded,
          feesRecordedKes: feesRecorded,
          netAfterKnownDeductionsKes: netAfterKnown,
          // Not deducted above: amounts EventOS knows are owed back but not recorded as paid.
          refundObligationsKes: money.owed_back,
          refundObligationsCount: money.owed_back_count,
          grossLessRefundObligationsKes: money.received - money.owed_back,
          confirmedRevenueKes: money.confirmed,
          upgradeBalancesKes: money.upgrades,
          // Independent check: confirmed orders must equal collections less refunds owed.
          consistent: money.received - money.owed_back === money.confirmed,
          pendingPaymentsKes: money.pending,
          pendingPaymentsCount: money.pending_count,
          cashRecordedKes: money.cash,
          cashTickets: money.cash_tickets,
          complimentaryFaceValueKes: money.waived,
          complimentaryTickets: money.waived_tickets,
        },
        lookupAdmissions: money.lookup_admissions,
      };
    },
  });
}
