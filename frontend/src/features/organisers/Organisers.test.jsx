// Demo-feedback phase 1 screens with a fake backend (all data synthetic): organiser public
// profiles and follows (FB-01, FB-13), sub-organiser team management and permission-aware
// dashboards (FB-14), and the live activity window (FB-15).
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import App from '@/App.jsx';
import { mockBackend, renderWithProviders } from '@/test/render.jsx';

function go(path) {
  window.history.replaceState(null, '', path);
}
const session = (user) => () => [200, { user, csrfToken: 'token' }];

const ORGANISER_ID = '11111111-1111-4111-8111-111111111111';
const attendee = {
  id: 'a1',
  email: 'a@example.test',
  fullName: 'Achieng Attendee',
  role: 'attendee',
};
const owner = {
  id: ORGANISER_ID,
  email: 'o@example.test',
  fullName: 'Otieno Owner',
  role: 'organiser',
};
const member = {
  id: 'm1',
  email: 'm@example.test',
  fullName: 'Mumbi Member',
  role: 'sub_organiser',
};

const profile = (overrides = {}) => ({
  organiserId: ORGANISER_ID,
  displayName: 'Synthetic Sound Collective',
  bio: 'Synthetic test events only.',
  contactEmail: 'hello@example.test',
  contactPhone: '+254700000001',
  websiteUrl: 'https://example.test',
  socialLinks: { instagram: 'https://instagram.com/synthetic' },
  avatarUrl: null,
  avatarThumbUrl: null,
  coverUrl: null,
  coverThumbUrl: null,
  saved: true,
  followers: 3,
  isFollowing: false,
  ...overrides,
});
const card = (id, title, status = 'published') => ({
  id,
  title,
  venue: 'Test Hall',
  startsAt: '2030-05-01T15:00:00.000Z',
  endsAt: null,
  status,
  priceFrom: 500,
  hasTickets: true,
  soldOut: false,
  categories: [],
  mainImage: null,
  remainingTickets: null,
  organiser: { id: ORGANISER_ID, name: 'Synthetic Sound Collective', avatarUrl: null },
});

describe('organiser public profile (FB-01, FB-13)', () => {
  it('shows the profile, contact details, links and events; visitors sign in to follow', async () => {
    mockBackend({
      'GET /auth/session': session(null),
      [`GET /organisers/${ORGANISER_ID}`]: () => [
        200,
        {
          profile: profile(),
          upcoming: [card('e1', 'Synthetic Spring Gig')],
          past: [card('e2', 'Old Gig', 'completed')],
        },
      ],
    });
    go(`/organisers/${ORGANISER_ID}`);
    renderWithProviders(<App />);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Synthetic Sound Collective' }),
    ).toBeInTheDocument();
    expect(screen.getByText('3 followers · 1 upcoming event')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Contact the organiser/ })).toHaveAttribute(
      'href',
      'mailto:hello@example.test',
    );
    const instagram = screen.getByRole('link', { name: /Instagram/ });
    expect(instagram).toHaveAttribute('target', '_blank');
    expect(instagram).toHaveAttribute('rel', expect.stringContaining('noopener'));
    expect(screen.getByRole('link', { name: /Sign in to follow/ })).toBeInTheDocument();
    const upcoming = screen.getByRole('region', { name: 'Upcoming events' });
    expect(within(upcoming).getByRole('link', { name: 'Synthetic Spring Gig' })).toHaveAttribute(
      'href',
      '/events/e1',
    );
    const past = screen.getByRole('region', { name: 'Past events' });
    expect(within(past).getByText('Past event')).toBeInTheDocument();
  });

  it('lets an attendee follow and unfollow', async () => {
    const { calls } = mockBackend({
      'GET /auth/session': session(attendee),
      [`GET /organisers/${ORGANISER_ID}`]: () => [
        200,
        { profile: profile(), upcoming: [], past: [] },
      ],
      [`POST /organisers/${ORGANISER_ID}/follow`]: () => [200, { followers: 4, isFollowing: true }],
      [`DELETE /organisers/${ORGANISER_ID}/follow`]: () => [
        200,
        { followers: 3, isFollowing: false },
      ],
    });
    go(`/organisers/${ORGANISER_ID}`);
    const user = userEvent.setup();
    renderWithProviders(<App />);
    await user.click(await screen.findByRole('button', { name: 'Follow' }));
    const following = await screen.findByRole('button', { name: 'Following' });
    expect(following).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('4 followers · 0 upcoming events')).toBeInTheDocument();
    await user.click(following);
    expect(await screen.findByRole('button', { name: 'Follow' })).toBeInTheDocument();
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(
      expect.arrayContaining([
        `POST /organisers/${ORGANISER_ID}/follow`,
        `DELETE /organisers/${ORGANISER_ID}/follow`,
      ]),
    );
  });
});

