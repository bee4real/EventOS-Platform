// The unified inbox (round 3) and the header's unread count. Polled every 10 s; there is no
// push. The inbox screen shares this query, so the header and the inbox stay in step.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useToast } from '@/components/ui/toast-context.js';
import { errorMessage } from '@/content/copy.js';
import { api } from '@/lib/api.js';
import { navigate } from '@/lib/router.js';

export const INBOX_KEY = ['conversations', 'inbox'];

const MESSAGING_ROLES = new Set(['attendee', 'gate_staff', 'organiser', 'sub_organiser', 'admin']);

export function useInbox(user, { refetchInterval = 10_000 } = {}) {
  return useQuery({
    queryKey: INBOX_KEY,
    queryFn: async () => (await api('/me/conversations')).conversations,
    enabled: MESSAGING_ROLES.has(user?.role),
    retry: false,
    // A team member without messages.reply gets 403: stop asking.
    refetchInterval: (q) => (q.state.error?.status === 403 ? false : refetchInterval),
  });
}

export function useUnreadMessages(user) {
  const inbox = useInbox(user);
  return (inbox.data ?? []).reduce((sum, c) => sum + c.unread, 0);
}

// Opens (or finds) a conversation, then shows it: { eventId } for attendees and gate staff,
// { withAdmins: true } for an organiser, { organiserId } for an administrator.
export function useStartConversation() {
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (body) => api('/me/conversations', { method: 'POST', body }),
    onSuccess: ({ conversation }) => {
      queryClient.invalidateQueries({ queryKey: INBOX_KEY });
      navigate(`/messages/${conversation.id}`);
    },
    onError: (error) => toast.show(errorMessage(error), 'error'),
  });
}
