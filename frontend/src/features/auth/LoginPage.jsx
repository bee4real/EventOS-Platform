// Sign-in for every role (FR-01). Failures are shown in one generic message; the server
// never says which part was wrong (ST-01). After signing in, people return to the page
// that sent them here (?next=, same-site paths only) or to their home.
import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowRight, Lock, Mail } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { AuthLayout } from './AuthLayout.jsx';
import { homeFor, useLogin } from './session.js';
import { Link } from '@/components/Link.jsx';
import { Button } from '@/components/ui/button.jsx';
import { Field, Input } from '@/components/ui/field.jsx';
import { Notice } from '@/components/ui/feedback.jsx';
import { RECOVERY, errorMessage } from '@/content/copy.js';
import { navigate, safeNextPath } from '@/lib/router.js';

const schema = z.object({
  email: z
    .string()
    .trim()
    .min(1, 'Enter your email address.')
    .email('Enter a valid email address.'),
  password: z.string().min(1, 'Enter your password.'),
});

export function IconInput({ icon: Icon, ...props }) {
  return (
    <div className="relative">
      <Icon
        className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden="true"
      />
      <Input {...props} className="pl-11" />
    </div>
  );
}

export function LoginPage() {
  const login = useLogin();
  const next = safeNextPath();
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm({ resolver: zodResolver(schema), defaultValues: { email: '', password: '' } });

  const submit = handleSubmit((values) =>
    login.mutate(values, {
      onSuccess: ({ user }) => navigate(next ?? homeFor(user.role), { replace: true }),
    }),
  );

  return (
    <AuthLayout title="Welcome back" intro="Sign in to your EventOS account.">
      {login.isError && (
        <Notice tone="error" title="Couldn’t sign you in">
          {errorMessage(login.error)}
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
        <Field label="Password" error={errors.password?.message}>
          {(a11y) => (
            <IconInput
              icon={Lock}
              {...a11y}
              {...register('password')}
              type="password"
              autoComplete="current-password"
            />
          )}
        </Field>
        <Button type="submit" size="lg" loading={login.isPending} className="mt-2">
          Sign in
          {!login.isPending && <ArrowRight aria-hidden="true" />}
        </Button>
      </form>

      <p className="text-sm text-muted-foreground">
        New to EventOS?{' '}
        <Link
          to={next ? `/register?next=${encodeURIComponent(next)}` : '/register'}
          className="rounded font-semibold text-accent-strong underline underline-offset-4"
        >
          Create an account
        </Link>
      </p>
      <p className="-mt-2 text-sm text-muted-foreground">
        <Link
          to="/reset"
          className="rounded font-semibold text-accent-strong underline underline-offset-4"
        >
          {RECOVERY.forgotLink}
        </Link>
      </p>
      <p className="-mt-2 text-sm text-muted-foreground">
        Gate staff with a setup code?{' '}
        <Link
          to="/setup"
          className="rounded font-semibold text-accent-strong underline underline-offset-4"
        >
          Set up a staff account
        </Link>
      </p>
    </AuthLayout>
  );
}
