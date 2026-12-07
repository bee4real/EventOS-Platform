// Public event discovery (FR-06; FB-20): search, categories, upcoming/past and a calendar.
// Filters live in the URL (shareable, back-button friendly); the backend does the filtering.
// Since round 3 (2026-11-17) the explorer is a section of the landing page, which is served at
// both / and /events, so the two are identical.
import {
  CalendarDays,
  CalendarSearch,
  ChevronLeft,
  ChevronRight,
  List,
  Search,
  X,
} from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { useMemo, useState } from 'react';
import { usePublicEventPages, usePublicEvents } from './queries.js';
import { EventCard } from '@/components/EventCard.jsx';
import { Link } from '@/components/Link.jsx';
import { Button } from '@/components/ui/button.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { inputClasses } from '@/components/ui/field.jsx';
import { CATEGORIES, errorMessage } from '@/content/copy.js';
import { cn } from '@/lib/cn.js';
import { TIME_ZONE } from '@/lib/datetime.js';
import { useSearchParams } from '@/lib/router.js';
import { updateSearch } from '@/lib/search-params.js';

// Nairobi has no daylight saving: a calendar day is [00:00, 24:00) at UTC+3.
const nairobiDayKey = (iso) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(new Date(iso));
const monthStartIso = (year, month) =>
  `${year}-${String(month + 1).padStart(2, '0')}-01T00:00:00+03:00`;

function currentNairobiMonth() {
  const [y, mo] = nairobiDayKey(new Date().toISOString()).split('-').map(Number);
  return { year: y, month: mo - 1 };
}

export function CategoryChips({ selected, onToggle, className }) {
  return (
    <div role="group" aria-label="Categories" className={cn('flex flex-wrap gap-2', className)}>
      {Object.entries(CATEGORIES).map(([value, label]) => {
        const on = selected.includes(value);
        return (
          <button
            key={value}
            type="button"
            aria-pressed={on}
            onClick={() => onToggle(value)}
            className={cn(
              'inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-sm font-semibold transition-[background-color,border-color,color,transform] active:scale-95',
              on
                ? 'border-transparent bg-accent text-accent-foreground'
                : 'border-muted-foreground/60 text-foreground hover:border-foreground',
            )}
          >
            {label}
            {on && <X className="size-3.5" aria-hidden="true" />}
          </button>
        );
      })}
    </div>
  );
}

export function SearchBox({
  id = 'event-search',
  defaultValue = '',
  onSearch,
  label = 'Search events',
  className,
}) {
  const [value, setValue] = useState(defaultValue);
  return (
    <form
      role="search"
      className={cn('relative flex w-full items-center', className)}
      onSubmit={(e) => {
        e.preventDefault();
        onSearch(value.trim());
      }}
    >
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <Search
        className="pointer-events-none absolute left-4 size-5 text-muted-foreground"
        aria-hidden="true"
      />
      <input
        id={id}
        type="search"
        value={value}
        maxLength={100}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Search events, venues or organisers"
        className={cn(inputClasses, 'h-14 rounded-2xl pr-28 pl-12 text-base')}
      />
      <Button type="submit" className="absolute right-2 h-10">
        Search
      </Button>
    </form>
  );
}

function EventGrid({ events, label = 'Events' }) {
  return (
    <ul className="grid gap-3 md:grid-cols-2" aria-label={label}>
      {events.map((event, i) => (
        <EventCard key={event.id} event={event} index={i} />
      ))}
    </ul>
  );
}

function LoadingGrid() {
  return (
    <ul className="grid gap-3 md:grid-cols-2" aria-busy="true" aria-label="Loading events">
      {[0, 1, 2, 3].map((i) => (
        <li key={i}>
          <Skeleton className="h-40 rounded-3xl" />
        </li>
      ))}
    </ul>
  );
}

