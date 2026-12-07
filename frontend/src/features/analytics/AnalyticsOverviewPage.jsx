// The organiser's analytics overview (Stage 12; FR-13, FR-14, AN-04, AN-06): how their
// events compare, optionally filtered by start date (Nairobi time). Real and synthetic
// events are totalled separately and never mixed. Drafts are not included.
import { zodResolver } from '@hookform/resolvers/zod';
import { Banknote, ChartColumn, Ticket, Users } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { formatPercent } from './format.js';
import { DataTable, Section, StatCard, SyntheticBadge } from './parts.jsx';
import { useAnalyticsOverview } from './queries.js';
import { PageTitle } from '@/components/AppShell.jsx';
import { Link } from '@/components/Link.jsx';
import { Button } from '@/components/ui/button.jsx';
import { Field, Input } from '@/components/ui/field.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { ANALYTICS, FORECAST, errorMessage } from '@/content/copy.js';
import { StatusBadge } from '@/features/events/StatusBadge.jsx';
import { formatShortDate } from '@/lib/datetime.js';
import { formatCount, formatKes } from '@/lib/money.js';

const rangeSchema = z
  .object({
    from: z.union([z.literal(''), z.iso.date({ error: 'Enter a valid date.' })]),
    to: z.union([z.literal(''), z.iso.date({ error: 'Enter a valid date.' })]),
  })
  .refine(({ from, to }) => !from || !to || from <= to, {
    error: 'The end date can’t be before the start date.',
    path: ['to'],
  });

function RangeForm({ onApply }) {
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm({ resolver: zodResolver(rangeSchema), defaultValues: { from: '', to: '' } });

  const apply = handleSubmit(({ from, to }) => onApply({ from: from || null, to: to || null }));
  const clear = () => {
    reset({ from: '', to: '' });
    onApply({ from: null, to: null });
  };

  return (
    <form
      onSubmit={apply}
      noValidate
      aria-label="Filter by event date"
      className="flex flex-col gap-4 sm:flex-row sm:items-end print:hidden"
    >
      <Field label="From" error={errors.from?.message} className="sm:w-52">
        {(props) => <Input type="date" {...props} {...register('from')} />}
      </Field>
      <Field label="To" error={errors.to?.message} className="sm:w-52">
        {(props) => <Input type="date" {...props} {...register('to')} />}
      </Field>
      <div className="flex gap-2 sm:pb-0.5">
        <Button type="submit" size="lg">
          Apply
        </Button>
        <Button type="button" variant="ghost" size="lg" onClick={clear}>
          Clear
        </Button>
      </div>
    </form>
  );
}

function Totals({ totals, label }) {
  return (
    <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label={label}>
      <StatCard
        icon={ChartColumn}
        label="Events"
        value={formatCount(totals.events)}
        detail={`${formatCount(totals.completedEvents)} completed · ${formatCount(totals.cancelledEvents)} cancelled`}
      />
      <StatCard
        icon={Ticket}
        label="Tickets issued"
        value={formatCount(totals.validTickets)}
        detail={`${formatCount(totals.soldTickets)} paid · ${formatCount(totals.freeTickets)} free · ${formatCount(totals.complimentaryTickets)} complimentary`}
      />
      <StatCard
        icon={Users}
        label="Average attendance"
        value={formatPercent(totals.averageAttendanceRate)}
        detail={
          totals.averageNoShowRate === null
            ? 'Across completed events. None yet.'
            : `Across completed events · ${formatPercent(totals.averageNoShowRate)} no-shows`
        }
      />
      <StatCard
        icon={Banknote}
        label="Gross revenue"
        value={formatKes(totals.grossKes)}
        detail={`Complimentary value ${formatKes(totals.complimentaryValueKes)} (not income)`}
      />
    </dl>
  );
}

