// Stage 14 phase 3: cancelled events — the summary before cancelling, the organiser's manual
// refund list, and the attendee notice (OPEN-10 decision 3). All data is synthetic.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import App from '@/App.jsx';
import { CANCELLATION } from '@/content/copy.js';
import { mockBackend, organiser, renderWithProviders, sampleEvent } from '@/test/render.jsx';

vi.mock('qrcode', () => ({
  default: { toDataURL: vi.fn(async (token) => `data:image/png;base64,${btoa(token)}`) },
}));

const base = (event) => `/organiser/events/${event.id}`;
const summary = {
  tickets: { paid: 3, free: 1, complimentary: 2, checkedIn: 0 },
  paidOrders: 2,
  paidTotalKes: 3000,
  paymentsInProgress: 1,
};

function organiserPage(event, routes = {}) {
  const backend = mockBackend({
    'GET /auth/session': () => [200, { user: organiser, csrfToken: 'session-token' }],
    [`GET ${base(event)}`]: () => [200, { event }],
    [`GET ${base(event)}/ticket-types`]: () => [200, { ticketTypes: [] }],
    [`GET ${base(event)}/complimentary`]: () => [200, { issued: [] }],
    [`GET ${base(event)}/staff`]: () => [200, { assignments: [] }],
    [`GET ${base(event)}/refunds`]: () => [200, { refunds: [] }],
    [`GET ${base(event)}/payment-checks`]: () => [200, { checks: [] }],
    [`GET ${base(event)}/cancellation-summary`]: () => [200, { summary }],
    ...routes,
  });
  window.history.replaceState(null, '', base(event));
  renderWithProviders(<App />);
  return backend;
}

describe('cancelling an event (OPEN-10)', () => {
  it('shows what the cancellation affects before confirming', async () => {
    const event = sampleEvent({ status: 'published', nextStatuses: ['ongoing', 'cancelled'] });
    const { calls } = organiserPage(event, {
      [`POST ${base(event)}/status`]: () => [
        200,
        { event: { ...event, status: 'cancelled', nextStatuses: [] } },
      ],
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Cancel event' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Cancel this event?' }));
    expect(await dialog.findByText(CANCELLATION.summaryTitle)).toBeInTheDocument();
    expect(dialog.getByText('Paid').nextElementSibling).toHaveTextContent('3');
    expect(dialog.getByText('Free').nextElementSibling).toHaveTextContent('1');
    expect(dialog.getByText('Complimentary').nextElementSibling).toHaveTextContent('2');
    expect(
      dialog.getByText(/KES 3,000 was paid through M-Pesa across 2 orders/),
    ).toBeInTheDocument();
    expect(dialog.getByText(/won’t refund anyone automatically/)).toBeInTheDocument();
    expect(dialog.getByText(/1 M-Pesa payment is still in progress/)).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]); // nothing until confirmed

    await user.click(dialog.getByRole('button', { name: 'Cancel event' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path === `${base(event)}/status`)?.body,
      ).toEqual({
        status: 'cancelled',
      }),
    );
  });

  it('lists paid orders to refund manually once cancelled, and only then', async () => {
    const cancelled = sampleEvent({ status: 'cancelled', editable: false, nextStatuses: [] });
    organiserPage(cancelled, {
      [`GET ${base(cancelled)}/manual-refunds`]: () => [
        200,
        {
          applies: true,
          totalKes: 2000,
          orders: [
            {
              id: 'o1',
              reference: 'ABC123',
              ticketTypeName: 'Regular',
              quantity: 2,
              amountKes: 2000,
              receipt: 'TSYNTH0001',
              phone: '2547****001',
              paidAt: '2030-03-01T09:00:00.000Z',
            },
          ],
        },
      ],
    });
    const list = await screen.findByRole('list', { name: CANCELLATION.refundsTitle });
    expect(within(list).getByText('2 × Regular')).toBeInTheDocument();
    expect(within(list).getByText('TSYNTH0001')).toBeInTheDocument();
    expect(within(list).getByText(/2547\*\*\*\*001/)).toBeInTheDocument();
    expect(screen.getByText('Total paid: KES 2,000')).toBeInTheDocument();
    expect(
      screen.getByText(/doesn’t send refunds and won’t mark them as done/),
    ).toBeInTheDocument();
  });

  it('does not show the manual refund list for an event that is not cancelled', async () => {
    const event = sampleEvent({ status: 'published', nextStatuses: ['ongoing', 'cancelled'] });
    const { calls } = organiserPage(event);
    await screen.findByRole('heading', { name: 'M-Pesa follow-up' });
    expect(
      screen.queryByRole('heading', { name: CANCELLATION.refundsTitle }),
    ).not.toBeInTheDocument();
    expect(calls.some((c) => c.path.endsWith('/manual-refunds'))).toBe(false);
  });
});

describe("attendees' tickets for a cancelled event", () => {
  const attendee = {
    id: '44444444-4444-4444-8444-444444444444',
    email: 'attendee@example.test',
    fullName: 'Achieng Attendee',
    role: 'attendee',
  };
  const ticket = {
    id: '66666666-6666-4666-8666-666666666666',
    qrToken: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ',
    status: 'valid',
    issuedAt: '2026-11-13T08:00:00.000Z',
    kind: 'purchase',
    ticketTypeName: 'Regular',
    event: {
      id: '55555555-5555-4555-8555-555555555555',
      title: 'Synthetic Jazz Brunch',
      venue: 'Test Garden, Karen',
      startsAt: '2030-03-14T08:00:00.000Z',
      endsAt: null,
      status: 'cancelled',
    },
  };

  function attendeePage(path) {
    mockBackend({
      'GET /auth/session': () => [200, { user: attendee, csrfToken: 't' }],
      'GET /me/tickets': () => [200, { tickets: [ticket] }],
      [`GET /me/tickets/${ticket.id}`]: () => [200, { ticket }],
    });
    window.history.replaceState(null, '', path);
    renderWithProviders(<App />);
  }

  it('marks the ticket as belonging to a cancelled event in My Tickets', async () => {
    attendeePage('/tickets');
    const link = await screen.findByRole('link', { name: /Synthetic Jazz Brunch/ });
    expect(within(link).getByText(CANCELLATION.attendeeBadge)).toBeInTheDocument();
  });

  it('shows the notice instead of the QR code on the ticket page', async () => {
    attendeePage(`/tickets/${ticket.id}`);
    expect(await screen.findByText(CANCELLATION.attendeeNotice)).toBeInTheDocument();
    expect(screen.getByText(CANCELLATION.attendeeBadge)).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /QR code/ })).not.toBeInTheDocument();
  });
});
