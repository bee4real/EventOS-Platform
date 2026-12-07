// Public events, free claims and the attendee's tickets (TanStack Query).
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api.js';

const publicEventsKey = ['public-events'];
const myTicketsKey = ['my-tickets'];
const enc = encodeURIComponent;

// FB-20 filters: { scope, q, categories[], from, to, organiserId, limit }.
export function publicEventsPath(filters = {}) {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (Array.isArray(value)) value.forEach((v) => qs.append(key, v));
    else if (value !== undefined && value !== null && value !== '') qs.set(key, String(value));
  }
  const text = qs.toString();
  return `/events${text ? `?${text}` : ''}`;
}

// D-06: public lists fail when the device is offline (networkMode 'always'), so the page
// shows the "couldn't load events" state with Try again, not an endless loading skeleton,
// and an empty list always means EventOS really returned no events.
export const usePublicEvents = (filters = {}) =>
  useQuery({
    queryKey: [...publicEventsKey, 'list', filters],
    queryFn: async () => (await api(publicEventsPath(filters))).events,
    placeholderData: (previous) => previous,
    networkMode: 'always',
  });

// D-05: the browse list, one page at a time (keyset cursor from the API's nextCursor).
export const EVENTS_PAGE_SIZE = 24;
export const usePublicEventPages = (filters = {}) =>
  useInfiniteQuery({
    queryKey: [...publicEventsKey, 'pages', filters],
    queryFn: ({ pageParam }) =>
      api(publicEventsPath({ ...filters, limit: EVENTS_PAGE_SIZE, after: pageParam ?? undefined })),
    initialPageParam: null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: (previous) => previous,
    networkMode: 'always',
  });

export const usePublicEvent = (eventId) =>
  useQuery({
    queryKey: [...publicEventsKey, eventId],
    queryFn: async () => (await api(`/events/${enc(eventId)}`)).event,
    // FB-05: the remaining-tickets figure stays live while the organiser shows it.
    refetchInterval: (query) =>
      query.state.data?.remainingTickets !== null &&
      query.state.data?.remainingTickets !== undefined
        ? 10_000
        : false,
  });

export function useClaimTicket(eventId) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (ticketTypeId) =>
      api(`/events/${enc(eventId)}/ticket-types/${enc(ticketTypeId)}/claim`, {
        method: 'POST',
        body: {},
      }),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: publicEventsKey });
      queryClient.invalidateQueries({ queryKey: myTicketsKey });
    },
  });
}

export const useMyTickets = () =>
  useQuery({
    queryKey: myTicketsKey,
    queryFn: async () => (await api('/me/tickets')).tickets,
  });

export function useMyTicket(ticketId) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: [...myTicketsKey, ticketId],
    queryFn: async () => (await api(`/me/tickets/${enc(ticketId)}`)).ticket,
    placeholderData: () => queryClient.getQueryData(myTicketsKey)?.find((t) => t.id === ticketId),
  });
}

// ---- M-Pesa checkout (Stage 10) ----

const ordersKey = ['my-orders'];

export function useStartCheckout(eventId) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ ticketTypeId, quantity, phone }) =>
      api(`/events/${enc(eventId)}/ticket-types/${enc(ticketTypeId)}/orders`, {
        method: 'POST',
        body: { quantity, phone },
      }),
    onSuccess: ({ order }) => {
      queryClient.setQueryData([...ordersKey, order.id], order);
      queryClient.invalidateQueries({ queryKey: publicEventsKey });
    },
  });
}

export const fetchPendingOrder = async () => (await api('/me/orders/pending')).order;

// Polls every 3 seconds (DEF-01) while the payment is still being decided.
export const useOrder = (orderId) =>
  useQuery({
    queryKey: [...ordersKey, orderId],
    queryFn: async () => (await api(`/me/orders/${enc(orderId)}`)).order,
    refetchInterval: (query) => (query.state.data?.status === 'pending_payment' ? 3000 : false),
  });

export function useRetryPayment(orderId) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (phone) =>
      api(`/me/orders/${enc(orderId)}/payment-attempts`, { method: 'POST', body: { phone } }),
    onSuccess: ({ order }) => queryClient.setQueryData([...ordersKey, orderId], order),
  });
}

export function useInvalidateAfterPurchase() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: myTicketsKey });
    queryClient.invalidateQueries({ queryKey: publicEventsKey });
  };
}
