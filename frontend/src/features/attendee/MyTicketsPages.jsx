// My Tickets (FR-08, DEF-02): the attendee's own tickets, and one ticket's QR code for the
// entrance. The backend returns only the signed-in attendee's tickets (ACC-05).
import { ArrowLeft, ArrowRight, Clock, MapPin, SunMedium, Ticket } from 'lucide-react';
import { DateStub, EventCancelledBadge, TicketQr, TicketStatus } from './parts.jsx';
import { TransferButton } from './TransferDialog.jsx';
import { useMyTicket, useMyTickets } from './queries.js';
import { PageTitle } from '@/components/AppShell.jsx';
import { Link } from '@/components/Link.jsx';
import { Button, ButtonLink } from '@/components/ui/button.jsx';
import { MessageButton } from '@/features/messages/MessagesPages.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { CANCELLATION, errorMessage } from '@/content/copy.js';
import { formatDate, formatShortDate, formatTime } from '@/lib/datetime.js';

const isPast = (ticket) =>
  ['completed', 'cancelled'].includes(ticket.event.status) || ticket.status !== 'valid';

function TicketRow({ ticket }) {
  return (
    <li>
      <Link
        to={`/tickets/${ticket.id}`}
        className="group flex items-stretch overflow-hidden rounded-3xl border border-border bg-card transition-colors hover:border-muted-foreground"
      >
        <DateStub iso={ticket.event.startsAt} muted={isPast(ticket)} />
        <div className="flex min-w-0 flex-1 flex-col gap-3 p-4 sm:flex-row sm:items-center sm:p-5">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <p className="text-lg font-bold tracking-tight break-words">{ticket.event.title}</p>
            <p className="text-sm font-semibold text-accent-strong">{ticket.ticketTypeName}</p>
            <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <Clock className="size-3.5" aria-hidden="true" />
                {formatTime(ticket.event.startsAt)}
                <span className="sr-only">, {formatShortDate(ticket.event.startsAt)}</span>
              </span>
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <MapPin className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{ticket.event.venue}</span>
              </span>
            </p>
          </div>
          <div className="flex items-center justify-between gap-3">
            {ticket.event.status === 'cancelled' ? (
              <EventCancelledBadge />
            ) : (
              <TicketStatus status={ticket.status} />
            )}
            <ArrowRight
              className="size-5 text-muted-foreground transition-transform group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </div>
        </div>
      </Link>
    </li>
  );
}

