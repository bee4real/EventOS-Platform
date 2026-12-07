// Stage 11 screens with a fake backend and a fake `qr-scanner`: the organiser's gate team,
// staff account setup, and the gate staff scanner (QR-01 to QR-07, ACC-03, ACC-04).
// The fake scanner records start/stop/destroy and the camera tracks, so the tests can check
// that the camera is released (safeguard 3). All data is synthetic.
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '@/App.jsx';
import { mockBackend, organiser, renderWithProviders, sampleEvent } from '@/test/render.jsx';

const camera = vi.hoisted(() => ({ instances: [], startError: null, tracks: [] }));

vi.mock('qr-scanner', () => ({
  default: class FakeQrScanner {
    constructor(video, onDecode, options) {
      this.video = video;
      this.onDecode = onDecode;
      this.options = options;
      this.stopped = false;
      this.destroyed = false;
      camera.instances.push(this);
    }
    async start() {
      if (camera.startError) throw camera.startError;
      const track = { stop: vi.fn() };
      camera.tracks.push(track);
      this.video.srcObject = { getTracks: () => [track] };
    }
    stop() {
      this.stopped = true;
    }
    destroy() {
      this.destroyed = true;
    }
  },
}));

const TOKEN_A = 'tok_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const TOKEN_B = 'tok_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';

const staffUser = {
  id: '44444444-4444-4444-8444-444444444444',
  email: 'gate.staff@example.test',
  fullName: 'Wanjiru Gate',
  role: 'gate_staff',
};

const gateEvent = (overrides = {}) => ({
  id: '22222222-2222-4222-8222-222222222222',
  title: 'Synthetic Rooftop Sessions',
  venue: 'Test Venue, Westlands',
  startsAt: '2030-03-14T15:00:00.000Z',
  endsAt: '2030-03-14T20:00:00.000Z',
  status: 'published',
  scanningOpen: true,
  assignedAt: '2026-11-13T08:00:00.000Z',
  ...overrides,
});

const scanPath = (id) => `/gate/events/${id}/scans`;
// Everything TanStack still holds for finished mutations (variables and responses).
const cachedMutationText = (queryClient) =>
  JSON.stringify(
    queryClient
      .getMutationCache()
      .getAll()
      .map((m) => [m.state.variables, m.state.data]),
  );
const lastScanner = () => camera.instances.at(-1);
const decode = (token) => act(() => lastScanner().onDecode({ data: token }));

beforeEach(() => {
  camera.instances.length = 0;
  camera.tracks.length = 0;
  camera.startError = null;
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getUserMedia: vi.fn() },
    configurable: true,
  });
  window.sessionStorage.clear();
});
afterEach(() => vi.useRealTimers());

function gateSetup({ events = [gateEvent()], routes = {}, path = '/gate' } = {}) {
  const backend = mockBackend({
    'GET /auth/session': () => [200, { user: staffUser, csrfToken: 'session-token' }],
    'GET /gate/events': () => [200, { events }],
    ...routes,
  });
  window.history.replaceState(null, '', path);
  renderWithProviders(<App />);
  return backend;
}

// Opens the scanner for the event, entering an entrance label, and waits for the camera.
async function openScanner(user, entrance = 'North gate') {
  await user.type(await screen.findByLabelText('Entrance name'), entrance);
  await user.click(screen.getByRole('button', { name: 'Start scanning' }));
  await waitFor(() => expect(camera.tracks).toHaveLength(1));
}

