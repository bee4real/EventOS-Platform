// Create / edit form for an event's details (FR-04; FB-02, FB-03, FB-05, FB-20). React Hook
// Form + Zod (ARC-12); the server validates again and its field errors are shown in place.
import { zodResolver } from '@hookform/resolvers/zod';
import { CalendarClock, Eye, ImagePlus, MapPin, Tags, Trash2, Users } from 'lucide-react';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { z } from 'zod';
import { VenueSearch } from './VenueSearch.jsx';
import { Button, ButtonLink } from '@/components/ui/button.jsx';
import { Field, Input } from '@/components/ui/field.jsx';
import { Notice } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { CATEGORIES, errorMessage } from '@/content/copy.js';
import { cn } from '@/lib/cn.js';
import { fromNairobiInput, toNairobiInput } from '@/lib/datetime.js';
import { ACCEPTED_IMAGES, checkImageFile } from '@/lib/images.js';

const LOCAL_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

const eventFormSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, 'Give your event a name.')
      .max(200, 'Keep the name under 200 characters.'),
    venue: z
      .string()
      .trim()
      .min(1, 'Where is it happening?')
      .max(200, 'Keep the venue under 200 characters.'),
    startsAt: z.string().regex(LOCAL_DATETIME, 'Choose a start date and time.'),
    endsAt: z.union([z.literal(''), z.string().regex(LOCAL_DATETIME, 'Choose a valid end time.')]),
    capacity: z
      .string()
      .trim()
      .regex(/^\d+$/, 'Enter a whole number of people.')
      .refine((v) => Number(v) >= 1, 'Capacity must be at least 1.')
      .refine((v) => Number(v) <= 100_000, 'Capacity can be at most 100,000.'),
    venueDetails: z
      .object({
        address: z.string().nullable(),
        lat: z.number().nullable(),
        lon: z.number().nullable(),
        osmRef: z.string().nullable(),
      })
      .nullable(),
    categories: z.array(z.enum(Object.keys(CATEGORIES))).max(3, 'Choose up to 3 categories.'),
    showRemaining: z.boolean(),
  })
  .refine((v) => !v.endsAt || v.endsAt > v.startsAt, {
    message: 'The end time must be after the start time.',
    path: ['endsAt'],
  });

const toFormValues = (event) => ({
  title: event?.title ?? '',
  venue: event?.venue ?? '',
  startsAt: toNairobiInput(event?.startsAt),
  endsAt: toNairobiInput(event?.endsAt),
  capacity: event ? String(event.capacity) : '',
  venueDetails: event?.venueDetails ?? null,
  categories: event?.categories ?? [],
  showRemaining: event?.showRemaining ?? false,
});

const toPayload = (values) => ({
  title: values.title.trim(),
  venue: values.venue.trim(),
  startsAt: fromNairobiInput(values.startsAt),
  endsAt: values.endsAt ? fromNairobiInput(values.endsAt) : null,
  capacity: Number(values.capacity),
  venueDetails: values.venueDetails,
  categories: values.categories,
  showRemaining: values.showRemaining,
});

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function CategoryPicker({ value, onChange, error }) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 flex items-center gap-2 text-sm font-semibold">
        <Tags className="size-4 text-accent-strong" aria-hidden="true" />
        Categories (up to 3)
      </legend>
      <div className="flex flex-wrap gap-2">
        {Object.entries(CATEGORIES).map(([key, label]) => {
          const on = value.includes(key);
          const full = !on && value.length >= 3;
          return (
            <button
              key={key}
              type="button"
              aria-pressed={on}
              disabled={full}
              onClick={() => onChange(on ? value.filter((c) => c !== key) : [...value, key])}
              className={cn(
                'h-9 rounded-full border px-3.5 text-sm font-semibold transition-[background-color,border-color,transform] active:scale-95 disabled:opacity-45',
                on
                  ? 'border-transparent bg-accent text-accent-foreground'
                  : 'border-muted-foreground/60 hover:border-foreground',
              )}
            >
              {label}
            </button>
          );
        })}
      </div>
      <p className="text-sm text-muted-foreground">
        {error ?? 'Attendees can filter events by category.'}
      </p>
    </fieldset>
  );
}

