// FB-14: the main organiser's team. Sub-organisers are separate accounts (not gate staff)
// with explicit permissions; owner-only actions are never grantable. The owner sees who has
// access and can change permissions, revoke (every session ends at once) and reinstate.
import { zodResolver } from '@hookform/resolvers/zod';
import {
  Check,
  Copy,
  KeyRound,
  ShieldCheck,
  UserMinus,
  UserPlus,
  UserRoundCheck,
} from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { useTeam, useTeamMutation } from './queries.js';
import { PageTitle } from '@/components/AppShell.jsx';
import { Button } from '@/components/ui/button.jsx';
import { ConfirmDialog } from '@/components/ui/confirm-dialog.jsx';
import { Dialog } from '@/components/ui/dialog.jsx';
import { Field, Input } from '@/components/ui/field.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { errorMessage, PERMISSIONS } from '@/content/copy.js';
import { formatDate } from '@/lib/datetime.js';

function PermissionChecks({ value, onChange, disabled }) {
  return (
    <fieldset className="flex flex-col gap-2" disabled={disabled}>
      <legend className="mb-2 text-sm font-semibold">What they can do</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {Object.entries(PERMISSIONS).map(([key, [title, hint]]) => (
          <label
            key={key}
            className="flex cursor-pointer items-start gap-3 rounded-xl border border-muted-foreground/60 bg-background p-3 transition-colors hover:border-foreground has-checked:border-2 has-checked:border-accent-strong has-focus-visible:outline-2 has-focus-visible:outline-accent-strong"
          >
            <input
              type="checkbox"
              className="mt-1 size-4 accent-[var(--accent-strong)]"
              checked={value.includes(key)}
              onChange={(e) =>
                onChange(e.target.checked ? [...value, key] : value.filter((p) => p !== key))
              }
            />
            <span className="flex flex-col">
              <span className="text-sm font-semibold">{title}</span>
              <span className="text-xs text-muted-foreground">{hint}</span>
            </span>
          </label>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Never included: creating or cancelling events, managing the team, the public profile and
        account security.
      </p>
    </fieldset>
  );
}

function SetupCodeReveal({ code, expiresAt, name }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-3 rounded-2xl bg-elevated p-4">
      <p className="flex items-center gap-2 text-sm font-semibold">
        <KeyRound className="size-4 text-accent-strong" aria-hidden="true" />
        One-time setup code for {name}
      </p>
      <p
        className="font-mono text-2xl font-bold tracking-widest break-all"
        aria-label={`Setup code ${code.split('').join(' ')}`}
      >
        {code}
      </p>
      <p className="text-sm text-muted-foreground">
        Share it privately. They choose “Set up an account” on the sign-in page and enter their
        email, this code and a new password. It works once and expires {formatDate(expiresAt)}. We
        won’t show it again.
      </p>
      <Button
        variant="secondary"
        size="sm"
        className="self-start"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(code);
            setCopied(true);
          } catch {
            setCopied(false);
          }
        }}
      >
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        {copied ? 'Copied' : 'Copy code'}
      </Button>
    </div>
  );
}

const memberSchema = z.object({
  fullName: z.string().trim().min(1, 'Enter their name.').max(120),
  email: z.email('Enter their email address.'),
});

