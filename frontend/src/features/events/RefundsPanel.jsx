// Organiser payment follow-up (Stage 10; PAY-11, PAY-12, D4 and the reliability fixes).
// Two clearly separate, read-only lists:
//   1. Refunds due: payments Safaricom CONFIRMED that did not become tickets (sold out after
//      the reservation ended, or paid twice). They need a refund.
//   2. Payments to check: M-Pesa prompts whose outcome is UNKNOWN (M-Pesa did not answer us
//      when the prompt was sent). They may or may not have been paid; the organiser checks the
//      account reference in their M-Pesa statement. Possible matching payments reported by
//      M-Pesa are shown, but never linked automatically.
import { useQuery } from '@tanstack/react-query';
import { Ban, HandCoins, SearchCheck } from 'lucide-react';
import { useManualRefunds } from './queries.js';
import { Button } from '@/components/ui/button.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { CANCELLATION, errorMessage } from '@/content/copy.js';
import { api } from '@/lib/api.js';
import { formatShortDate, formatTime } from '@/lib/datetime.js';
import { formatKes } from '@/lib/money.js';

const REASONS = {
  no_inventory: 'Paid after the reservation ended; sold out',
  duplicate_charge: 'Paid twice for the same order',
};

const ORDER_STATUS = {
  pending_payment: 'reservation still active',
  expired: 'reservation ended',
  confirmed: 'order confirmed by another payment',
  refund_required: 'order marked for refund',
};

const when = (iso) => `${formatShortDate(iso)} ${formatTime(iso)}`;

function useEventList(eventId, path, key) {
  return useQuery({
    queryKey: ['organiser-events', eventId, path],
    queryFn: async () =>
      (await api(`/organiser/events/${encodeURIComponent(eventId)}/${path}`))[key],
  });
}

function ListState({ query, empty, children }) {
  if (query.isPending) return <Skeleton className="h-14 rounded-2xl" />;
  if (query.isError) {
    return (
      <Notice
        tone="error"
        action={
          <Button variant="secondary" size="sm" onClick={() => query.refetch()}>
            Try again
          </Button>
        }
      >
        {errorMessage(query.error)}
      </Notice>
    );
  }
  if (query.data.length === 0) {
    return (
      <p className="rounded-2xl bg-elevated/60 px-4 py-3 text-sm text-muted-foreground">{empty}</p>
    );
  }
  return children(query.data);
}

function Heading({ id, icon: Icon, title, children }) {
  return (
    <div className="flex items-start gap-3">
      <Icon className="mt-0.5 size-5 shrink-0 text-accent-strong" aria-hidden="true" />
      <div className="flex flex-col gap-1">
        <h3 id={id} className="font-bold">
          {title}
        </h3>
        <p className="text-sm text-muted-foreground">{children}</p>
      </div>
    </div>
  );
}

