// Demo-feedback phase 2 screens with a fake backend (synthetic data): FB-19 guest lookup,
// FB-16 gate cash sales, FB-21 ticket transfer.
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import App from '@/App.jsx';
import { mockBackend, renderWithProviders } from '@/test/render.jsx';

vi.mock('qr-scanner', () => ({ default: class {} }));
vi.mock('qrcode', () => ({
  default: { toDataURL: vi.fn(async () => 'data:image/png;base64,AA==') },
}));

function go(path) {
  window.history.replaceState(null, '', path);
}
const session = (user) => () => [200, { user, csrfToken: 'token' }];
const EVENT_ID = '99999999-9999-4999-8999-999999999999';
const staff = { id: 's1', email: 's@example.test', fullName: 'Gathoni Gate', role: 'gate_staff' };
const event = {
  id: EVENT_ID,
  title: 'Synthetic Gate Night',
  venue: 'Test Hall',
  startsAt: '2030-05-01T15:00:00.000Z',
  endsAt: null,
  status: 'ongoing',
  scanningOpen: true,
  assignedAt: '2030-04-01T10:00:00.000Z',
};
const overview = {
  gateSalesEnabled: true,
  stock: [
    { id: 't1', name: 'Gate entry', priceKes: 800, groupSize: 1, allocation: 10, remaining: 7 },
  ],
  me: {
    admitted: 4,
    admittedByLookup: 1,
    shareOfAdmissions: 0.5,
    cash: { tickets: 2, amountKes: 1600 },
    mpesa: { tickets: 1, amountKes: 800 },
  },
  totalAdmitted: 8,
};

function openGate(routes) {
  window.sessionStorage.setItem(`eventos.entrance.${EVENT_ID}`, 'North gate');
  const backend = mockBackend({
    'GET /auth/session': session(staff),
    'GET /gate/events': () => [200, { events: [event] }],
    [`GET /gate/events/${EVENT_ID}/overview`]: () => [200, overview],
    ...routes,
  });
  go(`/gate/events/${EVENT_ID}`);
  renderWithProviders(<App />);
  return backend;
}

describe('gate tools (FB-16, FB-18, FB-19)', () => {
  it('looks up a guest by phone and admits them at this entrance', async () => {
    const result = {
      ticketId: 'tk1',
      holder: 'Achieng O.',
      phone: '•••• 111',
      ticketTypeName: 'Regular',
      status: 'valid',
      checkedIn: null,
      eligible: true,
      reason: null,
    };
    const { calls } = openGate({
      [`GET /gate/events/${EVENT_ID}/lookup?phone=0712345111`]: () => [200, { results: [result] }],
      [`POST /gate/events/${EVENT_ID}/lookup/tk1/admit`]: () => [
        200,
        { scan: { result: 'accepted' } },
      ],
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Look up' }));
    await user.type(screen.getByLabelText('Phone number'), '0712345111');
    await user.click(screen.getByRole('button', { name: 'Find' }));
    const found = await screen.findByRole('list', { name: 'Tickets found' });
    expect(within(found).getByText('Achieng O.')).toBeInTheDocument();
    await user.click(within(found).getByRole('button', { name: 'Admit' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Admit');
    expect(calls.find((c) => c.method === 'POST').body).toEqual({ entranceLabel: 'North gate' });
  });

  it('records a cash sale for a found attendee and shows the shift record', async () => {
    const { calls } = openGate({
      [`GET /gate/events/${EVENT_ID}/attendees?phone=0722000333`]: () => [
        200,
        { attendees: [{ id: 'a1', name: 'Wanjiru K.', phone: '•••• 333' }] },
      ],
      [`POST /gate/events/${EVENT_ID}/sales/cash`]: ({ body }) => [
        201,
        {
          sale: {
            orderId: 'o1',
            paymentMethod: 'cash',
            amountKes: 800 * body.quantity,
            ticketIds: ['x'],
          },
        },
      ],
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Sell' }));
    await user.click(await screen.findByRole('button', { name: /Gate entry/ }));
    await user.type(screen.getByLabelText('Their email or phone number'), '0722000333');
    await user.click(screen.getByRole('button', { name: 'Find' }));
    await user.click(await screen.findByRole('button', { name: /Wanjiru K\./ }));
    await user.click(screen.getByRole('button', { name: /Record cash received/ }));
    expect(
      await screen.findByText(/Cash sale of KES 800 recorded under your name/),
    ).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST').body).toEqual({
      attendeeId: 'a1',
      ticketTypeId: 't1',
      quantity: 1,
    });

    await user.click(screen.getByRole('tab', { name: 'My shift' }));
    expect(screen.getByText('Share of all admissions').nextSibling).toHaveTextContent('50%');
  });
});

describe('ticket transfer (FB-21)', () => {
  it('confirms before sending a ticket to another account', async () => {
    const attendee = {
      id: 'a1',
      email: 'a@example.test',
      fullName: 'Achieng Attendee',
      role: 'attendee',
    };
    const ticket = {
      id: 'tk1',
      qrToken: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ',
      status: 'valid',
      issuedAt: '2030-04-01T10:00:00.000Z',
      kind: 'free_claim',
      ticketTypeName: 'Regular',
      event: {
        id: EVENT_ID,
        title: 'Synthetic Gate Night',
        venue: 'Test Hall',
        startsAt: '2030-05-01T15:00:00.000Z',
        endsAt: null,
        status: 'published',
      },
    };
    const { calls } = mockBackend({
      'GET /auth/session': session(attendee),
      'GET /me/tickets': () => [200, { tickets: [ticket] }],
      'GET /me/tickets/tk1': () => [200, { ticket }],
      'POST /me/tickets/tk1/transfer': () => [200, { transferred: true }],
    });
    go('/tickets/tk1');
    const user = userEvent.setup();
    renderWithProviders(<App />);
    await user.click(await screen.findByRole('button', { name: /Give this ticket to someone/ }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByLabelText('Their account email'), 'Friend@Example.test');
    await user.click(dialog.getByRole('button', { name: 'Continue' }));
    expect(dialog.getByText(/You won’t be able to use it or take it back/)).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    await user.click(dialog.getByRole('button', { name: 'Send ticket' }));
    expect(await screen.findByText(/Ticket sent/)).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST').body).toEqual({ email: 'friend@example.test' });
    expect(window.location.pathname).toBe('/tickets');
  });

  it('moves between gate tools with the arrow keys, Home and End (D-04, ARIA tabs)', async () => {
    openGate({});
    const user = userEvent.setup();
    const tablist = await screen.findByRole('tablist', { name: 'Gate tools' });
    const tab = (name) => within(tablist).getByRole('tab', { name });
    // Only the selected tab is in the Tab order.
    expect(tab('Scan')).toHaveAttribute('tabindex', '0');
    expect(tab('Look up')).toHaveAttribute('tabindex', '-1');
    tab('Scan').focus();
    await user.keyboard('{ArrowRight}');
    expect(tab('Look up')).toHaveFocus();
    expect(tab('Look up')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'gate-tab-lookup');
    await user.keyboard('{End}');
    expect(tab('Messages')).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(tab('Scan')).toHaveFocus(); // wraps
    await user.keyboard('{ArrowLeft}');
    expect(tab('Messages')).toHaveFocus(); // wraps back
    await user.keyboard('{Home}');
    expect(tab('Scan')).toHaveFocus();
    expect(tab('Scan')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Messages')).toHaveAttribute('aria-selected', 'false');
  });
});
