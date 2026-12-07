// Gate staff tools beside the scanner (phone-first): FB-19 guest lookup, FB-16 gate sales and
// FB-18 the staff member's own verified record. Every action is checked again by the server.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Banknote,
  CircleCheckBig,
  KeyRound,
  Search,
  Smartphone,
  UserPlus,
  UserSearch,
} from 'lucide-react';
import { useRef, useState } from 'react';
import { AnimatedValue } from '@/components/AnimatedValue.jsx';
import { MessageButton } from '@/features/messages/MessagesPages.jsx';
import { Button } from '@/components/ui/button.jsx';
import { LiveEntranceLoad } from '@/features/analytics/ReportParts.jsx';
import { Field, Input, inputClasses } from '@/components/ui/field.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { errorMessage, SCAN_RESULT_COPY } from '@/content/copy.js';
import { api } from '@/lib/api.js';
import { cn } from '@/lib/cn.js';
import { formatTime } from '@/lib/datetime.js';
import { formatCount, formatKes } from '@/lib/money.js';

const base = (eventId) => `/gate/events/${encodeURIComponent(eventId)}`;

const useGateOverview = (eventId) =>
  useQuery({
    queryKey: ['gate-overview', eventId],
    queryFn: () => api(`${base(eventId)}/overview`),
    refetchInterval: 5000,
  });

const STATUS_LABEL = {
  valid: 'Valid',
  checked_in: 'Already used',
  cancelled: 'Cancelled',
  upgraded: 'Replaced by upgrade',
};

// ---- FB-19 guest lookup -------------------------------------------------------------------

