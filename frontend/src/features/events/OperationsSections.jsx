// Organiser event operations added by the demo feedback:
//   LiveSettings  — FB-05 public remaining tickets and FB-16 gate sales, switchable while live
//   UpgradesSection — FB-12 upgrade an attendee's ticket; the balance is paid by M-Pesa and the
//                     new ticket is issued only once Safaricom confirms the payment.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleArrowUp, Search } from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button.jsx';
import { Field, Input, inputClasses } from '@/components/ui/field.jsx';
import { Notice } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { errorMessage } from '@/content/copy.js';
import { api } from '@/lib/api.js';
import { cn } from '@/lib/cn.js';
import { fromNairobiInput, toNairobiInput } from '@/lib/datetime.js';
import { formatKes } from '@/lib/money.js';

const eventPath = (id) => `/organiser/events/${encodeURIComponent(id)}`;

function Switch({ checked, onChange, label, hint, disabled }) {
  const id = useId();
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4">
      <span className="flex flex-col gap-0.5">
        <span id={`${id}-label`} className="text-sm font-semibold">
          {label}
        </span>
        <span id={`${id}-hint`} className="text-sm text-muted-foreground">
          {hint}
        </span>
      </span>
      <input
        type="checkbox"
        role="switch"
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-hint`}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="peer sr-only"
      />
      <span
        aria-hidden="true"
        className="relative mt-0.5 h-6 w-11 shrink-0 rounded-full border border-muted-foreground bg-elevated transition-colors peer-checked:border-transparent peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent-strong peer-disabled:opacity-50 after:absolute after:top-0.5 after:left-0.5 after:size-4.5 after:rounded-full after:bg-foreground after:transition-transform peer-checked:after:translate-x-5 peer-checked:after:bg-accent-foreground"
      />
    </label>
  );
}

export function LiveSettings({ event }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const update = useMutation({
    mutationFn: (body) => api(eventPath(event.id), { method: 'PATCH', body }),
    onSuccess: ({ event: saved }) => {
      queryClient.setQueryData(['organiser-events', event.id], saved);
      queryClient.invalidateQueries({ queryKey: ['organiser-events'] });
    },
    onError: (error) => toast.show(errorMessage(error), 'error'),
  });
  const live = ['draft', 'published', 'ongoing'].includes(event.status);
  return (
    <section
      aria-labelledby="settings-heading"
      className="flex flex-col gap-4 rounded-3xl border border-border bg-card p-5 sm:p-7"
    >
      <h2 id="settings-heading" className="text-lg font-bold">
        Sales settings
      </h2>
      <Switch
        label="Show remaining tickets publicly"
        hint="Attendees see how many tickets are left, live. Capacity and sales stay private."
        checked={event.showRemaining}
        disabled={!live || update.isPending}
        onChange={(showRemaining) => update.mutate({ showRemaining })}
      />
      <Switch
        label="Allow gate sales"
        hint="Gate staff can sell your gate tickets (M-Pesa or cash). Add a “Gate sales” ticket type for the allocation."
        checked={event.gateSalesEnabled}
        disabled={!live || update.isPending}
        onChange={(gateSalesEnabled) => update.mutate({ gateSalesEnabled })}
      />
      {event.status === 'ongoing' && (
        <ExtendEnd
          event={event}
          onSave={(endsAt) => update.mutate({ endsAt })}
          busy={update.isPending}
        />
      )}
    </section>
  );
}

// FB-06: an Ongoing event's end time can still be extended (the start is fixed once begun).
function ExtendEnd({ event, onSave, busy }) {
  const [value, setValue] = useState(toNairobiInput(event.endsAt));
  return (
    <form
      className="flex flex-col gap-2 border-t border-border pt-4 sm:flex-row sm:items-end"
      onSubmit={(e) => {
        e.preventDefault();
        if (value) onSave(fromNairobiInput(value));
      }}
    >
      <Field label="End time (EAT)" hint="Extend it if the event runs late." className="flex-1">
        {(a11y) => (
          <Input
            {...a11y}
            type="datetime-local"
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        )}
      </Field>
      <Button type="submit" variant="secondary" loading={busy} disabled={!value}>
        Save end time
      </Button>
    </form>
  );
}

function UpgradeStatus({ eventId, orderId }) {
  const status = useQuery({
    queryKey: ['upgrade-order', orderId],
    queryFn: async () =>
      (await api(`${eventPath(eventId)}/upgrades/${encodeURIComponent(orderId)}`)).order,
    refetchInterval: (q) => (q.state.data?.status === 'pending_payment' ? 3000 : false),
  });
  const s = status.data?.status;
  return (
    <div
      role="status"
      className={cn(
        'rounded-2xl p-4 text-sm font-semibold',
        s === 'confirmed' ? 'bg-accent text-accent-foreground' : 'bg-elevated',
      )}
    >
      {!s && 'Checking…'}
      {s === 'pending_payment' &&
        'Waiting for the attendee to approve the M-Pesa prompt. Their current ticket still works.'}
      {s === 'confirmed' &&
        'Upgrade paid. Their new ticket and QR code are in My tickets; the old code no longer works.'}
      {s === 'expired' && 'The payment wasn’t completed. Their original ticket is unchanged.'}
      {s === 'refund_required' &&
        'Paid, but the original ticket could no longer be upgraded (for example, it was used). Refund the balance by M-Pesa.'}
    </div>
  );
}

export function UpgradesSection({ event }) {
  const [email, setEmail] = useState('');
  const [choice, setChoice] = useState(null); // { ticketId, targetTypeId }
  const [phone, setPhone] = useState('');
  const [orderId, setOrderId] = useState(null);
  const find = useMutation({
    mutationFn: (value) =>
      api(`${eventPath(event.id)}/tickets?email=${encodeURIComponent(value.trim().toLowerCase())}`),
  });
  const start = useMutation({
    mutationFn: () =>
      api(`${eventPath(event.id)}/upgrades`, { method: 'POST', body: { ...choice, phone } }),
    onSuccess: ({ order }) => setOrderId(order.id),
  });
  if (!['published', 'ongoing'].includes(event.status)) return null;
  const tickets = find.data?.tickets ?? [];

  return (
    <section
      aria-labelledby="upgrades-heading"
      className="flex flex-col gap-4 rounded-3xl border border-border bg-card p-5 sm:p-7"
    >
      <div>
        <h2 id="upgrades-heading" className="flex items-center gap-2 text-lg font-bold">
          <CircleArrowUp className="size-5 text-accent-strong" aria-hidden="true" />
          Upgrade a ticket
        </h2>
        <p className="text-sm text-muted-foreground">
          Move an attendee to a better ticket type. They pay only the difference by M-Pesa; their
          current ticket keeps working until the payment is confirmed.
        </p>
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setChoice(null);
          setOrderId(null);
          if (email.trim()) find.mutate(email);
        }}
      >
        <label htmlFor="upgrade-email" className="sr-only">
          Attendee’s email
        </label>
        <Input
          id="upgrade-email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="Attendee’s email"
          autoComplete="off"
        />
        <Button type="submit" variant="secondary" loading={find.isPending} className="h-12">
          {!find.isPending && <Search aria-hidden="true" />}
          Find
        </Button>
      </form>
      {find.isError && <Notice tone="error">{errorMessage(find.error)}</Notice>}
      {find.data && !find.data.holder && (
        <p className="text-sm text-muted-foreground">No attendee account with that email.</p>
      )}
      {find.data?.holder && tickets.length === 0 && (
        <p className="text-sm text-muted-foreground">They have no tickets for this event.</p>
      )}
      {tickets.length > 0 && (
        <ul className="flex flex-col gap-2" aria-label="Their tickets">
          {tickets.map((t) => (
            <li key={t.id} className="flex flex-col gap-2 rounded-2xl border border-border p-3">
              <p className="font-semibold">
                {t.ticketType.name}{' '}
                <span className="text-sm font-normal text-muted-foreground">
                  · paid {formatKes(t.paidKes)} · {t.status.replace('_', ' ')}
                </span>
              </p>
              {t.upgradeOptions.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No upgrade available for this ticket.
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {t.upgradeOptions.map((o) => (
                    <button
                      key={o.id}
                      type="button"
                      disabled={!o.available}
                      aria-pressed={choice?.ticketId === t.id && choice?.targetTypeId === o.id}
                      onClick={() =>
                        setChoice({ ticketId: t.id, targetTypeId: o.id, balance: o.balanceKes })
                      }
                      className={cn(
                        'rounded-full border px-3 py-1.5 text-sm font-semibold disabled:opacity-45',
                        choice?.ticketId === t.id && choice?.targetTypeId === o.id
                          ? 'border-transparent bg-accent text-accent-foreground'
                          : 'border-muted-foreground/60',
                      )}
                    >
                      {o.name} · +{formatKes(o.balanceKes)}
                    </button>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {choice && !orderId && (
        <div className="flex flex-col gap-3 rounded-2xl bg-elevated p-4">
          <Field
            label="Attendee’s M-Pesa number"
            hint={`They’ll be asked to pay ${formatKes(choice.balance)}.`}
          >
            {(a11y) => (
              <input
                {...a11y}
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className={inputClasses}
                placeholder="07…"
              />
            )}
          </Field>
          {start.isError && <Notice tone="error">{errorMessage(start.error)}</Notice>}
          <Button
            onClick={() => start.mutate()}
            loading={start.isPending}
            disabled={!phone.trim()}
            className="self-start"
          >
            Send M-Pesa prompt
          </Button>
        </div>
      )}
      {orderId && <UpgradeStatus eventId={event.id} orderId={orderId} />}
    </section>
  );
}
