// Minimal client-side routing on the History API: enough for a handful of screens, with no
// extra dependency. The <Link> component is in components/Link.jsx.
import { useSyncExternalStore } from 'react';

const listeners = new Set();

function subscribe(listener) {
  listeners.add(listener);
  window.addEventListener('popstate', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('popstate', listener);
  };
}

export function navigate(to, { replace = false } = {}) {
  if (to === window.location.pathname + window.location.search) return;
  window.history[replace ? 'replaceState' : 'pushState'](null, '', to);
  listeners.forEach((listener) => listener());
  window.scrollTo?.(0, 0);
}

export function usePathname() {
  return useSyncExternalStore(subscribe, () => window.location.pathname);
}

// The current query string as URLSearchParams (re-renders on navigation).
export function useSearchParams() {
  const search = useSyncExternalStore(subscribe, () => window.location.search);
  return new URLSearchParams(search);
}

// '/organiser/events/:eventId' matched against a path -> { eventId } or null.
export function matchPath(pattern, path) {
  const keys = [];
  const source = pattern.replace(/:([A-Za-z]+)/g, (_, key) => {
    keys.push(key);
    return '([^/]+)';
  });
  const match = new RegExp(`^${source}/?$`).exec(path);
  if (!match) return null;
  return Object.fromEntries(keys.map((key, i) => [key, decodeURIComponent(match[i + 1])]));
}

// "Return to where you were" after signing in. Only same-site paths are accepted, so a
// crafted ?next= link can never send someone to another website (open redirect).
export function safeNextPath(search = window.location.search) {
  const next = new URLSearchParams(search).get('next');
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.includes('\\')) return null;
  return next;
}

export const signInLink = (returnTo) =>
  returnTo && returnTo !== '/' ? `/login?next=${encodeURIComponent(returnTo)}` : '/login';
