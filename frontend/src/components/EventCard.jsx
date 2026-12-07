// The public event card (FR-06; FB-01, FB-02, FB-05, FB-20, FB-26). Keeps the physical
// ticket design (date stub + perforation) and adds the main photograph on the right, fading
// into the card towards the left. The whole card opens the event (a stretched link); the
// organiser link sits above it, so links are never nested.
import { ArrowRight, Clock, MapPin } from 'lucide-react';
import { m } from 'motion/react';
import { Link } from '@/components/Link.jsx';
import { CATEGORIES } from '@/content/copy.js';
import { DateStub } from '@/features/attendee/parts.jsx';
import { cn } from '@/lib/cn.js';
import { formatShortDate, formatTime } from '@/lib/datetime.js';
import { formatCount, formatKes } from '@/lib/money.js';

function priceLine(event) {
  if (event.status === 'completed') return 'Past event';
  if (!event.hasTickets) return 'Tickets coming soon';
  if (event.soldOut) return 'Sold out';
  return event.priceFrom === 0 ? 'Free tickets' : `From ${formatKes(event.priceFrom)}`;
}

export function OrganiserChip({ organiser, className }) {
  if (!organiser) return null;
  return (
    <Link
      to={`/organisers/${organiser.id}`}
      className={cn(
        'relative z-10 inline-flex max-w-full items-center gap-2 rounded-full py-0.5 pr-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground',
        className,
      )}
    >
      {organiser.avatarUrl ? (
        <img
          src={organiser.avatarUrl}
          alt=""
          width={24}
          height={24}
          loading="lazy"
          className="size-6 shrink-0 rounded-full object-cover"
        />
      ) : (
        <span
          aria-hidden="true"
          className="grid size-6 shrink-0 place-items-center rounded-full bg-elevated text-[0.65rem] font-bold text-foreground"
        >
          {organiser.name.slice(0, 1).toUpperCase()}
        </span>
      )}
      <span className="truncate">
        <span className="sr-only">Organised by </span>
        {organiser.name}
      </span>
    </Link>
  );
}

export function EventCard({ event, index = 0 }) {
  const past = event.status === 'completed';
  const muted = past || event.soldOut;
  return (
    <m.li
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      // Only the first few cards are staggered; long lists never animate item by item.
      transition={{ duration: 0.35, delay: Math.min(index, 6) * 0.05, ease: [0.2, 0.8, 0.2, 1] }}
      whileHover={{ y: -3 }}
      className="group relative flex min-h-40 items-stretch overflow-hidden rounded-3xl border border-border bg-card shadow-sm transition-[border-color,box-shadow] hover:border-muted-foreground hover:shadow-lg"
    >
      {event.mainImage && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 w-[58%] sm:w-1/2"
        >
          <img
            src={event.mainImage.thumbUrl}
            alt=""
            loading="lazy"
            decoding="async"
            className={cn(
              'event-photo size-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.04]',
              muted && 'grayscale-[60%]',
            )}
          />
          <div className="event-photo-wash absolute inset-0" />
        </div>
      )}
      <DateStub iso={event.startsAt} muted={muted} className="relative" />
      <div
        className={cn(
          'relative flex min-w-0 flex-1 flex-col justify-between gap-3 p-4 sm:p-5',
          event.mainImage && 'pr-[34%] sm:pr-[38%]',
        )}
      >
        <div className="flex min-w-0 flex-col gap-1.5">
          {event.categories?.length > 0 && (
            <p className="flex flex-wrap gap-1.5">
              {event.categories.slice(0, 2).map((c) => (
                <span
                  key={c}
                  className="rounded-full bg-elevated px-2 py-0.5 text-xs font-semibold text-foreground"
                >
                  {CATEGORIES[c]}
                </span>
              ))}
            </p>
          )}
          <Link
            to={`/events/${event.id}`}
            className="text-lg leading-snug font-bold tracking-tight break-words after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:rounded-3xl focus-visible:after:outline-2 focus-visible:after:outline-accent-strong"
          >
            {event.title}
          </Link>
          <p className="flex flex-col gap-1 text-sm text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <Clock className="size-3.5 shrink-0" aria-hidden="true" />
              {formatTime(event.startsAt)}
              <span className="sr-only">, {formatShortDate(event.startsAt)}</span>
            </span>
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <MapPin className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{event.venue}</span>
            </span>
          </p>
          <OrganiserChip organiser={event.organiser} className="-ml-0.5 self-start" />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span
            className={
              muted || !event.hasTickets
                ? 'text-sm font-semibold text-muted-foreground'
                : 'text-sm font-bold text-accent-strong'
            }
          >
            {priceLine(event)}
            {event.remainingTickets !== null && event.remainingTickets !== undefined && !past && (
              <span className="ml-2 font-semibold text-foreground">
                · {formatCount(event.remainingTickets)} left
              </span>
            )}
          </span>
          <ArrowRight
            className="size-5 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
            aria-hidden="true"
          />
        </div>
      </div>
    </m.li>
  );
}
