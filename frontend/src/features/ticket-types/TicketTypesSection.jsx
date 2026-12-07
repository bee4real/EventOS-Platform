// The "Tickets" section of an organiser's event page (FR-05): how the event's capacity is
// shared out, each ticket type's price, visibility and remaining availability, and the
// add / edit / delete actions while the event can still be changed.
import { EyeOff, Globe, PencilLine, Plus, Ticket, Trash2, Users } from 'lucide-react';
import { useState } from 'react';
import { TicketTypeDialog } from './TicketTypeDialog.jsx';
import {
  useCreateTicketType,
  useDeleteTicketType,
  useTicketTypes,
  useUpdateTicketType,
} from './queries.js';
import { Button } from '@/components/ui/button.jsx';
import { ConfirmDialog } from '@/components/ui/confirm-dialog.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { errorMessage } from '@/content/copy.js';
import { cn } from '@/lib/cn.js';
import { formatCount, formatPrice } from '@/lib/money.js';

function Bar({ value, total, className }) {
  const percent = total > 0 ? Math.min(100, (value / total) * 100) : 0;
  return (
    <div
      aria-hidden="true"
      className={cn('h-2 overflow-hidden rounded-full bg-elevated', className)}
    >
      <div className="h-full rounded-full bg-accent-strong" style={{ width: `${percent}%` }} />
    </div>
  );
}

function CapacitySummary({ allocated, capacity }) {
  const unallocated = capacity - allocated;
  return (
    <div className="flex flex-col gap-2.5 rounded-2xl bg-elevated/60 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="font-semibold">
          <span className="tabular-nums">{formatCount(allocated)}</span> of{' '}
          <span className="tabular-nums">{formatCount(capacity)}</span> places allocated to tickets
        </p>
        <p className="text-sm text-muted-foreground">
          {unallocated > 0 ? `${formatCount(unallocated)} still free` : 'Capacity fully allocated'}
        </p>
      </div>
      <Bar value={allocated} total={capacity} className="bg-background" />
    </div>
  );
}

