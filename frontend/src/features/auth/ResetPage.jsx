// Reset a forgotten password with a one-time recovery code (Stage 14 phase 2; OPEN-16; R3,
// R4). Gate staff get a code from their event organiser; everyone else from the EventOS
// project operator, after an identity check. Every failure is one generic message (the
// server never says which part was wrong). On success the user is signed in and every other
// session of the account is signed out.
import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowRight, KeyRound, Lock, Mail } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { AuthLayout } from './AuthLayout.jsx';
import { IconInput } from './LoginPage.jsx';
import { homeFor, useAccountReset } from './session.js';
import { Link } from '@/components/Link.jsx';
import { Button } from '@/components/ui/button.jsx';
import { Field } from '@/components/ui/field.jsx';
import { Notice } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { RECOVERY, errorMessage } from '@/content/copy.js';
import { navigate } from '@/lib/router.js';

const codePoints = (v) => [...v].length;

const schema = z
  .object({
    email: z
      .string()
      .trim()
      .min(1, 'Enter your email address.')
      .email('Enter a valid email address.'),
    recoveryCode: z
      .string()
      .trim()
      .min(1, 'Enter your recovery code.')
      .max(64, 'That code is too long.'),
    newPassword: z
      .string()
      .refine((v) => codePoints(v) >= 12, 'Use at least 12 characters.')
      .refine((v) => codePoints(v) <= 128, 'Use at most 128 characters.'),
    confirmPassword: z.string(),
  })
  .refine((v) => v.newPassword === v.confirmPassword, {
    message: 'The passwords don’t match.',
    path: ['confirmPassword'],
  });

export function ResetPage() {
  const reset = useAccountReset();
  const toast = useToast();
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(schema),
    defaultValues: { email: '', recoveryCode: '', newPassword: '', confirmPassword: '' },
  });

  const submit = handleSubmit((values) =>
    reset.mutate(
      {
        email: values.email.trim(),
        recoveryCode: values.recoveryCode.trim(),
        newPassword: values.newPassword,
      },
      {
        onSuccess: ({ user }) => {
          toast.show(RECOVERY.done(user.fullName.split(' ')[0]));
          navigate(homeFor(user.role), { replace: true });
        },
      },
    ),
  );

  return (
    <AuthLayout title="Reset your password" intro={RECOVERY.intro}>
      {reset.isError && (
        <Notice tone="error" title="Couldn’t reset your password">
          {errorMessage(reset.error)}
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
        <Field label="Recovery code" error={errors.recoveryCode?.message} hint={RECOVERY.codeHint}>
          {(a11y) => (
            <IconInput
              icon={KeyRound}
              {...a11y}
              {...register('recoveryCode')}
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
        <Field label="Repeat new password" error={errors.confirmPassword?.message}>
          {(a11y) => (
            <IconInput
              icon={Lock}
              {...a11y}
              {...register('confirmPassword')}
              type="password"
              autoComplete="new-password"
            />
          )}
        </Field>
        <Button type="submit" size="lg" loading={reset.isPending} className="mt-2">
          Reset and sign in
          {!reset.isPending && <ArrowRight aria-hidden="true" />}
        </Button>
      </form>

      <p className="text-sm text-muted-foreground">
        Remembered it?{' '}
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
