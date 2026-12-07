// Demo-feedback analytics and reporting parts:
//   ReportHeader      FB-10 event, organiser, date and venue before the report content
//   LiveEntranceLoad  FB-09 current load per entrance, warnings, suggestions and thresholds
//   Reconciliation    FB-10 the money, with its arithmetic shown line by line
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, DoorOpen, Settings2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button.jsx';
import { Field, Input } from '@/components/ui/field.jsx';
import { Notice } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { errorMessage } from '@/content/copy.js';
import { api } from '@/lib/api.js';
import { cn } from '@/lib/cn.js';
import { formatDate, formatTime } from '@/lib/datetime.js';
import { formatCount, formatKes } from '@/lib/money.js';

export function ReportHeader({ report }) {
  const h = report.header;
  return (
    <header className="flex flex-col gap-1 rounded-3xl border border-border bg-card p-5 print:rounded-none print:border-0 print:border-b-2 print:p-0 print:pb-3">
      <p className="text-xs font-bold tracking-widest text-muted-foreground uppercase">
        Event report · EventOS
      </p>
      <h2 className="text-2xl font-extrabold tracking-tight">{h.eventName}</h2>
      <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-3">
        <div>
          <dt className="inline font-semibold">Organiser: </dt>
          <dd className="inline">{h.organiserName}</dd>
        </div>
        <div>
          <dt className="inline font-semibold">Date: </dt>
          <dd className="inline">
            {formatDate(h.startsAt)}, {formatTime(h.startsAt)} EAT
          </dd>
        </div>
        <div>
          <dt className="inline font-semibold">Venue: </dt>
          <dd className="inline">
            {h.venue}
            {h.venueAddress ? ` — ${h.venueAddress}` : ''}
          </dd>
        </div>
      </dl>
      {h.isSynthetic && (
        <p className="text-sm font-bold">Synthetic test data — not real-world results.</p>
      )}
    </header>
  );
}

const SUGGESTION = {
  redirect: (s) => `Direct new arrivals from ${s.from} to ${s.to}.`,
  add_staff: (s) =>
    `Add a scanner at ${s.entrance} (${s.staffScanning} scanning there in this window), or open another lane.`,
  open_entrance: (s) =>
    `Consider opening a second entrance; all arrivals are coming through ${s.entrance}.`,
};

function Thresholds({ eventId, alerts, onClose }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [values, setValues] = useState({
    windowMinutes: String(alerts.windowMinutes),
    sharePct: String(alerts.sharePct),
    minArrivals: String(alerts.minArrivals),
    ratePerWindow: alerts.ratePerWindow === null ? '' : String(alerts.ratePerWindow),
  });
  const save = useMutation({
    mutationFn: () =>
      api(`/organiser/events/${encodeURIComponent(eventId)}`, {
        method: 'PATCH',
        body: {
          alertWindowMinutes: Number(values.windowMinutes),
          alertSharePct: Number(values.sharePct),
          alertMinArrivals: Number(values.minArrivals),
          alertRatePerWindow:
            values.ratePerWindow.trim() === '' ? null : Number(values.ratePerWindow),
        },
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['entrance-load', eventId] });
      queryClient.invalidateQueries({ queryKey: ['organiser-events'] });
      toast.show('Warning rules saved.');
      onClose();
    },
  });
  const fields = [
    ['windowMinutes', 'Look back (minutes)', '5–60'],
    ['sharePct', 'Warn when one entrance has this % of arrivals', '30–100, with 2+ entrances'],
    [
      'minArrivals',
      '…once at least this many people arrived',
      'Avoids warnings on a handful of arrivals',
    ],
    [
      'ratePerWindow',
      'Also warn at this many people per entrance (optional)',
      'Leave empty to switch off',
    ],
  ];
  return (
    <form
      className="grid gap-3 rounded-2xl bg-elevated p-4 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      {fields.map(([key, label, hint]) => (
        <Field key={key} label={label} hint={hint}>
          {(a11y) => (
            <Input
              {...a11y}
              inputMode="numeric"
              value={values[key]}
              onChange={(e) => setValues({ ...values, [key]: e.target.value })}
            />
          )}
        </Field>
      ))}
      {save.isError && <Notice tone="error">{errorMessage(save.error)}</Notice>}
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" loading={save.isPending}>
          Save rules
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

