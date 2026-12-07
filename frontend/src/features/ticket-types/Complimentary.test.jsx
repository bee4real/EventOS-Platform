// Stage 14 phase 1: complimentary tickets on the organiser's event page (TKT-02). Synthetic data.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ComplimentarySection } from './ComplimentarySection.jsx';
import { mockBackend, renderWithProviders, sampleEvent } from '@/test/render.jsx';

const event = sampleEvent({ status: 'published' });
const base = `/organiser/events/${event.id}`;

const ticketType = (overrides = {}) => ({
  id: '33333333-3333-4333-8333-333333333333',
  name: 'VIP',
  priceKes: 5000,
  isFree: false,
  isPublic: true,
  quantityTotal: 10,
  quantityIssued: 2,
  quantityReserved: 0,
  ...overrides,
});
const guestList = ticketType({
  id: '44444444-4444-4444-8444-444444444444',
  name: 'Guest list',
  priceKes: 0,
  isFree: true,
  isPublic: false,
});

const issuedItem = {
  id: 'o1',
  attendeeEmail: 'guest@example.test',
  ticketTypeId: guestList.id,
  ticketTypeName: 'Guest list',
  quantity: 2,
  listPriceKes: 0,
  issuedAt: '2030-03-01T09:00:00.000Z',
};

function setup({ status = 'published', issued = [], post } = {}) {
  const backend = mockBackend({
    'GET /auth/session': () => [200, { user: null, csrfToken: 'session-token' }],
    [`GET ${base}/ticket-types`]: () => [200, { ticketTypes: [ticketType(), guestList] }],
    [`GET ${base}/complimentary`]: () => [200, { issued }],
    [`POST ${base}/complimentary`]: post ?? (() => [201, { issued: issuedItem }]),
  });
  renderWithProviders(<ComplimentarySection event={{ ...event, status }} />);
  return backend;
}

const section = async () =>
  within(await screen.findByRole('region', { name: 'Complimentary tickets' }));

describe('complimentary tickets (TKT-02)', () => {
  it('lists what has been issued, showing only the email, type, quantity and time', async () => {
    setup({ issued: [issuedItem] });
    const list = await (
      await section()
    ).findByRole('list', {
      name: 'Issued complimentary tickets',
    });
    expect(await within(list).findByText('guest@example.test')).toBeInTheDocument();
    expect(within(list).getByText(/2 × Guest list/)).toBeInTheDocument();
  });

  it('issues tickets of any type, including private ones, to an attendee by email', async () => {
    const { calls } = setup();
    const s = await section();
    const user = userEvent.setup();
    await user.click(await s.findByRole('button', { name: 'Issue complimentary tickets' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Issue complimentary tickets' }));
    await user.selectOptions(dialog.getByLabelText('Ticket type'), guestList.id);
    expect(
      dialog.getByRole('option', { name: /Guest list · Free · private · 8 left/ }),
    ).toBeInTheDocument();
    await user.type(dialog.getByLabelText('Attendee’s email'), 'guest@example.test');
    // FB-04: any number (no longer a 1–5 list).
    await user.clear(dialog.getByLabelText('Number of tickets'));
    await user.type(dialog.getByLabelText('Number of tickets'), '2');
    await user.click(dialog.getByRole('button', { name: 'Issue tickets' }));

    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path === `${base}/complimentary`)?.body,
      ).toEqual({
        ticketTypeId: guestList.id,
        email: 'guest@example.test',
        quantity: 2,
      }),
    );
    expect(
      await screen.findByText('2 Guest list tickets sent to guest@example.test.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows the server’s refusal on the email field', async () => {
    setup({ post: () => [404, { error: 'attendee_not_found' }] });
    const user = userEvent.setup();
    await user.click(
      await (await section()).findByRole('button', { name: 'Issue complimentary tickets' }),
    );
    const dialog = within(screen.getByRole('dialog', { name: 'Issue complimentary tickets' }));
    await user.selectOptions(dialog.getByLabelText('Ticket type'), ticketType().id);
    await user.type(dialog.getByLabelText('Attendee’s email'), 'nobody@example.test');
    await user.click(dialog.getByRole('button', { name: 'Issue tickets' }));
    expect(await dialog.findByText(/no attendee account with that email/)).toBeInTheDocument();
    expect(dialog.getByLabelText('Attendee’s email')).toHaveAttribute('aria-invalid', 'true');
  });

  it('checks the form before asking the server', async () => {
    const { calls } = setup();
    const user = userEvent.setup();
    await user.click(
      await (await section()).findByRole('button', { name: 'Issue complimentary tickets' }),
    );
    const dialog = within(screen.getByRole('dialog', { name: 'Issue complimentary tickets' }));
    await user.click(dialog.getByRole('button', { name: 'Issue tickets' }));
    expect(await dialog.findByText('Choose a ticket type.')).toBeInTheDocument();
    expect(dialog.getByText('Enter the attendee’s email address.')).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
  });

  it.each(['completed', 'cancelled'])('offers no issuing for a %s event', async (status) => {
    setup({ status });
    const s = await section();
    expect(
      await s.findByText(/can’t be issued once an event has ended or been cancelled/),
    ).toBeInTheDocument();
    expect(
      s.queryByRole('button', { name: 'Issue complimentary tickets' }),
    ).not.toBeInTheDocument();
  });
});
