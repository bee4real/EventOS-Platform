// FB-21: give a ticket to another existing attendee account. The new holder gets a new QR
// code; this account loses the ticket at once and cannot take it back.
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Send } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Button } from '@/components/ui/button.jsx';
import { Dialog } from '@/components/ui/dialog.jsx';
import { Field, Input } from '@/components/ui/field.jsx';
import { Notice } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { errorMessage } from '@/content/copy.js';
import { api } from '@/lib/api.js';
import { navigate } from '@/lib/router.js';

const schema = z.object({ email: z.email('Enter their EventOS account email.') });

export function TransferButton({ ticket }) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(null);
  const queryClient = useQueryClient();
  const toast = useToast();
  const transfer = useMutation({
    mutationFn: (email) =>
      api(`/me/tickets/${encodeURIComponent(ticket.id)}/transfer`, {
        method: 'POST',
        body: { email },
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['my-tickets'] }),
  });
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm({ resolver: zodResolver(schema), defaultValues: { email: '' } });

  const close = () => {
    setOpen(false);
    setConfirming(null);
  };
  const submit = handleSubmit(({ email }) => setConfirming(email.trim().toLowerCase()));
  const confirm = () =>
    transfer.mutate(confirming, {
      onSuccess: () => {
        close();
        toast.show('Ticket sent. It’s now in their My Tickets.');
        navigate('/tickets');
      },
      onError: (error) => {
        setConfirming(null);
        setError('email', { message: errorMessage(error) });
      },
    });

  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)} className="w-full">
        <Send aria-hidden="true" />
        Give this ticket to someone
      </Button>
      <Dialog
        open={open}
        onClose={close}
        busy={transfer.isPending}
        title={confirming ? 'Send this ticket?' : 'Give this ticket to someone'}
        description={
          confirming
            ? `It moves to ${confirming}. You won’t be able to use it or take it back — only they can pass it on.`
            : 'They need an EventOS attendee account. They get a new QR code; yours stops working.'
        }
      >
        {confirming ? (
          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <Button
              variant="ghost"
              onClick={() => setConfirming(null)}
              disabled={transfer.isPending}
            >
              Back
            </Button>
            <Button onClick={confirm} loading={transfer.isPending}>
              Send ticket
            </Button>
          </div>
        ) : (
          <form onSubmit={submit} noValidate className="flex flex-col gap-5">
            {errors.root?.server && <Notice tone="error">{errors.root.server.message}</Notice>}
            <Field label="Their account email" error={errors.email?.message}>
              {(a11y) => <Input {...a11y} {...register('email')} type="email" autoComplete="off" />}
            </Field>
            <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
              <Button variant="ghost" onClick={close}>
                Cancel
              </Button>
              <Button type="submit">Continue</Button>
            </div>
          </form>
        )}
      </Dialog>
    </>
  );
}
