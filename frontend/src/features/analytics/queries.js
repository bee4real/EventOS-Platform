// Organiser analytics data (Stage 12, TanStack Query). The server decides which events the
// organiser may see; the browser sends only the event in the URL (checked for ownership on
// the server) or a date range, never a list of event ids.
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { LIVE_POLL_MS, shouldPoll } from './format.js';
import { api } from '@/lib/api.js';

export const eventAnalyticsKey = (eventId, interval) => [
  'organiser-events',
  eventId,
  'analytics',
  interval,
];

export function useEventAnalytics(eventId, interval) {
  return useQuery({
    queryKey: eventAnalyticsKey(eventId, interval),
    queryFn: () =>
      api(`/organiser/events/${encodeURIComponent(eventId)}/analytics?interval=${interval}`),
    // Keep the last figures on screen while a new interval loads.
    placeholderData: keepPreviousData,
    refetchInterval: (query) =>
      shouldPoll(query.state.data?.report.event) ? LIVE_POLL_MS : false,
    refetchIntervalInBackground: false,
  });
}

export function useAnalyticsOverview({ from, to }) {
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const query = params.toString();
  return useQuery({
    queryKey: ['organiser-analytics', from ?? '', to ?? ''],
    queryFn: () => api(`/organiser/analytics${query ? `?${query}` : ''}`),
    placeholderData: keepPreviousData,
  });
}

// Stage 13 forecast (U4): for a Published event, opening the analytics page sends ONE request
// that generates a forecast only if the inputs changed (the server limits generation to once a
// minute). Other events just read what is stored. Never polled.
export function useForecast(eventId, eventStatus) {
  const generate = eventStatus === 'published';
  return useQuery({
    queryKey: ['organiser-events', eventId, 'forecast', generate ? 'open' : 'read'],
    queryFn: () =>
      api(
        `/organiser/events/${encodeURIComponent(eventId)}/forecast`,
        generate ? { method: 'POST', body: {} } : {},
      ),
    // Drafts cannot have forecasts, so they make no request at all.
    enabled: Boolean(eventStatus) && eventStatus !== 'draft',
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchInterval: false,
  });
}

// The event's refunds due (PAY-15), shared with the event page's refund list. Only the count
// and total are shown on the analytics page.
export function useRefundsDue(eventId) {
  return useQuery({
    queryKey: ['organiser-events', eventId, 'refunds'],
    queryFn: async () =>
      (await api(`/organiser/events/${encodeURIComponent(eventId)}/refunds`)).refunds,
  });
}
