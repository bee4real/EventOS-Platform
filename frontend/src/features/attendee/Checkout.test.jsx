// M-Pesa checkout screens with a fake backend (Stage 10).
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import App from '@/App.jsx';
import { mockBackend, organiser, renderWithProviders, sampleEvent } from '@/test/render.jsx';

const attendee = {
  id: '44444444-4444-4444-8444-444444444444',
  email: 'attendee@example.test',
  fullName: 'Achieng Attendee',
  role: 'attendee',
};
const EVENT_ID = '55555555-5555-4555-8555-555555555555';
const ORDER_ID = '88888888-8888-4888-8888-888888888888';

const vip = {
  id: '77777777-7777-4777-8777-777777777777',
  name: 'VIP',
  description: null,
  priceKes: 2500,
  isFree: false,
  availability: 'low',
  remaining: 3,
  claimedTicketId: null,
};
const publicEvent = {
  id: EVENT_ID,
  title: 'Synthetic Gala',
  venue: 'Test Hall',
  startsAt: '2030-03-14T16:00:00.000Z',
  endsAt: null,
  ticketTypes: [vip],
};

const order = (overrides = {}) => {
  const now = new Date();
  return {
    id: ORDER_ID,
    status: 'pending_payment',
    quantity: 2,
    unitPriceKes: 2500,
    totalKes: 5000,
    expiresAt: new Date(now.getTime() + 4 * 60_000 + 30_000).toISOString(),
    serverNow: now.toISOString(),
    event: {
      id: EVENT_ID,
      title: 'Synthetic Gala',
      venue: 'Test Hall',
      startsAt: publicEvent.startsAt,
    },
    ticketType: { id: vip.id, name: 'VIP' },
    attempts: [
      {
        id: 'a1',
        status: 'pending',
        phone: '2547****149',
        message: 'Check your phone…',
        createdAt: now.toISOString(),
      },
    ],
    canRetry: false,
    ticketIds: [],
    ...overrides,
  };
};

const session = (user) => () => [200, { user, csrfToken: 'token' }];
const go = (path) => window.history.replaceState(null, '', path);

describe('checkout dialog', () => {
  it('limits quantity, checks the phone, and starts payment', async () => {
    const { calls } = mockBackend({
      'GET /auth/session': session(attendee),
      [`GET /events/${EVENT_ID}`]: () => [200, { event: publicEvent }],
      [`POST /events/${EVENT_ID}/ticket-types/${vip.id}/orders`]: () => [201, { order: order() }],
      [`GET /me/orders/${ORDER_ID}`]: () => [200, { order: order() }],
    });
    go(`/events/${EVENT_ID}`);
    renderWithProviders(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Buy with M-Pesa' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Buy VIP' }));

    const more = dialog.getByRole('button', { name: 'One more ticket' });
    await user.click(more);
    await user.click(more);
    expect(more).toBeDisabled(); // only 3 left
    expect(dialog.getByText('KES 7,500', { selector: 'span' })).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'One fewer ticket' }));

    await user.type(dialog.getByLabelText('M-Pesa phone number'), '12345');
    await user.click(dialog.getByRole('button', { name: /Pay KES 5,000 with M-Pesa/ }));
    expect(dialog.getByText('Enter a Safaricom number, like 0712 345 678.')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);

    await user.clear(dialog.getByLabelText('M-Pesa phone number'));
    await user.type(dialog.getByLabelText('M-Pesa phone number'), '0708 374 149');
    await user.click(dialog.getByRole('button', { name: /Pay KES 5,000 with M-Pesa/ }));

    await waitFor(() => expect(window.location.pathname).toBe(`/orders/${ORDER_ID}`));
    expect(calls.find((c) => c.method === 'POST').body).toEqual({
      quantity: 2,
      phone: '0708374149',
    });
    expect(await screen.findByRole('heading', { name: 'Check your phone' })).toBeInTheDocument();
  });

  it('takes the attendee to an unpaid order they already have', async () => {
    mockBackend({
      'GET /auth/session': session(attendee),
      [`GET /events/${EVENT_ID}`]: () => [200, { event: publicEvent }],
      [`POST /events/${EVENT_ID}/ticket-types/${vip.id}/orders`]: () => [
        409,
        { error: 'pending_order_exists' },
      ],
      'GET /me/orders/pending': () => [200, { order: order() }],
      [`GET /me/orders/${ORDER_ID}`]: () => [200, { order: order() }],
    });
    go(`/events/${EVENT_ID}`);
    renderWithProviders(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Buy with M-Pesa' }));
    const dialog = within(screen.getByRole('dialog'));
    await user.type(dialog.getByLabelText('M-Pesa phone number'), '0708374149');
    await user.click(dialog.getByRole('button', { name: /with M-Pesa/ }));
    await waitFor(() => expect(window.location.pathname).toBe(`/orders/${ORDER_ID}`));
  });

  it('offers sign-in instead of checkout to visitors and nothing to organisers', async () => {
    mockBackend({
      'GET /auth/session': session(organiser),
      [`GET /events/${EVENT_ID}`]: () => [200, { event: publicEvent }],
    });
    go(`/events/${EVENT_ID}`);
    renderWithProviders(<App />);
    expect(await screen.findByText('Tickets are for attendee accounts.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Buy with M-Pesa' })).toBeNull();
  });
});

