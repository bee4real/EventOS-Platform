// A published event for attendees (FR-06): details, public ticket types with availability,
// free tickets (TKT-01, TKT-04) and M-Pesa checkout for paid ones (Stage 10).
import {
  ArrowLeft,
  CalendarDays,
  Clock,
  ExternalLink,
  Gift,
  MapPin,
  Smartphone,
  Ticket,
  Users,
} from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { useState } from 'react';
import { CheckoutDialog } from './CheckoutDialog.jsx';
import { AvailabilityLabel } from './parts.jsx';
import { useClaimTicket, usePublicEvent } from './queries.js';
import { PageTitle } from '@/components/AppShell.jsx';
import { OrganiserChip } from '@/components/EventCard.jsx';
import { Link } from '@/components/Link.jsx';
import { Button, ButtonLink } from '@/components/ui/button.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { CATEGORIES, errorMessage } from '@/content/copy.js';
import { formatDate, formatTime } from '@/lib/datetime.js';
import { formatCount, formatPrice } from '@/lib/money.js';
import { navigate, signInLink } from '@/lib/router.js';

function BackLink() {
  return (
    <Link
      to="/events"
      className="inline-flex w-fit items-center gap-1.5 rounded-lg text-sm font-semibold text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="size-4" aria-hidden="true" />
      All events
    </Link>
  );
}

// Disabled buttons that still carry information stay readable (muted text on the elevated
// surface: 7:1 dark, 4.6:1 light) instead of fading out.
const INFO_BUTTON =
  'border border-border bg-elevated text-muted-foreground shadow-none disabled:opacity-100';

// The action for one ticket type, depending on who is looking and what is left.
function TicketAction({ eventId, ticketType, user, onClaim, claiming, onBuy }) {
  if (ticketType.claimedTicketId) {
    return (
      <ButtonLink to={`/tickets/${ticketType.claimedTicketId}`} variant="secondary">
        <Ticket aria-hidden="true" />
        View your ticket
      </ButtonLink>
    );
  }
  if (ticketType.availability === 'sold_out') {
    return (
      <Button disabled className={INFO_BUTTON}>
        Sold out
      </Button>
    );
  }
  if (!user) {
    return (
      <ButtonLink to={signInLink(`/events/${eventId}`)}>
        {ticketType.isFree ? <Gift aria-hidden="true" /> : <Smartphone aria-hidden="true" />}
        {ticketType.isFree ? 'Sign in to get a free ticket' : 'Sign in to buy'}
      </ButtonLink>
    );
  }
  if (user.role !== 'attendee') {
    return <p className="text-sm text-muted-foreground">Tickets are for attendee accounts.</p>;
  }
  if (!ticketType.isFree) {
    return (
      <Button onClick={onBuy}>
        <Smartphone aria-hidden="true" />
        Buy with M-Pesa
      </Button>
    );
  }
  return (
    <Button onClick={onClaim} loading={claiming}>
      {!claiming && <Gift aria-hidden="true" />}
      Get free ticket
    </Button>
  );
}

