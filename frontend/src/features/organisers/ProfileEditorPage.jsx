// FB-01 / FB-13: the owner manages the public organiser profile from the dashboard. Its
// contact details are the ones shown to attendees everywhere.
import { zodResolver } from '@hookform/resolvers/zod';
import { ExternalLink } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { useCan, useOwnProfile, useProfileImage, useSaveProfile } from './queries.js';
import { PageTitle } from '@/components/AppShell.jsx';
import { ImageUpload } from '@/components/ImageUpload.jsx';
import { Link } from '@/components/Link.jsx';
import { Button } from '@/components/ui/button.jsx';
import { Field, Input, Textarea } from '@/components/ui/field.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { errorMessage, SOCIAL_LABELS } from '@/content/copy.js';

const optionalHttps = z
  .string()
  .trim()
  .max(300)
  .refine(
    (v) => v === '' || /^https:\/\/[^\s]+$/i.test(v),
    'Use a full link starting with https://',
  );

const schema = z.object({
  displayName: z.string().trim().min(1, 'Your public name is required.').max(120),
  bio: z.string().trim().max(2000, 'Keep it under 2,000 characters.'),
  contactEmail: z.union([z.literal(''), z.email('Enter an email address.')]),
  contactPhone: z
    .string()
    .trim()
    .refine((v) => v === '' || /^\+?[0-9]{9,15}$/.test(v), 'Use 9–15 digits, e.g. +254712345678.'),
  websiteUrl: optionalHttps,
  socialLinks: z.object(
    Object.fromEntries(Object.keys(SOCIAL_LABELS).map((k) => [k, optionalHttps])),
  ),
});

const toValues = (p) => ({
  displayName: p.displayName ?? '',
  bio: p.bio ?? '',
  contactEmail: p.contactEmail ?? '',
  contactPhone: p.contactPhone ?? '',
  websiteUrl: p.websiteUrl ?? '',
  socialLinks: Object.fromEntries(
    Object.keys(SOCIAL_LABELS).map((k) => [k, p.socialLinks?.[k] ?? '']),
  ),
});

function ProfileForm({ profile }) {
  const save = useSaveProfile();
  const toast = useToast();
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting, isDirty },
    reset,
  } = useForm({ resolver: zodResolver(schema), defaultValues: toValues(profile) });

  const submit = handleSubmit(async (values) => {
    try {
      const { profile: saved } = await save.mutateAsync(values);
      reset(toValues(saved));
      toast.show('Profile saved.', 'success');
    } catch (error) {
      if (error?.code === 'validation_failed' && error.issues?.length) {
        for (const issue of error.issues)
          setError(issue.path || 'root.server', { message: `This ${issue.message}.` });
      } else {
        setError('root.server', { message: errorMessage(error) });
      }
    }
  });

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-6">
      {errors.root?.server && <Notice tone="error">{errors.root.server.message}</Notice>}
      <section className="flex flex-col gap-5 rounded-3xl border border-border bg-card p-5 sm:p-7">
        <h2 className="text-lg font-bold">About you</h2>
        <Field
          label="Public name"
          error={errors.displayName?.message}
          hint="Your organiser or organisation name."
        >
          {(a11y) => <Input {...a11y} {...register('displayName')} autoComplete="organization" />}
        </Field>
        <Field
          label="Biography (optional)"
          error={errors.bio?.message}
          hint="What kind of events you host."
        >
          {(a11y) => <Textarea {...a11y} {...register('bio')} rows={5} />}
        </Field>
      </section>
      <section className="flex flex-col gap-5 rounded-3xl border border-border bg-card p-5 sm:p-7">
        <div>
          <h2 className="text-lg font-bold">Contact details</h2>
          <p className="text-sm text-muted-foreground">
            Shown publicly on your profile and events.
          </p>
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Contact email (optional)" error={errors.contactEmail?.message}>
            {(a11y) => (
              <Input {...a11y} {...register('contactEmail')} type="email" autoComplete="email" />
            )}
          </Field>
          <Field label="Contact phone (optional)" error={errors.contactPhone?.message}>
            {(a11y) => (
              <Input {...a11y} {...register('contactPhone')} type="tel" autoComplete="tel" />
            )}
          </Field>
        </div>
        <Field label="Website (optional)" error={errors.websiteUrl?.message}>
          {(a11y) => (
            <Input {...a11y} {...register('websiteUrl')} type="url" placeholder="https://" />
          )}
        </Field>
      </section>
      <section className="flex flex-col gap-5 rounded-3xl border border-border bg-card p-5 sm:p-7">
        <div>
          <h2 className="text-lg font-bold">Social links (optional)</h2>
          <p className="text-sm text-muted-foreground">
            Full links to your pages, starting with https://
          </p>
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          {Object.entries(SOCIAL_LABELS).map(([key, label]) => (
            <Field key={key} label={label} error={errors.socialLinks?.[key]?.message}>
              {(a11y) => (
                <Input
                  {...a11y}
                  {...register(`socialLinks.${key}`)}
                  type="url"
                  placeholder="https://"
                />
              )}
            </Field>
          ))}
        </div>
      </section>
      <div className="flex justify-end">
        <Button type="submit" size="lg" loading={isSubmitting} disabled={!isDirty}>
          Save profile
        </Button>
      </div>
    </form>
  );
}

export function ProfileEditorPage() {
  const query = useOwnProfile();
  const isOwner = useCan('owner');
  const avatar = useProfileImage('avatar');
  const cover = useProfileImage('cover');

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-2">
          <p className="text-sm font-semibold text-accent-strong">Public profile</p>
          <PageTitle>Your organiser profile</PageTitle>
        </div>
        {query.data && (
          <Link
            to={`/organisers/${query.data.organiserId}`}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-accent-strong underline"
          >
            View public profile
            <ExternalLink className="size-4" aria-hidden="true" />
          </Link>
        )}
      </div>
      {query.isPending && <Skeleton className="h-96 rounded-3xl" />}
      {query.isError && <Notice tone="error">{errorMessage(query.error)}</Notice>}
      {query.data && !isOwner && (
        <Notice title="Only the main organiser can change the profile">
          You can view it, but changes are made by the account that owns it.
        </Notice>
      )}
      {query.data && isOwner && (
        <>
          <section className="grid gap-6 rounded-3xl border border-border bg-card p-5 sm:grid-cols-[auto_1fr] sm:p-7">
            <ImageUpload
              label="Profile picture"
              hint="Square works best. JPG, PNG, WebP or AVIF, up to 8 MB."
              shape="round"
              src={query.data.avatarThumbUrl ?? null}
              busy={avatar.isPending}
              onUpload={(file) => avatar.mutateAsync(file)}
              onRemove={() => avatar.mutate(null)}
            />
            <ImageUpload
              label="Cover image"
              hint="A wide photo (at least 800 × 300). It is cropped to fit."
              src={query.data.coverThumbUrl ?? null}
              busy={cover.isPending}
              onUpload={(file) => cover.mutateAsync(file)}
              onRemove={() => cover.mutate(null)}
            />
          </section>
          <ProfileForm profile={query.data} />
        </>
      )}
    </div>
  );
}