function EventsTable({ events }) {
  return (
    <DataTable
      caption="Your events"
      captionHidden
      rowKey={(row) => row.id}
      rows={events}
      columns={[
        {
          key: 'title',
          label: 'Event',
          render: (row) => (
            <span className="flex flex-col gap-1">
              <Link
                to={`/organiser/events/${row.id}/analytics`}
                className="rounded font-semibold underline decoration-accent-strong underline-offset-4 hover:text-accent-strong"
              >
                {row.title}
              </Link>
              <span className="text-xs font-normal text-muted-foreground">
                {formatShortDate(row.startsAt)}
                {row.isSynthetic && ` · ${ANALYTICS.synthetic.label}`}
              </span>
            </span>
          ),
        },
        { key: 'status', label: 'Status', render: (row) => <StatusBadge status={row.status} /> },
        {
          key: 'issued',
          label: 'Issued',
          numeric: true,
          render: (r) => formatCount(r.tickets.valid),
        },
        { key: 'in', label: 'Checked in', numeric: true, render: (r) => formatCount(r.checkedIn) },
        {
          key: 'rate',
          label: 'Attendance',
          numeric: true,
          render: (r) => formatPercent(r.attendanceRate),
        },
        {
          key: 'noshow',
          label: 'No-shows',
          numeric: true,
          render: (r) => (r.final ? formatPercent(r.noShowRate) : 'After the event'),
        },
        {
          key: 'cap',
          label: 'Capacity used',
          numeric: true,
          render: (r) => formatPercent(r.capacityUsed),
        },
        { key: 'rev', label: 'Revenue', numeric: true, render: (r) => formatKes(r.grossKes) },
      ]}
    />
  );
}

