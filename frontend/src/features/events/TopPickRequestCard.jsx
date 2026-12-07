// Round 3 (2026-11-17): the event's owner asks the EventOS team to feature a Published or
// Ongoing event in Top Picks; the team accepts or declines (with an optional note).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock, Star } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button.jsx';
import { Field, Textarea } from '@/components/ui/field.jsx';
import { Notice } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { errorMessage } from '@/content/copy.js';
import { api } from '@/lib/api.js';
import { formatShortDate } from '@/lib/datetime.js';

export function TopPickRequestCard({ event }) {
  const path = `/organiser/events/${encodeURIComponent(event.id)}/top-pick-request`;
  const queryClient = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const state = useQuery({ queryKey: ['top-pick-request', event.id], queryFn: () => api(path) });
  const send = useMutation({
    mutationFn: () => api(path, { method: 'POST', body: note.trim() ? { note: note.trim() } : {} }),
    onSuccess: () => {
      setOpen(false);
      setNote('');
      queryClient.invalidateQueries({ queryKey: ['top-pick-request', event.id] });
      toast.show('Request sent to the EventOS team.');
    },
    onError: (error) => toast.show(errorMessage(error), 'error'),
  });
  if (!['published', 'ongoing'].includes(event.status) || !state.data) return null;
  const { featured, request } = state.data;
  const pending = request?.status === 'pending';

  return (
    <section
      aria-labelledby="top-pick-heading"
      className="flex flex-col gap-4 rounded-3xl border border-border bg-card p-5 sm:p-7"
    >
      <div className="flex items-start gap-3">
        <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-elevated text-accent-strong">
          <Star className="size-5" aria-hidden="true" />
        </span>
        <div className="flex flex-col gap-1">
          <h2 id="top-pick-heading" className="text-lg font-bold">
            Top Picks
          </h2>
          <p className="text-sm text-muted-foreground">
            {featured
              ? 'This event is a Top Pick: it’s featured on the EventOS home page.'
              : pending
                ? `Request sent on ${formatShortDate(request.createdAt)}. The EventOS team will accept or decline it.`
                : 'Ask the EventOS team to feature this event on the home page.'}
          </p>
        </div>
      </div>
      {!featured && request?.status === 'declined' && (
        <Notice title="Your last request wasn’t accepted">
          {request.decisionNote ?? 'You can ask again, for example closer to the date.'}
        </Notice>
      )}
      {pending && (
        <p className="inline-flex items-center gap-2 text-sm font-semibold">
          <Clock className="size-4 text-accent-strong" aria-hidden="true" />
          Waiting for a decision
        </p>
      )}
      {!featured && !pending && !open && (
        <Button className="self-start" onClick={() => setOpen(true)}>
          Request a Top Pick spot
        </Button>
      )}
      {open && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            send.mutate();
          }}
        >
          <Field label="Why should it be featured? (optional)">
            {(props) => (
              <Textarea
                {...props}
                rows={3}
                maxLength={1000}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            )}
          </Field>
          <div className="flex gap-2">
            <Button type="submit" loading={send.isPending}>
              Send request
            </Button>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
