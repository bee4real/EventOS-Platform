// Ticket-type management on the organiser's event page, with a fake backend.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import App from '@/App.jsx';
import { mockBackend, organiser, renderWithProviders, sampleEvent } from '@/test/render.jsx';

const event = sampleEvent({ capacity: 250 });
const typesPath = `/organiser/events/${event.id}/ticket-types`;

const ticketType = (overrides = {}) => ({
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Regular',
  description: 'General admission',
  priceKes: 1500,
  isFree: false,
  isPublic: true,
  quantityTotal: 100,
  quantityIssued: 0,
  quantityReserved: 0,
  remaining: 100,
  createdAt: '2026-11-13T08:00:00.000Z',
  updatedAt: '2026-11-13T08:00:00.000Z',
  ...overrides,
});

function setup({ types = [], eventOverrides = {}, routes = {} } = {}) {
  let current = types;
  const backend = mockBackend({
    'GET /auth/session': () => [200, { user: organiser, csrfToken: 'session-token' }],
    [`GET /organiser/events/${event.id}`]: () => [200, { event: { ...event, ...eventOverrides } }],
    [`GET ${typesPath}`]: () => [200, { ticketTypes: current }],
    ...routes,
  });
  window.history.replaceState(null, '', `/organiser/events/${event.id}`);
  renderWithProviders(<App />);
  return { ...backend, setTypes: (next) => (current = next) };
}

const paragraph = (pattern) => (_, el) => el?.tagName === 'P' && pattern.test(el.textContent);

const section = async () => within(await screen.findByRole('region', { name: 'Tickets' }));