describe('sub-organisers and the team (FB-14)', () => {
  it('lets the owner add a team member with chosen permissions and shows the setup code once', async () => {
    const { calls } = mockBackend({
      'GET /auth/session': session(owner),
      'GET /organiser/team': () => [200, { members: [], permissions: [] }],
      'POST /organiser/team': ({ body }) => [
        201,
        {
          member: {
            id: 'm1',
            email: body.email,
            fullName: body.fullName,
            permissions: body.permissions,
            active: true,
            setupComplete: false,
          },
          setupCode: 'ABCD-EFGH-JKMN-PQRS-TVWX',
          setupCodeExpiresAt: '2030-01-03T10:00:00.000Z',
        },
      ],
    });
    go('/organiser/team');
    const user = userEvent.setup();
    renderWithProviders(<App />);
    await user.click(await screen.findByRole('button', { name: 'Add a team member' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Full name'), 'Mumbi Member');
    await user.type(within(dialog).getByLabelText('Email'), 'Mumbi@Example.test');
    await user.click(within(dialog).getByRole('checkbox', { name: /Reply to messages/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Create account' }));
    expect(await within(dialog).findByText('ABCD-EFGH-JKMN-PQRS-TVWX')).toBeInTheDocument();
    const sent = calls.find((c) => c.method === 'POST').body;
    expect(sent).toEqual({
      fullName: 'Mumbi Member',
      email: 'mumbi@example.test',
      permissions: [
        'events.edit',
        'tickets.complimentary',
        'staff.manage',
        'analytics.view',
        'messages.reply',
      ],
    });
  });

  it('hides owner-only and ungranted actions from a sub-organiser', async () => {
    const event = {
      id: 'ev1',
      title: 'Synthetic Team Night',
      venue: 'Test Hall',
      venueDetails: null,
      showRemaining: false,
      categories: [],
      images: [],
      startsAt: '2030-05-01T15:00:00.000Z',
      endsAt: null,
      capacity: 100,
      status: 'published',
      editable: true,
      nextStatuses: ['ongoing', 'cancelled'],
      createdAt: '2030-01-01T00:00:00.000Z',
      updatedAt: '2030-01-01T00:00:00.000Z',
    };
    mockBackend({
      'GET /auth/session': session(member),
      'GET /organiser/context': () => [
        200,
        {
          context: {
            organiserId: ORGANISER_ID,
            organiserName: 'Synthetic',
            isOwner: false,
            permissions: ['events.edit'],
          },
        },
      ],
      'GET /organiser/events': () => [200, { events: [event] }],
      'GET /organiser/events/ev1': () => [200, { event }],
    });
    go('/organiser/events');
    renderWithProviders(<App />);
    expect(await screen.findByText('Synthetic Team Night')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /New event/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Team' })).not.toBeInTheDocument();

    go('/organiser/events/ev1');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(await screen.findByRole('link', { name: /Edit details/ })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /Cancel event/ })).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole('button', { name: 'Start now' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /omplimentary/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Issue complimentary tickets/)).not.toBeInTheDocument();
  });

  it('shows a sub-organiser who opens the team address no add action and no request (D-03)', async () => {
    const { calls } = mockBackend({
      'GET /auth/session': session(member),
      'GET /organiser/context': () => [
        200,
        {
          context: {
            organiserId: ORGANISER_ID,
            organiserName: 'Synthetic',
            isOwner: false,
            permissions: ['analytics.view'],
          },
        },
      ],
      'GET /organiser/team': () => [403, { error: 'owner_only' }],
    });
    go('/organiser/team');
    renderWithProviders(<App />);
    expect(await screen.findByText('Only the main organiser manages the team')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add a team member/ })).not.toBeInTheDocument();
    expect(calls.filter((c) => c.path === '/organiser/team')).toHaveLength(0);
  });
});

describe('live activity (FB-15)', () => {
  it('lists who did what, where and when, with filters and older entries on request', async () => {
    const entry = (
      id,
      action,
      details,
      actor = { id: 's1', name: 'Gate Gathoni', role: 'gate_staff' },
    ) => ({
      id,
      occurredAt: '2030-05-01T16:00:00.000Z',
      action,
      actor,
      event: { id: 'ev1', title: 'Synthetic Team Night' },
      details,
    });
    const listed = {
      id: 'ev1',
      title: 'Synthetic Team Night',
      venue: 'Test Hall',
      startsAt: '2030-05-01T15:00:00.000Z',
      endsAt: null,
      capacity: 100,
      status: 'published',
      categories: [],
      images: [],
      nextStatuses: [],
    };
    const { calls } = mockBackend({
      'GET /auth/session': session(owner),
      'GET /organiser/events': () => [200, { events: [listed] }],
      'GET /organiser/activity?limit=25': () => [
        200,
        {
          entries: [
            entry(9, 'ticket.admitted', { entrance: 'North gate' }),
            entry(
              8,
              'tickets.complimentary_issued',
              { quantity: 2, recipientEmail: 'guest@example.test' },
              { id: 'm1', name: 'Mumbi Member', role: 'sub_organiser' },
            ),
          ],
          nextBefore: 8,
        },
      ],
      'GET /organiser/activity?limit=25&before=8': () => [
        200,
        {
          entries: [entry(3, 'scan.rejected', { entrance: 'North gate', outcome: 'already_used' })],
          nextBefore: null,
        },
      ],
      'GET /organiser/activity?group=gate&limit=25': () => [
        200,
        { entries: [entry(9, 'ticket.admitted', { entrance: 'North gate' })], nextBefore: null },
      ],
    });
    go('/organiser/events');
    const user = userEvent.setup();
    renderWithProviders(<App />);
    const panel = await screen.findByRole('region', { name: 'Live activity' });
    expect(await within(panel).findByText(/admitted a guest at North gate/)).toBeInTheDocument();
    expect(
      within(panel).getByText(/issued 2 complimentary tickets to guest@example.test/),
    ).toBeInTheDocument();
    expect(within(panel).getByText('(Team member)')).toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Show older' }));
    expect(
      await within(panel).findByText(/rejected a scan at North gate \(already used\)/),
    ).toBeInTheDocument();
    await user.selectOptions(within(panel).getByLabelText('Show'), 'gate');
    await waitFor(() =>
      expect(calls.some((c) => c.path === '/organiser/activity?group=gate&limit=25')).toBe(true),
    );
  });
});
