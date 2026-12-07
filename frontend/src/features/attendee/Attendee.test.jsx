// Attendee screens with a fake backend: browsing, free claims, My Tickets, registration.
import { onlineManager } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import App from '@/App.jsx';
import { mockBackend, renderWithProviders } from '@/test/render.jsx';

// jsdom has no canvas; the real library is exercised in the end-to-end tests.
vi.mock('qrcode', () => ({
  default: { toDataURL: vi.fn(async (token) => `data:image/png;base64,${btoa(token)}`) },
}));

const attendee = {
  id: '44444444-4444-4444-8444-444444444444',
  email: 'attendee@example.test',
  fullName: 'Achieng Attendee',
  role: 'attendee',
};
const EVENT_ID = '55555555-5555-4555-8555-555555555555';
const TICKET_ID = '66666666-6666-4666-8666-666666666666';
const TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';

const publicEvent = (ticketTypes) => ({
  id: EVENT_ID,
  title: 'Synthetic Jazz Brunch',
  venue: 'Test Garden, Karen',
  startsAt: '2030-03-14T08:00:00.000Z',
  endsAt: null,
  ticketTypes,
});
const type = (overrides) => ({
  id: '77777777-7777-4777-8777-777777777777',
  name: 'Community',
  description: null,
  priceKes: 0,
  isFree: true,
  availability: 'available',
  claimedTicketId: null,
  ...overrides,
});
const ticket = (overrides = {}) => ({
  id: TICKET_ID,
  qrToken: TOKEN,
  status: 'valid',
  issuedAt: '2026-11-13T08:00:00.000Z',
  kind: 'free_claim',
  ticketTypeName: 'Community',
  event: {
    id: EVENT_ID,
    title: 'Synthetic Jazz Brunch',
    venue: 'Test Garden, Karen',
    startsAt: '2030-03-14T08:00:00.000Z',
    endsAt: null,
    status: 'published',
  },
  ...overrides,
});

function go(path) {
  window.history.replaceState(null, '', path);
}
const session = (user) => () => [200, { user, csrfToken: 'token' }];

