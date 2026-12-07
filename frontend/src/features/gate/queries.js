// Gate-staff data (Stage 11, TanStack Query): the organiser's gate team for an event, and the
// gate staff member's own assigned events and scans.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api.js';

// Organiser side ------------------------------------------------------------------------

export const staffKey = (eventId) => ['organiser-events', eventId, 'staff'];
const staffPath = (eventId) => `/organiser/events/${encodeURIComponent(eventId)}/staff`;

export function useEventStaff(eventId) {
  return useQuery({
    queryKey: staffKey(eventId),
    queryFn: async () => (await api(staffPath(eventId))).assignments,
  });
}

function useStaffMutation(eventId, request) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: request,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: staffKey(eventId) }),
  });
}

export const useAssignStaff = (eventId) =>
  useStaffMutation(eventId, (email) =>
    api(staffPath(eventId), { method: 'POST', body: { email } }),
  );

export const useRevokeStaff = (eventId) =>
  useStaffMutation(eventId, (assignmentId) =>
    api(`${staffPath(eventId)}/${encodeURIComponent(assignmentId)}/revoke`, {
      method: 'POST',
      body: {},
    }),
  );

// Creates a gate-staff account (existing POST /api/staff). The response holds the one-time
// setup code: it lives only in the dialog's state while shown, and gcTime 0 drops the
// mutation (and the code with it) from TanStack's in-memory cache as soon as the dialog closes.
export const useCreateStaffAccount = () =>
  useMutation({
    gcTime: 0,
    mutationFn: (details) => api('/staff', { method: 'POST', body: details }),
  });

// Stage 14 phase 2 (R1, R2): a one-time recovery code for a set-up staff member. The code
// lives only in the dialog's state while shown; gcTime 0 drops it from TanStack's in-memory
// cache as soon as the dialog closes.
export const useIssueRecoveryCode = (eventId) =>
  useMutation({
    gcTime: 0,
    mutationFn: (assignmentId) =>
      api(`${staffPath(eventId)}/${encodeURIComponent(assignmentId)}/recovery-code`, {
        method: 'POST',
        body: {},
      }),
  });

// Gate-staff side -----------------------------------------------------------------------

export const gateEventsKey = ['gate-events'];

export function useGateEvents() {
  return useQuery({
    queryKey: gateEventsKey,
    queryFn: async () => (await api('/gate/events')).events,
  });
}

// One scan. Never retried automatically: a check-in must not be repeated behind the staff
// member's back (online only, QR-07). Never paused while offline either (D-01): an offline
// scan fails at once as "Not checked" and is not sent later on reconnection.
export const useScanTicket = (eventId) =>
  useMutation({
    retry: false,
    networkMode: 'always',
    mutationFn: async ({ token, entranceLabel }) =>
      (
        await api(`/gate/events/${encodeURIComponent(eventId)}/scans`, {
          method: 'POST',
          body: { token, entranceLabel },
        })
      ).scan,
  });