describe('ticket types section (FR-05)', () => {
  it('starts empty and adds a paid public ticket type', async () => {
    const created = ticketType({ id: 'new' });
    const { calls, setTypes } = setup({
      routes: { [`POST ${typesPath}`]: () => [201, { ticketType: created }] },
    });
    const tickets = await section();
    expect(await tickets.findByText('No ticket types yet')).toBeInTheDocument();
    expect(tickets.getByText(paragraph(/0 of 250 places allocated/))).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(tickets.getByRole('button', { name: 'Add your first ticket type' }));
    const dialog = screen.getByRole('dialog', { name: 'Add a ticket type' });
    const form = within(dialog);
    await user.type(form.getByLabelText('Name'), 'Regular');
    await user.type(form.getByLabelText('Price per ticket (KES)'), '1500');
    await user.type(form.getByLabelText('Number of tickets'), '100');
    setTypes([created]);
    await user.click(form.getByRole('button', { name: 'Add ticket type' }));

    expect(await screen.findByText('Regular added.')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST').body).toEqual({
      name: 'Regular',
      description: null,
      priceKes: 1500,
      isPublic: true,
      // FB-03 / FB-16 defaults.
      gateSale: false,
      groupSize: 1,
      quantityTotal: 100,
    });
    const list = await tickets.findByRole('list', { name: 'Ticket types' });
    expect(within(list).getByText('KES 1,500')).toBeInTheDocument();
    expect(within(list).getByText('Public')).toBeInTheDocument();
    expect(within(list).getByText('100')).toBeInTheDocument();
    expect(tickets.getByText(paragraph(/100 of 250 places allocated/))).toBeInTheDocument();
  });

  it('creates a free private (guest list) type', async () => {
    const { calls } = setup({
      routes: {
        [`POST ${typesPath}`]: ({ body }) => [201, { ticketType: ticketType({ ...body }) }],
      },
    });
    const user = userEvent.setup();
    await user.click(
      await (await section()).findByRole('button', { name: 'Add your first ticket type' }),
    );
    const form = within(screen.getByRole('dialog'));
    await user.type(form.getByLabelText('Name'), 'Guest list');
    await user.click(form.getByRole('radio', { name: /Free/ }));
    expect(form.queryByLabelText('Price per ticket (KES)')).toBeNull();
    await user.click(form.getByRole('radio', { name: /Private/ }));
    expect(form.getByText(/only be given out as complimentary tickets/)).toBeInTheDocument();
    await user.type(form.getByLabelText('Number of tickets'), '20');
    await user.click(form.getByRole('button', { name: 'Add ticket type' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST').body).toMatchObject({
      priceKes: 0,
      isPublic: false,
      quantityTotal: 20,
    });
  });

  it('validates price and capacity before sending', async () => {
    const { calls } = setup({ types: [ticketType({ quantityTotal: 200 })] });
    const user = userEvent.setup();
    await user.click(await (await section()).findByRole('button', { name: 'Add ticket type' }));
    const form = within(screen.getByRole('dialog'));
    await user.type(form.getByLabelText('Name'), 'VIP');
    await user.type(form.getByLabelText('Number of tickets'), '60');
    await user.click(form.getByRole('button', { name: 'Add ticket type' }));
    expect(
      await form.findByText('Enter a price in whole shillings, or choose Free.'),
    ).toBeInTheDocument();
    expect(form.getByText('Only 50 people fit within the event’s capacity.')).toBeInTheDocument();
    expect(form.getByLabelText('Number of tickets')).toHaveAttribute('aria-invalid', 'true');
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('shows a server refusal on the right field', async () => {
    setup({
      routes: { [`POST ${typesPath}`]: () => [409, { error: 'ticket_type_name_taken' }] },
    });
    const user = userEvent.setup();
    await user.click(
      await (await section()).findByRole('button', { name: 'Add your first ticket type' }),
    );
    const form = within(screen.getByRole('dialog'));
    await user.type(form.getByLabelText('Name'), 'Regular');
    await user.click(form.getByRole('radio', { name: /Free/ }));
    await user.type(form.getByLabelText('Number of tickets'), '10');
    await user.click(form.getByRole('button', { name: 'Add ticket type' }));
    expect(
      await form.findByText('This event already has a ticket type with that name.'),
    ).toBeInTheDocument();
    expect(form.getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');
  });

  it('edits only the changed fields', async () => {
    const existing = ticketType();
    const { calls } = setup({
      types: [existing],
      routes: {
        [`PATCH ${typesPath}/:id`]: ({ body }) => [200, { ticketType: { ...existing, ...body } }],
      },
    });
    const user = userEvent.setup();
    await user.click(await (await section()).findByRole('button', { name: 'Edit Regular' }));
    const form = within(screen.getByRole('dialog', { name: 'Edit Regular' }));
    expect(form.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    await user.clear(form.getByLabelText('Price per ticket (KES)'));
    await user.type(form.getByLabelText('Price per ticket (KES)'), '2000');
    await user.click(form.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(calls.find((c) => c.method === 'PATCH').body).toEqual({ priceKes: 2000 });
  });

  it('deletes an unused type after confirmation, and protects types with tickets taken', async () => {
    const unused = ticketType();
    const taken = ticketType({
      id: 'taken',
      name: 'Early bird',
      quantityIssued: 3,
      quantityReserved: 1,
      remaining: 96,
    });
    const { calls } = setup({
      types: [unused, taken],
      routes: { [`DELETE ${typesPath}/:id`]: () => [204, null] },
    });
    const tickets = await section();
    await tickets.findByRole('list', { name: 'Ticket types' });
    expect(tickets.queryByRole('button', { name: 'Delete Early bird' })).toBeNull();
    expect(tickets.getByText('3 issued · 1 being paid for')).toBeInTheDocument();
    expect(tickets.getByText('96')).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(tickets.getByRole('button', { name: 'Delete Regular' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Delete Regular?' }));
    await user.click(dialog.getByRole('button', { name: 'Delete ticket type' }));
    expect(await screen.findByText('Regular deleted.')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'DELETE').path).toBe(`${typesPath}/${unused.id}`);
  });

  it('TKT-05 (revised): stays editable while the event is ongoing', async () => {
    setup({
      types: [ticketType()],
      eventOverrides: {
        status: 'ongoing',
        editable: false,
        ticketTypesEditable: true,
        nextStatuses: ['completed', 'cancelled'],
      },
    });
    const tickets = await section();
    await tickets.findByRole('list', { name: 'Ticket types' });
    expect(tickets.getByRole('button', { name: /add ticket type/i })).toBeInTheDocument();
    expect(tickets.getByRole('button', { name: 'Edit Regular' })).toBeInTheDocument();
  });

  it('is read-only once the event has ended', async () => {
    setup({
      types: [ticketType()],
      eventOverrides: {
        status: 'completed',
        editable: false,
        ticketTypesEditable: false,
        nextStatuses: [],
      },
    });
    const tickets = await section();
    await tickets.findByRole('list', { name: 'Ticket types' });
    expect(tickets.getByText(/can’t be changed once the event has ended/)).toBeInTheDocument();
    expect(tickets.queryByRole('button', { name: /add|edit|delete/i })).toBeNull();
  });
});
