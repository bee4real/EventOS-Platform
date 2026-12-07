// Session state with TanStack Query. The session query is the single source of truth for
// "who is signed in"; login and logout update it directly.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, fetchSession } from '@/lib/api.js';

export const sessionKey = ['session'];

// Where each role lands after signing in.
export const homeFor = (role) =>
  ({
    organiser: '/organiser/events',
    sub_organiser: '/organiser/events',
    admin: '/admin',
    // The landing page (the wordmark's destination) is the public and attendee home.
    attendee: '/',
    gate_staff: '/gate',
  })[role] ?? '/';

export function useSession() {
  return useQuery({ queryKey: sessionKey, queryFn: fetchSession, staleTime: 60_000 });
}

export function useLogin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (credentials) => api('/auth/login', { method: 'POST', body: credentials }),
    onSuccess: (data) => {
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== 'session' });
      queryClient.setQueryData(sessionKey, data);
    },
  });
}

// Attendee self-registration (FR-01); the new attendee is signed in straight away.
export function useRegister() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (details) => api('/auth/register', { method: 'POST', body: details }),
    onSuccess: (data) => {
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== 'session' });
      queryClient.setQueryData(sessionKey, data);
    },
  });
}

// Gate-staff one-time setup: email + setup code + their own new password. The server signs
// them in on success. gcTime 0: the code and new password (the mutation's variables) are
// dropped from TanStack's in-memory cache as soon as the setup screen closes.
export function useStaffSetup() {
  const queryClient = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: (details) => api('/auth/setup', { method: 'POST', body: details }),
    onSuccess: (data) => {
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== 'session' });
      queryClient.setQueryData(sessionKey, data);
    },
  });
}

// Account recovery (Stage 14 phase 2; R3): email + one-time recovery code + a new password.
// The server signs the user in on success. gcTime 0: the code and new password (the
// mutation's variables) leave TanStack's in-memory cache as soon as the screen closes.
export function useAccountReset() {
  const queryClient = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: (details) => api('/auth/reset', { method: 'POST', body: details }),
    onSuccess: (data) => {
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== 'session' });
      queryClient.setQueryData(sessionKey, data);
    },
  });
}

export function useLogout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api('/auth/logout', { method: 'POST', body: {} }),
    onSettled: (data) => {
      queryClient.clear();
      queryClient.setQueryData(sessionKey, { user: null, csrfToken: data?.csrfToken ?? null });
    },
  });
}
