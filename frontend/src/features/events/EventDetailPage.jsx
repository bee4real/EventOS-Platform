// One event: its details, where it is in the lifecycle, and the next actions (EVT-01).
import {
  ArrowLeft,
  CalendarDays,
  ChartColumn,
  Clock,
  MapPin,
  PencilLine,
  Users,
} from 'lucide-react';
import { useState } from 'react';
import { LifecycleTrack } from './LifecycleTrack.jsx';
import { StatusBadge } from './StatusBadge.jsx';
import { useCancellationSummary, useChangeEventStatus, useOrganiserEvent } from './queries.js';
import { PageTitle } from '@/components/AppShell.jsx';
import { Button, ButtonLink } from '@/components/ui/button.jsx';
import { ConfirmDialog } from '@/components/ui/confirm-dialog.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { CANCELLATION, errorMessage, STATUS, TRANSITIONS } from '@/content/copy.js';
import { formatDate, formatTime } from '@/lib/datetime.js';
import { formatKes } from '@/lib/money.js';
import { Link } from '@/components/Link.jsx';
import { GateStaffSection } from '@/features/gate/GateStaffSection.jsx';
import { ActivityPanel } from '@/features/organisers/ActivityPanel.jsx';
import { LiveSettings, UpgradesSection } from './OperationsSections.jsx';
import { SessionsSection } from './SessionsSection.jsx';
import { useCan } from '@/features/organisers/queries.js';
import { useSession } from '@/features/auth/session.js';
import { EventMessages } from '@/features/messages/MessagesPages.jsx';
import { TopPickRequestCard } from './TopPickRequestCard.jsx';
import { ComplimentarySection } from '@/features/ticket-types/ComplimentarySection.jsx';
import { TicketTypesSection } from '@/features/ticket-types/TicketTypesSection.jsx';
import { RefundsPanel } from './RefundsPanel.jsx';

function Fact({ icon: Icon, label, children }) {
  return (
    // A <dl> group must hold <dt>/<dd> directly, so the icon sits inside the <dt>.
    <div className="flex min-w-0 flex-col gap-1.5 rounded-2xl bg-elevated/60 p-4">
      <dt className="flex items-center gap-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        <Icon className="size-4 shrink-0 text-accent-strong" aria-hidden="true" />
        {label}
      </dt>
      <dd className="pl-6 font-semibold break-words">{children}</dd>
    </div>
  );
}

function BackLink() {
  return (
    <Link
      to="/organiser/events"
      className="inline-flex w-fit items-center gap-1.5 rounded-lg text-sm font-semibold text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="size-4" aria-hidden="true" />
      All events
    </Link>
  );
}

// Stage 14 phase 3: shown inside the cancel confirmation, so the organiser sees what a
// cancellation affects before confirming. Read-only; nothing is refunded automatically.
function CancellationSummary({ eventId }) {
  const summary = useCancellationSummary(eventId, true);
  if (summary.isPending) return <Skeleton className="h-20 rounded-2xl" />;
  if (summary.isError) {
    return <Notice tone="error">{errorMessage(summary.error)}</Notice>;
  }
  const { tickets, paidOrders, paidTotalKes, paymentsInProgress } = summary.data;
  const total = tickets.paid + tickets.free + tickets.complimentary;
  return (
    <div className="flex flex-col gap-3 rounded-2xl bg-elevated/60 p-4 text-sm">
      <p className="font-semibold">{CANCELLATION.summaryTitle}</p>
      {total === 0 ? (
        <p>{CANCELLATION.noTickets}</p>
      ) : (
        <dl className="grid grid-cols-3 gap-2 text-center">
          {[
            ['Paid', tickets.paid],
            ['Free', tickets.free],
            ['Complimentary', tickets.complimentary],
          ].map(([label, n]) => (
            <div key={label} className="flex flex-col rounded-xl bg-card px-2 py-2">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="text-lg font-extrabold tabular-nums">{n.toLocaleString('en-KE')}</dd>
            </div>
          ))}
        </dl>
      )}
      {paidOrders > 0 && (
        <p>
          {formatKes(paidTotalKes)} was paid through M-Pesa across{' '}
          {paidOrders.toLocaleString('en-KE')} {paidOrders === 1 ? 'order' : 'orders'}.{' '}
          {CANCELLATION.refundNote}
        </p>
      )}
      {paymentsInProgress > 0 && <p>{CANCELLATION.inProgress(paymentsInProgress)}</p>}
    </div>
  );
}

