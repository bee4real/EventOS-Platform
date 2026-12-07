// Organiser profiles, follows, team and organiser-side context (FB-01, FB-14, FB-15).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSession } from '@/features/auth/session.js';
import { api } from '@/lib/api.js';

const enc = encodeURIComponent;
const publicProfileKey = (id) => ['organiser-profile', id];
const ownProfileKey = ['own-profile'];
const contextKey = ['organiser-context'];
const teamKey = ['organiser-team'];

export const usePublicProfile = (organiserId) =>
  useQuery({
    queryKey: publicProfileKey(organiserId),
    queryFn: () => api(`/organisers/${enc(organiserId)}`),
  });

export function useFollow(organiserId) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (follow) =>
      api(
        `/organisers/${enc(organiserId)}/follow`,
        follow ? { method: 'POST', body: {} } : { method: 'DELETE' },
      ),
    onSuccess: (stats) =>
      queryClient.setQueryData(publicProfileKey(organiserId), (data) =>
        data ? { ...data, profile: { ...data.profile, ...stats } } : data,
      ),
  });
}

// Who the signed-in organiser-side account acts for and what it may do (the backend
// enforces every permission; this only decides what the UI offers).
export const useOrganiserContext = (enabled = true) =>
  useQuery({
    queryKey: contextKey,
    queryFn: async () => (await api('/organiser/context')).context,
    enabled,
    staleTime: 30_000,
  });

// The main organiser can do everything; a sub-organiser only what was granted (FB-14).
export function useCan(permission) {
  const role = useSession().data?.user?.role;
  const { data } = useOrganiserContext(role === 'sub_organiser');
  if (role === 'organiser') return true;
  if (role !== 'sub_organiser' || !data) return false;
  return permission !== 'owner' && data.permissions.includes(permission);
}

export const useOwnProfile = () =>
  useQuery({
    queryKey: ownProfileKey,
    queryFn: async () => (await api('/organiser/profile')).profile,
  });

function useProfileMutation(mutationFn) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: ({ profile }) => {
      queryClient.setQueryData(ownProfileKey, profile);
      queryClient.invalidateQueries({ queryKey: ['organiser-profile'] });
      queryClient.invalidateQueries({ queryKey: contextKey });
      queryClient.invalidateQueries({ queryKey: ['public-events'] });
    },
  });
}

export const useSaveProfile = () =>
  useProfileMutation((body) => api('/organiser/profile', { method: 'PUT', body }));

export const useProfileImage = (kind) =>
  useProfileMutation((file) =>
    file
      ? api(`/organiser/profile/${kind}`, { method: 'PUT', body: file })
      : api(`/organiser/profile/${kind}`, { method: 'DELETE' }),
  );

export const useTeam = ({ enabled = true } = {}) =>
  useQuery({ queryKey: teamKey, queryFn: () => api('/organiser/team'), enabled });

export function useTeamMutation(build) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (args) => {
      const { path, method = 'POST', body = {} } = build(args);
      return api(`/organiser/team${path}`, { method, body });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: teamKey }),
  });
}

export const useActivity = (filters, { refetchInterval = 5000 } = {}) =>
  useQuery({
    queryKey: ['organiser-activity', filters],
    queryFn: () => {
      const qs = new URLSearchParams(
        Object.entries(filters).filter(([, v]) => v !== undefined && v !== null && v !== ''),
      );
      return api(`/organiser/activity?${qs}`);
    },
    refetchInterval,
  });