function TicketTypeRow({ ticketType, editable, onEdit, onDelete }) {
  const taken = ticketType.quantityIssued + ticketType.quantityReserved;
  const deletable = editable && taken === 0;
  return (
    <li className="flex flex-col gap-4 rounded-2xl border border-border bg-background/40 p-4 sm:flex-row sm:items-center sm:gap-6 sm:p-5">
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-lg font-bold tracking-tight break-words">{ticketType.name}</h3>
          <span className="inline-flex h-6 items-center gap-1 rounded-full border border-border px-2 text-xs font-semibold text-muted-foreground">
            {ticketType.isPublic ? (
              <Globe className="size-3.5" aria-hidden="true" />
            ) : (
              <EyeOff className="size-3.5" aria-hidden="true" />
            )}
            {ticketType.isPublic ? 'Public' : ticketType.gateSale ? 'Gate sales' : 'Private'}
          </span>
          {ticketType.groupSize > 1 && (
            <span className="inline-flex h-6 items-center gap-1 rounded-full border border-border px-2 text-xs font-semibold text-muted-foreground">
              <Users className="size-3.5" aria-hidden="true" />
              Admits {ticketType.groupSize}
            </span>
          )}
        </div>
        {ticketType.description && (
          <p className="text-sm text-muted-foreground break-words">{ticketType.description}</p>
        )}
      </div>

      <div className="flex flex-col gap-1 sm:w-32 sm:text-right">
        <p className="text-xl font-extrabold tracking-tight tabular-nums">
          {formatPrice(ticketType.priceKes)}
        </p>
        <p className="text-xs text-muted-foreground">
          {ticketType.isFree
            ? 'No payment'
            : ticketType.groupSize > 1
              ? `per group of ${ticketType.groupSize}`
              : 'per ticket'}
        </p>
      </div>

      <div className="flex flex-col gap-1.5 sm:w-44">
        <p className="text-sm">
          <span className="font-bold tabular-nums">{formatCount(ticketType.remaining)}</span>{' '}
          <span className="text-muted-foreground">
            of {formatCount(ticketType.quantityTotal)} left
          </span>
        </p>
        <Bar value={taken} total={ticketType.seatsTotal ?? ticketType.quantityTotal} />
        {taken > 0 && (
          <p className="text-xs text-muted-foreground">
            {formatCount(ticketType.quantityIssued)} issued
            {ticketType.quantityReserved > 0 &&
              ` · ${formatCount(ticketType.quantityReserved)} being paid for`}
          </p>
        )}
      </div>

      {editable && (
        <div className="flex gap-2 sm:flex-col">
          <Button
            variant="secondary"
            size="sm"
            onClick={onEdit}
            aria-label={`Edit ${ticketType.name}`}
          >
            <PencilLine aria-hidden="true" />
            <span aria-hidden="true">Edit</span>
          </Button>
          {deletable && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onDelete}
              aria-label={`Delete ${ticketType.name}`}
            >
              <Trash2 aria-hidden="true" />
              <span aria-hidden="true">Delete</span>
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

export function TicketTypesSection({ event }) {
  const { data: ticketTypes, isPending, isError, error, refetch } = useTicketTypes(event.id);
  const create = useCreateTicketType(event.id);
  const update = useUpdateTicketType(event.id);
  const remove = useDeleteTicketType(event.id);
  const toast = useToast();
  const [dialog, setDialog] = useState(null); // { ticketType? } while the form is open
  const [deleting, setDeleting] = useState(null);
  // TKT-05 (revised): editable while Draft, Published or Ongoing.
  const ticketsEditable = event.ticketTypesEditable ?? event.editable;

  // In people (seats): a group ticket uses one place per person (FB-03).
  const seatsOf = (t) => t.seatsTotal ?? t.quantityTotal;
  const allocated = ticketTypes?.reduce((sum, t) => sum + seatsOf(t), 0) ?? 0;
  const editing = dialog?.ticketType;
  // What this ticket type may grow to: the capacity left once the other types are counted.
  const maxQuantity = event.capacity - allocated + (editing ? seatsOf(editing) : 0);

  const save = async (body) => {
    if (editing) {
      await update.mutateAsync({ id: editing.id, changes: body });
      toast.show(`${body.name ?? editing.name} updated.`);
    } else {
      await create.mutateAsync(body);
      toast.show(`${body.name} added.`);
    }
    setDialog(null);
  };

  const confirmDelete = () =>
    remove.mutate(deleting.id, {
      onSuccess: () => toast.show(`${deleting.name} deleted.`),
      onError: (err) => toast.show(errorMessage(err), 'error'),
      onSettled: () => setDeleting(null),
    });

  return (
    <section
      aria-labelledby="tickets-heading"
      className="flex flex-col gap-5 rounded-3xl border border-border bg-card p-5 sm:p-7"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-1">
          <h2 id="tickets-heading" className="text-lg font-bold">
            Tickets
          </h2>
          <p className="text-sm text-muted-foreground">
            {ticketsEditable
              ? 'Prices, quantities and who can get each ticket type.'
              : 'Ticket types can’t be changed once the event has ended or been cancelled.'}
          </p>
        </div>
        {ticketsEditable && ticketTypes?.length > 0 && (
          <Button onClick={() => setDialog({})} disabled={allocated >= event.capacity}>
            <Plus aria-hidden="true" />
            Add ticket type
          </Button>
        )}
      </div>

      {isPending && (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading tickets">
          <Skeleton className="h-16 rounded-2xl" />
          <Skeleton className="h-24 rounded-2xl" />
        </div>
      )}

      {isError && (
        <Notice
          tone="error"
          title="We couldn’t load the tickets"
          action={
            <Button variant="secondary" size="sm" onClick={() => refetch()}>
              Try again
            </Button>
          }
        >
          {errorMessage(error)}
        </Notice>
      )}

      {ticketTypes && (
        <>
          <CapacitySummary allocated={allocated} capacity={event.capacity} />
          {ticketTypes.length === 0 ? (
            <div className="flex flex-col items-center gap-4 rounded-2xl border border-dashed border-muted-foreground/60 px-6 py-10 text-center">
              <div className="grid size-12 place-items-center rounded-2xl bg-accent text-accent-foreground">
                <Ticket className="size-6" aria-hidden="true" />
              </div>
              <div className="flex max-w-sm flex-col gap-1">
                <p className="font-bold">No ticket types yet</p>
                <p className="text-sm text-muted-foreground">
                  Add one for each kind of ticket, such as Early bird, Regular or VIP. Free and
                  private (guest list) types work too.
                </p>
              </div>
              {ticketsEditable && (
                <Button onClick={() => setDialog({})}>
                  <Plus aria-hidden="true" />
                  Add your first ticket type
                </Button>
              )}
            </div>
          ) : (
            <ul className="flex flex-col gap-3" aria-label="Ticket types">
              {ticketTypes.map((ticketType) => (
                <TicketTypeRow
                  key={ticketType.id}
                  ticketType={ticketType}
                  editable={ticketsEditable}
                  onEdit={() => setDialog({ ticketType })}
                  onDelete={() => setDeleting(ticketType)}
                />
              ))}
            </ul>
          )}
        </>
      )}

      <TicketTypeDialog
        open={dialog !== null}
        ticketType={editing}
        maxQuantity={maxQuantity}
        onSubmit={save}
        onClose={() => setDialog(null)}
      />
      <ConfirmDialog
        open={deleting !== null}
        title={deleting ? `Delete ${deleting.name}?` : ''}
        description="This ticket type will be removed. No tickets of this type have been taken."
        confirmLabel="Delete ticket type"
        confirmVariant="danger"
        loading={remove.isPending}
        onConfirm={confirmDelete}
        onClose={() => !remove.isPending && setDeleting(null)}
      />
    </section>
  );
}