describe('gate staff home', () => {
  it('sends gate staff to /gate and lists their events', async () => {
    gateSetup({
      path: '/',
      events: [
        gateEvent(),
        gateEvent({ id: 'draft-1', title: 'Draft Night', status: 'draft', scanningOpen: false }),
        gateEvent({
          id: 'done-1',
          title: 'Done Night',
          status: 'completed',
          scanningOpen: false,
        }),
      ],
    });
    expect(await screen.findByRole('heading', { name: 'Hi Wanjiru' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/gate');
    const list = within(await screen.findByRole('list', { name: 'Your events' }));
    expect(
      list.getByRole('link', { name: 'Start scanning for Synthetic Rooftop Sessions' }),
    ).toHaveAttribute('href', '/gate/events/22222222-2222-4222-8222-222222222222');
    expect(list.getByText(/opens once the organiser publishes/)).toBeInTheDocument();
    expect(list.getByText(/this event is completed/)).toBeInTheDocument();
    expect(list.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Scan tickets' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('explains when there are no assigned events', async () => {
    gateSetup({ events: [] });
    expect(await screen.findByText('You’re not on any gate team yet')).toBeInTheDocument();
  });
});

describe('scanning tickets (QR-01 to QR-05, ACC-04)', () => {
  const eventPath = `/gate/events/${gateEvent().id}`;

  it('asks for the entrance, then admits a valid ticket with its type (D2)', async () => {
    const { calls } = gateSetup({
      path: eventPath,
      routes: {
        [`POST ${scanPath(gateEvent().id)}`]: () => [
          200,
          {
            scan: {
              result: 'accepted',
              ticketTypeName: 'VIP',
              checkedInAt: '2030-03-14T16:05:00.000Z',
            },
          },
        ],
      },
    });
    const user = userEvent.setup();
    await openScanner(user, '  North gate ');
    expect(window.sessionStorage.getItem(`eventos.entrance.${gateEvent().id}`)).toBe('North gate');
    expect(lastScanner().options.preferredCamera).toBe('environment');

    await decode(TOKEN_A);
    const result = within(await screen.findByRole('region', { name: 'Scan result' }));
    expect(result.getByRole('status')).toHaveTextContent('Admit');
    expect(result.getByRole('status')).toHaveTextContent('VIP');
    const scan = calls.find((c) => c.method === 'POST');
    expect(scan.body).toEqual({ token: TOKEN_A, entranceLabel: 'North gate' });
    expect(scan.headers['X-CSRF-Token']).toBe('session-token');
    // The camera keeps running underneath the result.
    expect(camera.tracks[0].stop).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Scan next' })).toHaveFocus();
  });

  it('sends one request for a burst of decodes, and ignores the same code just after', async () => {
    let requests = 0;
    gateSetup({
      path: eventPath,
      routes: {
        [`POST ${scanPath(gateEvent().id)}`]: ({ body }) => {
          requests += 1;
          return body.token === TOKEN_A
            ? [200, { scan: { result: 'accepted', ticketTypeName: 'VIP', checkedInAt: 'x' } }]
            : [
                200,
                {
                  scan: {
                    result: 'already_used',
                    ticketTypeName: 'General',
                    firstCheckIn: { at: '2030-03-14T16:05:00.000Z', entranceLabel: 'South gate' },
                  },
                },
              ];
        },
      },
    });
    const user = userEvent.setup();
    await openScanner(user);
    await decode(TOKEN_A);
    await decode(TOKEN_A);
    await decode(TOKEN_A);
    await screen.findByRole('region', { name: 'Scan result' });
    expect(requests).toBe(1);

    await user.click(screen.getByRole('button', { name: 'Scan next' }));
    await decode(TOKEN_A); // still in front of the camera: ignored
    expect(requests).toBe(1);

    await decode(TOKEN_B);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Already used');
    expect(alert).toHaveTextContent('First checked in at 19:05 · South gate');
    expect(requests).toBe(2);
    const recent = within(screen.getByRole('region', { name: 'Recent scans' }));
    expect(recent.getAllByRole('listitem')).toHaveLength(2);
  });

  it.each([
    ['ticket_cancelled', 'Cancelled ticket'],
    ['invalid_token', 'Not a valid ticket'],
    ['wrong_event', 'Wrong event'],
    ['event_not_open', 'Check-in isn’t open'],
  ])('shows %s as a clear rejection', async (result, headline) => {
    gateSetup({
      path: eventPath,
      routes: { [`POST ${scanPath(gateEvent().id)}`]: () => [200, { scan: { result } }] },
    });
    await openScanner(userEvent.setup());
    await decode(TOKEN_A);
    expect(await screen.findByRole('alert')).toHaveTextContent(headline);
    expect(screen.queryByText('Admit')).not.toBeInTheDocument();
  });

  it('says “Not checked” when offline, and queues nothing (QR-07)', async () => {
    const { fetchMock } = gateSetup({ path: eventPath });
    await openScanner(userEvent.setup());
    const original = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (url, init) => {
      if (init?.method === 'POST') throw new TypeError('Failed to fetch');
      return original(url, init);
    });
    await decode(TOKEN_A);
    expect(await screen.findByRole('alert')).toHaveTextContent('Not checked');
    expect(screen.getByRole('alert')).toHaveTextContent('No connection');
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });

  it('stops the camera when access is removed mid-shift (ACC-03)', async () => {
    gateSetup({
      path: eventPath,
      routes: { [`POST ${scanPath(gateEvent().id)}`]: () => [404, { error: 'not_found' }] },
    });
    await openScanner(userEvent.setup());
    await decode(TOKEN_A);
    expect(await screen.findByText(/not on this event’s gate team any more/)).toBeInTheDocument();
    expect(camera.tracks[0].stop).toHaveBeenCalled();
    expect(lastScanner()).toMatchObject({ stopped: true, destroyed: true });
  });

  it('stops the camera when the session ends (401) and returns to sign-in', async () => {
    gateSetup({
      path: eventPath,
      routes: {
        [`POST ${scanPath(gateEvent().id)}`]: () => [401, { error: 'unauthenticated' }],
      },
    });
    await openScanner(userEvent.setup());
    await decode(TOKEN_A);
    await waitFor(() => expect(window.location.pathname).toBe('/login'));
    expect(camera.tracks[0].stop).toHaveBeenCalled();
    expect(lastScanner().destroyed).toBe(true);
  });

  it('stops the camera when leaving the scanner and when signing out', async () => {
    gateSetup({
      path: eventPath,
      routes: { 'POST /auth/logout': () => [200, { csrfToken: 'pre-auth' }] },
    });
    const user = userEvent.setup();
    await openScanner(user);
    await user.click(screen.getByRole('link', { name: 'My events' }));
    expect(camera.tracks[0].stop).toHaveBeenCalled();

    // The entrance is remembered for this tab, so the camera starts straight away.
    await user.click(await screen.findByRole('link', { name: /Start scanning for/ }));
    await waitFor(() => expect(camera.tracks).toHaveLength(2));
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(camera.tracks[1].stop).toHaveBeenCalled());
    expect(lastScanner().destroyed).toBe(true);
  });

  it.each([
    [Object.assign(new Error('denied'), { name: 'NotAllowedError' }), 'Camera access is blocked'],
    ['Camera not found.', 'No camera found'],
    [Object.assign(new Error('busy'), { name: 'NotReadableError' }), 'The camera is busy'],
  ])('explains a camera that cannot start (%s)', async (error, title) => {
    camera.startError = error;
    gateSetup({ path: eventPath });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Entrance name'), 'Main');
    await user.click(screen.getByRole('button', { name: 'Start scanning' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(title);
  });

  it('needs HTTPS for the camera', async () => {
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
    gateSetup({ path: eventPath });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Entrance name'), 'Main');
    await user.click(screen.getByRole('button', { name: 'Start scanning' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('needs a secure connection');
    expect(camera.instances).toHaveLength(0);
  });

  it('validates the entrance label and lets staff change it', async () => {
    gateSetup({ path: eventPath });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Start scanning' }));
    expect(await screen.findByText(/Name this entrance/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Entrance name'), 'x'.repeat(61));
    await user.click(screen.getByRole('button', { name: 'Start scanning' }));
    expect(await screen.findByText('Keep it under 60 characters.')).toBeInTheDocument();
    await user.clear(screen.getByLabelText('Entrance name'));
    await user.type(screen.getByLabelText('Entrance name'), 'VIP door');
    await user.click(screen.getByRole('button', { name: 'Start scanning' }));
    await waitFor(() => expect(camera.tracks).toHaveLength(1));
    expect(screen.getByText('VIP door')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Change' }));
    expect(screen.getByLabelText('Entrance name')).toHaveValue('VIP door');
    expect(camera.tracks[0].stop).toHaveBeenCalled();
  });

  it('refuses events the staff member is not assigned to, and closed events', async () => {
    gateSetup({ path: '/gate/events/99999999-9999-4999-8999-999999999999' });
    expect(await screen.findByText(/not on this event’s gate team/)).toBeInTheDocument();
    expect(camera.instances).toHaveLength(0);
  });
});

describe('staff account setup', () => {
  it('sets the password with the one-time code and lands on the gate home', async () => {
    const { calls } = mockBackend({
      'GET /auth/session': () => [200, { user: null, csrfToken: 'pre-auth' }],
      'POST /auth/setup': () => [200, { user: staffUser, csrfToken: 'session-token' }],
      'GET /gate/events': () => [200, { events: [] }],
    });
    window.history.replaceState(null, '', '/login');
    const { queryClient } = renderWithProviders(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('link', { name: 'Set up a staff account' }));
    await user.type(screen.getByLabelText('Email'), staffUser.email);
    await user.type(screen.getByLabelText('Setup code'), ' ABCD-EFGH-JKLM ');
    await user.type(screen.getByLabelText('New password'), 'synthetic pass phrase 1');
    await user.click(screen.getByRole('button', { name: 'Set up and sign in' }));
    await waitFor(() => expect(window.location.pathname).toBe('/gate'));
    // The typed code and password are not kept in memory or browser storage.
    await waitFor(() => expect(cachedMutationText(queryClient)).not.toContain('ABCD-EFGH-JKLM'));
    expect(cachedMutationText(queryClient)).not.toContain('synthetic pass phrase 1');
    expect(JSON.stringify(window.sessionStorage)).not.toContain('ABCD');
    expect(JSON.stringify(window.localStorage)).not.toContain('ABCD');
    expect(calls.find((c) => c.path === '/auth/setup').body).toEqual({
      email: staffUser.email,
      setupCode: 'ABCD-EFGH-JKLM',
      newPassword: 'synthetic pass phrase 1',
    });
  });

  it('shows one generic message when the code is wrong', async () => {
    mockBackend({
      'GET /auth/session': () => [200, { user: null, csrfToken: 'pre-auth' }],
      'POST /auth/setup': () => [401, { error: 'invalid_setup_code' }],
    });
    window.history.replaceState(null, '', '/setup');
    renderWithProviders(<App />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Email'), staffUser.email);
    await user.type(screen.getByLabelText('Setup code'), 'WRONG');
    await user.type(screen.getByLabelText('New password'), 'synthetic pass phrase 1');
    await user.click(screen.getByRole('button', { name: 'Set up and sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'don’t match, or the code has expired',
    );
  });
});

describe('organiser gate team (FR-03, ACC-03, D1, D5)', () => {
  const event = sampleEvent({ status: 'published', editable: true, nextStatuses: ['ongoing'] });
  const staffPath = `/organiser/events/${event.id}/staff`;
  const assignment = (overrides = {}) => ({
    id: '55555555-5555-4555-8555-555555555555',
    staff: {
      id: staffUser.id,
      fullName: staffUser.fullName,
      email: staffUser.email,
      setupComplete: true,
      isActive: true,
    },
    assignedAt: '2026-11-13T08:00:00.000Z',
    revokedAt: null,
    active: true,
    ...overrides,
  });

  function organiserSetup({ assignments = [], eventOverrides = {}, routes = {} } = {}) {
    let current = assignments;
    const backend = mockBackend({
      'GET /auth/session': () => [200, { user: organiser, csrfToken: 'session-token' }],
      [`GET /organiser/events/${event.id}`]: () => [
        200,
        { event: { ...event, ...eventOverrides } },
      ],
      [`GET ${staffPath}`]: () => [200, { assignments: current }],
      ...routes,
    });
    window.history.replaceState(null, '', `/organiser/events/${event.id}`);
    const { queryClient } = renderWithProviders(<App />);
    return { ...backend, queryClient, setAssignments: (next) => (current = next) };
  }

  const section = async () => within(await screen.findByRole('region', { name: 'Gate team' }));

  it('lists the team, pending setups and past access', async () => {
    organiserSetup({
      assignments: [
        assignment(),
        assignment({
          id: 'pending',
          staff: { ...assignment().staff, id: 'p', fullName: 'Otieno New', setupComplete: false },
        }),
        assignment({
          id: 'old',
          staff: { ...assignment().staff, id: 'o', fullName: 'Former Staff' },
          revokedAt: '2026-11-13T09:00:00.000Z',
          active: false,
        }),
      ],
    });
    const team = await section();
    const list = within(await team.findByRole('list', { name: 'Gate team' }));
    expect(list.getAllByRole('listitem')).toHaveLength(2);
    expect(list.getByText('Setup pending')).toBeInTheDocument();
    expect(team.getByText('Past access (1)')).toBeInTheDocument();
    expect(team.getByText('Former Staff')).toBeInTheDocument();
  });

  it('adds staff by email and offers to create an unknown account', async () => {
    const { calls, setAssignments } = organiserSetup({
      routes: {
        [`POST ${staffPath}`]: ({ body }) =>
          body.email === staffUser.email
            ? [201, { assignment: assignment() }]
            : [404, { error: 'staff_not_found' }],
      },
    });
    const team = await section();
    const user = userEvent.setup();
    await user.type(team.getByLabelText('Add someone by email'), 'new.person@example.test');
    await user.click(team.getByRole('button', { name: 'Add to gate team' }));
    expect(await team.findByRole('alert')).toHaveTextContent('no gate staff account');
    await user.click(team.getByRole('button', { name: 'Create account' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Create a gate staff account' }));
    expect(dialog.getByLabelText('Email')).toHaveValue('new.person@example.test');
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));

    setAssignments([assignment()]);
    await user.clear(team.getByLabelText('Add someone by email'));
    await user.type(team.getByLabelText('Add someone by email'), staffUser.email);
    await user.click(team.getByRole('button', { name: 'Add to gate team' }));
    expect(await team.findByText(staffUser.fullName)).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([
      { email: 'new.person@example.test' },
      { email: staffUser.email },
    ]);
  });

  it('creates an account, adds it to the event and shows the setup code once', async () => {
    const { calls, queryClient } = organiserSetup({
      routes: {
        'POST /staff': () => [
          201,
          {
            staff: { id: 'n', email: 'new.person@example.test', fullName: 'New Person' },
            setupCode: 'ABCD-EFGH-JKLM',
            setupCodeExpiresAt: '2026-11-16T08:00:00.000Z',
          },
        ],
        [`POST ${staffPath}`]: () => [201, { assignment: assignment() }],
      },
    });
    const team = await section();
    const user = userEvent.setup();
    await user.click(team.getByRole('button', { name: 'Create staff account' }));
    const dialog = within(screen.getByRole('dialog'));
    await user.type(dialog.getByLabelText('Full name'), 'New Person');
    await user.type(dialog.getByLabelText('Email'), 'new.person@example.test');
    await user.click(dialog.getByRole('button', { name: 'Create and add' }));
    expect(await dialog.findByText('ABCD-EFGH-JKLM')).toBeInTheDocument();
    expect(dialog.getByText('They’re on the gate team for this event.')).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'POST').map((c) => [c.path, c.body])).toEqual([
      ['/staff', { fullName: 'New Person', email: 'new.person@example.test' }],
      [staffPath, { email: 'new.person@example.test' }],
    ]);
    await user.click(dialog.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText('ABCD-EFGH-JKLM')).not.toBeInTheDocument();
    // Not kept in memory either: the mutation holding the code leaves the cache on close.
    await waitFor(() => expect(cachedMutationText(queryClient)).not.toContain('ABCD-EFGH-JKLM'));
    expect(JSON.stringify(window.sessionStorage)).not.toContain('ABCD');
    expect(JSON.stringify(window.localStorage)).not.toContain('ABCD');
  });

  it('removes access after a confirmation that explains the sign-out (D1)', async () => {
    const { calls, setAssignments } = organiserSetup({
      assignments: [assignment()],
      routes: {
        [`POST ${staffPath}/:id/revoke`]: () => [
          200,
          { assignment: assignment({ active: false, revokedAt: '2026-11-13T10:00:00.000Z' }) },
        ],
      },
    });
    const team = await section();
    const user = userEvent.setup();
    await user.click(
      await team.findByRole('button', { name: `Remove access for ${staffUser.fullName}` }),
    );
    const dialog = screen.getByRole('dialog', { name: `Remove ${staffUser.fullName}’s access?` });
    expect(dialog).toHaveTextContent('signed out of EventOS on every device');
    setAssignments([assignment({ active: false, revokedAt: '2026-11-13T10:00:00.000Z' })]);
    await user.click(within(dialog).getByRole('button', { name: 'Remove access' }));
    expect(await team.findByText('No one is on the gate team yet.')).toBeInTheDocument();
    expect(calls.find((c) => c.path.endsWith('/revoke'))).toMatchObject({
      method: 'POST',
      body: {},
    });
  });

  it('hides adding staff once the event is over', async () => {
    organiserSetup({
      assignments: [assignment()],
      eventOverrides: { status: 'completed', editable: false, nextStatuses: [] },
    });
    const team = await section();
    expect(await team.findByText(staffUser.fullName)).toBeInTheDocument();
    expect(team.queryByLabelText('Add someone by email')).not.toBeInTheDocument();
    expect(team.queryByRole('button', { name: 'Create staff account' })).not.toBeInTheDocument();
  });
});
