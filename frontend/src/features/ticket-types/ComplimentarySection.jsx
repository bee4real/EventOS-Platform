// Complimentary tickets on the organiser's event page (TKT-02, TKT-03; Stage 14 phase 1).
// The organiser gives any number of tickets (FB-04: no longer 1–5; capacity is the limit) of
// any ticket type to a registered attendee by email; they appear in that attendee's My
// Tickets, at no charge. The section reports the face value waived (never revenue) and keeps
// long lists in a scrolling, searchable container (FB-07).
// The server checks ownership, availability and the event's status again.
import { zodResolver } from '@hookform/resolvers/zod';
import { Gift, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { useComplimentary, useIssueComplimentary, useTicketTypes } from './queries.js';
import { Button } from '@/components/ui/button.jsx';
import { Dialog } from '@/components/ui/dialog.jsx';
import { Field, Input, inputClasses } from '@/components/ui/field.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { errorMessage } from '@/content/copy.js';
import { cn } from '@/lib/cn.js';
import { formatShortDate, formatTime } from '@/lib/datetime.js';
import { formatCount, formatPrice } from '@/lib/money.js';

const ISSUABLE = new Set(['draft', 'published', 'ongoing']);
const schema = z.object({
  ticketTypeId: z.string().min(1, 'Choose a ticket type.'),
  email: z.string().trim().pipe(z.email('Enter the attendee’s email address.')),
  quantity: z.coerce
    .number({ error: 'Enter a number of tickets.' })
    .int('Enter a whole number of tickets.')
    .min(1, 'At least 1 ticket.')
    .max(1000, 'Up to 1,000 at a time.'),
});

// Server refusals shown on the field they concern.
const SERVER_FIELD = {
  attendee_not_found: 'email',
  not_enough_tickets: 'quantity',
  ticket_type_not_found: 'ticketTypeId',
};

// Whole tickets left (a group ticket uses groupSize places).
const left = (t) => t.remaining ?? t.quantityTotal - t.quantityIssued - t.quantityReserved;

function IssueForm({ ticketTypes, onSubmit, onCancel }) {
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(schema),
    defaultValues: { ticketTypeId: '', email: '', quantity: '1' },
  });

  const submit = handleSubmit(async (values) => {
    try {
      await onSubmit(values);
    } catch (error) {
      const field = SERVER_FIELD[error?.code];
      if (field) setError(field, { message: errorMessage(error) }, { shouldFocus: true });
      else setError('root.server', { message: errorMessage(error) });
    }
  });

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-5">
      {errors.root?.server && <Notice tone="error">{errors.root.server.message}</Notice>}
      <Field label="Ticket type" error={errors.ticketTypeId?.message}>
        {(a11y) => (
          <select {...a11y} {...register('ticketTypeId')} className={cn(inputClasses, 'pr-8')}>
            <option value="">Choose a ticket type</option>
            {ticketTypes.map((t) => (
              <option key={t.id} value={t.id} disabled={left(t) < 1}>
                {t.name} · {formatPrice(t.priceKes)} · {t.isPublic ? 'public' : 'private'} ·{' '}
                {formatCount(left(t))} left
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field
        label="Attendee’s email"
        error={errors.email?.message}
        hint="They need an EventOS attendee account. The tickets appear in their My Tickets."
      >
        {(a11y) => <Input {...a11y} {...register('email')} type="email" autoComplete="off" />}
      </Field>
      <Field
        label="Number of tickets"
        error={errors.quantity?.message}
        hint="Any number, up to what’s left of the ticket type."
        className="sm:max-w-xs"
      >
        {(a11y) => (
          <Input {...a11y} {...register('quantity')} inputMode="numeric" autoComplete="off" />
        )}
      </Field>
      <p className="text-sm text-muted-foreground">
        Complimentary tickets are free for the attendee and never count as revenue.
      </p>
      <div className="flex flex-col-reverse gap-3 pt-1 sm:flex-row sm:justify-end">
        <Button variant="ghost" onClick={onCancel} disabled={isSubmitting}>
          Cancel
        </Button>
        <Button type="submit" loading={isSubmitting}>
          Issue tickets
        </Button>
      </div>
    </form>
  );
}

// FB-04: what the complimentary tickets would have cost at their normal prices. Potential
// revenue WAIVED — not money lost, and never counted as revenue.
function WaivedSummary({ records }) {
  const byType = new Map();
  for (const r of records) {
    const row = byType.get(r.ticketTypeName) ?? { tickets: 0, kes: 0 };
    row.tickets += r.quantity;
    row.kes += r.quantity * r.listPriceKes;
    byType.set(r.ticketTypeName, row);
  }
  const total = [...byType.values()].reduce(
    (a, b) => ({ tickets: a.tickets + b.tickets, kes: a.kes + b.kes }),
    {
      tickets: 0,
      kes: 0,
    },
  );
  return (
    <div className="flex flex-col gap-3 rounded-2xl bg-elevated p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-semibold">Face value of complimentary tickets</p>
        <p className="text-2xl font-extrabold tracking-tight tabular-nums">
          {formatPrice(total.kes)}
        </p>
      </div>
      <p className="text-xs text-muted-foreground">
        Potential ticket revenue waived at normal prices ({formatCount(total.tickets)} tickets).
        This is not money lost and is never counted as revenue.
      </p>
      <table className="w-full text-sm">
        <caption className="sr-only">Face value waived by ticket type</caption>
        <thead>
          <tr className="text-left text-xs text-muted-foreground">
            <th className="py-1 font-semibold">Ticket type</th>
            <th className="py-1 text-right font-semibold">Tickets</th>
            <th className="py-1 text-right font-semibold">Face value</th>
          </tr>
        </thead>
        <tbody>
          {[...byType.entries()].map(([name, row]) => (
            <tr key={name} className="border-t border-border">
              <td className="py-1.5">{name}</td>
              <td className="py-1.5 text-right tabular-nums">{formatCount(row.tickets)}</td>
              <td className="py-1.5 text-right tabular-nums">{formatPrice(row.kes)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// FB-07: a bounded, searchable list instead of an ever-growing page section.
function IssuedRecords({ records }) {
  const [query, setQuery] = useState('');
  const [type, setType] = useState('');
  const types = useMemo(() => [...new Set(records.map((r) => r.ticketTypeName))], [records]);
  const q = query.trim().toLowerCase();
  const shown = records.filter(
    (r) =>
      (!q || r.attendeeEmail.toLowerCase().includes(q)) && (!type || r.ticketTypeName === type),
  );
  return (
    <div className="flex flex-col gap-4">
      <WaivedSummary records={records} />
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <label htmlFor="comp-search" className="sr-only">
            Search by email
          </label>
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <input
            id="comp-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by email"
            className={cn(inputClasses, 'h-10 pl-9 text-sm')}
          />
        </div>
        <label htmlFor="comp-type" className="sr-only">
          Ticket type
        </label>
        <select
          id="comp-type"
          value={type}
          onChange={(e) => setType(e.target.value)}
          className={cn(inputClasses, 'h-10 text-sm sm:w-48')}
        >
          <option value="">All ticket types</option>
          {types.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </div>
      <p className="text-xs text-muted-foreground" aria-live="polite">
        Showing {formatCount(shown.length)} of {formatCount(records.length)} records
      </p>
      <div
        className="max-h-80 overflow-y-auto overscroll-contain rounded-2xl border border-border"
        tabIndex={0}
        aria-label="Issued complimentary tickets (scrollable)"
      >
        <ul
          className="flex flex-col divide-y divide-border px-3"
          aria-label="Issued complimentary tickets"
        >
          {shown.map((item) => (
            <li key={item.id} className="flex flex-col gap-0.5 py-3 sm:flex-row sm:justify-between">
              <span className="font-semibold break-words">{item.attendeeEmail}</span>
              <span className="text-sm text-muted-foreground">
                {item.quantity} × {item.ticketTypeName} · {formatShortDate(item.issuedAt)},{' '}
                {formatTime(item.issuedAt)}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function ComplimentarySection({ event }) {
  const ticketTypes = useTicketTypes(event.id);
  const issued = useComplimentary(event.id);
  const issue = useIssueComplimentary(event.id);
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const canIssue = ISSUABLE.has(event.status) && ticketTypes.data?.length > 0;

  const submit = async (values) => {
    const result = await issue.mutateAsync({ ...values, quantity: Number(values.quantity) });
    toast.show(
      `${result.quantity} ${result.ticketTypeName} ${result.quantity === 1 ? 'ticket' : 'tickets'} sent to ${result.attendeeEmail}.`,
    );
    setOpen(false);
  };

  return (
    <section
      aria-labelledby="complimentary-heading"
      className="flex flex-col gap-5 rounded-3xl border border-border bg-card p-5 sm:p-7"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-1">
          <h2 id="complimentary-heading" className="text-lg font-bold">
            Complimentary tickets
          </h2>
          <p className="text-sm text-muted-foreground">
            {ISSUABLE.has(event.status)
              ? 'Give free tickets to guests, partners or a guest list.'
              : 'Complimentary tickets can’t be issued once an event has ended or been cancelled.'}
          </p>
        </div>
        {canIssue && (
          <Button onClick={() => setOpen(true)}>
            <Gift aria-hidden="true" />
            Issue complimentary tickets
          </Button>
        )}
      </div>

      {issued.isPending && <Skeleton className="h-16 rounded-2xl" />}
      {issued.isError && (
        <Notice tone="error" title="We couldn’t load complimentary tickets">
          {errorMessage(issued.error)}
        </Notice>
      )}
      {issued.data &&
        (issued.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">None issued yet.</p>
        ) : (
          <IssuedRecords records={issued.data} />
        ))}

      <Dialog
        open={open}
        onClose={() => !issue.isPending && setOpen(false)}
        busy={issue.isPending}
        wide
        title="Issue complimentary tickets"
        description="Choose the ticket type, who they’re for and how many."
      >
        {ticketTypes.data && (
          <IssueForm
            ticketTypes={ticketTypes.data}
            onSubmit={submit}
            onCancel={() => setOpen(false)}
          />
        )}
      </Dialog>
    </section>
  );
}
