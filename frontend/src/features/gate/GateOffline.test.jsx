// D-01 regression tests (validation report, 2026-11-15): with the DEVICE offline, gate actions
// must fail at once with the connection message and must never be sent later on
// reconnection; staff retry deliberately (online-only check-in, QR-07). The device's offline
// state is simulated through TanStack's onlineManager, exactly as a browser "offline" event
// sets it, and every request made while offline fails as fetch does with no network.
// All data is synthetic.
import { onlineManager } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '@/App.jsx';
import { mockBackend, renderWithProviders } from '@/test/render.jsx';

const camera = vi.hoisted(() => ({ instances: [] }));
vi.mock('qr-scanner', () => ({
  default: class FakeQrScanner {
    constructor(video, onDecode) {
      this.video = video;
      this.onDecode = onDecode;
      camera.instances.push(this);
    }
    async start() {
      this.video.srcObject = { getTracks: () => [{ stop: vi.fn() }] };
    }
    stop() {}
    destroy() {}
  },
}));

const EVENT_ID = '99999999-9999-4999-8999-999999999999';
const TOKEN = 'tok_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const OFFLINE_MESSAGE = 'We couldn’t reach EventOS. Check your connection and try again.';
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
  gateSalesEnabled: false,
  stock: [],
  me: {
    admitted: 0,
    admittedByLookup: 0,
    shareOfAdmissions: 0,
    cash: { tickets: 0, amountKes: 0 },
    mpesa: { tickets: 0, amountKes: 0 },
  },
  totalAdmitted: 0,
};
const found = {
  ticketId: 'tk1',
  holder: 'Achieng O.',
  phone: '•••• 111',
  ticketTypeName: 'Regular',
  status: 'valid',
  checkedIn: null,
  eligible: true,
  reason: null,
};
const LOOKUP = `/gate/events/${EVENT_ID}/lookup?phone=0712345111`;
const ADMIT = `/gate/events/${EVENT_ID}/lookup/tk1/admit`;
const SCANS = `/gate/events/${EVENT_ID}/scans`;

// The fake network: while `offline` is true every request fails like fetch with no network.
let offline = false;
function goOffline() {
  offline = true;
  act(() => onlineManager.setOnline(false));
}
function goOnline() {
  offline = false;
  act(() => onlineManager.setOnline(true));
}

function openGate(routes) {
  window.sessionStorage.setItem(`eventos.entrance.${EVENT_ID}`, 'North gate');
  const backend = mockBackend({
    'GET /auth/session': () => [200, { user: staff, csrfToken: 'token' }],
    'GET /gate/events': () => [200, { events: [event] }],
    [`GET /gate/events/${EVENT_ID}/overview`]: () => [200, overview],
    [`GET /gate/events/${EVENT_ID}/entrance-load`]: () => [200, { load: null }],
    ...routes,
  });
  const online = backend.fetchMock.getMockImplementation();
  backend.fetchMock.mockImplementation(async (url, init) => {
    if (offline) throw new TypeError('Failed to fetch');
    return online(url, init);
  });
  window.history.replaceState(null, '', `/gate/events/${EVENT_ID}`);
  renderWithProviders(<App />);
  return backend;
}

const posts = (calls, path) => calls.filter((c) => c.method === 'POST' && c.path === path);
// Long enough for anything paused to have been sent after reconnection.
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 300)));

beforeEach(() => {
  offline = false;
  camera.instances.length = 0;
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getUserMedia: vi.fn() },
    configurable: true,
  });
  window.sessionStorage.clear();
});
afterEach(() => {
  offline = false;
  onlineManager.setOnline(true);
});

