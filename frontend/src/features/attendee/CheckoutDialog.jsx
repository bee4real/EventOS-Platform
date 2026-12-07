// Checkout for a paid ticket type (Stage 10): choose how many (1–5) and the M-Pesa number,
// then the order is reserved for 5 minutes and the STK prompt is sent.
import { Minus, Phone, Plus, Smartphone } from 'lucide-react';
import { useId, useState } from 'react';
import { fetchPendingOrder, useStartCheckout } from './queries.js';
import { Button } from '@/components/ui/button.jsx';
import { Dialog } from '@/components/ui/dialog.jsx';
import { Field, Input } from '@/components/ui/field.jsx';
import { Notice } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { errorMessage } from '@/content/copy.js';
import { formatKes } from '@/lib/money.js';
import { navigate } from '@/lib/router.js';

const MAX_PER_ORDER = 5; // PAY-02
const MAX_TOTAL_KES = 250_000; // D3
const PHONE = /^(?:\+?254|0)[17]\d{8}$/;

function QuantityStepper({ value, max, onChange }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <span id={id} className="text-sm font-semibold">
        Tickets
      </span>
      <div role="group" aria-labelledby={id} className="flex items-center gap-3">
        <Button
          variant="secondary"
          size="icon"
          onClick={() => onChange(value - 1)}
          disabled={value <= 1}
          aria-label="One fewer ticket"
        >
          <Minus aria-hidden="true" />
        </Button>
        <output
          aria-live="polite"
          className="w-10 text-center text-2xl font-extrabold tabular-nums"
        >
          {value}
        </output>
        <Button
          variant="secondary"
          size="icon"
          onClick={() => onChange(value + 1)}
          disabled={value >= max}
          aria-label="One more ticket"
        >
          <Plus aria-hidden="true" />
        </Button>
        <span className="text-sm text-muted-foreground">Up to {max} per order</span>
      </div>
    </div>
  );
}

function CheckoutForm({ eventId, ticketType, onClose }) {
  const start = useStartCheckout(eventId);
  const toast = useToast();
  const max = Math.min(
    MAX_PER_ORDER,
    ticketType.availability === 'low' ? ticketType.remaining : MAX_PER_ORDER,
  );
  const [quantity, setQuantity] = useState(1);
  const [phone, setPhone] = useState('');
  const [phoneError, setPhoneError] = useState(null);
  const [error, setError] = useState(null);
  const total = ticketType.priceKes * quantity;
  const tooHigh = total > MAX_TOTAL_KES;

  const submit = (event) => {
    event.preventDefault();
    const compact = phone.replace(/[\s-]/g, '');
    if (!PHONE.test(compact)) {
      setPhoneError(errorMessage({ code: 'invalid_phone' }));
      return;
    }
    setPhoneError(null);
    setError(null);
    start.mutate(
      { ticketTypeId: ticketType.id, quantity, phone: compact },
      {
        onSuccess: ({ order }) => navigate(`/orders/${order.id}`),
        onError: async (err) => {
          if (err?.code === 'pending_order_exists') {
            const pending = await fetchPendingOrder().catch(() => null);
            if (pending) {
              toast.show('You already have a payment in progress. Here it is.', 'error');
              navigate(`/orders/${pending.id}`);
              return;
            }
          }
          if (err?.code === 'invalid_phone') setPhoneError(errorMessage(err));
          else setError(errorMessage(err));
        },
      },
    );
  };

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-5">
      {error && <Notice tone="error">{error}</Notice>}
      <QuantityStepper value={quantity} max={max} onChange={setQuantity} />
      <Field
        label="M-Pesa phone number"
        error={phoneError}
        hint="We’ll send a payment prompt to this phone."
      >
        {(a11y) => (
          <div className="relative">
            <Phone
              className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              {...a11y}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="0712 345 678"
              className="pl-11"
            />
          </div>
        )}
      </Field>
      <div className="flex items-baseline justify-between rounded-2xl bg-elevated px-4 py-3">
        <span className="text-sm text-muted-foreground">
          {quantity} × {formatKes(ticketType.priceKes)}
        </span>
        <span className="text-xl font-extrabold tabular-nums">{formatKes(total)}</span>
      </div>
      {tooHigh && (
        <p role="alert" className="text-sm font-medium">
          {errorMessage({ code: 'order_total_too_high' })}
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        Your tickets are held for 5 minutes while you pay. Sandbox testing only: no real money moves
        yet.
      </p>
      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <Button variant="ghost" onClick={onClose} disabled={start.isPending}>
          Cancel
        </Button>
        <Button type="submit" size="lg" loading={start.isPending} disabled={tooHigh}>
          {!start.isPending && <Smartphone aria-hidden="true" />}
          Pay {formatKes(total)} with M-Pesa
        </Button>
      </div>
    </form>
  );
}

export function CheckoutDialog({ open, eventId, ticketType, onClose }) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide
      title={ticketType ? `Buy ${ticketType.name}` : 'Buy tickets'}
      description="Pay securely with an M-Pesa prompt on your phone."
    >
      {ticketType && <CheckoutForm eventId={eventId} ticketType={ticketType} onClose={onClose} />}
    </Dialog>
  );
}