describe('order page', () => {
  const renderOrder = (current) => {
    mockBackend({
      'GET /auth/session': session(attendee),
      [`GET /me/orders/${ORDER_ID}`]: () => [200, { order: current }],
      [`POST /me/orders/${ORDER_ID}/payment-attempts`]: ({ body }) => [
        201,
        {
          order: order({
            attempts: [
              ...current.attempts,
              {
                id: 'a2',
                status: 'pending',
                phone: body.phone.replace(/^0/, '254').slice(0, 4) + '****149',
                message: '',
                createdAt: new Date().toISOString(),
              },
            ],
          }),
        },
      ],
    });
    go(`/orders/${ORDER_ID}`);
    renderWithProviders(<App />);
  };

  it('shows the countdown and the waiting state', async () => {
    renderOrder(order());
    expect(await screen.findByRole('heading', { name: 'Check your phone' })).toBeInTheDocument();
    expect(screen.getByText(/2547\*\*\*\*149/)).toBeInTheDocument();
    // The countdown's first value arrives from a timer, so wait for it rather than racing it.
    expect(await screen.findByText(/Held for 4:(2|3)\d/)).toBeInTheDocument();
  });

  it('offers a retry after a failed prompt', async () => {
    renderOrder(
      order({
        canRetry: true,
        attempts: [
          {
            id: 'a1',
            status: 'cancelled',
            phone: '2547****149',
            message: 'The payment was cancelled on the phone.',
            createdAt: new Date().toISOString(),
          },
        ],
      }),
    );
    expect(
      await screen.findByRole('heading', { name: 'The payment was cancelled on the phone.' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/2 tries left/)).toBeInTheDocument();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('M-Pesa phone number'), '0708374149');
    await user.click(screen.getByRole('button', { name: 'Send a new M-Pesa prompt' }));
    expect(await screen.findByRole('heading', { name: 'Check your phone' })).toBeInTheDocument();
  });

  it.each([
    ['confirmed', { status: 'confirmed', ticketIds: ['t1', 't2'] }, 'You’re in!'],
    ['expired', { status: 'expired' }, 'Your reservation ended'],
    ['refund_required', { status: 'refund_required' }, 'Payment received, but tickets sold out'],
  ])('shows the %s outcome', async (_label, overrides, heading) => {
    renderOrder(order(overrides));
    expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument();
    expect(screen.queryByText(/Held for/)).toBeNull();
  });
});

describe('uncertain prompts on the order page', () => {
  it('warns not to pay again and offers no retry while the prompt is unconfirmed', async () => {
    mockBackend({
      'GET /auth/session': session(attendee),
      [`GET /me/orders/${ORDER_ID}`]: () => [
        200,
        {
          order: order({
            paymentUncertain: true,
            attempts: [
              {
                id: 'a1',
                status: 'initiating',
                uncertain: true,
                phone: '2547****149',
                message: 'x',
                createdAt: new Date().toISOString(),
              },
            ],
          }),
        },
      ],
    });
    go(`/orders/${ORDER_ID}`);
    renderWithProviders(<App />);
    expect(
      await screen.findByRole('heading', { name: 'We couldn’t confirm your M-Pesa prompt' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Please don’t pay again for this order.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /new M-Pesa prompt/ })).toBeNull();
  });

  it('tells the buyer to contact the organiser if an unconfirmed order expired', async () => {
    mockBackend({
      'GET /auth/session': session(attendee),
      [`GET /me/orders/${ORDER_ID}`]: () => [
        200,
        { order: order({ status: 'expired', paymentUncertain: true }) },
      ],
    });
    go(`/orders/${ORDER_ID}`);
    renderWithProviders(<App />);
    expect(
      await screen.findByText(/contact the organiser with your M-Pesa confirmation message/),
    ).toBeInTheDocument();
  });
});

describe('organiser M-Pesa follow-up (D4 and manual checks)', () => {
  it('separates confirmed refunds due from payments that still need checking', async () => {
    const event = sampleEvent({ status: 'published', nextStatuses: ['ongoing', 'cancelled'] });
    mockBackend({
      'GET /auth/session': session(organiser),
      [`GET /organiser/events/${event.id}`]: () => [200, { event }],
      [`GET /organiser/events/${event.id}/ticket-types`]: () => [200, { ticketTypes: [] }],
      [`GET /organiser/events/${event.id}/refunds`]: () => [
        200,
        {
          refunds: [
            {
              id: 'r1',
              receipt: 'TKNOSTOCK01',
              amountKes: 2000,
              phone: '2547****149',
              reason: 'no_inventory',
              ticketTypeName: 'VIP',
              quantity: 1,
              recordedAt: '2026-11-13T09:00:00.000Z',
            },
          ],
        },
      ],
      [`GET /organiser/events/${event.id}/payment-checks`]: () => [
        200,
        {
          checks: [
            {
              id: 'c1',
              accountReference: 'ABCD234XYZ',
              amountKes: 1700,
              phone: '2547****149',
              promptedAt: '2026-11-13T09:00:00.000Z',
              orderStatus: 'expired',
              ticketTypeName: 'VIP',
              quantity: 1,
              possibleCallbacks: [
                { receipt: 'TKLOSTPAY01', receivedAt: '2026-11-13T09:01:00.000Z' },
              ],
            },
          ],
        },
      ],
    });
    go(`/organiser/events/${event.id}`);
    renderWithProviders(<App />);
    const refunds = within(await screen.findByRole('region', { name: 'Refunds due' }));
    expect(await refunds.findByText('TKNOSTOCK01')).toBeInTheDocument();
    expect(refunds.getByText('Paid after the reservation ended; sold out')).toBeInTheDocument();
    const checks = within(screen.getByRole('region', { name: 'Payments to check' }));
    expect(await checks.findByText('ABCD234XYZ')).toBeInTheDocument();
    expect(checks.getByText(/not confirmed as this order/)).toBeInTheDocument();
    expect(checks.getByText('TKLOSTPAY01')).toBeInTheDocument();
    expect(refunds.queryByText('ABCD234XYZ')).toBeNull();
  });
});