export function AnalyticsOverviewPage() {
  const [range, setRange] = useState({ from: null, to: null });
  const query = useAnalyticsOverview(range);

  const header = (
    <div className="flex flex-col gap-3">
      <PageTitle>Analytics</PageTitle>
      <p className="text-muted-foreground">
        How your events compare. Drafts aren’t included, and dates are event start dates in East
        Africa Time.
      </p>
    </div>
  );

  if (query.isPending) {
    return (
      <div className="flex flex-col gap-8">
        {header}
        <div
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
          aria-busy="true"
          aria-label="Loading analytics"
        >
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-32 rounded-3xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-8">
      {header}
      <RangeForm onApply={setRange} />

      {query.isError && (
        <Notice
          tone="error"
          title="We couldn’t load your analytics"
          action={
            <Button variant="secondary" size="sm" onClick={() => query.refetch()}>
              Try again
            </Button>
          }
        >
          {errorMessage(query.error)}
        </Notice>
      )}

      {query.data && <OverviewBody overview={query.data.overview} />}
    </div>
  );
}

// Stage 13: how close past forecasts were. Real and synthetic events are never mixed, and
// forecasts from the organiser's own history are kept apart from simulated-data fallbacks.
const SOURCE_LABELS = {
  own_real: 'From your event history',
  own_synthetic: 'From your synthetic test history',
  synthetic_prior: 'Indicative estimates (simulated data)',
};

function AccuracyRows({ groups }) {
  return (
    <DataTable
      caption="Forecast accuracy by forecast type"
      captionHidden
      rowKey={([source]) => source}
      rows={Object.entries(groups)}
      columns={[
        { key: 'source', label: 'Forecasts', render: ([source]) => SOURCE_LABELS[source] },
        { key: 'n', label: 'Events', numeric: true, render: ([, s]) => formatCount(s.events) },
        {
          key: 'mae',
          label: 'Average miss (people)',
          numeric: true,
          render: ([, s]) => s.mae.toLocaleString('en-KE'),
        },
        {
          key: 'wape',
          label: 'Error rate',
          numeric: true,
          render: ([, s]) => formatPercent(s.wape),
        },
        // FB-11: the average of (forecast − actual check-ins) across these events.
        {
          key: 'bias',
          label: 'Average bias',
          numeric: true,
          render: ([, s]) =>
            s.bias === 0
              ? 'None'
              : s.bias > 0
                ? `Over-forecast by ${s.bias}`
                : `Under-forecast by ${-s.bias}`,
        },
        // FB-11: events whose actual check-ins fell inside the forecast's 80% range.
        {
          key: 'range',
          label: 'Within 80% range',
          numeric: true,
          render: ([, s]) =>
            s.rangeEvents ? `${s.withinRange} of ${s.rangeEvents} events` : 'No ranges',
        },
      ]}
    />
  );
}

// FB-11: what each accuracy column means, matching the backend's calculations exactly.
function AccuracyDefinitions() {
  return (
    <details className="rounded-2xl bg-elevated/60 p-4 text-sm">
      <summary className="cursor-pointer font-semibold">What these columns mean</summary>
      <dl className="mt-3 grid gap-3">
        <div>
          <dt className="font-semibold">Average miss (people)</dt>
          <dd className="text-muted-foreground">
            The average size of the gap between the forecast and the people actually checked in,
            ignoring whether it was too high or too low.
          </dd>
        </div>
        <div>
          <dt className="font-semibold">Error rate</dt>
          <dd className="text-muted-foreground">
            All the gaps added together, divided by everyone actually checked in across these
            events. 10% means the forecasts were off by one person for every ten who came.
          </dd>
        </div>
        <div>
          <dt className="font-semibold">Average bias</dt>
          <dd className="text-muted-foreground">
            The average of (forecast − actual check-ins). “Over-forecast by 12” means forecasts were
            on average 12 people too high; “under-forecast” means too low. Gaps in opposite
            directions cancel out here, so read it with the average miss.
          </dd>
        </div>
        <div>
          <dt className="font-semibold">Within 80% range</dt>
          <dd className="text-muted-foreground">
            How many events had actual check-ins inside the forecast’s range. The range is built
            from how wrong earlier forecasts were (the middle 80% of past errors), so about 8 in 10
            events would be expected inside it. Events whose forecast had no range (for example, too
            little history) are not counted.
          </dd>
        </div>
      </dl>
    </details>
  );
}

function ForecastAccuracy({ accuracy }) {
  const real = Object.keys(accuracy.real).length > 0;
  const synthetic = Object.keys(accuracy.synthetic).length > 0;
  return (
    <Section
      id="accuracy-heading"
      title={FORECAST.accuracyTitle}
      description="Forecast made before each event versus the people actually checked in."
    >
      {!real && !synthetic && (
        <p className="text-sm text-muted-foreground">{FORECAST.accuracyEmpty}</p>
      )}
      {real && <AccuracyRows groups={accuracy.real} />}
      {(real || synthetic) && <AccuracyDefinitions />}
      {synthetic && (
        <div className="flex flex-col gap-3">
          <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            <SyntheticBadge /> {FORECAST.accuracySynthetic}
          </p>
          <AccuracyRows groups={accuracy.synthetic} />
        </div>
      )}
    </Section>
  );
}

function OverviewBody({ overview }) {
  const { events, totals, truncated } = overview;
  if (events.length === 0) {
    return <Notice title="Nothing to show yet">{ANALYTICS.empty.overview}</Notice>;
  }
  return (
    <>
      {totals.real.events > 0 && <Totals totals={totals.real} label="Totals for your events" />}
      {totals.synthetic.events > 0 && (
        <Section
          id="synthetic-totals-heading"
          title="Synthetic test events"
          description={ANALYTICS.synthetic.detail}
          action={<SyntheticBadge />}
        >
          <Totals totals={totals.synthetic} label="Totals for synthetic test events" />
        </Section>
      )}
      {overview.forecastAccuracy && <ForecastAccuracy accuracy={overview.forecastAccuracy} />}
      <Section
        id="events-heading"
        title="Event by event"
        description="Cancelled events are listed but left out of the averages."
      >
        {truncated && (
          <p className="text-sm text-muted-foreground">
            Showing your 500 most recent events. Narrow the dates to see older ones.
          </p>
        )}
        <EventsTable events={events} />
      </Section>
    </>
  );
}