function NextSteps({ event }) {
  const changeStatus = useChangeEventStatus(event.id);
  const toast = useToast();
  const [pending, setPending] = useState(null);
  const [error, setError] = useState(null);

  // FB-14: sub-organisers see only what their permissions allow; cancelling is owner-only.
  const canChangeStatus = useCan('events.status');
  const canEdit = useCan('events.edit');
  const isOwner = useCan('owner');
  const forward = canChangeStatus ? event.nextStatuses.filter((s) => s !== 'cancelled') : [];
  const canCancel = isOwner && event.nextStatuses.includes('cancelled');

  const confirm = () =>
    changeStatus.mutate(pending, {
      onSuccess: () => {
        toast.show(TRANSITIONS[pending].done);
        setPending(null);
        setError(null);
      },
      onError: (err) => {
        setPending(null);
        setError(errorMessage(err));
      },
    });

  if (event.nextStatuses.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {STATUS[event.status].description} There’s nothing more to do here.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {error && (
        <Notice tone="error" title="That didn’t work">
          {error}
        </Notice>
      )}
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
        {forward.map((status) => (
          <Button key={status} size="lg" onClick={() => setPending(status)}>
            {TRANSITIONS[status].action}
          </Button>
        ))}
        {event.editable && canEdit && (
          <ButtonLink to={`/organiser/events/${event.id}/edit`} variant="secondary" size="lg">
            <PencilLine aria-hidden="true" />
            Edit details
          </ButtonLink>
        )}
        {canCancel && (
          <Button
            variant="danger"
            size="lg"
            onClick={() => setPending('cancelled')}
            className="sm:ml-auto"
          >
            {TRANSITIONS.cancelled.action}
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={pending !== null}
        title={pending ? TRANSITIONS[pending].confirmTitle : ''}
        description={pending ? TRANSITIONS[pending].confirmBody : ''}
        confirmLabel={pending ? TRANSITIONS[pending].action : ''}
        confirmVariant={pending === 'cancelled' ? 'danger' : 'primary'}
        loading={changeStatus.isPending}
        onConfirm={confirm}
        onClose={() => !changeStatus.isPending && setPending(null)}
      >
        {pending === 'cancelled' ? <CancellationSummary eventId={event.id} /> : null}
      </ConfirmDialog>
    </div>
  );
}

// The management sections a signed-in account may use (FB-14). The backend enforces the same
// permissions on every request; this only avoids offering actions that would be refused.
function EventSections({ event }) {
  const can = {
    tickets: useCan('tickets.manage'),
    edit: useCan('events.edit'),
    complimentary: useCan('tickets.complimentary'),
    staff: useCan('staff.manage'),
    analytics: useCan('analytics.view'),
    owner: useCan('owner'),
    messages: useCan('messages.reply'),
  };
  const selfId = useSession().data?.user?.id;
  return (
    <>
      {can.edit && <LiveSettings event={event} />}
      {can.tickets && <TicketTypesSection event={event} />}
      {can.tickets && <UpgradesSection event={event} />}
      <SessionsSection event={event} />
      {can.complimentary && <ComplimentarySection event={event} />}
      {can.staff && <GateStaffSection event={event} />}
      {can.owner && <TopPickRequestCard event={event} />}
      {can.owner && <RefundsPanel eventId={event.id} eventStatus={event.status} />}
      {can.messages && <EventMessages eventId={event.id} selfId={selfId} />}
      {can.analytics && <ActivityPanel eventId={event.id} title="Event activity" />}
    </>
  );
}

export function EventDetailPage({ eventId }) {
  const { data: event, isPending, isError, error, refetch } = useOrganiserEvent(eventId);

  if (isPending) {
    return (
      <div className="flex flex-col gap-6" aria-busy="true" aria-label="Loading event">
        <Skeleton className="h-5 w-24" />
        <Skeleton className="h-12 w-2/3" />
        <Skeleton className="h-48 rounded-3xl" />
      </div>
    );
  }

  if (isError && !event) {
    return (
      <div className="flex flex-col gap-6">
        <BackLink />
        <Notice
          tone="error"
          title={error?.code === 'not_found' ? 'Event not found' : 'We couldn’t load this event'}
          action={
            error?.code !== 'not_found' && (
              <Button variant="secondary" size="sm" onClick={() => refetch()}>
                Try again
              </Button>
            )
          }
        >
          {errorMessage(error)}
        </Notice>
      </div>
    );
  }

  return (
    <article className="flex flex-col gap-8">
      <div className="flex flex-col gap-4">
        <BackLink />
        <div className="flex flex-col gap-3">
          <StatusBadge status={event.status} className="w-fit" />
          <PageTitle className="break-words">{event.title}</PageTitle>
        </div>
        {event.status !== 'draft' && (
          <ButtonLink
            to={`/organiser/events/${event.id}/analytics`}
            variant="secondary"
            className="w-fit"
          >
            <ChartColumn aria-hidden="true" />
            View analytics
          </ButtonLink>
        )}
      </div>

      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Fact icon={CalendarDays} label="Date">
          {formatDate(event.startsAt)}
        </Fact>
        <Fact icon={Clock} label="Time (EAT)">
          {formatTime(event.startsAt)}
          {event.endsAt && ` – ${formatTime(event.endsAt)}`}
        </Fact>
        <Fact icon={MapPin} label="Venue">
          {event.venue}
        </Fact>
        <Fact icon={Users} label="Capacity">
          {event.capacity.toLocaleString('en-KE')} people
        </Fact>
      </dl>

      <section
        aria-labelledby="lifecycle-heading"
        className="flex flex-col gap-6 rounded-3xl border border-border bg-card p-5 sm:p-7"
      >
        <div className="flex flex-col gap-1">
          <h2 id="lifecycle-heading" className="text-lg font-bold">
            Event status
          </h2>
          <p className="text-sm text-muted-foreground">{STATUS[event.status].description}</p>
        </div>
        <LifecycleTrack status={event.status} />
        {event.completionDue && (
          <Notice tone="info" title="The scheduled end time has passed">
            When the gate team has finished, confirm completion below. Their access ends then, so
            nothing changes until you confirm.
          </Notice>
        )}
        <NextSteps event={event} />
      </section>

      <EventSections event={event} />
    </article>
  );
}
