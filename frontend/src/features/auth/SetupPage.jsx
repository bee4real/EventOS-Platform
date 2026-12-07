// Gate-staff account setup (FR-03; plan v2 §2): the staff member enters their email, the
// one-time code their organiser gave them and a password of their own, then lands on their
// gate home. Every failure is one generic message (the server never says which part was
// wrong).
import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowRight, KeyRound, Lock, Mail } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { AuthLayout } from './AuthLayout.jsx';
import { IconInput } from './LoginPage.jsx';
import { homeFor, useStaffSetup } from './session.js';
import { Link } from '@/components/Link.jsx';
import { Button } from '@/components/ui/button.jsx';
import { Field } from '@/components/ui/field.jsx';
import { Notice } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { errorMessage } from '@/content/copy.js';
import { navigate } from '@/lib/router.js';

const codePoints = (v) => [...v].length;

const schema = z.object({
  email: z
    .string()
    .trim()
    .min(1, 'Enter your email address.')
    .email('Enter a valid email address.'),
  setupCode: z
    .string()
    .trim()
    .min(1, 'Enter the setup code from your organiser.')
    .max(64, 'That code is too long.'),
  newPassword: z
    .string()
    .refine((v) => codePoints(v) >= 12, 'Use at least 12 characters.')
    .refine((v) => codePoints(v) <= 128, 'Use at most 128 characters.'),
});

export function SetupPage() {
  const setup = useStaffSetup();
  const toast = useToast();
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(schema),
    defaultValues: { email: '', setupCode: '', newPassword: '' },
  });

  const submit = handleSubmit((values) =>
    setup.mutate(
      {
        email: values.email.trim(),
        setupCode: values.setupCode.trim(),
        newPassword: values.newPassword,
      },
      {
        onSuccess: ({ user }) => {
          toast.show(`You’re all set, ${user.fullName.split(' ')[0]}!`);
          navigate(homeFor(user.role), { replace: true });
        },
      },
    ),
  );

  return (
    <AuthLayout
      title="Set up your staff account"
      intro="Use the one-time code your organiser gave you, and choose your own password."
    >
      {setup.isError && (
        <Notice tone="error" title="Couldn’t set up your account">
          {errorMessage(setup.error)}
        </Notice>
      )}

      <form onSubmit={submit} noValidate className="flex flex-col gap-5">
        <Field label="Email" error={errors.email?.message}>
          {(a11y) => (
            <IconInput
              icon={Mail}
              {...a11y}
              {...register('email')}
              type="email"
              autoComplete="email"
            />
          )}
        </Field>
        <Field
          label="Setup code"
          error={errors.setupCode?.message}
          hint="It works once and expires 72 hours after it was made."
        >
          {(a11y) => (
            <IconInput
              icon={KeyRound}
              {...a11y}
              {...register('setupCode')}
              autoComplete="one-time-code"
              autoCapitalize="characters"
              spellCheck={false}
            />
          )}
        </Field>
        <Field
          label="New password"
          error={errors.newPassword?.message}
          hint="At least 12 characters. A short phrase is easy to remember."
        >
          {(a11y) => (
            <IconInput
              icon={Lock}
              {...a11y}
              {...register('newPassword')}
              type="password"
              autoComplete="new-password"
            />
          )}
        </Field>
        <Button type="submit" size="lg" loading={setup.isPending} className="mt-2">
          Set up and sign in
          {!setup.isPending && <ArrowRight aria-hidden="true" />}
        </Button>
      </form>

      <p className="text-sm text-muted-foreground">
        Already set up?{' '}
        <Link
          to="/login"
          className="rounded font-semibold text-accent-strong underline underline-offset-4"
        >
          Sign in
        </Link>
      </p>
    </AuthLayout>
  );
}
