// Organiser event data (TanStack Query). Mutations keep the list and detail caches in step.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api.js';

export const eventsKey = ['organiser-events'];
const eventKey = (id) => [...eventsKey, id];

export function useOrganiserEvents() {
  return useQuery({
    queryKey: eventsKey,
    queryFn: async () => (await api('/organiser/events')).events,
  });
}

export function useOrganiserEvent(id) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: eventKey(id),
    queryFn: async () => (await api(`/organiser/events/${encodeURIComponent(id)}`)).event,
    // Show the list's copy instantly while the detail loads.
    placeholderData: () => queryClient.getQueryData(eventsKey)?.find((e) => e.id === id),
  });
}

// Stage 14 phase 3 (read-only): what cancelling would affect, fetched when the organiser opens
// the cancel confirmation; and, once cancelled, the paid orders to refund manually.
export function useCancellationSummary(id, enabled) {
  return useQuery({
    queryKey: [...eventKey(id), 'cancellation-summary'],
    queryFn: async () =>
      (await api(`/organiser/events/${encodeURIComponent(id)}/cancellation-summary`)).summary,
    enabled,
    staleTime: 0,
  });
}

export function useManualRefunds(id, enabled) {
  return useQuery({
    queryKey: [...eventKey(id), 'manual-refunds'],
    queryFn: () => api(`/organiser/events/${encodeURIComponent(id)}/manual-refunds`),
    enabled,
  });
}

function useEventMutation(request) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: request,
    onSuccess: ({ event }) => {
      queryClient.setQueryData(eventKey(event.id), event);
      queryClient.invalidateQueries({ queryKey: eventsKey, exact: true });
    },
  });
}

export const useCreateEvent = () =>
  useEventMutation((input) => api('/organiser/events', { method: 'POST', body: input }));

export const useUpdateEvent = (id) =>
  useEventMutation((changes) =>
    api(`/organiser/events/${encodeURIComponent(id)}`, { method: 'PATCH', body: changes }),
  );

export const useChangeEventStatus = (id) =>
  useEventMutation((status) =>
    api(`/organiser/events/${encodeURIComponent(id)}/status`, {
      method: 'POST',
      body: { status },
    }),
  );