describe('browsing events (FR-06)', () => {
  it('lets signed-out visitors browse published events with price summaries', async () => {
    mockBackend({
      'GET /auth/session': session(null),
      'GET /events?limit=24': () => [
        200,
        {
          events: [
            {
              id: 'a',
              title: 'Free Fest',
              venue: 'Uhuru Park',
              startsAt: '2030-03-01T12:00:00.000Z',
              endsAt: null,
              priceFrom: 0,
              hasTickets: true,
              soldOut: false,
            },
            {
              id: 'b',
              title: 'Paid Night',
              venue: 'Westlands',
              startsAt: '2030-03-02T17:00:00.000Z',
              endsAt: null,
              priceFrom: 1500,
              hasTickets: true,
              soldOut: false,
            },
            {
              id: 'c',
              title: 'Packed Gig',
              venue: 'CBD',
              startsAt: '2030-03-03T17:00:00.000Z',
              endsAt: null,
              priceFrom: 500,
              hasTickets: true,
              soldOut: true,
            },
            {
              id: 'd',
              title: 'Soon Show',
              venue: 'Kilimani',
              startsAt: '2030-03-04T17:00:00.000Z',
              endsAt: null,
              priceFrom: null,
              hasTickets: false,
              soldOut: false,
            },
          ],
        },
      ],
    });
    go('/events');
    renderWithProviders(<App />);
    const list = await screen.findByRole('list', { name: 'Events' });
    expect(within(list).getByText('Free tickets')).toBeInTheDocument();
    expect(within(list).getByText('From KES 1,500')).toBeInTheDocument();
    expect(within(list).getByText('Sold out')).toBeInTheDocument();
    expect(within(list).getByText('Tickets coming soon')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeInTheDocument();
  });

  // FB-20 / round 3: the landing page greets visitors with search, categories and the event
  // explorer; search and categories filter in place and stay on the page.
  it('greets visitors on the landing page with search, categories and upcoming events', async () => {
    mockBackend({
      'GET /auth/session': session(null),
      'GET /events?limit=24': () => [
        200,
        {
          nextCursor: null,
          events: [
            {
              id: 'a',
              title: 'Free Fest',
              venue: 'Uhuru Park',
              startsAt: '2030-03-01T12:00:00.000Z',
              endsAt: null,
              status: 'published',
              priceFrom: 0,
              hasTickets: true,
              soldOut: false,
              categories: ['live_music'],
              organiser: { id: 'o1', name: 'Synthetic Sounds', avatarUrl: null },
            },
          ],
        },
      ],
      'GET /top-picks': () => [200, { events: [] }],
    });
    go('/');
    const user = userEvent.setup();
    renderWithProviders(<App />);
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('showing up');
    expect(await screen.findByRole('link', { name: 'Free Fest' })).toHaveAttribute(
      'href',
      '/events/a',
    );
    expect(screen.getByRole('link', { name: /Synthetic Sounds/ })).toHaveAttribute(
      'href',
      '/organisers/o1',
    );
    // No Top Picks yet: the section is not shown.
    expect(screen.queryByRole('heading', { name: 'Top picks' })).not.toBeInTheDocument();
    // A category tile filters this page's explorer.
    const tiles = screen.getByRole('region', { name: 'Browse by category' });
    await user.click(within(tiles).getByRole('button', { name: 'Live music' }));
    expect(window.location.pathname + window.location.search).toBe('/?categories=live_music');
    // The hero search does too.
    const [heroSearch] = screen.getAllByRole('searchbox', { name: 'Search events' });
    await user.type(heroSearch, 'jazz');
    await user.click(screen.getAllByRole('button', { name: 'Search' })[0]);
    expect(window.location.pathname + window.location.search).toBe(
      '/?categories=live_music&q=jazz',
    );
  });

  it('shows a friendly empty state', async () => {
    mockBackend({
      'GET /auth/session': session(null),
      'GET /events?limit=24': () => [200, { events: [], nextCursor: null }],
    });
    go('/events');
    renderWithProviders(<App />);
    expect(await screen.findByText('Nothing on just yet')).toBeInTheDocument();
  });

  it('loads further pages on request with the cursor from the previous page (D-05)', async () => {
    const card = (id, title) => ({
      id,
      title,
      venue: 'Test Hall',
      startsAt: '2030-03-01T12:00:00.000Z',
      endsAt: null,
      priceFrom: 0,
      hasTickets: true,
      soldOut: false,
    });
    const { calls } = mockBackend({
      'GET /auth/session': session(null),
      'GET /events?limit=24': () => [
        200,
        { events: [card('a', 'Page One Gig')], nextCursor: 'c1' },
      ],
      'GET /events?limit=24&after=c1': () => [
        200,
        { events: [card('b', 'Page Two Gig')], nextCursor: null },
      ],
    });
    go('/events');
    renderWithProviders(<App />);
    expect(await screen.findByText('Page One Gig')).toBeInTheDocument();
    expect(screen.queryByText('Page Two Gig')).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show more events' }));
    expect(await screen.findByText('Page Two Gig')).toBeInTheDocument();
    expect(screen.getByText('Page One Gig')).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/events?limit=24&after=c1')).toBe(true);
    // The last page offers no further button.
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Show more events' })).not.toBeInTheDocument(),
    );
  });

  it('shows a connection error, not an empty catalogue, when events cannot load (D-06)', async () => {
    const { fetchMock } = mockBackend({
      'GET /auth/session': session(null),
      'GET /events?limit=24': () => [200, { events: [], nextCursor: null }],
    });
    const online = fetchMock.getMockImplementation();
    let offline = false;
    fetchMock.mockImplementation(async (url, init) => {
      if (offline) throw new TypeError('Failed to fetch');
      return online(url, init);
    });
    // As in the validation run (NET-03): on the site, the device goes offline, then the
    // visitor opens Events.
    go('/about');
    renderWithProviders(<App />);
    await screen.findByRole('heading', { level: 1 });
    offline = true;
    act(() => onlineManager.setOnline(false));
    try {
      go('/events');
      act(() => window.dispatchEvent(new PopStateEvent('popstate')));
      expect(await screen.findByText('We couldn’t load events')).toBeInTheDocument();
      expect(
        screen.getByText('We couldn’t reach EventOS. Check your connection and try again.'),
      ).toBeInTheDocument();
    } finally {
      act(() => onlineManager.setOnline(true));
    }
    expect(screen.queryByText('Nothing on just yet')).not.toBeInTheDocument();

    // Back online, Try again shows the real (here empty) catalogue.
    offline = false;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Nothing on just yet')).toBeInTheDocument();
  });
});

