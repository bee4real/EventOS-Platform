// FB-02: an event's photographs (TanStack Query).
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api.js';

export const imagesKey = (eventId) => ['event-images', eventId];

export function useEventImages(eventId) {
  return useQuery({
    queryKey: imagesKey(eventId),
    queryFn: async () => (await api(`/organiser/events/${eventId}/images`)).images,
  });
}

export const uploadEventImage = (eventId, file) =>
  api(`/organiser/events/${eventId}/images`, { method: 'POST', body: file });
