// One event's analytics (Stage 12; FR-11, FR-12 measured figures, FR-13, TC-05, AN-02 to
// AN-04). Everything here is measured from tickets, payments and check-ins: there are no
// forecasts in Stage 12. Shown on screen and printable from the browser (DEF-03, D3).
import { ArrowLeft, Banknote, DoorOpen, Gauge, Printer, Ticket, Users } from 'lucide-react';
import { Suspense, lazy, useId, useState } from 'react';
import {
  DEFAULT_INTERVAL,
  INTERVAL_OPTIONS,
  formatInterval,
  formatPercent,
  intervalLabel,
  shouldPoll,
} from './format.js';
import { ForecastSection } from './ForecastSection.jsx';
import { LiveEntranceLoad, Reconciliation, ReportHeader } from './ReportParts.jsx';
import { useQuery } from '@tanstack/react-query';
import { useOrganiserEvent } from '@/features/events/queries.js';
import { api } from '@/lib/api.js';

// FB-10: browsers name a saved PDF after the page title, so the report's file name is used
// as the title while printing, then restored.
function printWithFileName(fileName) {
  const previous = document.title;
  if (fileName) document.title = fileName;
  const restore = () => {
    document.title = previous;
    window.removeEventListener('afterprint', restore);
  };
  window.addEventListener('afterprint', restore);
  window.print();
}
import { DataTable, Meter, Section, StatCard, SyntheticBadge } from './parts.jsx';
import { useEventAnalytics, useRefundsDue } from './queries.js';
import { PageTitle } from '@/components/AppShell.jsx';
import { Link } from '@/components/Link.jsx';
import { Button } from '@/components/ui/button.jsx';
import { inputClasses } from '@/components/ui/field.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { ANALYTICS, SCAN_RESULT_COPY, errorMessage } from '@/content/copy.js';
import { StatusBadge } from '@/features/events/StatusBadge.jsx';
import { cn } from '@/lib/cn.js';
import { formatDate, formatShortDate, formatTime } from '@/lib/datetime.js';
import { formatCount, formatKes, formatPrice } from '@/lib/money.js';

const KINDS = ['paid', 'free', 'complimentary'];

// Recharts loads only when a chart is shown (its own build chunk).
const loadCharts = () => import('./charts.jsx');
const ArrivalsChart = lazy(() => loadCharts().then((m) => ({ default: m.ArrivalsChart })));
const EntranceChart = lazy(() => loadCharts().then((m) => ({ default: m.EntranceChart })));

function ChartSlot({ height, children }) {
  return (
    <Suspense fallback={<Skeleton className="w-full rounded-2xl" style={{ height }} />}>
      {children}
    </Suspense>
  );
}

function BackLink({ eventId }) {
  return (
    <Link
      to={`/organiser/events/${eventId}`}
      className="inline-flex w-fit items-center gap-1.5 rounded-lg text-sm font-semibold text-muted-foreground hover:text-foreground print:hidden"
    >
      <ArrowLeft className="size-4" aria-hidden="true" />
      Back to event
    </Link>
  );
}

const when = (iso) => `${formatShortDate(iso)}, ${formatTime(iso)}`;

function Summary({ report }) {
  const { tickets, attendance, revenue, event } = report;
  return (
    <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <StatCard
        icon={Ticket}
        label="Tickets issued"
        value={formatCount(tickets.valid)}
        detail={`${formatCount(tickets.sold)} paid · ${formatCount(tickets.free)} free · ${formatCount(tickets.complimentary)} complimentary`}
      />
      <StatCard
        icon={Users}
        label="Checked in"
        value={formatCount(attendance.checkedIn)}
        detail={`${formatPercent(attendance.attendanceRate)} of issued tickets`}
      />
      <StatCard
        icon={Banknote}
        label="Gross revenue"
        value={formatKes(revenue.grossKes)}
        detail={`From ${formatCount(revenue.paidOrders)} paid ${revenue.paidOrders === 1 ? 'order' : 'orders'}`}
      />
      <StatCard
        icon={Gauge}
        label="Capacity used"
        value={formatPercent(tickets.capacityUsed)}
        detail={`${formatCount(tickets.valid)} of ${formatCount(event.capacity)} places`}
      />
    </dl>
  );
}

