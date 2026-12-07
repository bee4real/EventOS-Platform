// Test helpers: a fake backend for fetch, and rendering with the app's providers.
import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { vi } from 'vitest';
import { ToastProvider } from '@/components/ui/toast.jsx';
import { createQueryClient } from '@/lib/query-client.js';

// routes: { 'GET /auth/session': (req) => [status, body], ... }. Records every request.
export function mockBackend(routes) {
  const calls = [];
  const fetchMock = vi.fn(async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const path = url.replace(/^\/api/, '');
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, path, body, headers: init.headers ?? {} });
    const handler =
      routes[`${method} ${path}`] ??
      Object.entries(routes).find(([key]) => {
        const [m, pattern] = key.split(' ');
        return m === method && new RegExp(`^${pattern.replace(/:[^/]+/g, '[^/]+')}$`).test(path);
      })?.[1];
    const [status, payload] = handler
      ? await handler({ method, path, body })
      : [404, { error: 'not_found' }];
    return new Response(payload === null ? null : JSON.stringify(payload), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

export function renderWithProviders(ui) {
  const queryClient = createQueryClient({ retry: false });
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>{ui}</ToastProvider>
      </QueryClientProvider>,
    ),
  };
}

export const organiser = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'organiser@example.test',
  fullName: 'Amani Organiser',
  role: 'organiser',
};

export const sampleEvent = (overrides = {}) => ({
  id: '22222222-2222-4222-8222-222222222222',
  title: 'Synthetic Rooftop Sessions',
  venue: 'Test Venue, Westlands',
  startsAt: '2030-03-14T15:00:00.000Z',
  endsAt: '2030-03-14T20:00:00.000Z',
  capacity: 250,
  status: 'draft',
  editable: true,
  nextStatuses: ['published', 'cancelled'],
  createdAt: '2026-11-13T08:00:00.000Z',
  updatedAt: '2026-11-13T08:00:00.000Z',
  ...overrides,
});