// `path` is the organiser or gate endpoint; `alerts` (organiser only) enables editing rules.
export function LiveEntranceLoad({ eventId, path, alerts, compact = false }) {
  const [editing, setEditing] = useState(false);
  const query = useQuery({
    queryKey: ['entrance-load', eventId, path],
    queryFn: async () => (await api(path)).load,
    refetchInterval: 10_000,
  });
  const load = query.data;
  if (query.isError)
    return compact ? null : <Notice tone="error">{errorMessage(query.error)}</Notice>;
  if (!load) return null;
  if (compact && !load.warning) return null;
  const max = Math.max(1, ...load.entrances.map((e) => e.arrivalsInWindow));

  return (
    <section
      aria-labelledby={`load-${eventId}`}
      className={cn(
        'flex flex-col gap-4 rounded-3xl border p-5 print:hidden',
        load.warning ? 'border-2 border-foreground bg-card' : 'border-border bg-card',
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id={`load-${eventId}`} className="flex items-center gap-2 text-lg font-bold">
            {load.warning ? (
              <AlertTriangle className="size-5" aria-hidden="true" />
            ) : (
              <DoorOpen className="size-5 text-accent-strong" aria-hidden="true" />
            )}
            {load.warning ? 'Entrance load warning' : 'Entrance load now'}
          </h2>
          <p className="text-sm text-muted-foreground">
            Last {load.windowMinutes} minutes · {formatCount(load.arrivalsInWindow)} arrivals ·
            updates every 10 seconds
          </p>
        </div>
        {alerts && !compact && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setEditing((v) => !v)}
            aria-expanded={editing}
          >
            <Settings2 aria-hidden="true" />
            Warning rules
          </Button>
        )}
      </div>
      {editing && alerts && (
        <Thresholds eventId={eventId} alerts={alerts} onClose={() => setEditing(false)} />
      )}
      {load.warning && (
        <div role="alert" className="flex flex-col gap-2 rounded-2xl bg-elevated p-4">
          {load.entrances
            .filter((e) => e.warning)
            .map((e) => (
              <p key={e.label} className="font-bold">
                {e.label}:{' '}
                {e.rules.includes('share') &&
                  `${Math.round(e.shareOfWindow * 100)}% of arrivals (rule: ${load.rules.sharePct}%). `}
                {e.rules.includes('rate') &&
                  `${formatCount(e.arrivalsInWindow)} people in ${load.windowMinutes} min (rule: ${load.rules.ratePerWindow}).`}
              </p>
            ))}
          <ul className="list-disc pl-5 text-sm">
            {load.suggestions.map((s, i) => (
              <li key={i}>{SUGGESTION[s.kind]?.(s) ?? s.kind}</li>
            ))}
          </ul>
        </div>
      )}
      {!compact && load.entrances.length > 0 && (
        <ul className="flex flex-col gap-2" aria-label="Arrivals per entrance in this window">
          {load.entrances.map((e) => (
            <li key={e.label} className="flex flex-col gap-1">
              <div className="flex justify-between text-sm">
                <span className="font-semibold">
                  {e.label}{' '}
                  {e.warning && <span className="ml-1 text-xs font-bold uppercase">· warning</span>}
                </span>
                <span className="tabular-nums">
                  {formatCount(e.arrivalsInWindow)}
                  {e.shareOfWindow !== null && ` · ${Math.round(e.shareOfWindow * 100)}%`} ·{' '}
                  {e.perMinute}/min
                </span>
              </div>
              <div className="h-2.5 overflow-hidden rounded-full bg-elevated">
                <div
                  className={cn(
                    'h-full rounded-full',
                    e.warning ? 'bg-foreground' : 'bg-accent-strong',
                  )}
                  style={{ width: `${(e.arrivalsInWindow / max) * 100}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
      {!compact && (
        <p className="text-xs text-muted-foreground">
          Warnings follow the rules above. They are operational prompts, not safety limits: EventOS
          can’t predict crowd incidents or guarantee safety.
        </p>
      )}
    </section>
  );
}

function Line({ label, value, strong, note, sign }) {
  return (
    <tr className={cn('border-t border-border', strong && 'font-extrabold')}>
      <td className="py-2 pr-3">
        {label}
        {note && <span className="block text-xs font-normal text-muted-foreground">{note}</span>}
      </td>
      <td className="py-2 text-right tabular-nums whitespace-nowrap">
        {value === null ? 'Not recorded' : `${sign ?? ''}${formatKes(value)}`}
      </td>
    </tr>
  );
}

export function Reconciliation({ report }) {
  const r = report.reconciliation;
  return (
    <section
      aria-labelledby="reconciliation-heading"
      className="flex flex-col gap-4 rounded-3xl border border-border bg-card p-5 sm:p-7 print:break-before-page print:rounded-none print:border-0 print:p-0"
    >
      <div>
        <h2 id="reconciliation-heading" className="text-lg font-bold">
          Financial reconciliation
        </h2>
        <p className="text-sm text-muted-foreground">
          From M-Pesa payments and orders recorded in EventOS. Nothing here is estimated: values
          EventOS does not hold are shown as “Not recorded”.
        </p>
      </div>
      {!r.complete && (
        <Notice title="Incomplete reconciliation">
          Refunds paid outside EventOS and Safaricom fees are not recorded here, so no figure on
          this page is final net revenue. Check them against your M-Pesa statement.
        </Notice>
      )}
      <table className="w-full text-sm">
        <caption className="mb-1 text-left text-xs font-bold tracking-widest text-muted-foreground uppercase">
          Recorded collections and deductions
        </caption>
        <tbody>
          <Line
            label="Gross M-Pesa collections"
            note={`${formatCount(r.grossCollectionsCount)} successful payments (tickets and upgrade balances)`}
            value={r.grossCollectionsKes}
          />
          <Line
            label="Less: refunds recorded"
            note="EventOS does not record refunds paid outside it"
            value={r.refundsRecordedKes}
          />
          <Line
            label="Less: Safaricom fees recorded"
            note="No fee data is received from Safaricom"
            value={r.feesRecordedKes}
          />
          <Line
            label="Net after known deductions"
            note="Only recorded deductions are subtracted; none are recorded, so this equals gross"
            value={r.netAfterKnownDeductionsKes}
            strong
          />
        </tbody>
      </table>
      <table className="w-full text-sm">
        <caption className="mb-1 text-left text-xs font-bold tracking-widest text-muted-foreground uppercase">
          Known but unrecorded obligations — not deducted above
        </caption>
        <tbody>
          <Line
            label="Refunds owed"
            note={`${formatCount(r.refundObligationsCount)} payments: duplicate charges, sold out on late payment, or upgrades that could no longer apply`}
            value={r.refundObligationsKes}
          />
          <Line
            label="Gross less refunds owed"
            note="Still before any fees; matches confirmed ticket orders"
            value={r.grossLessRefundObligationsKes}
          />
          <Line
            label="Payments still pending"
            note={`${formatCount(r.pendingPaymentsCount)} prompts not yet completed`}
            value={r.pendingPaymentsKes}
          />
        </tbody>
      </table>
      {!r.consistent && (
        <Notice tone="error" title="Figures need checking">
          Confirmed orders add up to {formatKes(r.confirmedRevenueKes)}, which differs from
          collections less refunds owed. Review the payment checks before relying on these figures.
        </Notice>
      )}
      <table className="w-full text-sm">
        <caption className="mb-1 text-left text-xs font-bold tracking-widest text-muted-foreground uppercase">
          Not money received by EventOS
        </caption>
        <tbody>
          <Line
            label="Cash recorded by gate staff"
            note={`${formatCount(r.cashTickets)} tickets · recorded by staff, not verified by EventOS`}
            value={r.cashRecordedKes}
          />
          <Line
            label="Face value of complimentary tickets"
            note={`${formatCount(r.complimentaryTickets)} tickets · potential revenue waived, not money lost`}
            value={r.complimentaryFaceValueKes}
          />
        </tbody>
      </table>
    </section>
  );
}