// Stage 14 phase 3: after a cancellation, the paid orders to refund manually. Read-only:
// EventOS sends no refunds and records none.
function CancelledRefunds({ eventId }) {
  const query = useManualRefunds(eventId, true);
  const list = { ...query, data: query.data?.orders };
  return (
    <section aria-labelledby="cancelled-refunds-heading" className="flex flex-col gap-3">
      <Heading id="cancelled-refunds-heading" icon={Ban} title={CANCELLATION.refundsTitle}>
        {CANCELLATION.refundsIntro}
      </Heading>
      <ListState query={list} empty={CANCELLATION.refundsEmpty}>
        {(rows) => (
          <>
            <ul
              className="flex flex-col divide-y divide-border rounded-2xl border border-border"
              aria-label={CANCELLATION.refundsTitle}
            >
              {rows.map((order) => (
                <li
                  key={order.id}
                  className="flex flex-col gap-1 p-4 sm:flex-row sm:items-center sm:gap-6"
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <p className="font-semibold">
                      {order.quantity} × {order.ticketTypeName}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {order.phone ?? 'Phone not recorded'} · paid {when(order.paidAt)} · ref{' '}
                      <span className="font-mono">{order.reference}</span>
                    </p>
                  </div>
                  <div className="flex flex-col sm:items-end">
                    <p className="text-lg font-extrabold tabular-nums">
                      {formatKes(order.amountKes)}
                    </p>
                    <p className="font-mono text-sm text-muted-foreground">
                      {order.receipt ?? 'Receipt not yet received'}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
            <p className="text-sm font-semibold">Total paid: {formatKes(query.data.totalKes)}</p>
          </>
        )}
      </ListState>
    </section>
  );
}

export function RefundsPanel({ eventId, eventStatus }) {
  const refunds = useEventList(eventId, 'refunds', 'refunds');
  const checks = useEventList(eventId, 'payment-checks', 'checks');

  return (
    <section
      aria-labelledby="payments-followup-heading"
      className="flex flex-col gap-6 rounded-3xl border border-border bg-card p-5 sm:p-7"
    >
      <h2 id="payments-followup-heading" className="text-lg font-bold">
        M-Pesa follow-up
      </h2>

      {eventStatus === 'cancelled' && <CancelledRefunds eventId={eventId} />}

      <section aria-labelledby="refunds-heading" className="flex flex-col gap-3">
        <Heading id="refunds-heading" icon={HandCoins} title="Refunds due">
          Payments M-Pesa confirmed that didn’t become tickets. Refund them through M-Pesa; EventOS
          only keeps the record.
        </Heading>
        <ListState query={refunds} empty="Nothing to refund.">
          {(rows) => (
            <ul
              className="flex flex-col divide-y divide-border rounded-2xl border border-border"
              aria-label="Refunds due"
            >
              {rows.map((refund) => (
                <li
                  key={refund.id}
                  className="flex flex-col gap-1 p-4 sm:flex-row sm:items-center sm:gap-6"
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <p className="font-semibold">{REASONS[refund.reason]}</p>
                    <p className="text-sm text-muted-foreground">
                      {refund.quantity} × {refund.ticketTypeName} · {refund.phone} ·{' '}
                      {when(refund.recordedAt)}
                    </p>
                  </div>
                  <div className="flex flex-col sm:items-end">
                    <p className="text-lg font-extrabold tabular-nums">
                      {formatKes(refund.amountKes)}
                    </p>
                    <p className="font-mono text-sm text-muted-foreground">
                      {refund.receipt ?? 'Receipt not yet received'}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </ListState>
      </section>

      <section aria-labelledby="checks-heading" className="flex flex-col gap-3">
        <Heading id="checks-heading" icon={SearchCheck} title="Payments to check">
          M-Pesa prompts whose outcome is unknown: M-Pesa didn’t answer when they were sent. Search
          your M-Pesa statement for the account reference. These are not confirmed payments.
        </Heading>
        <ListState query={checks} empty="Nothing to check.">
          {(rows) => (
            <ul
              className="flex flex-col divide-y divide-border rounded-2xl border border-border"
              aria-label="Payments to check"
            >
              {rows.map((check) => (
                <li key={check.id} className="flex flex-col gap-2 p-4">
                  <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-6">
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <p className="font-semibold">
                        Account reference{' '}
                        <span className="font-mono tracking-wide">{check.accountReference}</span>
                      </p>
                      <p className="text-sm text-muted-foreground">
                        {check.quantity} × {check.ticketTypeName} · {check.phone} · prompted{' '}
                        {when(check.promptedAt)} · {ORDER_STATUS[check.orderStatus]}
                      </p>
                    </div>
                    <p className="text-lg font-extrabold tabular-nums">
                      {formatKes(check.amountKes)}
                    </p>
                  </div>
                  {check.possibleCallbacks.length > 0 && (
                    <p className="rounded-xl bg-elevated/60 px-3 py-2 text-sm">
                      Possible match reported by M-Pesa (same phone and amount, not confirmed as
                      this order):{' '}
                      <span className="font-mono">
                        {check.possibleCallbacks.map((c) => c.receipt ?? 'no receipt').join(', ')}
                      </span>
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </ListState>
      </section>
    </section>
  );
}