function AddMemberDialog({ open, onClose }) {
  const create = useTeamMutation((body) => ({ path: '', body }));
  const [permissions, setPermissions] = useState([
    'events.edit',
    'tickets.complimentary',
    'staff.manage',
    'analytics.view',
  ]);
  const [result, setResult] = useState(null);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm({ resolver: zodResolver(memberSchema), defaultValues: { fullName: '', email: '' } });

  const submit = handleSubmit(async (values) => {
    if (permissions.length === 0)
      return setError('root.server', { message: 'Choose at least one permission.' });
    try {
      setResult(
        await create.mutateAsync({
          ...values,
          email: values.email.trim().toLowerCase(),
          permissions,
        }),
      );
    } catch (error) {
      setError('root.server', { message: errorMessage(error) });
    }
  });

  const close = () => {
    setResult(null);
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Add a team member"
      description="A separate sub-organiser account for someone who helps run your events."
      wide
      busy={isSubmitting}
    >
      {result ? (
        <div className="flex flex-col gap-4">
          <SetupCodeReveal
            code={result.setupCode}
            expiresAt={result.setupCodeExpiresAt}
            name={result.member.fullName}
          />
          <Button onClick={close} className="self-end">
            Done
          </Button>
        </div>
      ) : (
        <form onSubmit={submit} noValidate className="flex flex-col gap-5">
          {errors.root?.server && <Notice tone="error">{errors.root.server.message}</Notice>}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Full name" error={errors.fullName?.message}>
              {(a11y) => <Input {...a11y} {...register('fullName')} autoComplete="off" />}
            </Field>
            <Field label="Email" error={errors.email?.message}>
              {(a11y) => <Input {...a11y} {...register('email')} type="email" autoComplete="off" />}
            </Field>
          </div>
          <PermissionChecks value={permissions} onChange={setPermissions} />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" loading={isSubmitting}>
              Create account
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function MemberCard({ member }) {
  const toast = useToast();
  const [permissions, setPermissions] = useState(member.permissions);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [code, setCode] = useState(null);
  const update = useTeamMutation((perms) => ({
    path: `/${member.id}/permissions`,
    method: 'PUT',
    body: { permissions: perms },
  }));
  const revoke = useTeamMutation(() => ({ path: `/${member.id}/revoke` }));
  const reinstate = useTeamMutation((perms) => ({
    path: `/${member.id}/reinstate`,
    body: { permissions: perms },
  }));
  const reissue = useTeamMutation(() => ({ path: `/${member.id}/setup-code` }));
  const onError = (error) => toast.show(errorMessage(error), 'error');
  const changed =
    member.active && permissions.slice().sort().join() !== member.permissions.slice().sort().join();

  return (
    <li className="flex flex-col gap-4 rounded-3xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col">
          <p className="font-bold">{member.fullName}</p>
          <p className="text-sm text-muted-foreground">{member.email}</p>
        </div>
        <span className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border px-2.5 text-xs font-bold uppercase">
          {member.active ? (
            <>
              <ShieldCheck className="size-3.5 text-accent-strong" aria-hidden="true" />
              {member.setupComplete ? 'Active' : 'Awaiting setup'}
            </>
          ) : (
            <>
              <UserMinus className="size-3.5" aria-hidden="true" />
              Access removed
            </>
          )}
        </span>
      </div>
      <PermissionChecks value={permissions} onChange={setPermissions} disabled={update.isPending} />
      {code && (
        <SetupCodeReveal
          code={code.setupCode}
          expiresAt={code.setupCodeExpiresAt}
          name={member.fullName}
        />
      )}
      <div className="flex flex-wrap gap-2">
        {member.active ? (
          <>
            <Button
              size="sm"
              disabled={!changed || permissions.length === 0}
              loading={update.isPending}
              onClick={() =>
                update.mutate(permissions, {
                  onSuccess: () => toast.show('Permissions updated.'),
                  onError,
                })
              }
            >
              Save permissions
            </Button>
            {!member.setupComplete && (
              <Button
                size="sm"
                variant="secondary"
                loading={reissue.isPending}
                onClick={() => reissue.mutate(undefined, { onSuccess: setCode, onError })}
              >
                <KeyRound aria-hidden="true" />
                New setup code
              </Button>
            )}
            <Button size="sm" variant="danger" onClick={() => setConfirmRevoke(true)}>
              <UserMinus aria-hidden="true" />
              Remove access
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            disabled={permissions.length === 0}
            loading={reinstate.isPending}
            onClick={() =>
              reinstate.mutate(permissions, {
                onSuccess: () => toast.show('Access restored.'),
                onError,
              })
            }
          >
            <UserRoundCheck aria-hidden="true" />
            Restore access
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={confirmRevoke}
        onClose={() => setConfirmRevoke(false)}
        title={`Remove ${member.fullName}’s access?`}
        confirmLabel="Remove access"
        confirmVariant="danger"
        loading={revoke.isPending}
        onConfirm={() =>
          revoke.mutate(undefined, {
            onSuccess: () => {
              setConfirmRevoke(false);
              setPermissions([]);
              toast.show('Access removed. They have been signed out everywhere.');
            },
            onError,
          })
        }
        description="They’ll be signed out at once and can’t open your dashboard. Their past activity stays in your records."
      />
    </li>
  );
}

// D-03: only the main organiser manages the team (the API is owner-only and stays so). A
// sub-organiser who opens this address sees why, with no add action and no failing request.
export function TeamPage({ isOwner = true }) {
  const query = useTeam({ enabled: isOwner });
  const [adding, setAdding] = useState(false);
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-2">
          <p className="text-sm font-semibold text-accent-strong">Your team</p>
          <PageTitle>Team members</PageTitle>
          <p className="max-w-xl text-muted-foreground">
            People who help you run events. They sign in with their own account, and everything they
            do is recorded under their name.
          </p>
        </div>
        {isOwner && (
          <Button onClick={() => setAdding(true)}>
            <UserPlus aria-hidden="true" />
            Add a team member
          </Button>
        )}
      </div>
      {!isOwner && (
        <Notice title="Only the main organiser manages the team">
          Ask the main organiser account if someone needs to be added or their access changed.
        </Notice>
      )}
      {isOwner && query.isPending && <Skeleton className="h-48 rounded-3xl" />}
      {query.isError && <Notice tone="error">{errorMessage(query.error)}</Notice>}
      {query.data?.members.length === 0 && (
        <p className="rounded-3xl border border-dashed border-muted-foreground/60 p-8 text-center text-muted-foreground">
          No team members yet. Gate staff are managed on each event.
        </p>
      )}
      {query.data?.members.length > 0 && (
        <ul className="flex flex-col gap-3">
          {query.data.members.map((member) => (
            <MemberCard key={`${member.id}-${member.active}`} member={member} />
          ))}
        </ul>
      )}
      {isOwner && <AddMemberDialog open={adding} onClose={() => setAdding(false)} />}
    </div>
  );
}
