// FB-24: an event's sessions, rooms and days, with gate staff allocation. The schedule is
// grouped by day; conflicts (room double-booking, staff in two places, outside the event) are
// refused by the server and explained here.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarRange, Plus, Trash2, Users } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button.jsx';
import { Field, Input } from '@/components/ui/field.jsx';
import { Notice } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { errorMessage } from '@/content/copy.js';
import { useEventStaff } from '@/features/gate/queries.js';
import { useCan } from '@/features/organisers/queries.js';
import { api } from '@/lib/api.js';
import { formatDate, formatTime, fromNairobiInput } from '@/lib/datetime.js';

const path = (eventId) => `/organiser/events/${encodeURIComponent(eventId)}/sessions`;

function groupByDay(sessions) {
  const days = new Map();
  for (const s of sessions) {
    const day = formatDate(s.startsAt);
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(s);
  }
  return [...days.entries()];
}

function AddSession({ eventId, onDone }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    title: '',
    room: '',
    startsAt: '',
    endsAt: '',
    resources: '',
  });
  const add = useMutation({
    mutationFn: () =>
      api(path(eventId), {
        method: 'POST',
        body: {
          title: form.title.trim(),
          room: form.room.trim() || null,
          startsAt: fromNairobiInput(form.startsAt),
          endsAt: fromNairobiInput(form.endsAt),
          resources: form.resources
            .split(',')
            .map((r) => r.trim())
            .filter(Boolean)
            .slice(0, 10),
        },
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(['sessions', eventId], data);
      onDone();
    },
  });
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  return (
    <form
      className="grid gap-3 rounded-2xl bg-elevated p-4 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate();
      }}
    >
      <Field label="Session name">
        {(a11y) => (
          <Input {...a11y} value={form.title} onChange={set('title')} required maxLength={120} />
        )}
      </Field>
      <Field label="Room or location (optional)">
        {(a11y) => <Input {...a11y} value={form.room} onChange={set('room')} maxLength={80} />}
      </Field>
      <Field label="Starts (EAT)">
        {(a11y) => (
          <Input
            {...a11y}
            type="datetime-local"
            value={form.startsAt}
            onChange={set('startsAt')}
            required
          />
        )}
      </Field>
      <Field label="Ends (EAT)">
        {(a11y) => (
          <Input
            {...a11y}
            type="datetime-local"
            value={form.endsAt}
            onChange={set('endsAt')}
            required
          />
        )}
      </Field>
      <Field
        label="Resources (optional)"
        hint="Comma-separated, e.g. PA system, 20 chairs"
        className="sm:col-span-2"
      >
        {(a11y) => <Input {...a11y} value={form.resources} onChange={set('resources')} />}
      </Field>
      {add.isError && <Notice tone="error">{errorMessage(add.error)}</Notice>}
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" loading={add.isPending}>
          Add session
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function StaffPicker({ eventId, session }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const staff = useEventStaff(eventId);
  const active = (staff.data ?? []).filter((a) => !a.revokedAt);
  const save = useMutation({
    mutationFn: (staffIds) =>
      api(`${path(eventId)}/${session.id}/staff`, { method: 'PUT', body: { staffIds } }),
    onSuccess: (data) => queryClient.setQueryData(['sessions', eventId], data),
    onError: (error) => toast.show(errorMessage(error), 'error'),
  });
  const chosen = new Set(session.staff.map((s) => s.id));
  if (active.length === 0)
    return <p className="text-xs text-muted-foreground">Assign gate staff to the event first.</p>;
  return (
    <fieldset className="flex flex-wrap gap-2" disabled={save.isPending}>
      <legend className="sr-only">Gate staff for {session.title}</legend>
      {active.map((a) => (
        <label
          key={a.id}
          className="inline-flex items-center gap-1.5 rounded-full border border-muted-foreground/60 px-2.5 py-1 text-xs font-semibold has-checked:border-accent-strong has-checked:bg-elevated"
        >
          <input
            type="checkbox"
            checked={chosen.has(a.staff.id)}
            onChange={(e) => {
              const next = new Set(chosen);
              if (e.target.checked) next.add(a.staff.id);
              else next.delete(a.staff.id);
              save.mutate([...next]);
            }}
          />
          {a.staff.fullName}
        </label>
      ))}
    </fieldset>
  );
}

export function SessionsSection({ event }) {
  const queryClient = useQueryClient();
  const canEdit = useCan('events.edit');
  const canStaff = useCan('staff.manage');
  const [adding, setAdding] = useState(false);
  const sessions = useQuery({
    queryKey: ['sessions', event.id],
    queryFn: () => api(path(event.id)),
  });
  const remove = useMutation({
    mutationFn: (id) => api(`${path(event.id)}/${id}`, { method: 'DELETE' }),
    onSuccess: (data) => queryClient.setQueryData(['sessions', event.id], data),
  });
  const list = sessions.data?.sessions ?? [];
  const live = ['draft', 'published', 'ongoing'].includes(event.status);
  if (sessions.isError) return null;

  return (
    <section
      aria-labelledby="sessions-heading"
      className="flex flex-col gap-4 rounded-3xl border border-border bg-card p-5 sm:p-7"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="sessions-heading" className="flex items-center gap-2 text-lg font-bold">
            <CalendarRange className="size-5 text-accent-strong" aria-hidden="true" />
            Sessions and schedule
          </h2>
          <p className="text-sm text-muted-foreground">
            For events with several sessions, rooms or days. Optional.
          </p>
        </div>
        {canEdit && live && !adding && (
          <Button variant="secondary" onClick={() => setAdding(true)}>
            <Plus aria-hidden="true" />
            Add a session
          </Button>
        )}
      </div>
      {adding && <AddSession eventId={event.id} onDone={() => setAdding(false)} />}
      {list.length === 0 && !adding && (
        <p className="text-sm text-muted-foreground">No sessions yet.</p>
      )}
      {groupByDay(list).map(([day, items]) => (
        <div key={day} className="flex flex-col gap-2">
          <h3 className="text-sm font-bold tracking-wide text-muted-foreground uppercase">{day}</h3>
          <ul className="flex flex-col gap-2">
            {items.map((s) => (
              <li key={s.id} className="flex flex-col gap-2 rounded-2xl border border-border p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold">{s.title}</p>
                    <p className="text-sm text-muted-foreground">
                      {formatTime(s.startsAt)}–{formatTime(s.endsAt)}
                      {s.room && ` · ${s.room}`}
                      {s.resources.length > 0 && ` · ${s.resources.join(', ')}`}
                    </p>
                  </div>
                  {canEdit && live && (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove ${s.title}`}
                      onClick={() => remove.mutate(s.id)}
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  )}
                </div>
                <p className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                  <Users className="size-3.5" aria-hidden="true" />
                  {s.staff.length
                    ? s.staff.map((x) => x.name).join(', ')
                    : 'No gate staff allocated'}
                </p>
                {canStaff && live && <StaffPicker eventId={event.id} session={s} />}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {remove.isError && <Notice tone="error">{errorMessage(remove.error)}</Notice>}
    </section>
  );
}
