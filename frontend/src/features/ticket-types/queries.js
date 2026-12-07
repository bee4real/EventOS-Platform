// Ticket types of one of the organiser's events (TanStack Query).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api.js';

export const ticketTypesKey = (eventId) => ['organiser-events', eventId, 'ticket-types'];
const base = (eventId) => `/organiser/events/${encodeURIComponent(eventId)}/ticket-types`;

export function useTicketTypes(eventId) {
  return useQuery({
    queryKey: ticketTypesKey(eventId),
    queryFn: async () => (await api(base(eventId))).ticketTypes,
  });
}

function useTicketTypeMutation(eventId, request) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: request,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ticketTypesKey(eventId) }),
  });
}

export const useCreateTicketType = (eventId) =>
  useTicketTypeMutation(eventId, (input) => api(base(eventId), { method: 'POST', body: input }));

export const useUpdateTicketType = (eventId) =>
  useTicketTypeMutation(eventId, ({ id, changes }) =>
    api(`${base(eventId)}/${encodeURIComponent(id)}`, { method: 'PATCH', body: changes }),
  );

// Complimentary tickets (TKT-02): what has been issued, and issuing more. Issuing changes
// availability, so the ticket types are refreshed too.
const complimentaryKey = (eventId) => ['organiser-events', eventId, 'complimentary'];
const complimentaryPath = (eventId) =>
  `/organiser/events/${encodeURIComponent(eventId)}/complimentary`;

export function useComplimentary(eventId) {
  return useQuery({
    queryKey: complimentaryKey(eventId),
    queryFn: async () => (await api(complimentaryPath(eventId))).issued,
  });
}

export function useIssueComplimentary(eventId) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input) =>
      (await api(complimentaryPath(eventId), { method: 'POST', body: input })).issued,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: complimentaryKey(eventId) });
      queryClient.invalidateQueries({ queryKey: ticketTypesKey(eventId) });
    },
  });
}

export const useDeleteTicketType = (eventId) =>
  useTicketTypeMutation(eventId, (id) =>
    api(`${base(eventId)}/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  );
