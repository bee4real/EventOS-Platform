// Live status of an M-Pesa order (Stage 10). Polls every 3 seconds (DEF-01) while the
// payment is being decided, with a countdown of the 5-minute reservation.
import {
  ArrowLeft,
  CircleAlert,
  CircleCheckBig,
  Clock3,
  LoaderCircle,
  Phone,
  Smartphone,
  TimerOff,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useInvalidateAfterPurchase, useOrder, useRetryPayment } from './queries.js';
import { PageTitle } from '@/components/AppShell.jsx';
import { Link } from '@/components/Link.jsx';
import { Button, ButtonLink } from '@/components/ui/button.jsx';
import { Field, Input } from '@/components/ui/field.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { errorMessage } from '@/content/copy.js';
import { formatKes } from '@/lib/money.js';

const ACTIVE = new Set(['initiating', 'pending']);

// Seconds left on the reservation, corrected for any difference between this device's clock
// and the server's.
// Updated by a timer (never computed from the clock during render).
function useSecondsLeft(order) {
  const serverNow = order?.serverNow;
  const expiresAt = order?.expiresAt;
  const [secondsLeft, setSecondsLeft] = useState(0);
  useEffect(() => {
    if (!serverNow || !expiresAt) return undefined;
    const offset = new Date(serverNow).getTime() - Date.now();
    const expires = new Date(expiresAt).getTime();
    const update = () =>
      setSecondsLeft(Math.max(0, Math.floor((expires - (Date.now() + offset)) / 1000)));
    const first = setTimeout(update, 0);
    const timer = setInterval(update, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [serverNow, expiresAt]);
  return secondsLeft;
}

const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

function Panel({ icon: Icon, title, tone = 'default', children }) {
  return (
    <section
      aria-live="polite"
      className="flex flex-col items-center gap-4 rounded-3xl border border-border bg-card px-5 py-8 text-center"
    >
      <div
        className={
          tone === 'success'
            ? 'grid size-16 place-items-center rounded-2xl bg-accent text-accent-foreground'
            : 'grid size-16 place-items-center rounded-2xl bg-elevated text-accent-strong'
        }
      >
        <Icon className="size-8" aria-hidden="true" />
      </div>
      <h2 className="text-2xl font-extrabold tracking-tight">{title}</h2>
      <div className="flex max-w-sm flex-col items-center gap-3 text-muted-foreground">
        {children}
      </div>
    </section>
  );
}

function RetryForm({ order }) {
  const retry = useRetryPayment(order.id);
  const [phone, setPhone] = useState('');
  const [error, setError] = useState(null);
  const submit = (event) => {
    event.preventDefault();
    setError(null);
    retry.mutate(phone.replace(/[\s-]/g, ''), { onError: (err) => setError(errorMessage(err)) });
  };
  const tries = order.attempts.length;
  return (
    <form onSubmit={submit} noValidate className="flex w-full flex-col gap-3 text-left">
      <Field
        label="M-Pesa phone number"
        error={error}
        hint={`Try again with the same or another number (${3 - tries} ${3 - tries === 1 ? 'try' : 'tries'} left).`}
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
      <Button type="submit" size="lg" loading={retry.isPending}>
        {!retry.isPending && <Smartphone aria-hidden="true" />}
        Send a new M-Pesa prompt
      </Button>
    </form>
  );
}

function OrderState({ order, secondsLeft }) {
  const latest = order.attempts.at(-1);
  const backToEvent = (
    <ButtonLink to={`/events/${order.event.id}`} variant="secondary">
      Back to the event
    </ButtonLink>
  );

  if (order.status === 'confirmed') {
    return (
      <Panel icon={CircleCheckBig} title="You’re in!" tone="success">
        <p>
          Payment received. Your{' '}
          {order.quantity === 1 ? 'ticket is' : `${order.quantity} tickets are`} ready, each with
          its own QR code.
        </p>
        <ButtonLink to="/tickets" size="lg">
          View my tickets
        </ButtonLink>
      </Panel>
    );
  }
  if (order.status === 'refund_required') {
    return (
      <Panel icon={CircleAlert} title="Payment received, but tickets sold out">
        <p>
          Your payment arrived after your reservation ended, and the last tickets had gone. No
          tickets were issued. The organiser has been notified and will refund you.
        </p>
        {backToEvent}
      </Panel>
    );
  }
  if (order.status === 'expired') {
    return (
      <Panel icon={TimerOff} title="Your reservation ended">
        {order.paymentUncertain ? (
          <p>
            The tickets were released. We couldn’t confirm whether an M-Pesa prompt reached your
            phone. If you did pay, contact the organiser with your M-Pesa confirmation message: they
            can see this order and check it.
          </p>
        ) : (
          <p>
            We didn’t receive a confirmed payment within 5 minutes, so the tickets were released. If
            M-Pesa still confirms a payment, it will appear here and in My tickets.
          </p>
        )}
        {backToEvent}
      </Panel>
    );
  }
  if (latest?.uncertain) {
    return (
      <Panel icon={CircleAlert} title="We couldn’t confirm your M-Pesa prompt">
        <p>
          M-Pesa didn’t answer us in time, so we can’t tell whether a prompt reached{' '}
          <strong className="text-foreground">{latest.phone}</strong>.{' '}
          <strong className="text-foreground">Please don’t pay again for this order.</strong>
        </p>
        <p>
          If a prompt appeared and you entered your PIN, keep the M-Pesa confirmation message: the
          organiser can check the payment. Otherwise your tickets are released when the timer runs
          out.
        </p>
      </Panel>
    );
  }
  if (latest && ACTIVE.has(latest.status)) {
    return (
      <Panel icon={Smartphone} title="Check your phone">
        <p>
          We sent an M-Pesa prompt to <strong className="text-foreground">{latest.phone}</strong>.
          Enter your M-Pesa PIN to pay{' '}
          <strong className="text-foreground">{formatKes(order.totalKes)}</strong>.
        </p>
        <p className="flex items-center gap-2 text-sm">
          <LoaderCircle className="size-4 animate-spin text-accent-strong" aria-hidden="true" />
          Waiting for M-Pesa to confirm…
        </p>
      </Panel>
    );
  }
  return (
    <Panel icon={CircleAlert} title={latest?.message ?? 'The payment didn’t go through'}>
      {order.canRetry ? (
        <>
          <p>Your tickets are still held for {mmss(secondsLeft)}.</p>
          <RetryForm order={order} />
        </>
      ) : (
        <>
          <p>
            {order.attempts.length >= 3
              ? errorMessage({ code: 'too_many_payment_attempts' })
              : 'This order can’t be paid again.'}{' '}
            Your reservation will be released when the timer runs out.
          </p>
          {backToEvent}
        </>
      )}
    </Panel>
  );
}

export function OrderPage({ orderId }) {
  const { data: order, isPending, isError, error } = useOrder(orderId);
  const secondsLeft = useSecondsLeft(order);
  const refreshAfterPurchase = useInvalidateAfterPurchase();
  const status = order?.status;
  useEffect(() => {
    if (status === 'confirmed') refreshAfterPurchase();
  }, [status]); // eslint-disable-line react-hooks/exhaustive-deps

  const back = (
    <Link
      to={order ? `/events/${order.event.id}` : '/events'}
      className="inline-flex w-fit items-center gap-1.5 rounded-lg text-sm font-semibold text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="size-4" aria-hidden="true" />
      {order ? order.event.title : 'Events'}
    </Link>
  );

  if (isPending) return <Skeleton className="mx-auto h-96 w-full max-w-md rounded-3xl" />;
  if (isError && !order) {
    return (
      <div className="mx-auto flex max-w-md flex-col gap-6">
        {back}
        <Notice tone="error" title="Order not found">
          {error?.code === 'not_found' ? 'This order isn’t in your account.' : errorMessage(error)}
        </Notice>
      </div>
    );
  }

  const holding = order.status === 'pending_payment';
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-6">
      {back}
      <div className="flex flex-col gap-2">
        <p className="text-sm font-semibold text-accent-strong">M-Pesa checkout</p>
        <PageTitle className="text-2xl sm:text-3xl">
          {order.quantity} × {order.ticketType.name}
        </PageTitle>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-lg font-bold tabular-nums">{formatKes(order.totalKes)}</p>
          {holding && (
            <p className="inline-flex items-center gap-1.5 rounded-full bg-elevated px-3 py-1 text-sm font-semibold tabular-nums">
              <Clock3 className="size-4 text-accent-strong" aria-hidden="true" />
              Held for {mmss(secondsLeft)}
            </p>
          )}
        </div>
      </div>
      <OrderState order={order} secondsLeft={secondsLeft} />
    </div>
  );
}