function EmptyState({ filtered }) {
  return (
    <div className="flex flex-col items-center gap-4 rounded-3xl border border-dashed border-muted-foreground/60 px-6 py-16 text-center">
      <div className="grid size-14 place-items-center rounded-2xl bg-accent text-accent-foreground">
        <CalendarSearch className="size-7" aria-hidden="true" />
      </div>
      <div className="flex max-w-sm flex-col gap-1">
        <h3 className="text-xl font-bold">
          {filtered ? 'No events match' : 'Nothing on just yet'}
        </h3>
        <p className="text-muted-foreground">
          {filtered
            ? 'Try another search or fewer categories.'
            : 'New events appear here as soon as organisers publish them. Check back soon.'}
        </p>
      </div>
      {filtered && (
        <Link
          to={window.location.pathname}
          className="text-sm font-semibold text-accent-strong underline"
        >
          Clear filters
        </Link>
      )}
    </div>
  );
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const selectedDayLabel = (key) =>
  `Events on ${new Intl.DateTimeFormat('en-KE', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(`${key}T00:00:00Z`))}`;

// Choosing a day takes the visitor to that day's list: it scrolls into view (instantly for
// reduced-motion users) and its heading takes focus, so keyboard and screen-reader users
// land there too. A callback ref, because the list mounts after the previous one's exit.
function revealDayList(node) {
  if (!node) return;
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  node.scrollIntoView?.({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  node.focus({ preventScroll: true });
}

// FB-20: a month calendar of upcoming and past events. Days with events are buttons that
// list that day's events below the grid.
function EventsCalendar({ q, categories }) {
  const [{ year, month }, setMonth] = useState(currentNairobiMonth);
  const [selectedDay, setSelectedDay] = useState(null);
  const from = monthStartIso(year, month);
  const to = month === 11 ? monthStartIso(year + 1, 0) : monthStartIso(year, month + 1);
  const query = usePublicEvents({ scope: 'all', q, categories, from, to, limit: 200 });

  const byDay = useMemo(() => {
    const map = new Map();
    for (const event of query.data ?? []) {
      const key = nairobiDayKey(event.startsAt);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(event);
    }
    return map;
  }, [query.data]);

  const first = new Date(Date.UTC(year, month, 1));
  const lead = (first.getUTCDay() + 6) % 7; // Monday-first grid
  const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const today = nairobiDayKey(new Date().toISOString());
  const monthLabel = new Intl.DateTimeFormat('en-KE', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(first);
  const shift = (delta) => {
    setSelectedDay(null);
    setMonth(({ year: y, month: mo }) => {
      const total = y * 12 + mo + delta;
      return { year: Math.floor(total / 12), month: total % 12 };
    });
  };
  const selectedEvents = selectedDay ? (byDay.get(selectedDay) ?? []) : [];

  return (
    <section aria-labelledby="calendar-heading" className="flex flex-col gap-5">
      <div className="flex items-center justify-between gap-3">
        <h2 id="calendar-heading" className="text-xl font-bold" aria-live="polite">
          {monthLabel}
        </h2>
        <div className="flex gap-2">
          <Button
            variant="secondary"
            size="icon"
            onClick={() => shift(-1)}
            aria-label="Previous month"
          >
            <ChevronLeft aria-hidden="true" />
          </Button>
          <Button variant="secondary" size="icon" onClick={() => shift(1)} aria-label="Next month">
            <ChevronRight aria-hidden="true" />
          </Button>
        </div>
      </div>
      {query.isError && <Notice tone="error">{errorMessage(query.error)}</Notice>}
      <div
        className="grid grid-cols-7 gap-1 rounded-3xl border border-border bg-card p-2 sm:gap-2 sm:p-4"
        aria-busy={query.isPending}
      >
        {WEEKDAYS.map((d) => (
          <div
            key={d}
            className="py-1 text-center text-xs font-bold text-muted-foreground uppercase"
          >
            {d}
          </div>
        ))}
        {Array.from({ length: lead }, (_, i) => (
          <div key={`lead-${i}`} />
        ))}
        {Array.from({ length: days }, (_, i) => {
          const day = i + 1;
          const key = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          const events = byDay.get(key) ?? [];
          const isToday = key === today;
          const label = `${day} ${monthLabel}${events.length ? `, ${events.length} event${events.length > 1 ? 's' : ''}` : ''}`;
          return events.length ? (
            <button
              key={key}
              type="button"
              aria-label={label}
              aria-pressed={selectedDay === key}
              onClick={() => setSelectedDay(selectedDay === key ? null : key)}
              className={cn(
                'flex aspect-square flex-col items-center justify-center gap-1 rounded-xl text-sm font-bold transition-[background-color,transform] active:scale-95',
                selectedDay === key
                  ? 'bg-accent text-accent-foreground'
                  : 'bg-elevated text-foreground hover:bg-border',
              )}
            >
              <span className="tabular-nums">{day}</span>
              <span className="flex gap-0.5" aria-hidden="true">
                {events.slice(0, 3).map((e) => (
                  <span
                    key={e.id}
                    className={cn(
                      'size-1.5 rounded-full',
                      selectedDay === key ? 'bg-accent-foreground' : 'bg-accent-strong',
                    )}
                  />
                ))}
              </span>
            </button>
          ) : (
            <div
              key={key}
              className={cn(
                'flex aspect-square items-center justify-center rounded-xl text-sm text-muted-foreground tabular-nums',
                isToday && 'ring-1 ring-muted-foreground',
              )}
            >
              <span className="sr-only">{label}</span>
              <span aria-hidden="true">{day}</span>
            </div>
          );
        })}
      </div>
      <AnimatePresence mode="wait">
        {selectedDay && (
          <m.div
            key={selectedDay}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
          >
            <h3
              ref={revealDayList}
              tabIndex={-1}
              className="mb-4 scroll-mt-24 text-lg font-bold outline-none"
            >
              {selectedDayLabel(selectedDay)}
            </h3>
            <EventGrid events={selectedEvents} label="Events on the selected day" />
          </m.div>
        )}
      </AnimatePresence>
      {!selectedDay && query.data?.length === 0 && (
        <p className="text-sm text-muted-foreground">No events this month.</p>
      )}
    </section>
  );
}

const SCOPES = [
  ['upcoming', 'Upcoming'],
  ['past', 'Past'],
];

// The "Coming up" section: search, categories, upcoming/past, list or calendar.
export function EventsExplorer({ id = 'coming-up', title = 'Coming up' }) {
  const params = useSearchParams();
  const q = params.get('q') ?? '';
  const categories = params.getAll('categories').filter((c) => c in CATEGORIES);
  const scope = params.get('scope') === 'past' ? 'past' : 'upcoming';
  const view = params.get('view') === 'calendar' ? 'calendar' : 'list';
  // Defaults are left out of the request (upcoming events, no filters).
  const query = usePublicEventPages({
    scope: scope === 'past' ? 'past' : undefined,
    q,
    categories,
  });
  const events = query.data?.pages.flatMap((page) => page.events);
  const filtered = Boolean(q || categories.length);

  const toggleCategory = (value) =>
    updateSearch(params, {
      categories: categories.includes(value)
        ? categories.filter((c) => c !== value)
        : [...categories, value],
    });

  return (
    <section id={id} aria-labelledby={`${id}-heading`} className="flex scroll-mt-24 flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h2
          id={`${id}-heading`}
          tabIndex={-1}
          className="text-2xl font-extrabold tracking-tight outline-none sm:text-3xl"
        >
          {title}
        </h2>
        <p className="text-sm text-muted-foreground">
          Search, filter by category, or switch to the calendar. Times are in East Africa Time
          (EAT).
        </p>
      </div>

      <div className="flex flex-col gap-4">
        <SearchBox
          key={q}
          id="explorer-search"
          defaultValue={q}
          onSearch={(value) => updateSearch(params, { q: value })}
        />
        <CategoryChips selected={categories} onToggle={toggleCategory} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            role="group"
            aria-label="Show"
            className="inline-flex rounded-xl border border-border bg-card p-1"
          >
            {view === 'list' &&
              SCOPES.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={scope === value}
                  onClick={() => updateSearch(params, { scope: value === 'past' ? 'past' : '' })}
                  className={cn(
                    'h-9 rounded-lg px-4 text-sm font-semibold transition-colors',
                    scope === value
                      ? 'bg-elevated text-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {label}
                </button>
              ))}
            {view === 'calendar' && (
              <span className="px-3 py-2 text-sm font-semibold">All dates</span>
            )}
          </div>
          <div
            role="group"
            aria-label="View"
            className="inline-flex rounded-xl border border-border bg-card p-1"
          >
            {[
              ['list', 'List', List],
              ['calendar', 'Calendar', CalendarDays],
            ].map(([value, label, Icon]) => (
              <button
                key={value}
                type="button"
                aria-pressed={view === value}
                onClick={() =>
                  updateSearch(params, { view: value === 'calendar' ? 'calendar' : '' })
                }
                className={cn(
                  'inline-flex h-9 items-center gap-2 rounded-lg px-3 text-sm font-semibold transition-colors',
                  view === value
                    ? 'bg-elevated text-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <Icon className="size-4" aria-hidden="true" />
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {view === 'calendar' ? (
        <EventsCalendar q={q} categories={categories} />
      ) : (
        <>
          {query.isPending && <LoadingGrid />}
          {query.isError && (
            <Notice
              tone="error"
              title="We couldn’t load events"
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => query.refetch()}
                  loading={query.isFetching}
                >
                  Try again
                </Button>
              }
            >
              {errorMessage(query.error)}
            </Notice>
          )}
          {events?.length === 0 && <EmptyState filtered={filtered} />}
          {events?.length > 0 && <EventGrid events={events} />}
          {query.hasNextPage && (
            <Button
              variant="secondary"
              className="self-center"
              onClick={() => query.fetchNextPage()}
              loading={query.isFetchingNextPage}
            >
              Show more events
            </Button>
          )}
        </>
      )}
    </section>
  );
}