function Attendance({ report }) {
  const { attendance, tickets } = report;
  return (
    <Section id="attendance-heading" title="Attendance" description={ANALYTICS.attendanceSource}>
      <dl className="grid gap-3 sm:grid-cols-2">
        {[
          ['Checked in', attendance.checkedIn, attendance.attendanceRate],
          [
            ANALYTICS.notCheckedInLabel(attendance.final),
            attendance.notCheckedIn,
            attendance.final ? attendance.noShowRate : null,
          ],
        ].map(([label, count, share]) => (
          <div key={label} className="flex flex-col gap-1 rounded-2xl bg-elevated/60 p-4">
            <dt className="text-sm font-semibold text-muted-foreground">{label}</dt>
            <dd className="text-2xl font-extrabold tabular-nums">
              {formatCount(count)}
              {share !== null && (
                <span className="ml-2 text-base font-semibold text-muted-foreground">
                  {formatPercent(share)}
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
      {!attendance.final && (
        <p className="text-sm text-muted-foreground">{ANALYTICS.noShowPending}</p>
      )}
      <DataTable
        caption="Attendance by ticket kind"
        rowKey={(row) => row.kind}
        rows={KINDS.map((kind) => ({ kind, ...attendance.byKind[kind] }))}
        columns={[
          { key: 'kind', label: 'Ticket kind', render: (row) => ANALYTICS.kinds[row.kind] },
          { key: 'valid', label: 'Issued', numeric: true, render: (row) => formatCount(row.valid) },
          {
            key: 'in',
            label: 'Checked in',
            numeric: true,
            render: (row) => formatCount(row.checkedIn),
          },
          {
            key: 'rate',
            label: 'Attendance',
            numeric: true,
            render: (row) => (
              <span className="inline-flex items-center justify-end gap-3">
                <Meter value={row.attendanceRate} className="hidden w-24 sm:block" />
                {formatPercent(row.attendanceRate)}
              </span>
            ),
          },
        ]}
      />
      {tickets.cancelled > 0 && (
        <p className="text-sm text-muted-foreground">
          {formatCount(tickets.cancelled)} cancelled{' '}
          {tickets.cancelled === 1 ? 'ticket isn’t' : 'tickets aren’t'} counted in these figures.
        </p>
      )}
    </Section>
  );
}

function Sales({ report }) {
  const { ticketTypes, tickets } = report;
  return (
    <Section
      id="sales-heading"
      title="Sales by ticket type"
      description={
        tickets.heldInCheckout > 0
          ? `${formatCount(tickets.heldInCheckout)} more ${tickets.heldInCheckout === 1 ? 'ticket is' : 'tickets are'} being held while attendees pay. They aren’t counted until payment is confirmed.`
          : undefined
      }
    >
      {ticketTypes.length === 0 ? (
        <p className="text-sm text-muted-foreground">{ANALYTICS.empty.ticketTypes}</p>
      ) : (
        <DataTable
          caption="Tickets and revenue by ticket type"
          captionHidden
          rowKey={(row) => row.id}
          rows={ticketTypes}
          columns={[
            {
              key: 'name',
              label: 'Ticket type',
              render: (row) => (
                <span className="flex flex-col">
                  {row.name}
                  {!row.isPublic && (
                    <span className="text-xs font-normal text-muted-foreground">Private</span>
                  )}
                </span>
              ),
            },
            { key: 'price', label: 'Price', numeric: true, render: (r) => formatPrice(r.priceKes) },
            { key: 'sold', label: 'Paid', numeric: true, render: (r) => formatCount(r.sold) },
            { key: 'free', label: 'Free', numeric: true, render: (r) => formatCount(r.free) },
            {
              key: 'comp',
              label: 'Complimentary',
              numeric: true,
              render: (r) => formatCount(r.complimentary),
            },
            {
              key: 'in',
              label: 'Checked in',
              numeric: true,
              render: (r) => formatCount(r.checkedIn),
            },
            { key: 'rev', label: 'Revenue', numeric: true, render: (r) => formatKes(r.revenueKes) },
            { key: 'left', label: 'Left', numeric: true, render: (r) => formatCount(r.remaining) },
          ]}
        />
      )}
    </Section>
  );
}

function RefundsDue({ eventId }) {
  const refunds = useRefundsDue(eventId);
  if (refunds.isPending) return <Skeleton className="h-7 w-32" />;
  if (refunds.isError) return <span className="text-sm">We couldn’t check refunds just now.</span>;
  const total = refunds.data.reduce((sum, r) => sum + r.amountKes, 0);
  return (
    <>
      {formatKes(total)}
      <span className="ml-2 text-base font-semibold text-muted-foreground">
        {formatCount(refunds.data.length)} {refunds.data.length === 1 ? 'payment' : 'payments'}
      </span>
    </>
  );
}

function Revenue({ report }) {
  const { revenue, event } = report;
  return (
    <Section id="revenue-heading" title="Revenue" description={ANALYTICS.revenueNote}>
      <dl className="grid gap-3 sm:grid-cols-3">
        <div className="flex flex-col gap-1 rounded-2xl bg-elevated/60 p-4">
          <dt className="text-sm font-semibold text-muted-foreground">Gross revenue</dt>
          <dd className="text-2xl font-extrabold tabular-nums">{formatKes(revenue.grossKes)}</dd>
        </div>
        <div className="flex flex-col gap-1 rounded-2xl bg-elevated/60 p-4">
          <dt className="text-sm font-semibold text-muted-foreground">Complimentary value</dt>
          <dd className="flex flex-col gap-1">
            <span className="text-2xl font-extrabold tabular-nums">
              {formatKes(revenue.complimentaryValueKes)}
            </span>
            <span className="text-sm text-muted-foreground">
              {ANALYTICS.complimentaryValueNote}
            </span>
          </dd>
        </div>
        <div className="flex flex-col gap-1 rounded-2xl bg-elevated/60 p-4">
          <dt className="text-sm font-semibold text-muted-foreground">Refunds due</dt>
          <dd className="text-2xl font-extrabold tabular-nums">
            <RefundsDue eventId={event.id} />
          </dd>
        </div>
      </dl>
    </Section>
  );
}

function IntervalPicker({ value, onChange }) {
  const id = useId();
  return (
    <div className="flex items-center gap-2 print:hidden">
      <label htmlFor={id} className="text-sm font-semibold whitespace-nowrap">
        Interval
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className={cn(inputClasses, 'h-10 w-auto pr-8 text-sm')}
      >
        {INTERVAL_OPTIONS.map((minutes) => (
          <option key={minutes} value={minutes}>
            {intervalLabel(minutes)}
          </option>
        ))}
      </select>
    </div>
  );
}

function PeakFact({ label, peak }) {
  return (
    <div className="flex flex-col gap-1 rounded-2xl bg-elevated/60 p-4">
      <dt className="text-sm font-semibold text-muted-foreground">{label}</dt>
      <dd className="flex flex-col gap-0.5">
        <span className="text-xl font-extrabold tabular-nums">{formatInterval(peak)}</span>
        <span className="text-sm text-muted-foreground">
          {formatCount(peak.count)} {peak.count === 1 ? 'check-in' : 'check-ins'}
          {peak.tie && ' · tied with another interval (earliest shown)'}
        </span>
      </dd>
    </div>
  );
}

function Arrivals({ report, interval, onIntervalChange }) {
  const { arrivals, entrances } = report;
  const picker = <IntervalPicker value={interval} onChange={onIntervalChange} />;
  if (arrivals.series.length === 0) {
    return (
      <Section id="arrivals-heading" title="Arrivals" action={picker}>
        <p className="text-sm text-muted-foreground">{ANALYTICS.empty.checkIns}</p>
      </Section>
    );
  }
  return (
    <Section
      id="arrivals-heading"
      title="Arrivals"
      description={`Check-ins per ${intervalLabel(arrivals.intervalMinutes)}, in East Africa Time.`}
      action={picker}
    >
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <PeakFact label="Busiest interval" peak={arrivals.peak} />
        <PeakFact label="Peak hour" peak={arrivals.peakHour} />
        <div className="flex flex-col gap-1 rounded-2xl bg-elevated/60 p-4">
          <dt className="text-sm font-semibold text-muted-foreground">First check-in</dt>
          <dd className="text-xl font-extrabold tabular-nums">{when(arrivals.firstCheckInAt)}</dd>
        </div>
        <div className="flex flex-col gap-1 rounded-2xl bg-elevated/60 p-4">
          <dt className="text-sm font-semibold text-muted-foreground">Latest check-in</dt>
          <dd className="text-xl font-extrabold tabular-nums">{when(arrivals.lastCheckInAt)}</dd>
        </div>
      </dl>
      {arrivals.sparse && <p className="text-sm text-muted-foreground">{ANALYTICS.sparseNote}</p>}
      <ChartSlot height={260}>
        <ArrivalsChart series={arrivals.series} peak={arrivals.peak} />
      </ChartSlot>
      {/* FB-07: long arrival records scroll inside the section on screen; print shows all. */}
      <div className="max-h-96 overflow-y-auto overscroll-contain print:max-h-none print:overflow-visible">
        <DataTable
          caption="Check-ins by interval"
          rowKey={(row) => row.start}
          rows={arrivals.series}
          columns={[
            { key: 'when', label: 'Interval', render: (row) => formatInterval(row) },
            {
              key: 'all',
              label: 'Check-ins',
              numeric: true,
              render: (row) => formatCount(row.count),
            },
            ...entrances.map((entrance, i) => ({
              key: `e${i}`,
              label: entrance.label,
              numeric: true,
              render: (row) => formatCount(row.byEntrance[i]),
            })),
          ]}
        />
      </div>
    </Section>
  );
}

function EntranceLoad({ report }) {
  const { entrances, rejectedScans } = report;
  if (entrances.length === 0 && rejectedScans.total === 0) return null;
  return (
    <Section
      id="entrances-heading"
      title="Entrance load"
      description="Check-ins through each entrance, as labelled by gate staff."
    >
      {entrances.length > 0 && (
        <ChartSlot height={Math.max(120, entrances.length * 48 + 24)}>
          <EntranceChart entrances={entrances} />
        </ChartSlot>
      )}
      {entrances.length > 0 && (
        <DataTable
          caption="Check-ins by entrance"
          captionHidden
          rowKey={(row) => row.label}
          rows={entrances}
          columns={[
            {
              key: 'label',
              label: 'Entrance',
              render: (row) => (
                <span className="inline-flex items-center gap-2">
                  <DoorOpen className="size-4 text-accent-strong" aria-hidden="true" />
                  {row.label}
                </span>
              ),
            },
            {
              key: 'total',
              label: 'Check-ins',
              numeric: true,
              render: (r) => formatCount(r.total),
            },
            {
              key: 'share',
              label: 'Share',
              numeric: true,
              render: (row) => (
                <span className="inline-flex items-center justify-end gap-3">
                  <Meter value={row.share} className="hidden w-24 sm:block" />
                  {formatPercent(row.share)}
                </span>
              ),
            },
            {
              key: 'peak',
              label: 'Busiest interval',
              numeric: true,
              render: (row) =>
                row.peak ? `${formatInterval(row.peak)} (${formatCount(row.peak.count)})` : '—',
            },
          ]}
        />
      )}
      {rejectedScans.total > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">
            Turned away at the gate: {formatCount(rejectedScans.total)}{' '}
            {rejectedScans.total === 1 ? 'scan' : 'scans'}
          </h3>
          <ul className="flex flex-wrap gap-2">
            {rejectedScans.byOutcome.map(({ outcome, count }) => (
              <li
                key={outcome}
                className="rounded-full border border-border bg-elevated/60 px-3 py-1 text-sm"
              >
                {SCAN_RESULT_COPY[outcome]?.headline ?? outcome}:{' '}
                <span className="font-semibold tabular-nums">{formatCount(count)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Section>
  );
}

function Loading() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true" aria-label="Loading analytics">
      <Skeleton className="h-5 w-24" />
      <Skeleton className="h-12 w-2/3" />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-32 rounded-3xl" />
        ))}
      </div>
      <Skeleton className="h-64 rounded-3xl" />
    </div>
  );
}

export function EventAnalyticsPage({ eventId }) {
  const [interval, setIntervalMinutes] = useState(DEFAULT_INTERVAL);
  const query = useEventAnalytics(eventId, interval);
  const printable = useQuery({
    queryKey: ['event-report', eventId],
    queryFn: async () =>
      (await api(`/organiser/events/${encodeURIComponent(eventId)}/analytics/report`)).report,
    refetchInterval: 30_000,
  });
  const organiserEvent = useOrganiserEvent(eventId);

  if (query.isPending) return <Loading />;

  if (query.isError && !query.data) {
    const notFound = query.error?.code === 'not_found';
    return (
      <div className="flex flex-col gap-6">
        <BackLink eventId={eventId} />
        <Notice
          tone="error"
          title={notFound ? 'Event not found' : 'We couldn’t load these analytics'}
          action={
            !notFound && (
              <Button variant="secondary" size="sm" onClick={() => query.refetch()}>
                Try again
              </Button>
            )
          }
        >
          {errorMessage(query.error)}
        </Notice>
      </div>
    );
  }

  const { report, generatedAt } = query.data;
  const { event } = report;
  const live = shouldPoll(event);

  return (
    <article className="flex flex-col gap-8">
      <div className="flex flex-col gap-4">
        <BackLink eventId={event.id} />
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={event.status} />
            {event.isSynthetic && <SyntheticBadge />}
          </div>
          <p className="text-sm font-semibold tracking-wide text-accent-strong uppercase">
            Event analytics
          </p>
          <PageTitle className="break-words">{event.title}</PageTitle>
          <p className="text-muted-foreground">
            {formatDate(event.startsAt)} · {formatTime(event.startsAt)} EAT · {event.venue}
          </p>
        </div>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-muted-foreground">
            {live ? ANALYTICS.liveNote : ANALYTICS.staticNote} Last updated{' '}
            <time dateTime={generatedAt}>{formatTime(generatedAt)}</time>.
          </p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => printWithFileName(printable.data?.fileName)}
            className="print:hidden"
          >
            <Printer aria-hidden="true" />
            Print report
          </Button>
        </div>
      </div>

      {query.isError && (
        <Notice tone="error" title="We couldn’t refresh these figures">
          You’re seeing the figures from {formatTime(generatedAt)}. {errorMessage(query.error)}
        </Notice>
      )}
      {event.isSynthetic && (
        <Notice title={ANALYTICS.synthetic.label}>{ANALYTICS.synthetic.detail}</Notice>
      )}
      {event.status === 'cancelled' && (
        <Notice title="Cancelled event">{ANALYTICS.cancelledEventNote}</Notice>
      )}

      {/* FB-10: who, when and where, before the report content (screen and print). */}
      {printable.data && <ReportHeader report={printable.data} />}
      <Summary report={report} />
      {event.status !== 'cancelled' && <ForecastSection event={event} />}
      {/* FB-09: entrance load comes straight after expected attendance. */}
      {['published', 'ongoing'].includes(event.status) && (
        <LiveEntranceLoad
          eventId={eventId}
          path={`/organiser/events/${encodeURIComponent(eventId)}/analytics/entrance-load`}
          alerts={organiserEvent.data?.entranceAlerts}
        />
      )}
      <EntranceLoad report={report} />
      <Attendance report={report} />
      <Arrivals report={report} interval={interval} onIntervalChange={setIntervalMinutes} />
      <Sales report={report} />
      <Revenue report={report} />
      {/* FB-10: the financial reconciliation is the last page of the printed report. */}
      {printable.data && <Reconciliation report={printable.data} />}
    </article>
  );
}