// FB-02: the event's photographs. The main one leads; others can be browsed.
function Gallery({ images, title }) {
  const [index, setIndex] = useState(0);
  if (!images?.length) return null;
  const current = images[Math.min(index, images.length - 1)];
  return (
    <div className="flex flex-col gap-2">
      <div className="relative aspect-[16/9] overflow-hidden rounded-3xl bg-elevated sm:aspect-[21/9]">
        <AnimatePresence mode="popLayout" initial={false}>
          <m.img
            key={current.id}
            src={current.url}
            alt={
              images.length > 1 ? `${title}, photo ${index + 1} of ${images.length}` : `${title}`
            }
            initial={{ opacity: 0, scale: 1.02 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.4 }}
            className="absolute inset-0 size-full object-cover"
          />
        </AnimatePresence>
      </div>
      {images.length > 1 && (
        <ul className="flex gap-2 overflow-x-auto pb-1" aria-label="Photos">
          {images.map((image, i) => (
            <li key={image.id} className="shrink-0">
              <button
                type="button"
                aria-label={`Show photo ${i + 1}`}
                aria-pressed={i === index}
                onClick={() => setIndex(i)}
                className={
                  i === index
                    ? 'block overflow-hidden rounded-xl ring-2 ring-accent-strong'
                    : 'block overflow-hidden rounded-xl opacity-70 transition-opacity hover:opacity-100'
                }
              >
                <img
                  src={image.thumbUrl}
                  alt=""
                  className="h-14 w-20 object-cover"
                  loading="lazy"
                />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function TicketTypeCard({ eventId, ticketType, user }) {
  const claim = useClaimTicket(eventId);
  const toast = useToast();
  const [error, setError] = useState(null);
  const [buying, setBuying] = useState(false);

  const onClaim = () =>
    claim.mutate(ticketType.id, {
      onSuccess: ({ ticket }) => {
        toast.show('You’re in! Your ticket is ready.');
        navigate(`/tickets/${ticket.id}`);
      },
      onError: (err) => setError(errorMessage(err)),
    });

  const soldOut = ticketType.availability === 'sold_out';
  return (
    <li className="flex flex-col gap-4 rounded-3xl border border-border bg-card p-5 sm:flex-row sm:items-center sm:gap-6">
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <h3 className="text-lg font-bold tracking-tight break-words">{ticketType.name}</h3>
        {ticketType.description && (
          <p className="text-sm text-muted-foreground break-words">{ticketType.description}</p>
        )}
        <AvailabilityLabel
          availability={ticketType.availability}
          remaining={ticketType.remaining}
        />
      </div>
      <div className="flex flex-col gap-3 sm:items-end">
        <p
          className={
            soldOut
              ? 'text-2xl font-extrabold tracking-tight text-muted-foreground tabular-nums'
              : 'text-2xl font-extrabold tracking-tight tabular-nums'
          }
        >
          {formatPrice(ticketType.priceKes)}
        </p>
        <TicketAction
          eventId={eventId}
          ticketType={ticketType}
          user={user}
          onClaim={onClaim}
          claiming={claim.isPending}
          onBuy={() => setBuying(true)}
        />
        {error && (
          <p role="alert" className="text-sm font-medium sm:text-right">
            {error}
          </p>
        )}
      </div>
      <CheckoutDialog
        open={buying}
        eventId={eventId}
        ticketType={buying ? ticketType : null}
        onClose={() => setBuying(false)}
      />
    </li>
  );
}

export function PublicEventPage({ eventId, user }) {
  const { data: event, isPending, isError, error, refetch } = usePublicEvent(eventId);

  if (isPending) {
    return (
      <div className="flex flex-col gap-6" aria-busy="true" aria-label="Loading event">
        <Skeleton className="h-5 w-24" />
        <Skeleton className="h-12 w-3/4" />
        <Skeleton className="h-40 rounded-3xl" />
      </div>
    );
  }
  if (isError) {
    return (
      <div className="flex flex-col gap-6">
        <BackLink />
        <Notice
          tone="error"
          title={
            error?.code === 'not_found'
              ? 'This event isn’t available'
              : 'We couldn’t load this event'
          }
          action={
            error?.code !== 'not_found' && (
              <Button variant="secondary" size="sm" onClick={() => refetch()}>
                Try again
              </Button>
            )
          }
        >
          {error?.code === 'not_found'
            ? 'It may have been cancelled or not be published yet.'
            : errorMessage(error)}
        </Notice>
      </div>
    );
  }

  const past = event.status === 'completed';
  const osmUrl = event.venueLocation
    ? `https://www.openstreetmap.org/?mlat=${event.venueLocation.lat}&mlon=${event.venueLocation.lon}#map=17/${event.venueLocation.lat}/${event.venueLocation.lon}`
    : null;

  return (
    <article className="flex flex-col gap-8">
      <div className="flex flex-col gap-4">
        <BackLink />
        <Gallery images={event.images} title={event.title} />
        {event.categories?.length > 0 && (
          <p className="flex flex-wrap gap-2">
            {event.categories.map((c) => (
              <Link
                key={c}
                to={`/events?categories=${c}`}
                className="rounded-full bg-elevated px-3 py-1 text-sm font-semibold transition-colors hover:bg-border"
              >
                {CATEGORIES[c]}
              </Link>
            ))}
          </p>
        )}
        <PageTitle className="break-words">{event.title}</PageTitle>
        <OrganiserChip organiser={event.organiser} className="self-start text-base" />
        {past && (
          <Notice title="This event has ended">
            It’s shown here as part of the organiser’s past events. Tickets are no longer on sale.
          </Notice>
        )}
        <dl className="grid gap-3 sm:grid-cols-3">
          {[
            [CalendarDays, 'Date', formatDate(event.startsAt)],
            [
              Clock,
              'Time (EAT)',
              `${formatTime(event.startsAt)}${event.endsAt ? ` – ${formatTime(event.endsAt)}` : ''}`,
            ],
            [
              MapPin,
              'Venue',
              <>
                {event.venue}
                {event.venueAddress && (
                  <span className="block text-sm font-normal text-muted-foreground">
                    {event.venueAddress}
                  </span>
                )}
                {osmUrl && (
                  <a
                    href={osmUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-1 inline-flex items-center gap-1 text-sm font-semibold text-accent-strong underline"
                  >
                    Open map
                    <ExternalLink className="size-3.5" aria-hidden="true" />
                    <span className="sr-only">(OpenStreetMap, opens in a new tab)</span>
                  </a>
                )}
              </>,
            ],
          ].map(([Icon, label, value]) => (
            <div key={label} className="flex flex-col gap-1.5 rounded-2xl bg-elevated/60 p-4">
              <dt className="flex items-center gap-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                <Icon className="size-4 shrink-0 text-accent-strong" aria-hidden="true" />
                {label}
              </dt>
              <dd className="pl-6 font-semibold break-words">{value}</dd>
            </div>
          ))}
        </dl>
      </div>

      {event.sessions?.length > 0 && (
        <section aria-labelledby="schedule-heading" className="flex flex-col gap-3">
          <h2 id="schedule-heading" className="text-xl font-bold">
            Schedule
          </h2>
          <ol className="flex flex-col gap-2">
            {event.sessions.map((s) => (
              <li
                key={s.id}
                className="flex flex-col gap-0.5 rounded-2xl border border-border bg-card p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <span className="font-semibold">{s.title}</span>
                <span className="text-sm text-muted-foreground">
                  {formatDate(s.startsAt)}, {formatTime(s.startsAt)}–{formatTime(s.endsAt)}
                  {s.room && ` · ${s.room}`}
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}

      <section aria-labelledby="tickets-heading" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="tickets-heading" className="text-xl font-bold">
            Tickets
          </h2>
          {event.remainingTickets !== null && event.remainingTickets !== undefined && (
            <p
              className="inline-flex items-center gap-1.5 text-sm font-semibold"
              aria-live="polite"
            >
              <Users className="size-4 text-accent-strong" aria-hidden="true" />
              {formatCount(event.remainingTickets)} ticket{event.remainingTickets === 1 ? '' : 's'}{' '}
              left
            </p>
          )}
        </div>
        {past ? (
          <p className="rounded-3xl border border-dashed border-border px-6 py-10 text-center text-muted-foreground">
            Ticket sales for this event have closed.
          </p>
        ) : event.ticketTypes.length === 0 ? (
          <p className="rounded-3xl border border-dashed border-border px-6 py-10 text-center text-muted-foreground">
            Tickets aren’t on sale yet. Check back soon.
          </p>
        ) : (
          <ul className="flex flex-col gap-3" aria-label="Ticket types">
            {event.ticketTypes.map((ticketType) => (
              <TicketTypeCard
                key={ticketType.id}
                eventId={event.id}
                ticketType={ticketType}
                user={user}
              />
            ))}
          </ul>
        )}
      </section>
    </article>
  );
}
