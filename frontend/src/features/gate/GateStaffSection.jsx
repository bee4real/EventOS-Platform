// The "Gate team" section of an organiser's event page (FR-03, ACC-03; Stage 11 D1, D5).
// Organisers add existing gate-staff accounts by email, create new ones (the one-time setup
// code is shown once), and remove access. Removing access signs that person out everywhere.
import { zodResolver } from '@hookform/resolvers/zod';
import { Check, Copy, History, KeyRound, ShieldCheck, UserMinus, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import {
  useAssignStaff,
  useCreateStaffAccount,
  useEventStaff,
  useIssueRecoveryCode,
  useRevokeStaff,
} from './queries.js';
import { Button } from '@/components/ui/button.jsx';
import { ConfirmDialog } from '@/components/ui/confirm-dialog.jsx';
import { Dialog } from '@/components/ui/dialog.jsx';
import { Field, Input } from '@/components/ui/field.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { RECOVERY, errorMessage } from '@/content/copy.js';
import { formatShortDate, formatTime } from '@/lib/datetime.js';

// Staff can be added while the event can still happen (mirrors the server rule).
const ASSIGNABLE = new Set(['draft', 'published', 'ongoing']);

const emailField = z
  .string()
  .trim()
  .min(1, 'Enter their email address.')
  .email('Enter a valid email address.');

const assignSchema = z.object({ email: emailField });

const createSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(1, 'Enter their name.')
    .max(120, 'Keep the name under 120 characters.'),
  email: emailField,
  phone: z
    .string()
    .trim()
    .refine((v) => v === '' || /^\+?[0-9]{9,15}$/.test(v), {
      message: 'Use 9–15 digits, for example +254712345678.',
    }),
});

const when = (iso) => `${formatShortDate(iso)}, ${formatTime(iso)}`;

function Pill({ children }) {
  return (
    <span className="inline-flex h-6 items-center gap-1 rounded-full bg-muted-accent px-2 text-xs font-semibold text-accent-foreground">
      {children}
    </span>
  );
}

function AssignForm({ eventId, onCreateAccount }) {
  const assign = useAssignStaff(eventId);
  const toast = useToast();
  const {
    register,
    handleSubmit,
    reset,
    getValues,
    formState: { errors },
  } = useForm({ resolver: zodResolver(assignSchema), defaultValues: { email: '' } });

  const submit = handleSubmit(({ email }) =>
    assign.mutate(email, {
      onSuccess: ({ assignment }) => {
        toast.show(`${assignment.staff.fullName} can now scan tickets for this event.`);
        reset();
      },
    }),
  );

  return (
    <div className="flex flex-col gap-3">
      <form onSubmit={submit} noValidate className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <Field
          label="Add someone by email"
          error={errors.email?.message}
          hint="They need a gate staff account."
          className="flex-1"
        >
          {(a11y) => <Input {...a11y} {...register('email')} type="email" autoComplete="off" />}
        </Field>
        <Button type="submit" size="lg" loading={assign.isPending} className="sm:mt-7">
          {!assign.isPending && <UserPlus aria-hidden="true" />}
          Add to gate team
        </Button>
      </form>
      {assign.isError && (
        <Notice
          tone="error"
          title="Couldn’t add them"
          action={
            assign.error?.code === 'staff_not_found' && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onCreateAccount(getValues('email').trim())}
              >
                Create account
              </Button>
            )
          }
        >
          {errorMessage(assign.error)}
        </Notice>
      )}
    </div>
  );
}

function SetupCode({ result }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(result.setupCode);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="flex flex-col gap-4">
      <Notice tone="success" title={`Account created for ${result.staff.fullName}`}>
        {result.assigned
          ? 'They’re on the gate team for this event.'
          : 'The account exists, but we couldn’t add them to this event. Add them by email.'}
      </Notice>
      <div className="flex flex-col gap-3 rounded-2xl bg-elevated p-4">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <KeyRound className="size-4 text-accent-strong" aria-hidden="true" />
          One-time setup code
        </p>
        <p
          className="font-mono text-2xl font-bold tracking-widest break-all"
          aria-label={`Setup code ${result.setupCode.split('').join(' ')}`}
        >
          {result.setupCode}
        </p>
        <p className="text-sm text-muted-foreground">
          Share it with them privately. They go to EventOS, choose “Set up a staff account” on the
          sign-in page, and enter their email, this code and a new password. It works once and
          expires {when(result.setupCodeExpiresAt)}. We won’t show it again.
        </p>
        <Button variant="secondary" size="sm" onClick={copy} className="w-fit">
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {copied ? 'Copied' : 'Copy code'}
        </Button>
        <span className="sr-only" role="status">
          {copied ? 'Setup code copied' : ''}
        </span>
      </div>
    </div>
  );
}