export function MyTicketsPage() {
  const { data: tickets, isPending, isError, error, refetch } = useMyTickets();
  const upcoming = tickets?.filter((t) => !isPast(t)) ?? [];
  const past = tickets?.filter(isPast) ?? [];

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <p className="text-sm font-semibold text-accent-strong">Your wallet</p>
        <PageTitle>My tickets</PageTitle>
      </div>

      {isPending && (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading your tickets">
          <Skeleton className="h-28 rounded-3xl" />
          <Skeleton className="h-28 rounded-3xl" />
        </div>
      )}
      {isError && (
        <Notice
          tone="error"
          title="We couldn’t load your tickets"
          action={
            <Button variant="secondary" size="sm" onClick={() => refetch()}>
              Try again
            </Button>
          }
        >
          {errorMessage(error)}
        </Notice>
      )}
      {tickets?.length === 0 && (
        <div className="flex flex-col items-center gap-4 rounded-3xl border border-dashed border-muted-foreground/60 px-6 py-16 text-center">
          <div className="grid size-14 place-items-center rounded-2xl bg-accent text-accent-foreground">
            <Ticket className="size-7" aria-hidden="true" />
          </div>
          <div className="flex max-w-sm flex-col gap-1">
            <h2 className="text-xl font-bold">No tickets yet</h2>
            <p className="text-muted-foreground">
              When you get a ticket, it appears here with the QR code you’ll show at the door.
            </p>
          </div>
          <ButtonLink to="/events">Find an event</ButtonLink>
        </div>
      )}
      {upcoming.length > 0 && (
        <section aria-labelledby="upcoming-heading" className="flex flex-col gap-3">
          <h2 id="upcoming-heading" className="text-lg font-bold">
            Upcoming
          </h2>
          <ul className="flex flex-col gap-3">
            {upcoming.map((ticket) => (
              <TicketRow key={ticket.id} ticket={ticket} />
            ))}
          </ul>
        </section>
      )}
      {past.length > 0 && (
        <section aria-labelledby="past-heading" className="flex flex-col gap-3">
          <h2 id="past-heading" className="text-lg font-bold text-muted-foreground">
            Past and used
          </h2>
          <ul className="flex flex-col gap-3">
            {past.map((ticket) => (
              <TicketRow key={ticket.id} ticket={ticket} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export function TicketPage({ ticketId }) {
  const { data: ticket, isPending, isError, error } = useMyTicket(ticketId);
  const back = (
    <Link
      to="/tickets"
      className="inline-flex w-fit items-center gap-1.5 rounded-lg text-sm font-semibold text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="size-4" aria-hidden="true" />
      My tickets
    </Link>
  );

  if (isPending) {
    return <Skeleton className="mx-auto h-[32rem] w-full max-w-md rounded-3xl" />;
  }
  if (isError && !ticket) {
    return (
      <div className="flex flex-col gap-6">
        {back}
        <Notice tone="error" title="Ticket not found">
          {error?.code === 'not_found' ? 'This ticket isn’t in your account.' : errorMessage(error)}
        </Notice>
      </div>
    );
  }

  // A ticket for a cancelled event keeps its own status, but can never be used (the gate
  // refuses it), so its QR code is not shown (Stage 14 phase 3).
  const eventCancelled = ticket.event.status === 'cancelled';
  const usable = ticket.status === 'valid' && !eventCancelled;
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-6">
      {back}
      <article className="flex flex-col items-center gap-6 overflow-hidden rounded-3xl border border-border bg-card px-5 pt-6 pb-7 text-center">
        <div className="flex flex-col items-center gap-2">
          {eventCancelled ? <EventCancelledBadge /> : <TicketStatus status={ticket.status} />}
          <PageTitle className="text-2xl break-words sm:text-3xl">{ticket.event.title}</PageTitle>
          <p className="font-semibold text-accent-strong">{ticket.ticketTypeName}</p>
        </div>

        {usable ? (
          <TicketQr token={ticket.qrToken} />
        ) : (
          <p className="rounded-2xl bg-elevated px-4 py-6 text-muted-foreground">
            {eventCancelled
              ? CANCELLATION.attendeeNotice
              : ticket.status === 'checked_in'
                ? 'This ticket has already been used to enter.'
                : ticket.status === 'upgraded'
                  ? 'This ticket was upgraded. Use your new ticket — this one’s code no longer works.'
                  : 'This ticket was cancelled and can’t be used.'}
          </p>
        )}

        <div
          aria-hidden="true"
          className="-mx-5 w-[calc(100%+2.5rem)] border-t-2 border-dashed border-background"
        />

        <dl className="grid w-full gap-3 text-left">
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              When
            </dt>
            <dd className="font-semibold">
              {formatDate(ticket.event.startsAt)}, {formatTime(ticket.event.startsAt)} EAT
            </dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Where
            </dt>
            <dd className="font-semibold break-words">{ticket.event.venue}</dd>
          </div>
        </dl>
        {usable && ticket.event.status !== 'completed' && <TransferButton ticket={ticket} />}
        {!eventCancelled && ['valid', 'checked_in'].includes(ticket.status) && (
          <MessageButton start={{ eventId: ticket.event.id }} size="sm" className="self-start" />
        )}
      </article>
      {usable && (
        <p className="flex items-start gap-2 text-sm text-muted-foreground">
          <SunMedium className="mt-0.5 size-4 shrink-0 text-accent-strong" aria-hidden="true" />
          At the entrance, turn your screen brightness up and hold the code steady for the scanner.
        </p>
      )}
    </div>
  );
}
