// FB-25: the organiser application form (public) and the administrator console.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  ArrowDown,
  ArrowUp,
  Check,
  CircleCheckBig,
  Inbox,
  KeyRound,
  ShieldCheck,
  Star,
  UserPlus,
  X,
} from 'lucide-react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { useState } from 'react';
import { PageTitle } from '@/components/AppShell.jsx';
import { AnimatedValue } from '@/components/AnimatedValue.jsx';
import { Button } from '@/components/ui/button.jsx';
import { Field, Input, Textarea, inputClasses } from '@/components/ui/field.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { errorMessage } from '@/content/copy.js';
import { MessageButton } from '@/features/messages/MessagesPages.jsx';
import { api } from '@/lib/api.js';
import { cn } from '@/lib/cn.js';
import { formatShortDate } from '@/lib/datetime.js';
import { formatCount } from '@/lib/money.js';

export function HostApplicationPage() {
  const [form, setForm] = useState({
    fullName: '',
    email: '',
    phone: '',
    organisationName: '',
    about: '',
    websiteUrl: '',
    company: '',
  });
  const submit = useMutation({
    mutationFn: () => {
      const body = Object.fromEntries(Object.entries(form).filter(([, v]) => v.trim() !== ''));
      return api('/organiser-applications', {
        method: 'POST',
        body: { ...body, email: form.email.trim().toLowerCase() },
      });
    },
  });
  if (submit.isSuccess) {
    return (
      <div className="mx-auto flex max-w-xl flex-col items-center gap-4 text-center">
        <span className="grid size-14 place-items-center rounded-2xl bg-accent text-accent-foreground">
          <CircleCheckBig className="size-7" aria-hidden="true" />
        </span>
        <PageTitle>Application received</PageTitle>
        <p className="text-muted-foreground">
          The EventOS team reviews every application. Once it’s approved you’ll get a one-time setup
          code to activate your organiser account.
        </p>
      </div>
    );
  }
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <p className="text-sm font-semibold text-accent-strong">Host an event</p>
        <PageTitle>Get an organiser account</PageTitle>
        <p className="text-muted-foreground">
          Tell us about you and the events you run. An administrator reviews every application
          before an organiser account is activated.
        </p>
      </div>
      <form
        className="flex flex-col gap-5 rounded-3xl border border-border bg-card p-5 sm:p-7"
        onSubmit={(e) => {
          e.preventDefault();
          submit.mutate();
        }}
      >
        {submit.isError && (
          <Notice tone="error">
            {submit.error?.code === 'application_pending'
              ? 'There’s already an application waiting for review with this email.'
              : errorMessage(submit.error)}
          </Notice>
        )}
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Your name">
            {(a11y) => (
              <Input
                {...a11y}
                value={form.fullName}
                onChange={set('fullName')}
                required
                autoComplete="name"
              />
            )}
          </Field>
          <Field label="Email">
            {(a11y) => (
              <Input
                {...a11y}
                type="email"
                value={form.email}
                onChange={set('email')}
                required
                autoComplete="email"
              />
            )}
          </Field>
          <Field label="Phone (optional)">
            {(a11y) => (
              <Input
                {...a11y}
                type="tel"
                value={form.phone}
                onChange={set('phone')}
                autoComplete="tel"
              />
            )}
          </Field>
          <Field label="Organiser or organisation name">
            {(a11y) => (
              <Input
                {...a11y}
                value={form.organisationName}
                onChange={set('organisationName')}
                required
              />
            )}
          </Field>
        </div>
        <Field
          label="About your events"
          hint="What you host, how often and roughly how many people."
        >
          {(a11y) => (
            <Textarea
              {...a11y}
              rows={5}
              value={form.about}
              onChange={set('about')}
              required
              minLength={10}
              maxLength={2000}
            />
          )}
        </Field>
        <Field label="Website or social page (optional)" hint="A full link starting with https://">
          {(a11y) => (
            <Input
              {...a11y}
              type="url"
              value={form.websiteUrl}
              onChange={set('websiteUrl')}
              placeholder="https://"
            />
          )}
        </Field>
        {/* Honeypot for bots: hidden from people and assistive technology. */}
        <div aria-hidden="true" className="hidden">
          <label>
            Company
            <input
              tabIndex={-1}
              autoComplete="off"
              value={form.company}
              onChange={set('company')}
            />
          </label>
        </div>
        <Button type="submit" size="lg" loading={submit.isPending} className="self-end">
          Send application
        </Button>
      </form>
    </div>
  );
}