export function LookupPanel({ eventId, entrance }) {
  const [phone, setPhone] = useState('');
  const [results, setResults] = useState(null);
  const [outcome, setOutcome] = useState(null);
  const queryClient = useQueryClient();
  const search = useMutation({
    mutationFn: (value) => api(`${base(eventId)}/lookup?phone=${encodeURIComponent(value)}`),
    onSuccess: (data) => setResults(data.results),
  });
  const admit = useMutation({
    mutationFn: (ticketId) =>
      api(`${base(eventId)}/lookup/${encodeURIComponent(ticketId)}/admit`, {
        method: 'POST',
        body: { entranceLabel: entrance },
      }),
    onSuccess: ({ scan }) => {
      setOutcome(scan);
      queryClient.invalidateQueries({ queryKey: ['gate-overview', eventId] });
      search.mutate(phone.trim());
    },
  });

  return (
    <section
      aria-labelledby="lookup-heading"
      className="flex flex-col gap-4 rounded-3xl border border-border bg-card p-5"
    >
      <div>
        <h2 id="lookup-heading" className="flex items-center gap-2 text-lg font-bold">
          <UserSearch className="size-5 text-accent-strong" aria-hidden="true" />
          Look up a guest
        </h2>
        <p className="text-sm text-muted-foreground">
          For a guest whose phone can’t show the QR code. Search by the phone number on their
          account.
        </p>
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          // A new search clears the last admission result (a refresh after admitting does not).
          setOutcome(null);
          if (phone.trim()) search.mutate(phone.trim());
        }}
      >
        <label htmlFor="lookup-phone" className="sr-only">
          Phone number
        </label>
        <Input
          id="lookup-phone"
          type="tel"
          inputMode="tel"
          autoComplete="off"
          placeholder="e.g. 0712 345 678"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
        />
        <Button type="submit" loading={search.isPending} className="h-12">
          {!search.isPending && <Search aria-hidden="true" />}
          Find
        </Button>
      </form>
      {search.isError && <Notice tone="error">{errorMessage(search.error)}</Notice>}
      {outcome && (
        <div
          role="status"
          className={cn(
            'flex items-center gap-3 rounded-2xl p-4 text-lg font-extrabold',
            outcome.result === 'accepted'
              ? 'bg-accent text-accent-foreground'
              : 'border-2 border-foreground',
          )}
        >
          <CircleCheckBig className="size-6" aria-hidden="true" />
          {SCAN_RESULT_COPY[outcome.result]?.headline ?? outcome.result}
        </div>
      )}
      {results?.length === 0 && (
        <p className="text-sm text-muted-foreground">No tickets for this event on that number.</p>
      )}
      {results?.length > 0 && (
        <ul className="flex flex-col gap-2" aria-label="Tickets found">
          {results.map((r) => (
            <li
              key={r.ticketId}
              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border p-3"
            >
              <div className="flex flex-col">
                <span className="font-bold">{r.holder}</span>
                <span className="text-sm text-muted-foreground">
                  {r.ticketTypeName} · {r.phone}
                </span>
                <span className="text-sm font-semibold">
                  {STATUS_LABEL[r.status] ?? r.status}
                  {r.checkedIn && ` at ${formatTime(r.checkedIn.at)}, ${r.checkedIn.entranceLabel}`}
                </span>
              </div>
              {r.eligible ? (
                <Button
                  onClick={() => admit.mutate(r.ticketId)}
                  loading={admit.isPending && admit.variables === r.ticketId}
                >
                  Admit
                </Button>
              ) : (
                <span className="rounded-full border border-border px-3 py-1 text-sm font-semibold">
                  Not admissible
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {admit.isError && <Notice tone="error">{errorMessage(admit.error)}</Notice>}
    </section>
  );
}

// ---- FB-16 gate sales ---------------------------------------------------------------------

function SetupCodeNote({ code, name }) {
  return (
    <div className="flex flex-col gap-2 rounded-2xl bg-elevated p-4">
      <p className="flex items-center gap-2 text-sm font-semibold">
        <KeyRound className="size-4 text-accent-strong" aria-hidden="true" />
        Account created for {name}
      </p>
      <p
        className="font-mono text-xl font-bold tracking-widest break-all"
        aria-label={`Setup code ${code.split('').join(' ')}`}
      >
        {code}
      </p>
      <p className="text-sm text-muted-foreground">
        Give this to the guest. They choose “Set up an account” on the sign-in page to set their
        password. Shown once.
      </p>
    </div>
  );
}

function AttendeePicker({ eventId, value, onChange }) {
  const [mode, setMode] = useState('find');
  const [query, setQuery] = useState('');
  const [form, setForm] = useState({ fullName: '', email: '', phone: '' });
  const [created, setCreated] = useState(null);
  const find = useMutation({
    mutationFn: (q) => {
      const key = q.includes('@') ? 'email' : 'phone';
      return api(`${base(eventId)}/attendees?${key}=${encodeURIComponent(q.trim().toLowerCase())}`);
    },
  });
  const register = useMutation({
    gcTime: 0,
    mutationFn: (body) => api(`${base(eventId)}/attendees`, { method: 'POST', body }),
    onSuccess: (data) => {
      setCreated(data);
      onChange(data.attendee);
    },
  });

  if (value) {
    return (
      <div className="flex flex-col gap-3">
        {created && <SetupCodeNote code={created.setupCode} name={created.attendee.name} />}
        <div className="flex items-center justify-between rounded-2xl border border-border p-3">
          <span>
            Selling to <span className="font-bold">{value.name}</span>
          </span>
          <Button variant="ghost" size="sm" onClick={() => onChange(null)}>
            Change
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <div
        role="group"
        aria-label="Attendee"
        className="inline-flex w-fit rounded-xl border border-border p-1"
      >
        {[
          ['find', 'Existing account', Search],
          ['new', 'New account', UserPlus],
        ].map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            aria-pressed={mode === key}
            onClick={() => setMode(key)}
            className={cn(
              'inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold',
              mode === key ? 'bg-elevated' : 'text-muted-foreground',
            )}
          >
            <Icon className="size-4" aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>
      {mode === 'find' ? (
        <>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (query.trim()) find.mutate(query);
            }}
          >
            <label htmlFor="sale-find" className="sr-only">
              Their email or phone number
            </label>
            <Input
              id="sale-find"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Their email or phone number"
              autoComplete="off"
            />
            <Button type="submit" variant="secondary" loading={find.isPending} className="h-12">
              Find
            </Button>
          </form>
          {find.isError && <Notice tone="error">{errorMessage(find.error)}</Notice>}
          {find.data?.attendees.length === 0 && (
            <p className="text-sm text-muted-foreground">No account found. Create a new one.</p>
          )}
          {find.data?.attendees.map((a) => (
            <Button
              key={a.id}
              variant="secondary"
              className="justify-between"
              onClick={() => onChange(a)}
            >
              {a.name} {a.phone && <span className="text-muted-foreground">{a.phone}</span>}
            </Button>
          ))}
        </>
      ) : (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            register.mutate({
              ...form,
              email: form.email.trim().toLowerCase(),
              phone: form.phone.replace(/\s/g, ''),
            });
          }}
        >
          {[
            ['fullName', 'Full name', 'text', 'name'],
            ['email', 'Email', 'email', 'off'],
            ['phone', 'Phone number', 'tel', 'off'],
          ].map(([key, label, type, auto]) => (
            <Field key={key} label={label}>
              {(a11y) => (
                <Input
                  {...a11y}
                  type={type}
                  autoComplete={auto}
                  value={form[key]}
                  onChange={(e) => setForm({ ...form, [key]: e.target.value })}
                  required
                />
              )}
            </Field>
          ))}
          {register.isError && <Notice tone="error">{errorMessage(register.error)}</Notice>}
          <Button type="submit" loading={register.isPending}>
            Create their account
          </Button>
        </form>
      )}
    </div>
  );
}

function GateOrderStatus({ eventId, orderId }) {
  const order = useQuery({
    queryKey: ['gate-order', orderId],
    queryFn: async () =>
      (await api(`${base(eventId)}/sales/orders/${encodeURIComponent(orderId)}`)).order,
    refetchInterval: (q) => (q.state.data?.status === 'pending_payment' ? 3000 : false),
  });
  const status = order.data?.status;
  return (
    <div
      role="status"
      className={cn(
        'rounded-2xl p-4 font-bold',
        status === 'confirmed' ? 'bg-accent text-accent-foreground' : 'bg-elevated',
      )}
    >
      {!order.data && 'Checking the payment…'}
      {status === 'pending_payment' && 'Waiting for the guest to enter their M-Pesa PIN…'}
      {status === 'confirmed' &&
        `Paid. ${formatCount(order.data.ticketIds.length)} ticket(s) are in the guest’s My tickets.`}
      {status === 'expired' && 'The payment wasn’t completed in time. No tickets were issued.'}
      {status === 'refund_required' && 'Paid too late: no tickets were left. A refund is needed.'}
    </div>
  );
}

export function SellPanel({ eventId, overview }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [attendee, setAttendee] = useState(null);
  const [typeId, setTypeId] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [phone, setPhone] = useState('');
  const [mpesaOrder, setMpesaOrder] = useState(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['gate-overview', eventId] });
  const cash = useMutation({
    mutationFn: () =>
      api(`${base(eventId)}/sales/cash`, {
        method: 'POST',
        body: { attendeeId: attendee.id, ticketTypeId: typeId, quantity: Number(quantity) },
      }),
    onSuccess: ({ sale }) => {
      toast.show(`Cash sale of ${formatKes(sale.amountKes)} recorded under your name.`);
      refresh();
      setAttendee(null);
    },
  });
  const mpesa = useMutation({
    mutationFn: () =>
      api(`${base(eventId)}/sales/mpesa`, {
        method: 'POST',
        body: { attendeeId: attendee.id, ticketTypeId: typeId, quantity: Number(quantity), phone },
      }),
    onSuccess: ({ order }) => {
      setMpesaOrder(order.id);
      refresh();
    },
  });

  if (!overview.gateSalesEnabled) {
    return (
      <Notice title="Gate sales are off">
        The organiser hasn’t switched on ticket sales at the gate for this event.
      </Notice>
    );
  }
  if (overview.stock.length === 0) {
    return (
      <Notice title="No gate tickets">
        The organiser hasn’t set aside any tickets for gate sales.
      </Notice>
    );
  }
  const type = overview.stock.find((t) => t.id === typeId);
  const total = type ? type.priceKes * Number(quantity || 0) : 0;
  const ready = attendee && type && Number(quantity) >= 1;

  return (
    <section
      aria-labelledby="sell-heading"
      className="flex flex-col gap-4 rounded-3xl border border-border bg-card p-5"
    >
      <h2 id="sell-heading" className="text-lg font-bold">
        Sell tickets at the gate
      </h2>
      <ul className="grid gap-2 sm:grid-cols-2" aria-label="Gate allocation">
        {overview.stock.map((t) => (
          <li key={t.id}>
            <button
              type="button"
              aria-pressed={typeId === t.id}
              disabled={t.remaining < 1}
              onClick={() => setTypeId(t.id)}
              className={cn(
                'flex w-full flex-col rounded-2xl border p-3 text-left transition-colors disabled:opacity-50',
                typeId === t.id
                  ? 'border-2 border-accent-strong bg-elevated'
                  : 'border-muted-foreground/60',
              )}
            >
              <span className="font-bold">{t.name}</span>
              <span className="text-sm">
                {formatKes(t.priceKes)}
                {t.groupSize > 1 ? ` · admits ${t.groupSize}` : ''}
              </span>
              <span className="text-sm text-muted-foreground">
                {formatCount(t.remaining)} of {formatCount(t.allocation)} left
              </span>
            </button>
          </li>
        ))}
      </ul>
      <AttendeePicker eventId={eventId} value={attendee} onChange={setAttendee} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="How many">
          {(a11y) => (
            <select
              {...a11y}
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              className={cn(inputClasses, 'pr-8')}
            >
              {Array.from({ length: Math.min(type?.remaining ?? 5, 20) || 1 }, (_, i) => i + 1).map(
                (n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ),
              )}
            </select>
          )}
        </Field>
        <Field label="M-Pesa number (for M-Pesa)">
          {(a11y) => (
            <Input
              {...a11y}
              type="tel"
              inputMode="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="07…"
            />
          )}
        </Field>
      </div>
      {type && <p className="text-lg font-extrabold">Total {formatKes(total)}</p>}
      {(cash.isError || mpesa.isError) && (
        <Notice tone="error">{errorMessage(cash.error ?? mpesa.error)}</Notice>
      )}
      <div className="grid gap-2 sm:grid-cols-2">
        <Button
          size="lg"
          disabled={!ready || !phone.trim() || Number(quantity) > 5}
          loading={mpesa.isPending}
          onClick={() => mpesa.mutate()}
        >
          {!mpesa.isPending && <Smartphone aria-hidden="true" />}
          Send M-Pesa prompt
        </Button>
        <Button
          size="lg"
          variant="secondary"
          disabled={!ready}
          loading={cash.isPending}
          onClick={() => cash.mutate()}
        >
          {!cash.isPending && <Banknote aria-hidden="true" />}
          Record cash received
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Cash is recorded under your name and shown separately from M-Pesa payments. EventOS can’t
        verify cash.
      </p>
      {mpesaOrder && <GateOrderStatus eventId={eventId} orderId={mpesaOrder} />}
    </section>
  );
}

// ---- FB-18 my record ----------------------------------------------------------------------

export function MyStats({ overview }) {
  const share = overview.me.shareOfAdmissions;
  const tiles = [
    ['Guests you admitted', formatCount(overview.me.admitted)],
    ['Share of all admissions', share === null ? '—' : `${Math.round(share * 100)}%`],
    ['All admissions so far', formatCount(overview.totalAdmitted)],
    [
      'Tickets you sold (M-Pesa)',
      `${formatCount(overview.me.mpesa.tickets)} · ${formatKes(overview.me.mpesa.amountKes)}`,
    ],
    [
      'Cash you recorded',
      `${formatCount(overview.me.cash.tickets)} · ${formatKes(overview.me.cash.amountKes)}`,
    ],
  ];
  return (
    <section aria-labelledby="stats-heading" className="flex flex-col gap-3">
      <h2 id="stats-heading" className="text-lg font-bold">
        Your shift
      </h2>
      <dl className="grid grid-cols-2 gap-2">
        {tiles.map(([label, value]) => (
          <div
            key={label}
            className="flex flex-col gap-1 rounded-2xl border border-border bg-card p-3"
          >
            <dt className="text-xs font-semibold text-muted-foreground">{label}</dt>
            <dd className="text-xl font-extrabold tabular-nums">
              <AnimatedValue value={value} />
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-muted-foreground">
        From EventOS records, updated every few seconds.
      </p>
    </section>
  );
}

export function GateTabs({ eventId, entrance, scanner }) {
  const [tab, setTab] = useState('scan');
  const overview = useGateOverview(eventId);
  const tabs = [
    ['scan', 'Scan'],
    ['lookup', 'Look up'],
    ['sell', 'Sell'],
    ['me', 'My shift'],
    ['chat', 'Messages'],
  ];
  const loadPath = `${base(eventId)}/entrance-load`;
  // D-04: ARIA tabs keyboard pattern. Only the selected tab is in the Tab order; Left/Right
  // move to the previous/next tab (wrapping), Home/End to the first/last, and the tab that
  // receives focus is selected (automatic activation).
  const tabRefs = useRef({});
  const onTabKeyDown = (event) => {
    const keys = tabs.map(([key]) => key);
    const at = keys.indexOf(tab);
    const target = {
      ArrowRight: keys[(at + 1) % keys.length],
      ArrowLeft: keys[(at - 1 + keys.length) % keys.length],
      Home: keys[0],
      End: keys.at(-1),
    }[event.key];
    if (!target) return;
    event.preventDefault();
    setTab(target);
    tabRefs.current[target]?.focus();
  };
  return (
    <div className="flex flex-col gap-4">
      {/* FB-09: entrance warnings are visible to the gate team on every tab. */}
      {tab !== 'me' && <LiveEntranceLoad eventId={eventId} path={loadPath} compact />}
      <div
        role="tablist"
        aria-label="Gate tools"
        onKeyDown={onTabKeyDown}
        className="grid grid-cols-5 gap-1 rounded-2xl border border-border bg-card p-1"
      >
        {tabs.map(([key, label]) => (
          <button
            key={key}
            ref={(node) => {
              tabRefs.current[key] = node;
            }}
            role="tab"
            type="button"
            id={`gate-tab-${key}`}
            aria-selected={tab === key}
            tabIndex={tab === key ? 0 : -1}
            aria-controls={`gate-panel-${key}`}
            onClick={() => setTab(key)}
            className={cn(
              'h-11 rounded-xl text-xs font-bold transition-colors sm:text-sm',
              tab === key ? 'bg-accent text-accent-foreground' : 'text-muted-foreground',
            )}
          >
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`gate-panel-${tab}`} aria-labelledby={`gate-tab-${tab}`}>
        {tab === 'scan' && scanner}
        {tab === 'lookup' && <LookupPanel eventId={eventId} entrance={entrance} />}
        {tab === 'chat' && (
          <div className="flex flex-col items-start gap-3 rounded-3xl border border-border bg-card p-5">
            <p className="text-sm text-muted-foreground">
              Message the organiser team about this event. You’ll see who replies, and when your
              messages are delivered and seen.
            </p>
            <MessageButton start={{ eventId }}>Message the organiser team</MessageButton>
          </div>
        )}
        {(tab === 'sell' || tab === 'me') && overview.isPending && (
          <Skeleton className="h-48 rounded-3xl" />
        )}
        {(tab === 'sell' || tab === 'me') && overview.isError && (
          <Notice tone="error">{errorMessage(overview.error)}</Notice>
        )}
        {tab === 'sell' && overview.data && (
          <SellPanel eventId={eventId} overview={overview.data} />
        )}
        {tab === 'me' && overview.data && (
          <div className="flex flex-col gap-4">
            <MyStats overview={overview.data} />
            <LiveEntranceLoad eventId={eventId} path={loadPath} />
          </div>
        )}
      </div>
    </div>
  );
}
