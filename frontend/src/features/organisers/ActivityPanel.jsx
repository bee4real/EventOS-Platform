// FB-15 / FB-18: a compact live activity window. Entries come only from the server-side
// activity log (who, what, which event, when). Scrolls internally, filters by kind and event,
// loads older entries on request and refreshes every 5 seconds. List items are not animated
// (continuously updating data, FB-26).
import { Activity, ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { describeActivity } from './activity-copy.js';
import { useActivity } from './queries.js';
import { Button } from '@/components/ui/button.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { errorMessage, ROLE_LABELS } from '@/content/copy.js';
import { api } from '@/lib/api.js';
import { cn } from '@/lib/cn.js';
import { formatShortDate, formatTime } from '@/lib/datetime.js';

const GROUPS = [
  ['', 'Everything'],
  ['gate', 'Admissions & scans'],
  ['tickets', 'Tickets'],
  ['payments', 'Payments'],
  ['staff', 'Gate staff'],
  ['events', 'Event changes'],
  ['access', 'Sign-ins & team'],
];

export function ActivityPanel({ eventId, events = [], className, title = 'Live activity' }) {
  const [group, setGroup] = useState('');
  const [event, setEvent] = useState(eventId ?? '');
  const [pages, setPages] = useState([]);
  const filters = { group, eventId: eventId ?? event, limit: 25 };
  const live = useActivity(filters);
  // Newest first; a refresh can overlap entries already loaded as older pages.
  const entries = [
    ...new Map(
      [...(live.data?.entries ?? []), ...pages.flatMap((p) => p.entries)].map((e) => [e.id, e]),
    ).values(),
  ].sort((a, b) => b.id - a.id);
  const nextBefore = pages.length ? pages.at(-1).nextBefore : live.data?.nextBefore;
  const [loadingOlder, setLoadingOlder] = useState(false);

  // Not available to this account (or an older backend): show nothing rather than an error.
  if (live.error?.status === 404 || live.error?.status === 403) return null;

  const loadOlder = async () => {
    setLoadingOlder(true);
    try {
      const qs = new URLSearchParams(
        Object.entries({ ...filters, before: nextBefore }).filter(([, v]) => v),
      );
      const page = await api(`/organiser/activity?${qs}`);
      setPages((all) => [...all, page]);
    } finally {
      setLoadingOlder(false);
    }
  };
  const changeFilter = (setter) => (e) => {
    setPages([]);
    setter(e.target.value);
  };

  return (
    <section
      aria-labelledby="activity-heading"
      className={cn(
        'flex flex-col gap-3 rounded-3xl border border-border bg-card p-4 sm:p-5',
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="activity-heading" className="flex items-center gap-2 text-base font-bold">
          <span className="relative flex size-2.5" aria-hidden="true">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-accent-strong opacity-60 motion-reduce:animate-none" />
            <span className="relative inline-flex size-2.5 rounded-full bg-accent-strong" />
          </span>
          {title}
        </h2>
        <div className="flex flex-wrap gap-2">
          <label className="sr-only" htmlFor="activity-group">
            Show
          </label>
          <select
            id="activity-group"
            value={group}
            onChange={changeFilter(setGroup)}
            className="h-9 rounded-lg border border-muted-foreground/70 bg-background px-2 text-sm"
          >
            {GROUPS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          {!eventId && events.length > 0 && (
            <>
              <label className="sr-only" htmlFor="activity-event">
                Event
              </label>
              <select
                id="activity-event"
                value={event}
                onChange={changeFilter(setEvent)}
                className="h-9 max-w-44 rounded-lg border border-muted-foreground/70 bg-background px-2 text-sm"
              >
                <option value="">All events</option>
                {events.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.title}
                  </option>
                ))}
              </select>
            </>
          )}
        </div>
      </div>
      {live.isPending && <Skeleton className="h-40 rounded-2xl" />}
      {live.isError && <Notice tone="error">{errorMessage(live.error)}</Notice>}
      {live.data && entries.length === 0 && (
        <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Activity className="size-4" aria-hidden="true" />
          Nothing yet. Activity appears here as it happens.
        </p>
      )}
      {entries.length > 0 && (
        <div
          className="max-h-96 overflow-y-auto overscroll-contain rounded-2xl border border-border"
          tabIndex={0}
          aria-label="Activity entries"
        >
          <ol className="divide-y divide-border">
            {entries.map((entry) => (
              <li key={entry.id} className="flex flex-col gap-0.5 px-3 py-2.5 text-sm">
                <p>
                  <span className="font-semibold">{entry.actor.name ?? 'EventOS'}</span>{' '}
                  {entry.actor.role && entry.actor.role !== 'system' && (
                    <span className="text-xs text-muted-foreground">
                      ({ROLE_LABELS[entry.actor.role] ?? entry.actor.role}){' '}
                    </span>
                  )}
                  {describeActivity(entry)}
                </p>
                <p className="text-xs text-muted-foreground">
                  <time dateTime={entry.occurredAt}>
                    {formatShortDate(entry.occurredAt)}, {formatTime(entry.occurredAt)}
                  </time>
                  {entry.event && !eventId && <> · {entry.event.title}</>}
                </p>
              </li>
            ))}
          </ol>
          {nextBefore && (
            <div className="border-t border-border p-2">
              <Button
                variant="ghost"
                size="sm"
                className="w-full"
                onClick={loadOlder}
                loading={loadingOlder}
              >
                {!loadingOlder && <ChevronDown aria-hidden="true" />}
                Show older
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