describe('gate actions with the device offline (D-01, QR-07)', () => {
  it('fails an offline Find at once with the connection message, then finds on a deliberate retry', async () => {
    const { calls } = openGate({ [`GET ${LOOKUP}`]: () => [200, { results: [found] }] });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Look up' }));
    await user.type(screen.getByLabelText('Phone number'), '0712345111');
    goOffline();
    await user.click(screen.getByRole('button', { name: 'Find' }));
    expect(await screen.findByText(OFFLINE_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Tickets found' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Find' })).toBeEnabled();

    // Reconnection alone sends nothing.
    const before = calls.filter((c) => c.path === LOOKUP).length;
    goOnline();
    await settle();
    expect(calls.filter((c) => c.path === LOOKUP)).toHaveLength(before);
    expect(screen.queryByRole('list', { name: 'Tickets found' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Find' }));
    expect(await screen.findByRole('list', { name: 'Tickets found' })).toBeInTheDocument();
  });

  it('fails an offline Admit at once, never sends it on reconnection, and admits only on a deliberate retry', async () => {
    let admits = 0;
    const { calls } = openGate({
      [`GET ${LOOKUP}`]: () => [200, { results: [found] }],
      [`POST ${ADMIT}`]: () => {
        admits += 1;
        return [200, { scan: { result: 'accepted', ticketTypeName: 'Regular' } }];
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Look up' }));
    await user.type(screen.getByLabelText('Phone number'), '0712345111');
    await user.click(screen.getByRole('button', { name: 'Find' }));
    const list = await screen.findByRole('list', { name: 'Tickets found' });

    goOffline();
    await user.click(within(list).getByRole('button', { name: 'Admit' }));
    expect(await screen.findByText(OFFLINE_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(admits).toBe(0); // the attempt never reached EventOS

    // The connection returns and nobody taps anything: nothing is sent.
    goOnline();
    await settle();
    expect(admits).toBe(0);
    expect(posts(calls, ADMIT)).toHaveLength(0);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    // A deliberate retry admits once.
    await user.click(within(list).getByRole('button', { name: 'Admit' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Admit');
    expect(admits).toBe(1);
    expect(posts(calls, ADMIT)).toHaveLength(1);
  });

  it('shows a second admission of the same ticket as already used (duplicate protection)', async () => {
    let admits = 0;
    openGate({
      [`GET ${LOOKUP}`]: () => [200, { results: [found] }],
      [`POST ${ADMIT}`]: () => {
        admits += 1;
        return admits === 1
          ? [200, { scan: { result: 'accepted', ticketTypeName: 'Regular' } }]
          : [
              200,
              {
                scan: {
                  result: 'already_used',
                  ticketTypeName: 'Regular',
                  firstCheckIn: { at: '2030-05-01T16:00:00.000Z', entranceLabel: 'North gate' },
                },
              },
            ];
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Look up' }));
    await user.type(screen.getByLabelText('Phone number'), '0712345111');
    await user.click(screen.getByRole('button', { name: 'Find' }));
    const list = await screen.findByRole('list', { name: 'Tickets found' });
    await user.click(within(list).getByRole('button', { name: 'Admit' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Admit');
    await user.click(within(list).getByRole('button', { name: 'Admit' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Already used'));
    expect(admits).toBe(2);
  });

  it('marks an offline QR scan “Not checked” and never sends it on reconnection', async () => {
    let scans = 0;
    const { calls } = openGate({
      [`POST ${SCANS}`]: () => {
        scans += 1;
        return [200, { scan: { result: 'accepted', ticketTypeName: 'VIP', checkedInAt: 'x' } }];
      },
    });
    const user = userEvent.setup();
    await waitFor(() => expect(camera.instances.length).toBeGreaterThan(0));
    goOffline();
    await act(() => camera.instances.at(-1).onDecode({ data: TOKEN }));
    const result = within(await screen.findByRole('region', { name: 'Scan result' }));
    expect(result.getByRole('alert')).toHaveTextContent('Not checked');
    expect(result.getByRole('alert')).toHaveTextContent('No connection');

    goOnline();
    await settle();
    expect(scans).toBe(0);
    expect(posts(calls, SCANS)).toHaveLength(0);

    // Scanning again after reconnecting is the deliberate retry.
    await user.click(screen.getByRole('button', { name: 'Scan next' }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 3_100))); // same-code cooldown (3 s)
    await act(() => camera.instances.at(-1).onDecode({ data: TOKEN }));
    await waitFor(() =>
      expect(
        within(screen.getByRole('region', { name: 'Scan result' })).getByRole('status'),
      ).toHaveTextContent('Admit'),
    );
    expect(scans).toBe(1);
  }, 15_000);
});