function CreateAccountDialog({ eventId, initialEmail, onClose }) {
  const create = useCreateStaffAccount();
  const assign = useAssignStaff(eventId);
  const [result, setResult] = useState(null);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(createSchema),
    defaultValues: { fullName: '', email: initialEmail, phone: '' },
  });

  const busy = create.isPending || assign.isPending;

  const submit = handleSubmit((values) =>
    create.mutate(
      {
        fullName: values.fullName.trim(),
        email: values.email.trim(),
        ...(values.phone.trim() ? { phone: values.phone.trim() } : {}),
      },
      {
        // Then add the new account to this event's gate team.
        onSuccess: (created) =>
          assign.mutate(created.staff.email, {
            onSettled: (_data, error) => setResult({ ...created, assigned: !error }),
          }),
        onError: (error) => {
          if (error?.code === 'email_taken') {
            setError('email', {
              message: 'There’s already an account with this email. Add them by email instead.',
            });
          }
        },
      },
    ),
  );

  return (
    <Dialog
      open
      wide
      onClose={busy ? () => {} : onClose}
      busy={busy}
      title={result ? 'Share the setup code' : 'Create a gate staff account'}
      description={
        result
          ? undefined
          : 'They’ll set their own password with a one-time code, then they can scan tickets for the events you add them to.'
      }
    >
      {result ? (
        <div className="flex flex-col gap-5">
          <SetupCode result={result} />
          <Button size="lg" onClick={onClose}>
            Done
          </Button>
        </div>
      ) : (
        <form onSubmit={submit} noValidate className="flex flex-col gap-5">
          {create.isError && create.error?.code !== 'email_taken' && (
            <Notice tone="error" title="Couldn’t create the account">
              {errorMessage(create.error)}
            </Notice>
          )}
          <Field label="Full name" error={errors.fullName?.message}>
            {(a11y) => <Input {...a11y} {...register('fullName')} autoComplete="off" />}
          </Field>
          <Field label="Email" error={errors.email?.message}>
            {(a11y) => <Input {...a11y} {...register('email')} type="email" autoComplete="off" />}
          </Field>
          <Field label="Phone (optional)" error={errors.phone?.message}>
            {(a11y) => (
              <Input
                {...a11y}
                {...register('phone')}
                type="tel"
                inputMode="tel"
                autoComplete="off"
              />
            )}
          </Field>
          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <Button variant="ghost" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              Create and add
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

// Stage 14 phase 2 (R1, R2): confirm, then show a one-time recovery code once. The code lives
// only in this dialog's state; closing the dialog discards it.
function RecoveryCodeDialog({ eventId, assignment, onClose }) {
  const issue = useIssueRecoveryCode(eventId);
  const [copied, setCopied] = useState(false);
  const { staff } = assignment;
  const result = issue.data;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(result.code);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Dialog
      open
      wide
      onClose={issue.isPending ? () => {} : onClose}
      busy={issue.isPending}
      title={result ? 'Share the recovery code' : RECOVERY.confirmTitle(staff.fullName)}
      description={result ? undefined : RECOVERY.confirmBody}
    >
      {result ? (
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-3 rounded-2xl bg-elevated p-4">
            <p className="flex items-center gap-2 text-sm font-semibold">
              <KeyRound className="size-4 text-accent-strong" aria-hidden="true" />
              {RECOVERY.codeTitle}
            </p>
            <p
              className="font-mono text-2xl font-bold tracking-widest break-all"
              aria-label={`Recovery code ${result.code.split('').join(' ')}`}
            >
              {result.code}
            </p>
            <p className="text-sm text-muted-foreground">
              {RECOVERY.codeHelp(when(result.expiresAt))}
            </p>
            <Button variant="secondary" size="sm" onClick={copy} className="w-fit">
              {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              {copied ? 'Copied' : 'Copy code'}
            </Button>
            <span className="sr-only" role="status">
              {copied ? 'Recovery code copied' : ''}
            </span>
          </div>
          <Button size="lg" onClick={onClose}>
            Done
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          {issue.isError && (
            <Notice tone="error" title="Couldn’t make a recovery code">
              {errorMessage(issue.error)}
            </Notice>
          )}
          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <Button variant="ghost" onClick={onClose} disabled={issue.isPending}>
              Cancel
            </Button>
            <Button loading={issue.isPending} onClick={() => issue.mutate(assignment.id)}>
              Make recovery code
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

function StaffRow({ assignment, onRevoke, onRecover }) {
  const { staff } = assignment;
  return (
    <li className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:gap-6">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-semibold break-words">{staff.fullName}</p>
          {!staff.setupComplete && <Pill>Setup pending</Pill>}
        </div>
        <p className="text-sm break-all text-muted-foreground">
          {staff.email} · added {when(assignment.assignedAt)}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {onRecover && staff.setupComplete && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onRecover(assignment)}
            aria-label={`New recovery code for ${staff.fullName}`}
          >
            <KeyRound aria-hidden="true" />
            New recovery code
          </Button>
        )}
        {onRevoke && (
          <Button
            variant="danger"
            size="sm"
            onClick={() => onRevoke(assignment)}
            aria-label={`Remove access for ${staff.fullName}`}
          >
            <UserMinus aria-hidden="true" />
            Remove access
          </Button>
        )}
      </div>
    </li>
  );
}

export function GateStaffSection({ event }) {
  const staff = useEventStaff(event.id);
  const revoke = useRevokeStaff(event.id);
  const toast = useToast();
  const [creating, setCreating] = useState(null); // the email to start from, or null
  const [revoking, setRevoking] = useState(null);
  const [revokeError, setRevokeError] = useState(null);
  const [recovering, setRecovering] = useState(null); // the assignment, while its dialog is open
  const canAssign = ASSIGNABLE.has(event.status);

  const active = staff.data?.filter((a) => a.active) ?? [];
  const past = staff.data?.filter((a) => !a.active) ?? [];

  const confirmRevoke = () =>
    revoke.mutate(revoking.id, {
      onSuccess: () => {
        toast.show(`${revoking.staff.fullName} no longer has access and has been signed out.`);
        setRevoking(null);
        setRevokeError(null);
      },
      onError: (error) => {
        setRevoking(null);
        setRevokeError(errorMessage(error));
      },
    });

  return (
    <section
      aria-labelledby="gate-team-heading"
      className="flex flex-col gap-6 rounded-3xl border border-border bg-card p-5 sm:p-7"
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-1">
          <h2 id="gate-team-heading" className="flex items-center gap-2 text-lg font-bold">
            <ShieldCheck className="size-5 text-accent-strong" aria-hidden="true" />
            Gate team
          </h2>
          <p className="text-sm text-muted-foreground">
            The people who scan tickets at the entrance. They only see the events you add them to.
          </p>
        </div>
        {canAssign && (
          <Button variant="secondary" onClick={() => setCreating('')}>
            <UserPlus aria-hidden="true" />
            Create staff account
          </Button>
        )}
      </div>

      {canAssign && <AssignForm eventId={event.id} onCreateAccount={setCreating} />}

      {revokeError && (
        <Notice tone="error" title="Couldn’t remove access">
          {revokeError}
        </Notice>
      )}

      {staff.isPending ? (
        <Skeleton className="h-16 rounded-2xl" />
      ) : staff.isError ? (
        <Notice
          tone="error"
          action={
            <Button variant="secondary" size="sm" onClick={() => staff.refetch()}>
              Try again
            </Button>
          }
        >
          {errorMessage(staff.error)}
        </Notice>
      ) : active.length === 0 ? (
        <p className="rounded-2xl bg-elevated/60 px-4 py-3 text-sm text-muted-foreground">
          No one is on the gate team yet.
        </p>
      ) : (
        <ul
          aria-label="Gate team"
          className="flex flex-col divide-y divide-border rounded-2xl border border-border"
        >
          {active.map((assignment) => (
            <StaffRow
              key={assignment.id}
              assignment={assignment}
              onRevoke={setRevoking}
              onRecover={setRecovering}
            />
          ))}
        </ul>
      )}

      {past.length > 0 && (
        <details className="group rounded-2xl border border-border">
          <summary className="flex cursor-pointer items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold text-muted-foreground hover:text-foreground">
            <History className="size-4" aria-hidden="true" />
            Past access ({past.length})
          </summary>
          <ul className="flex flex-col divide-y divide-border border-t border-border">
            {past.map((assignment) => (
              <li key={assignment.id} className="flex flex-col gap-1 p-4 text-sm">
                <p className="font-semibold">{assignment.staff.fullName}</p>
                <p className="break-all text-muted-foreground">
                  {assignment.staff.email} · added {when(assignment.assignedAt)} · removed{' '}
                  {when(assignment.revokedAt)}
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}

      {creating !== null && (
        <CreateAccountDialog
          eventId={event.id}
          initialEmail={creating}
          onClose={() => setCreating(null)}
        />
      )}

      {recovering && (
        <RecoveryCodeDialog
          eventId={event.id}
          assignment={recovering}
          onClose={() => setRecovering(null)}
        />
      )}

      <ConfirmDialog
        open={revoking !== null}
        title={revoking ? `Remove ${revoking.staff.fullName}’s access?` : ''}
        description="They’ll stop being able to scan tickets for this event, and they’ll be signed out of EventOS on every device straight away. They can sign in again for any other events they’re on."
        confirmLabel="Remove access"
        confirmVariant="danger"
        loading={revoke.isPending}
        onConfirm={confirmRevoke}
        onClose={() => !revoke.isPending && setRevoking(null)}
      />
    </section>
  );
}