function CodeReveal({ code, name, kind = 'Organiser' }) {
  return (
    <div className="flex flex-col gap-2 rounded-2xl bg-elevated p-4">
      <p className="flex items-center gap-2 text-sm font-semibold">
        <KeyRound className="size-4 text-accent-strong" aria-hidden="true" />
        {kind} account created for {name}
      </p>
      <p className="font-mono text-xl font-bold tracking-widest break-all">{code}</p>
      <p className="text-sm text-muted-foreground">
        Send it to them privately. It works once, for 72 hours, and won’t be shown again.
      </p>
    </div>
  );
}

function Applications() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [status, setStatus] = useState('pending');
  const [revealed, setRevealed] = useState(null);
  const list = useQuery({
    queryKey: ['admin-apps', status],
    queryFn: () => api(`/admin/applications?status=${status}`),
  });
  const decide = useMutation({
    gcTime: 0,
    mutationFn: ({ id, action }) =>
      api(`/admin/applications/${id}/${action}`, { method: 'POST', body: {} }),
    onSuccess: (data, { action }) => {
      queryClient.invalidateQueries({ queryKey: ['admin-apps'] });
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      if (action === 'approve')
        setRevealed({ code: data.setupCode, name: data.organiser.fullName });
      else toast.show('Application rejected.');
    },
    onError: (error) => toast.show(errorMessage(error), 'error'),
  });
  return (
    <section
      aria-labelledby="apps-heading"
      className="flex flex-col gap-4 rounded-3xl border border-border bg-card p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="apps-heading" className="text-lg font-bold">
          Organiser applications
        </h2>
        <select
          aria-label="Status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className={cn(inputClasses, 'h-10 w-40 text-sm')}
        >
          <option value="pending">Pending</option>
          <option value="approved">Approved</option>
          <option value="rejected">Rejected</option>
        </select>
      </div>
      {revealed && <CodeReveal {...revealed} />}
      {list.isPending && <Skeleton className="h-24 rounded-2xl" />}
      {list.data?.applications.length === 0 && (
        <p className="text-sm text-muted-foreground">Nothing here.</p>
      )}
      <ul className="flex max-h-[32rem] flex-col gap-2 overflow-y-auto">
        {list.data?.applications.map((a) => (
          <li key={a.id} className="flex flex-col gap-2 rounded-2xl border border-border p-4">
            <div className="flex flex-wrap justify-between gap-2">
              <p className="min-w-0 font-bold wrap-anywhere">
                {a.organisationName}{' '}
                <span className="font-normal text-muted-foreground">· {a.fullName}</span>
              </p>
              <span className="text-xs text-muted-foreground">{formatShortDate(a.createdAt)}</span>
            </div>
            {/* D-02: long emails and URLs wrap at any point instead of widening the page. */}
            <p className="text-sm wrap-anywhere">
              {a.email}
              {a.phone ? ` · ${a.phone}` : ''}
              {a.websiteUrl ? ` · ${a.websiteUrl}` : ''}
            </p>
            <p className="text-sm whitespace-pre-line text-muted-foreground wrap-anywhere">
              {a.about}
            </p>
            {a.status === 'pending' && (
              <div className="flex gap-2">
                <Button
                  size="sm"
                  loading={
                    decide.isPending &&
                    decide.variables?.id === a.id &&
                    decide.variables?.action === 'approve'
                  }
                  onClick={() => decide.mutate({ id: a.id, action: 'approve' })}
                >
                  <Check aria-hidden="true" />
                  Approve
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => decide.mutate({ id: a.id, action: 'reject' })}
                >
                  <X aria-hidden="true" />
                  Reject
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function TopPicks() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const data = useQuery({ queryKey: ['admin-picks'], queryFn: () => api('/admin/top-picks') });
  const [picks, setPicks] = useState(null);
  const current = picks ?? data.data?.picks ?? [];
  const save = useMutation({
    mutationFn: () =>
      api('/admin/top-picks', { method: 'PUT', body: { eventIds: current.map((p) => p.id) } }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-picks'] });
      queryClient.invalidateQueries({ queryKey: ['top-picks'] });
      setPicks(null);
      toast.show('Top Picks updated.');
    },
    onError: (error) => toast.show(errorMessage(error), 'error'),
  });
  const move = (i, d) => {
    const next = [...current];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    setPicks(next);
  };
  const candidates = (data.data?.candidates ?? []).filter(
    (c) => !current.some((p) => p.id === c.id),
  );
  return (
    <section
      aria-labelledby="picks-heading"
      className="flex flex-col gap-4 rounded-3xl border border-border bg-card p-5"
    >
      <h2 id="picks-heading" className="flex items-center gap-2 text-lg font-bold">
        <Star className="size-5 text-accent-strong" aria-hidden="true" />
        Top Picks
      </h2>
      <ol className="flex flex-col gap-2">
        {current.map((p, i) => (
          <li
            key={p.id}
            className="flex items-center justify-between gap-2 rounded-xl border border-border p-2 pl-3"
          >
            <span className="text-sm font-semibold">
              {i + 1}. {p.title}
            </span>
            <span className="flex gap-1">
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Move ${p.title} up`}
                disabled={i === 0}
                onClick={() => move(i, -1)}
              >
                <ArrowUp aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Move ${p.title} down`}
                disabled={i === current.length - 1}
                onClick={() => move(i, 1)}
              >
                <ArrowDown aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Remove ${p.title}`}
                onClick={() => setPicks(current.filter((x) => x.id !== p.id))}
              >
                <X aria-hidden="true" />
              </Button>
            </span>
          </li>
        ))}
      </ol>
      <label htmlFor="pick-add" className="text-sm font-semibold">
        Add a published event
      </label>
      <select
        id="pick-add"
        value=""
        disabled={current.length >= 12}
        onChange={(e) => {
          const event = candidates.find((c) => c.id === e.target.value);
          if (event) setPicks([...current, event]);
        }}
        className={cn(inputClasses, 'h-10 text-sm')}
      >
        <option value="">Choose an event…</option>
        {candidates.map((c) => (
          <option key={c.id} value={c.id}>
            {c.title} · {formatShortDate(c.startsAt)}
          </option>
        ))}
      </select>
      <Button
        onClick={() => save.mutate()}
        loading={save.isPending}
        disabled={!picks}
        className="self-start"
      >
        Save Top Picks
      </Button>
    </section>
  );
}

function Organisers() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const list = useQuery({
    queryKey: ['admin-organisers'],
    queryFn: () => api('/admin/organisers'),
  });
  const toggle = useMutation({
    mutationFn: ({ id, active }) => {
      const reason = window.prompt(
        active ? 'Reason for reactivating (recorded):' : 'Reason for deactivating (recorded):',
      );
      if (!reason || reason.trim().length < 3)
        throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
      return api(`/admin/organisers/${id}/${active ? 'reactivate' : 'deactivate'}`, {
        method: 'POST',
        body: { reason: reason.trim() },
      });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin-organisers'] }),
    onError: (error) => error.code !== 'cancelled' && toast.show(errorMessage(error), 'error'),
  });
  return (
    <section
      aria-labelledby="orgs-heading"
      className="flex flex-col gap-4 rounded-3xl border border-border bg-card p-5"
    >
      <h2 id="orgs-heading" className="text-lg font-bold">
        Organiser accounts
      </h2>
      <ul className="flex max-h-96 flex-col divide-y divide-border overflow-y-auto">
        {list.data?.organisers.map((o) => (
          <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="min-w-0 text-sm wrap-anywhere">
              <span className="font-semibold">{o.name}</span> · {o.email}{' '}
              {!o.active && <span className="font-bold">· deactivated</span>}
            </span>
            <span className="flex gap-2">
              <MessageButton start={{ organiserId: o.id }} size="sm">
                Message
              </MessageButton>
              <Button
                size="sm"
                variant={o.active ? 'danger' : 'secondary'}
                onClick={() => toggle.mutate({ id: o.id, active: !o.active })}
              >
                {o.active ? 'Deactivate' : 'Reactivate'}
              </Button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// Organisers' requests to be featured (round 3): accept adds the event to Top Picks.
function TopPickRequests() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const list = useQuery({
    queryKey: ['admin-top-pick-requests'],
    queryFn: () => api('/admin/top-pick-requests'),
    refetchInterval: 30_000,
  });
  const decide = useMutation({
    mutationFn: ({ id, decision, note }) =>
      api(`/admin/top-pick-requests/${id}/${decision}`, {
        method: 'POST',
        body: note ? { note } : {},
      }),
    onSuccess: (_data, { decision }) => {
      queryClient.invalidateQueries({ queryKey: ['admin-top-pick-requests'] });
      queryClient.invalidateQueries({ queryKey: ['admin-picks'] });
      queryClient.invalidateQueries({ queryKey: ['top-picks'] });
      toast.show(decision === 'accept' ? 'Added to Top Picks.' : 'Request declined.');
    },
    onError: (error) => toast.show(errorMessage(error), 'error'),
  });
  const requests = list.data?.requests ?? [];
  return (
    <section
      aria-labelledby="pick-requests-heading"
      className="flex flex-col gap-4 rounded-3xl border border-border bg-card p-5"
    >
      <h2 id="pick-requests-heading" className="flex items-center gap-2 text-lg font-bold">
        <Inbox className="size-5 text-accent-strong" aria-hidden="true" />
        Top Picks requests
        {requests.length > 0 && (
          <span className="rounded-full bg-accent px-2 text-sm text-accent-foreground tabular-nums">
            {requests.length}
          </span>
        )}
      </h2>
      {list.isError && <Notice tone="error">{errorMessage(list.error)}</Notice>}
      {list.data && requests.length === 0 && (
        <p className="text-sm text-muted-foreground">No requests waiting.</p>
      )}
      <ul className="flex flex-col gap-3">
        {requests.map((r) => (
          <li key={r.id} className="flex flex-col gap-2 rounded-2xl border border-border p-4">
            <p className="font-semibold">{r.event.title}</p>
            <p className="text-sm text-muted-foreground">
              {r.organiserName} · {formatShortDate(r.event.startsAt)} · requested{' '}
              {formatShortDate(r.createdAt)}
            </p>
            {r.note && <p className="text-sm">“{r.note}”</p>}
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                loading={decide.isPending && decide.variables?.id === r.id}
                onClick={() => decide.mutate({ id: r.id, decision: 'accept' })}
              >
                <Check aria-hidden="true" />
                Accept
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  const note = window.prompt('Optional note for the organiser:') ?? undefined;
                  decide.mutate({ id: r.id, decision: 'decline', note: note?.trim() || undefined });
                }}
              >
                <X aria-hidden="true" />
                Decline
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

const adminSchema = z.object({
  fullName: z.string().trim().min(1, 'Enter their name.').max(120),
  email: z.email('Enter a valid email address.'),
});

// Administrators invite administrators (FB-25 revised, 2026-11-17).
function Administrators() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [created, setCreated] = useState(null);
  const list = useQuery({ queryKey: ['admin-admins'], queryFn: () => api('/admin/admins') });
  const form = useForm({
    resolver: zodResolver(adminSchema),
    defaultValues: { fullName: '', email: '' },
  });
  const invite = useMutation({
    mutationFn: (body) => api('/admin/admins', { method: 'POST', body }),
    onSuccess: (data) => {
      setCreated({ code: data.setupCode, name: data.admin.fullName });
      form.reset();
      queryClient.invalidateQueries({ queryKey: ['admin-admins'] });
    },
    onError: (error) => toast.show(errorMessage(error), 'error'),
  });
  const toggle = useMutation({
    mutationFn: ({ id, active }) =>
      api(`/admin/admins/${id}/${active ? 'reactivate' : 'deactivate'}`, {
        method: 'POST',
        body: {},
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin-admins'] }),
    onError: (error) => toast.show(errorMessage(error), 'error'),
  });
  return (
    <section
      aria-labelledby="admins-heading"
      className="flex flex-col gap-4 rounded-3xl border border-border bg-card p-5"
    >
      <h2 id="admins-heading" className="flex items-center gap-2 text-lg font-bold">
        <ShieldCheck className="size-5 text-accent-strong" aria-hidden="true" />
        Administrators
      </h2>
      <ul className="flex flex-col divide-y divide-border">
        {list.data?.admins.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="min-w-0 text-sm wrap-anywhere">
              <span className="font-semibold">{a.fullName}</span> · {a.email}
              {a.isYou && <span className="text-muted-foreground"> · you</span>}
              {!a.active && <span className="font-bold"> · deactivated</span>}
            </span>
            {!a.isYou && (
              <Button
                size="sm"
                variant={a.active ? 'danger' : 'secondary'}
                onClick={() => toggle.mutate({ id: a.id, active: !a.active })}
              >
                {a.active ? 'Deactivate' : 'Reactivate'}
              </Button>
            )}
          </li>
        ))}
      </ul>
      <form
        className="flex flex-col gap-3 border-t border-border pt-4"
        noValidate
        onSubmit={form.handleSubmit((values) => invite.mutate(values))}
      >
        <p className="text-sm font-semibold">Invite an administrator</p>
        <Field label="Full name" error={form.formState.errors.fullName?.message}>
          {(props) => <Input {...props} autoComplete="off" {...form.register('fullName')} />}
        </Field>
        <Field label="Email" error={form.formState.errors.email?.message}>
          {(props) => (
            <Input {...props} type="email" autoComplete="off" {...form.register('email')} />
          )}
        </Field>
        <Button type="submit" loading={invite.isPending} className="self-start">
          <UserPlus aria-hidden="true" />
          Create administrator
        </Button>
      </form>
      {created && <CodeReveal code={created.code} name={created.name} kind="Administrator" />}
    </section>
  );
}

export function AdminPage() {
  const overview = useQuery({
    queryKey: ['admin-overview'],
    queryFn: () => api('/admin/overview'),
    refetchInterval: 30_000,
  });
  const c = overview.data?.counts;
  const tiles = c
    ? [
        ['Active organisers', c.organisers],
        ['Attendees', c.attendees],
        ['Live events', c.live_events],
        ['Pending applications', c.pending_applications],
        ['Refunds owed (payments)', c.refund_obligations],
        ['Failed emails', c.failed_notifications],
      ]
    : [];
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <p className="text-sm font-semibold text-accent-strong">Administrator</p>
        <PageTitle>Platform overview</PageTitle>
      </div>
      {overview.isError && <Notice tone="error">{errorMessage(overview.error)}</Notice>}
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        {tiles.map(([label, value]) => (
          <div
            key={label}
            className="flex flex-col gap-1 rounded-2xl border border-border bg-card p-4"
          >
            <dt className="text-xs font-semibold text-muted-foreground">{label}</dt>
            <dd className="text-2xl font-extrabold tabular-nums">
              <AnimatedValue value={formatCount(value)} />
            </dd>
          </div>
        ))}
      </dl>
      <div className="grid gap-6 lg:grid-cols-2">
        <Applications />
        <div className="flex flex-col gap-6">
          <TopPickRequests />
          <TopPicks />
        </div>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Organisers />
        <Administrators />
      </div>
      <section
        aria-labelledby="audit-heading"
        className="flex flex-col gap-3 rounded-3xl border border-border bg-card p-5"
      >
        <h2 id="audit-heading" className="text-lg font-bold">
          Recent platform activity
        </h2>
        <ol
          className="flex max-h-96 flex-col divide-y divide-border overflow-y-auto text-sm"
          tabIndex={0}
          aria-label="Audit trail"
        >
          {overview.data?.recent.map((r) => (
            <li key={r.id} className="py-2 wrap-anywhere">
              <span className="font-semibold">{r.actor.name ?? 'EventOS'}</span> ({r.actor.role}) ·{' '}
              {r.action}
              {r.eventTitle && ` · ${r.eventTitle}`} · {formatShortDate(r.occurredAt)}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