// Photos chosen while creating an event are uploaded right after it is saved.
function PendingPhotos({ files, onChange }) {
  const toast = useToast();
  return (
    <section className="flex flex-col gap-4 rounded-3xl border border-border bg-card p-5 sm:p-7">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-bold">Photos (optional)</h2>
        <p className="text-sm text-muted-foreground">
          Up to 8. The first one is the main photo on your event card; you can change it later.
        </p>
      </div>
      {files.length > 0 && (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {files.map((file, i) => (
            <li
              key={`${file.name}-${i}`}
              className="relative overflow-hidden rounded-2xl border border-border"
            >
              <img
                src={URL.createObjectURL(file)}
                alt=""
                className="aspect-[4/3] w-full object-cover"
              />
              {i === 0 && (
                <span className="absolute top-1.5 left-1.5 rounded-full bg-accent px-2 py-0.5 text-xs font-bold text-accent-foreground">
                  Main
                </span>
              )}
              <Button
                variant="secondary"
                size="icon"
                className="absolute top-1.5 right-1.5 size-8"
                aria-label={`Remove photo ${i + 1}`}
                onClick={() => onChange(files.filter((_, j) => j !== i))}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {files.length < 8 && (
        <label className="inline-flex w-fit cursor-pointer items-center gap-2 rounded-xl border border-muted-foreground/70 px-4 py-2.5 text-sm font-semibold transition-colors hover:border-foreground has-focus-visible:outline-2 has-focus-visible:outline-accent-strong">
          <ImagePlus className="size-4" aria-hidden="true" />
          Add photos
          <input
            type="file"
            multiple
            accept={ACCEPTED_IMAGES}
            className="sr-only"
            onChange={(e) => {
              const chosen = [...(e.target.files ?? [])];
              e.target.value = '';
              const ok = chosen.filter((f) => {
                const problem = checkImageFile(f);
                if (problem) toast.show(`${f.name}: ${problem}`, 'error');
                return !problem;
              });
              onChange([...files, ...ok].slice(0, 8));
            }}
          />
        </label>
      )}
    </section>
  );
}

// Field-level messages for server error codes.
const SERVER_FIELD_ERRORS = {
  event_start_in_past: ['startsAt', 'The start time needs to be in the future.'],
  capacity_below_ticket_types: ['capacity', 'Capacity can’t be lower than the tickets set up.'],
};

export function EventForm({ event, submitLabel, cancelTo, onSubmit }) {
  const [photos, setPhotos] = useState([]);
  const {
    register,
    handleSubmit,
    setError,
    control,
    watch,
    setValue,
    formState: { errors, isSubmitting, isDirty },
  } = useForm({
    resolver: zodResolver(eventFormSchema),
    defaultValues: toFormValues(event),
  });

  const submit = handleSubmit(async (values) => {
    const payload = toPayload(values);
    // When editing, send only what changed.
    const original = event ? toPayload(toFormValues(event)) : null;
    const body = event
      ? Object.fromEntries(Object.entries(payload).filter(([key, v]) => !same(v, original[key])))
      : payload;
    if (event && Object.keys(body).length === 0) return;
    try {
      await onSubmit(body, photos);
    } catch (error) {
      const fieldError = SERVER_FIELD_ERRORS[error?.code];
      if (fieldError) {
        setError(fieldError[0], { message: fieldError[1] }, { shouldFocus: true });
      } else if (error?.code === 'validation_failed' && error.issues?.length) {
        for (const issue of error.issues) {
          const field = issue.path || 'root.server';
          setError(field, { message: `This ${issue.message}.` });
        }
      } else {
        setError('root.server', { message: errorMessage(error) });
      }
    }
  });

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-8">
      {errors.root?.server && (
        <Notice tone="error" title="We couldn’t save your event">
          {errors.root.server.message}
        </Notice>
      )}

      <section className="flex flex-col gap-5 rounded-3xl border border-border bg-card p-5 sm:p-7">
        <Field
          label="Event name"
          error={errors.title?.message}
          hint="What attendees will see first."
        >
          {(a11y) => (
            <Input
              {...a11y}
              {...register('title')}
              autoComplete="off"
              placeholder="e.g. Rooftop Sessions Vol. 4"
            />
          )}
        </Field>
        <Field label="Venue" error={errors.venue?.message}>
          {(a11y) => (
            <div className="relative">
              <MapPin
                className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                {...a11y}
                {...register('venue', {
                  // Typing a different name after picking a map result keeps the name only.
                  onChange: () =>
                    watch('venueDetails') && setValue('venueDetails', null, { shouldDirty: true }),
                })}
                className="pl-11"
                placeholder="e.g. The Alchemist, Westlands"
              />
            </div>
          )}
        </Field>
        <VenueSearch
          query={watch('venue')}
          details={watch('venueDetails')}
          onPick={(r) => {
            setValue('venue', r.name, { shouldDirty: true, shouldValidate: true });
            setValue(
              'venueDetails',
              { address: r.address, lat: r.lat, lon: r.lon, osmRef: r.osmRef },
              { shouldDirty: true },
            );
          }}
          onClear={() => setValue('venueDetails', null, { shouldDirty: true })}
        />
        <Controller
          control={control}
          name="categories"
          render={({ field }) => (
            <CategoryPicker
              value={field.value}
              onChange={field.onChange}
              error={errors.categories?.message}
            />
          )}
        />
      </section>

      <section className="flex flex-col gap-5 rounded-3xl border border-border bg-card p-5 sm:p-7">
        <div className="flex items-center gap-2 text-sm font-semibold text-muted-foreground">
          <CalendarClock className="size-4 text-accent-strong" aria-hidden="true" />
          Times are in East Africa Time (EAT, UTC+3).
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Starts" error={errors.startsAt?.message}>
            {(a11y) => <Input {...a11y} {...register('startsAt')} type="datetime-local" />}
          </Field>
          <Field label="Ends (optional)" error={errors.endsAt?.message}>
            {(a11y) => <Input {...a11y} {...register('endsAt')} type="datetime-local" />}
          </Field>
        </div>
        <Field
          label="Capacity"
          error={errors.capacity?.message}
          hint="The most people the venue can hold. Ticket quantities can’t exceed it."
          className="sm:max-w-xs"
        >
          {(a11y) => (
            <div className="relative">
              <Users
                className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                {...a11y}
                {...register('capacity')}
                inputMode="numeric"
                className="pl-11"
                placeholder="e.g. 250"
              />
            </div>
          )}
        </Field>
      </section>

      <section className="flex flex-col gap-3 rounded-3xl border border-border bg-card p-5 sm:p-7">
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            role="switch"
            {...register('showRemaining')}
            aria-labelledby="show-remaining-label"
            aria-describedby="show-remaining-hint"
            className="peer sr-only"
          />
          <span
            aria-hidden="true"
            className="relative mt-0.5 h-6 w-11 shrink-0 rounded-full border border-muted-foreground bg-elevated transition-colors peer-checked:border-transparent peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent-strong after:absolute after:top-0.5 after:left-0.5 after:size-4.5 after:rounded-full after:bg-foreground after:transition-transform peer-checked:after:translate-x-5 peer-checked:after:bg-accent-foreground"
          />
          <span className="flex flex-col gap-0.5">
            <span
              id="show-remaining-label"
              className="flex items-center gap-2 text-sm font-semibold"
            >
              <Eye className="size-4 text-accent-strong" aria-hidden="true" />
              Show remaining tickets publicly
            </span>
            <span id="show-remaining-hint" className="text-sm text-muted-foreground">
              Attendees see how many tickets are left, updated live. Your capacity and sales stay
              private.
            </span>
          </span>
        </label>
      </section>

      {!event && <PendingPhotos files={photos} onChange={setPhotos} />}

      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <ButtonLink to={cancelTo} variant="ghost">
          Cancel
        </ButtonLink>
        <Button
          type="submit"
          size="lg"
          loading={isSubmitting}
          disabled={Boolean(event) && !isDirty}
        >
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
