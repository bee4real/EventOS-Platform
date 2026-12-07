// Attendee self-registration (FR-01, ACC-05). There is no role choice: the server only ever
// creates attendee accounts. The new attendee is signed in and returned to where they were.
import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowRight, Lock, Mail, Phone, UserRound } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { AuthLayout } from './AuthLayout.jsx';
import { IconInput } from './LoginPage.jsx';
import { homeFor, useRegister } from './session.js';
import { Link } from '@/components/Link.jsx';
import { Button } from '@/components/ui/button.jsx';
import { Field } from '@/components/ui/field.jsx';
import { Notice } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { errorMessage } from '@/content/copy.js';
import { navigate, safeNextPath, signInLink } from '@/lib/router.js';

const codePoints = (v) => [...v].length;

const schema = z.object({
  fullName: z
    .string()
    .trim()
    .min(1, 'Tell us your name.')
    .max(120, 'Keep your name under 120 characters.'),
  email: z
    .string()
    .trim()
    .min(1, 'Enter your email address.')
    .email('Enter a valid email address.'),
  phone: z
    .string()
    .trim()
    .refine((v) => v === '' || /^\+?[0-9]{9,15}$/.test(v), {
      message: 'Use 9–15 digits, for example +254712345678.',
    }),
  password: z
    .string()
    .refine((v) => codePoints(v) >= 12, 'Use at least 12 characters.')
    .refine((v) => codePoints(v) <= 128, 'Use at most 128 characters.'),
});

export function RegisterPage() {
  const signUp = useRegister();
  const toast = useToast();
  const next = safeNextPath();
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(schema),
    defaultValues: { fullName: '', email: '', phone: '', password: '' },
  });

  const submit = handleSubmit((values) =>
    signUp.mutate(
      {
        fullName: values.fullName.trim(),
        email: values.email.trim(),
        password: values.password,
        ...(values.phone.trim() ? { phone: values.phone.trim() } : {}),
      },
      {
        onSuccess: ({ user }) => {
          toast.show(`Welcome to EventOS, ${user.fullName.split(' ')[0]}!`);
          navigate(next ?? homeFor(user.role), { replace: true });
        },
        onError: (error) => {
          if (error?.code === 'email_taken') {
            setError('email', {
              message: 'There’s already an account with this email. Try signing in.',
            });
          }
        },
      },
    ),
  );

  return (
    <AuthLayout title="Create your account" intro="Get tickets and keep them all in one place.">
      {signUp.isError && signUp.error?.code !== 'email_taken' && (
        <Notice tone="error" title="Couldn’t create your account">
          {errorMessage(signUp.error)}
        </Notice>
      )}

      <form onSubmit={submit} noValidate className="flex flex-col gap-5">
        <Field label="Full name" error={errors.fullName?.message}>
          {(a11y) => (
            <IconInput icon={UserRound} {...a11y} {...register('fullName')} autoComplete="name" />
          )}
        </Field>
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
          label="Phone (optional)"
          error={errors.phone?.message}
          hint="Your M-Pesa number, for paying when checkout opens."
        >
          {(a11y) => (
            <IconInput
              icon={Phone}
              {...a11y}
              {...register('phone')}
              type="tel"
              autoComplete="tel"
              inputMode="tel"
            />
          )}
        </Field>
        <Field
          label="Password"
          error={errors.password?.message}
          hint="At least 12 characters. A short phrase is easy to remember."
        >
          {(a11y) => (
            <IconInput
              icon={Lock}
              {...a11y}
              {...register('password')}
              type="password"
              autoComplete="new-password"
            />
          )}
        </Field>
        <Button type="submit" size="lg" loading={signUp.isPending} className="mt-2">
          Create account
          {!signUp.isPending && <ArrowRight aria-hidden="true" />}
        </Button>
      </form>

      <p className="text-sm text-muted-foreground">
        Already have an account?{' '}
        <Link
          to={signInLink(next)}
          className="rounded font-semibold text-accent-strong underline underline-offset-4"
        >
          Sign in
        </Link>
      </p>
    </AuthLayout>
  );
}