describe('an event page', () => {
  it('shows availability labels and the right action for each ticket type', async () => {
    mockBackend({
      'GET /auth/session': session(null),
      [`GET /events/${EVENT_ID}`]: () => [
        200,
        {
          event: publicEvent([
            type({ id: 't1', name: 'Community' }),
            type({ id: 't2', name: 'Last few', availability: 'low', remaining: 3 }),
            type({ id: 't3', name: 'Gone', availability: 'sold_out' }),
            type({ id: 't4', name: 'VIP', priceKes: 3000, isFree: false }),
          ]),
        },
      ],
    });
    go(`/events/${EVENT_ID}`);
    renderWithProviders(<App />);
    const list = await screen.findByRole('list', { name: 'Ticket types' });
    const card = (name) => within(within(list).getByRole('heading', { name }).closest('li'));

    expect(card('Community').getByText('Available')).toBeInTheDocument();
    expect(
      card('Community').getByRole('link', { name: 'Sign in to get a free ticket' }),
    ).toHaveAttribute('href', `/login?next=${encodeURIComponent(`/events/${EVENT_ID}`)}`);
    expect(card('Last few').getByText('Only 3 left')).toBeInTheDocument();
    expect(card('Gone').getByRole('button', { name: 'Sold out' })).toBeDisabled();
    expect(card('VIP').getByText('KES 3,000')).toBeInTheDocument();
    expect(card('VIP').getByRole('link', { name: 'Sign in to buy' })).toHaveAttribute(
      'href',
      `/login?next=${encodeURIComponent(`/events/${EVENT_ID}`)}`,
    );
  });

  it('lets an attendee claim a free ticket and opens it', async () => {
    let claimed = false;
    const { calls } = mockBackend({
      'GET /auth/session': session(attendee),
      [`GET /events/${EVENT_ID}`]: () => [
        200,
        { event: publicEvent([type({ claimedTicketId: claimed ? TICKET_ID : null })]) },
      ],
      [`POST /events/${EVENT_ID}/ticket-types/:id/claim`]: () => {
        claimed = true;
        return [201, { ticket: ticket() }];
      },
      [`GET /me/tickets/${TICKET_ID}`]: () => [200, { ticket: ticket() }],
    });
    go(`/events/${EVENT_ID}`);
    renderWithProviders(<App />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Get free ticket' }));

    expect(await screen.findByText('You’re in! Your ticket is ready.')).toBeInTheDocument();
    expect(window.location.pathname).toBe(`/tickets/${TICKET_ID}`);
    const qr = await screen.findByRole('img', { name: /QR code/ });
    expect(qr.getAttribute('src')).toContain(btoa(TOKEN));
    expect(calls.find((c) => c.method === 'POST').body).toEqual({});
  });

  it('explains a failed claim in place', async () => {
    mockBackend({
      'GET /auth/session': session(attendee),
      [`GET /events/${EVENT_ID}`]: () => [200, { event: publicEvent([type()]) }],
      [`POST /events/${EVENT_ID}/ticket-types/:id/claim`]: () => [409, { error: 'sold_out' }],
    });
    go(`/events/${EVENT_ID}`);
    renderWithProviders(<App />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Get free ticket' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('just sold out');
  });

  it('links to the ticket an attendee already holds', async () => {
    mockBackend({
      'GET /auth/session': session(attendee),
      [`GET /events/${EVENT_ID}`]: () => [
        200,
        { event: publicEvent([type({ claimedTicketId: TICKET_ID })]) },
      ],
    });
    go(`/events/${EVENT_ID}`);
    renderWithProviders(<App />);
    expect(await screen.findByRole('link', { name: 'View your ticket' })).toHaveAttribute(
      'href',
      `/tickets/${TICKET_ID}`,
    );
    expect(screen.queryByRole('button', { name: 'Get free ticket' })).toBeNull();
  });

  it('shows unavailable events kindly', async () => {
    mockBackend({
      'GET /auth/session': session(null),
      [`GET /events/${EVENT_ID}`]: () => [404, { error: 'not_found' }],
    });
    go(`/events/${EVENT_ID}`);
    renderWithProviders(<App />);
    expect(await screen.findByText('This event isn’t available')).toBeInTheDocument();
  });
});

describe('My Tickets (FR-08)', () => {
  it('sends signed-out visitors to sign-in and back again', async () => {
    mockBackend({ 'GET /auth/session': session(null) });
    go('/tickets');
    renderWithProviders(<App />);
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(window.location.search).toBe('?next=%2Ftickets');
  });

  it('lists upcoming and used tickets', async () => {
    mockBackend({
      'GET /auth/session': session(attendee),
      'GET /me/tickets': () => [
        200,
        {
          tickets: [
            ticket(),
            ticket({ id: 'used', status: 'checked_in', ticketTypeName: 'Early bird' }),
          ],
        },
      ],
    });
    go('/tickets');
    renderWithProviders(<App />);
    const upcoming = await screen.findByRole('region', { name: 'Upcoming' });
    expect(within(upcoming).getByText('Valid')).toBeInTheDocument();
    const past = screen.getByRole('region', { name: 'Past and used' });
    expect(within(past).getByText('Checked in')).toBeInTheDocument();
  });

  it('has an empty state that points to events', async () => {
    mockBackend({
      'GET /auth/session': session(attendee),
      'GET /me/tickets': () => [200, { tickets: [] }],
    });
    go('/tickets');
    renderWithProviders(<App />);
    expect(await screen.findByText('No tickets yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Find an event' })).toHaveAttribute('href', '/events');
  });

  it('shows no QR code for a used ticket', async () => {
    mockBackend({
      'GET /auth/session': session(attendee),
      [`GET /me/tickets/${TICKET_ID}`]: () => [200, { ticket: ticket({ status: 'checked_in' }) }],
    });
    go(`/tickets/${TICKET_ID}`);
    renderWithProviders(<App />);
    expect(
      await screen.findByText('This ticket has already been used to enter.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /QR code/ })).toBeNull();
  });
});

describe('registration (FR-01)', () => {
  it('creates an attendee account without any role field and returns to the event', async () => {
    const { calls } = mockBackend({
      'GET /auth/session': session(null),
      'POST /auth/register': () => [201, { user: attendee, csrfToken: 'session-token' }],
      [`GET /events/${EVENT_ID}`]: () => [200, { event: publicEvent([type()]) }],
    });
    go(`/register?next=${encodeURIComponent(`/events/${EVENT_ID}`)}`);
    renderWithProviders(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /create account/i }));
    expect(await screen.findByText('Use at least 12 characters.')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Full name'), 'Achieng Attendee');
    await user.type(screen.getByLabelText('Email'), 'attendee@example.test');
    await user.type(screen.getByLabelText('Password'), 'a long pass phrase');
    await user.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => expect(window.location.pathname).toBe(`/events/${EVENT_ID}`));
    expect(calls.find((c) => c.path === '/auth/register').body).toEqual({
      fullName: 'Achieng Attendee',
      email: 'attendee@example.test',
      password: 'a long pass phrase',
    });
  });

  it('points existing emails to sign-in', async () => {
    mockBackend({
      'GET /auth/session': session(null),
      'POST /auth/register': () => [409, { error: 'email_taken' }],
    });
    go('/register');
    renderWithProviders(<App />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Full name'), 'Someone');
    await user.type(screen.getByLabelText('Email'), 'taken@example.test');
    await user.type(screen.getByLabelText('Password'), 'a long pass phrase');
    await user.click(screen.getByRole('button', { name: /create account/i }));
    expect(await screen.findByText(/already an account with this email/)).toBeInTheDocument();
  });
});
