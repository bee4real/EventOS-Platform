// Organiser dashboard: all of the organiser's events, filterable by status, laid out as
// calendar "ticket stubs" so the date reads first (FR-04, TC-01).
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Banknote, CalendarPlus, Clock, MapPin, Ticket, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import { StatusBadge } from './StatusBadge.jsx';
import { useOrganiserEvents } from './queries.js';
import { PageTitle } from '@/components/AppShell.jsx';
import { AnimatedValue } from '@/components/AnimatedValue.jsx';
import { ActivityPanel } from '@/features/organisers/ActivityPanel.jsx';
import { useCan } from '@/features/organisers/queries.js';
import { Button, ButtonLink } from '@/components/ui/button.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { errorMessage, STATUS } from '@/content/copy.js';
import { api } from '@/lib/api.js';
import { cn } from '@/lib/cn.js';
import { formatKes } from '@/lib/money.js';
import { dateBlock, formatShortDate, formatTime } from '@/lib/datetime.js';
import { Link } from '@/components/Link.jsx';

const FILTERS = ['all', 'draft', 'published', 'ongoing', 'completed', 'cancelled'];

// The last 30 days at a glance: events created, tickets issued and gross revenue (confirmed
// paid orders, as in the reports). Shown to accounts that can see analytics.
function PastMonthSummary() {
  const summary = useQuery({
    queryKey: ['organiser-past-month'],
    queryFn: () => api('/organiser/analytics/past-month'),
    select: (data) => data.summary,
  });
  if (summary.isPending) return <Skeleton className="h-32 rounded-3xl" />;
  if (summary.isError) return <Notice tone="error">{errorMessage(summary.error)}</Notice>;
  const stats = [
    { label: 'Events created', value: summary.data.eventsCreated, Icon: CalendarPlus },
    { label: 'Tickets issued', value: summary.data.ticketsIssued, Icon: Ticket },
    {
      label: 'Gross revenue',
      value: summary.data.grossRevenueKes,
      format: formatKes,
      Icon: Banknote,
    },
  ];
  return (
    <section
      aria-labelledby="past-month-heading"
      className="flex flex-col gap-3 rounded-3xl border border-border bg-card p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="past-month-heading" className="text-lg font-bold">
          Your last 30 days
        </h2>
        <p className="text-xs text-muted-foreground">
          {formatShortDate(summary.data.from)} to {formatShortDate(summary.data.to)}
        </p>
      </div>
      <dl className="grid gap-3 sm:grid-cols-3">
        {stats.map(({ label, value, format, Icon }) => (
          <div key={label} className="flex flex-col gap-2 rounded-2xl bg-elevated p-4">
            <dt className="flex items-center gap-2 text-sm font-semibold text-muted-foreground">
              <Icon className="size-4 text-accent-strong" aria-hidden="true" />
              {label}
            </dt>
            <dd className="text-2xl font-extrabold tracking-tight tabular-nums sm:text-3xl">
              <AnimatedValue value={format ? format(value) : value.toLocaleString('en-KE')} />
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-muted-foreground">
        Revenue counts confirmed M-Pesa payments only; free, complimentary and gate cash tickets add
        to tickets issued but not to revenue.
      </p>
    </section>
  );
}

function EventStub({ event }) {
  const { day, month, weekday } = dateBlock(event.startsAt);
  const muted = event.status === 'cancelled' || event.status === 'completed';
  return (
    <li>
      <Link
        to={`/organiser/events/${event.id}`}
        className="group flex items-stretch overflow-hidden rounded-3xl border border-border bg-card transition-colors hover:border-muted-foreground"
      >
        <div
          className={cn(
            'flex w-20 shrink-0 flex-col items-center justify-center border-r-2 border-dashed border-background py-4 sm:w-24',
            muted ? 'bg-elevated text-muted-foreground' : 'bg-accent text-accent-foreground',
          )}
        >
          <span className="text-xs font-bold tracking-widest uppercase">{month}</span>
          <span className="text-3xl leading-none font-black tabular-nums sm:text-4xl">{day}</span>
          <span className="text-xs font-semibold">{weekday}</span>
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-3 p-4 sm:flex-row sm:items-center sm:gap-6 sm:p-5">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <p
              className={cn(
                'truncate text-lg font-bold tracking-tight',
                event.status === 'cancelled' && 'text-muted-foreground line-through',
              )}
            >
              {event.title}
            </p>
            <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <Clock className="size-3.5" aria-hidden="true" />
                {formatTime(event.startsAt)}
                <span className="sr-only">, {formatShortDate(event.startsAt)}</span>
              </span>
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <MapPin className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{event.venue}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Users className="size-3.5" aria-hidden="true" />
                {event.capacity.toLocaleString('en-KE')}
                <span className="sr-only">capacity</span>
              </span>
            </p>
          </div>
          <div className="flex items-center justify-between gap-3 sm:justify-end">
            <StatusBadge status={event.status} />
            <ArrowRight
              className="size-5 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
              aria-hidden="true"
            />
          </div>
        </div>
      </Link>
    </li>
  );
}

function EmptyState() {
  return (
    <div className="flex flex-col items-center gap-5 rounded-3xl border border-dashed border-muted-foreground/60 px-6 py-16 text-center">
      <div className="grid size-14 place-items-center rounded-2xl bg-accent text-accent-foreground">
        <CalendarPlus className="size-7" aria-hidden="true" />
      </div>
      <div className="flex max-w-md flex-col gap-2">
        <h2 className="text-xl font-bold">Your first event starts here</h2>
        <p className="text-muted-foreground">
          Add the name, venue, date and capacity. It stays a draft, visible only to you, until you
          publish it.
        </p>
      </div>
      <ButtonLink to="/organiser/events/new" size="lg">
        <CalendarPlus aria-hidden="true" />
        Create an event
      </ButtonLink>
    </div>
  );
}

export function EventsDashboard() {
  const { data: events, isPending, isError, error, refetch, isFetching } = useOrganiserEvents();
  const [filter, setFilter] = useState('all');
  const isOwner = useCan('owner');
  const canSeeActivity = useCan('analytics.view');

  const counts = useMemo(() => {
    const result = { all: events?.length ?? 0 };
    for (const status of FILTERS.slice(1)) {
      result[status] = events?.filter((e) => e.status === status).length ?? 0;
    }
    return result;
  }, [events]);
  const visible = filter === 'all' ? events : events?.filter((e) => e.status === filter);

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-col gap-2">
          <p className="text-sm font-semibold text-accent-strong">Organiser</p>
          <PageTitle>Your events</PageTitle>
        </div>
        {events?.length > 0 && isOwner && (
          <ButtonLink to="/organiser/events/new" size="lg">
            <CalendarPlus aria-hidden="true" />
            New event
          </ButtonLink>
        )}
      </div>

      {isPending && (
        <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading your events">
          <Skeleton className="h-24 rounded-3xl" />
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-28 rounded-3xl" />
          ))}
        </div>
      )}

      {isError && (
        <Notice
          tone="error"
          title="We couldn’t load your events"
          action={
            <Button variant="secondary" size="sm" onClick={() => refetch()} loading={isFetching}>
              Try again
            </Button>
          }
        >
          {errorMessage(error)}
        </Notice>
      )}

      {events?.length === 0 && <EmptyState />}

      {events?.length > 0 && (
        <>
          {canSeeActivity && <PastMonthSummary />}
          <div className="flex flex-col gap-4">
            <div
              role="group"
              aria-label="Filter events by status"
              className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0"
            >
              {FILTERS.map((value) => {
                const selected = filter === value;
                return (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setFilter(value)}
                    className={cn(
                      'inline-flex h-9 shrink-0 items-center gap-2 rounded-full border px-3.5 text-sm font-semibold transition-colors',
                      selected
                        ? 'border-foreground bg-foreground text-background'
                        : 'border-border text-muted-foreground hover:border-muted-foreground hover:text-foreground',
                    )}
                  >
                    {value === 'all' ? 'All' : STATUS[value].label}
                    <span className="tabular-nums opacity-80">{counts[value]}</span>
                  </button>
                );
              })}
            </div>
            {visible.length > 0 ? (
              <ul className="flex flex-col gap-3" aria-label="Events">
                {visible.map((event) => (
                  <EventStub key={event.id} event={event} />
                ))}
              </ul>
            ) : (
              <p className="rounded-3xl border border-dashed border-border px-6 py-10 text-center text-muted-foreground">
                No {STATUS[filter]?.label.toLowerCase()} events right now.
              </p>
            )}
          </div>
          {canSeeActivity && <ActivityPanel events={events} />}
        </>
      )}
    </div>
  );
}
