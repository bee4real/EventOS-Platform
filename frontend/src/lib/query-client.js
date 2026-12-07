// The app's TanStack Query client. Used by main.jsx and by the component tests, so both run
// the same session-expiry handling.
import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';

const SESSION_KEY = ['session'];

export function createQueryClient({ retry } = {}) {
  // If any request finds the session has ended (401), mark the user as signed out so the
  // app returns to sign-in instead of showing errors.
  const onError = (error) => {
    if (error?.status === 401) {
      queryClient.setQueryData(SESSION_KEY, { user: null, csrfToken: null });
    }
  };

  const queryClient = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      queries: {
        // Client errors (4xx) won't fix themselves; retry only network and server failures.
        retry:
          retry ??
          ((count, error) => (error?.status >= 400 && error?.status < 500 ? false : count < 2)),
        refetchOnWindowFocus: true,
      },
      // A state-changing request is sent at once, or fails at once (D-01, QR-07). TanStack's
      // default networkMode 'online' would PAUSE it while the browser is offline and send it
      // automatically on reconnection: an admission tapped offline would then be recorded
      // later, with no new tap. 'always' makes an offline tap fail immediately with the
      // connection message, and nothing is queued; the user retries deliberately.
      mutations: { retry: false, networkMode: 'always' },
    },
  });
  return queryClient;
}
