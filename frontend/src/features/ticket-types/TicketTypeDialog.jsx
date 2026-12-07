// Add / edit a ticket type (FR-05, TKT-01, TKT-03). React Hook Form + Zod; the server checks
// everything again, and its refusals (duplicate name, capacity) appear on the right field.
import { zodResolver } from '@hookform/resolvers/zod';
import { Banknote, DoorOpen, EyeOff, Gift, Globe } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Button } from '@/components/ui/button.jsx';
import { Dialog } from '@/components/ui/dialog.jsx';
import { ChoiceGroup, Field, Input, Textarea } from '@/components/ui/field.jsx';
import { Notice } from '@/components/ui/feedback.jsx';
import { errorMessage } from '@/content/copy.js';
import { formatCount } from '@/lib/money.js';

const wholeNumber = /^\d+$/;

// `maxQuantity` and `minQuantity` are in PEOPLE (seats); a group ticket uses groupSize seats.
function buildSchema({ maxQuantity, minQuantity }) {
  return z
    .object({
      name: z
        .string()
        .trim()
        .min(1, 'Give this ticket type a name, like “Regular” or “VIP”.')
        .max(80, 'Keep the name under 80 characters.'),
      description: z.string().trim().max(500, 'Keep the description under 500 characters.'),
      pricing: z.enum(['paid', 'free']),
      price: z.string().trim(),
      visibility: z.enum(['public', 'private', 'gate']),
      groupSize: z
        .string()
        .trim()
        .regex(wholeNumber, 'Enter a whole number of people.')
        .refine((v) => Number(v) >= 1 && Number(v) <= 50, 'A ticket admits 1 to 50 people.'),
      quantity: z.string().trim().regex(wholeNumber, 'Enter a whole number of tickets.'),
    })
    .superRefine((v, ctx) => {
      const seats = Number(v.quantity) * Number(v.groupSize || 1);
      if (wholeNumber.test(v.quantity)) {
        if (Number(v.quantity) < 1 || seats < minQuantity) {
          ctx.addIssue({
            code: 'custom',
            path: ['quantity'],
            message:
              minQuantity > 0
                ? `At least ${formatCount(minQuantity)} people: that many places are already taken.`
                : 'There must be at least 1 ticket.',
          });
        } else if (seats > maxQuantity) {
          ctx.addIssue({
            code: 'custom',
            path: ['quantity'],
            message: `Only ${formatCount(maxQuantity)} people fit within the event’s capacity.`,
          });
        }
      }
      if (v.pricing !== 'paid') return;
      if (!wholeNumber.test(v.price) || Number(v.price) < 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['price'],
          message: 'Enter a price in whole shillings, or choose Free.',
        });
      } else if (Number(v.price) > 1_000_000) {
        ctx.addIssue({ code: 'custom', path: ['price'], message: 'The most is KES 1,000,000.' });
      }
    });
}

const toFormValues = (ticketType) => ({
  name: ticketType?.name ?? '',
  description: ticketType?.description ?? '',
  pricing: ticketType?.isFree ? 'free' : 'paid',
  price: ticketType && !ticketType.isFree ? String(ticketType.priceKes) : '',
  visibility: ticketType?.gateSale ? 'gate' : ticketType?.isPublic === false ? 'private' : 'public',
  groupSize: String(ticketType?.groupSize ?? 1),
  quantity: ticketType ? String(ticketType.quantityTotal) : '',
});

const toPayload = (v) => ({
  name: v.name.trim(),
  description: v.description.trim() || null,
  priceKes: v.pricing === 'free' ? 0 : Number(v.price),
  isPublic: v.visibility === 'public',
  gateSale: v.visibility === 'gate',
  groupSize: Number(v.groupSize),
  quantityTotal: Number(v.quantity),
});

// Which payload keys each form field feeds (for sending only changes when editing).
const PAYLOAD_KEYS = {
  name: ['name'],
  description: ['description'],
  pricing: ['priceKes'],
  price: ['priceKes'],
  visibility: ['isPublic', 'gateSale'],
  // The server needs the quantity whenever the group size changes.
  groupSize: ['groupSize', 'quantityTotal'],
  quantity: ['quantityTotal'],
};

const SERVER_FIELD = {
  ticket_type_name_taken: 'name',
  exceeds_event_capacity: 'quantity',
  quantity_below_allocated: 'quantity',
};

function TicketTypeForm({ ticketType, maxQuantity, onSubmit, onCancel }) {
  const minQuantity = ticketType ? ticketType.quantityIssued + ticketType.quantityReserved : 0;
  const {
    register,
    handleSubmit,
    watch,
    setError,
    formState: { errors, isSubmitting, isDirty, dirtyFields },
  } = useForm({
    resolver: zodResolver(buildSchema({ maxQuantity, minQuantity })),
    defaultValues: toFormValues(ticketType),
  });
  const pricing = watch('pricing');
  const visibility = watch('visibility');
  const groupSize = Number(watch('groupSize')) || 1;

  const submit = handleSubmit(async (values) => {
    const payload = toPayload(values);
    let body = payload;
    if (ticketType) {
      const keys = new Set(Object.keys(dirtyFields).flatMap((field) => PAYLOAD_KEYS[field]));
      body = Object.fromEntries(Object.entries(payload).filter(([key]) => keys.has(key)));
    }
    try {
      await onSubmit(body);
    } catch (error) {
      const field = SERVER_FIELD[error?.code];
      if (field) setError(field, { message: errorMessage(error) }, { shouldFocus: true });
      else setError('root.server', { message: errorMessage(error) });
    }
  });

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-5">
      {errors.root?.server && <Notice tone="error">{errors.root.server.message}</Notice>}

      <Field label="Name" error={errors.name?.message}>
        {(a11y) => (
          <Input {...a11y} {...register('name')} autoComplete="off" placeholder="e.g. Early bird" />
        )}
      </Field>
      <Field
        label="Description (optional)"
        error={errors.description?.message}
        hint="What’s included, who it’s for, or any conditions."
      >
        {(a11y) => <Textarea {...a11y} {...register('description')} rows={3} />}
      </Field>

      <ChoiceGroup
        legend="Price"
        name="pricing"
        register={register}
        options={[
          { value: 'paid', title: 'Paid', hint: 'Attendees pay with M-Pesa.', Icon: Banknote },
          { value: 'free', title: 'Free', hint: 'No payment needed.', Icon: Gift },
        ]}
      />
      {pricing === 'paid' && (
        <Field label="Price per ticket (KES)" error={errors.price?.message} className="sm:max-w-xs">
          {(a11y) => (
            <div className="relative">
              <span
                className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-sm font-semibold text-muted-foreground"
                aria-hidden="true"
              >
                KES
              </span>
              <Input {...a11y} {...register('price')} inputMode="numeric" className="pl-14" />
            </div>
          )}
        </Field>
      )}

      <ChoiceGroup
        legend="Who can get it"
        name="visibility"
        register={register}
        options={[
          { value: 'public', title: 'Public', hint: 'Listed for attendees.', Icon: Globe },
          {
            value: 'private',
            title: 'Private',
            hint: 'Hidden from attendees, e.g. a guest list.',
            Icon: EyeOff,
          },
          {
            value: 'gate',
            title: 'Gate sales',
            hint: 'Kept back for gate staff to sell at the entrance.',
            Icon: DoorOpen,
          },
        ]}
      />
      {visibility === 'gate' && (
        <p className="-mt-2 text-sm text-muted-foreground">
          The number of tickets is your gate allocation. Gate staff can sell them (M-Pesa or cash)
          only while gate sales are switched on for the event.
        </p>
      )}
      {visibility === 'private' && (
        <p className="-mt-2 text-sm text-muted-foreground">
          Private tickets can only be given out as complimentary tickets, from the Complimentary
          tickets section of the event page.
        </p>
      )}

      <div className="grid gap-5 sm:grid-cols-2">
        <Field
          label="People per ticket"
          error={errors.groupSize?.message}
          hint="1 for a single ticket; more for a group ticket (one QR code per person)."
        >
          {(a11y) => <Input {...a11y} {...register('groupSize')} inputMode="numeric" />}
        </Field>
        <Field
          label={groupSize > 1 ? 'Number of group tickets' : 'Number of tickets'}
          error={errors.quantity?.message}
          hint={`Up to ${formatCount(Math.floor(maxQuantity / groupSize))} fit within the event’s capacity.`}
        >
          {(a11y) => <Input {...a11y} {...register('quantity')} inputMode="numeric" />}
        </Field>
      </div>

      <div className="flex flex-col-reverse gap-3 pt-1 sm:flex-row sm:justify-end">
        <Button variant="ghost" onClick={onCancel} disabled={isSubmitting}>
          Cancel
        </Button>
        <Button type="submit" loading={isSubmitting} disabled={ticketType && !isDirty}>
          {ticketType ? 'Save changes' : 'Add ticket type'}
        </Button>
      </div>
    </form>
  );
}

export function TicketTypeDialog({ open, ticketType, maxQuantity, onSubmit, onClose }) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide
      title={ticketType ? `Edit ${ticketType.name}` : 'Add a ticket type'}
      description={
        ticketType
          ? 'Existing orders keep the price they were made at.'
          : 'Set the price, who can get it and how many there are.'
      }
    >
      <TicketTypeForm
        ticketType={ticketType}
        maxQuantity={maxQuantity}
        onSubmit={onSubmit}
        onCancel={onClose}
      />
    </Dialog>
  );
}
