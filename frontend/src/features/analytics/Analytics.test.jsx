// Stage 12 organiser analytics pages, with a fake backend (FR-11 to FR-13, TC-05, D3, D4,
// D7, D8, AN-06). All data is synthetic.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { nairobiDay, shouldPoll } from './format.js';
import App from '@/App.jsx';
import { mockBackend, organiser, renderWithProviders, sampleEvent } from '@/test/render.jsx';

const event = sampleEvent({ status: 'published', editable: true, nextStatuses: ['ongoing'] });
const analyticsPath = `/organiser/events/${event.id}/analytics`;

const point = (start, end, count, byEntrance) => ({ start, end, count, byEntrance });

const sampleReport = (overrides = {}) => ({
  event: {
    id: event.id,
    title: event.title,
    venue: event.venue,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    capacity: 40,
    status: 'published',
    isSynthetic: true,
    ...overrides.event,
  },
  tickets: {
    valid: 6,
    sold: 2,
    free: 1,
    complimentary: 3,
    cancelled: 1,
    heldInCheckout: 1,
    capacityUsed: 0.15,
  },
  revenue: { grossKes: 2000, paidOrders: 1, complimentaryValueKes: 10500 },
  ticketTypes: [
    {
      id: 'tt-vip',
      name: 'VIP',
      priceKes: 5000,
      isPublic: true,
      quantityTotal: 5,
      valid: 2,
      sold: 0,
      free: 0,
      complimentary: 2,
      cancelled: 0,
      heldInCheckout: 0,
      remaining: 3,
      checkedIn: 1,
      revenueKes: 0,
      paidOrders: 0,
      complimentaryValueKes: 10000,
    },
    {
      id: 'tt-general',
      name: 'General',
      priceKes: 1000,
      isPublic: true,
      quantityTotal: 10,
      valid: 2,
      sold: 2,
      free: 0,
      complimentary: 0,
      cancelled: 0,
      heldInCheckout: 1,
      remaining: 7,
      checkedIn: 1,
      revenueKes: 2000,
      paidOrders: 1,
      complimentaryValueKes: 0,
    },
  ],
  attendance: {
    checkedIn: 3,
    notCheckedIn: 3,
    attendanceRate: 0.5,
    noShowRate: null,
    final: false,
    byKind: {
      paid: { valid: 2, checkedIn: 1, attendanceRate: 0.5 },
      free: { valid: 1, checkedIn: 1, attendanceRate: 1 },
      complimentary: { valid: 3, checkedIn: 1, attendanceRate: 0.3333 },
    },
    ...overrides.attendance,
  },
  arrivals: {
    intervalMinutes: 15,
    firstCheckInAt: '2030-03-14T15:02:00.000Z',
    lastCheckInAt: '2030-03-14T15:31:00.000Z',
    sparse: false,
    series: [
      point('2030-03-14T15:00:00.000Z', '2030-03-14T15:15:00.000Z', 2, [1, 1]),
      point('2030-03-14T15:15:00.000Z', '2030-03-14T15:30:00.000Z', 0, [0, 0]),
      point('2030-03-14T15:30:00.000Z', '2030-03-14T15:45:00.000Z', 1, [1, 0]),
    ],
    peak: {
      start: '2030-03-14T15:00:00.000Z',
      end: '2030-03-14T15:15:00.000Z',
      count: 2,
      tie: false,
    },
    peakHour: {
      start: '2030-03-14T15:00:00.000Z',
      end: '2030-03-14T16:00:00.000Z',
      count: 3,
      tie: false,
    },
    ...overrides.arrivals,
  },
  entrances: overrides.entrances ?? [
    {
      label: 'Main gate',
      total: 2,
      share: 0.6667,
      peak: {
        start: '2030-03-14T15:00:00.000Z',
        end: '2030-03-14T15:15:00.000Z',
        count: 1,
        tie: true,
      },
    },
    {
      label: 'Side gate',
      total: 1,
      share: 0.3333,
      peak: {
        start: '2030-03-14T15:00:00.000Z',
        end: '2030-03-14T15:15:00.000Z',
        count: 1,
        tie: false,
      },
    },
  ],
  rejectedScans: overrides.rejectedScans ?? {
    total: 2,
    byOutcome: [
      { outcome: 'already_used', count: 1 },
      { outcome: 'invalid_token', count: 1 },
    ],
  },
});

const GENERATED_AT = '2030-03-14T15:32:00.000Z';

function setup({ report = sampleReport(), status = 200, routes = {} } = {}) {
  const backend = mockBackend({
    'GET /auth/session': () => [200, { user: organiser, csrfToken: 'session-token' }],
    [`GET ${analyticsPath}?interval=15`]: () =>
      status === 200
        ? [200, { report, generatedAt: GENERATED_AT }]
        : [status, { error: status === 404 ? 'not_found' : 'internal_error' }],
    [`GET /organiser/events/${event.id}/refunds`]: () => [
      200,
      {
        refunds: [
          {
            id: 'r1',
            amountKes: 1000,
            phone: '2547****001',
            receipt: 'TSYNTH1',
            reason: 'duplicate_charge',
          },
        ],
      },
    ],
    ...routes,
  });
  window.history.replaceState(null, '', analyticsPath);
  renderWithProviders(<App />);
  return backend;
}

const region = async (name) => within(await screen.findByRole('region', { name }));

describe('event analytics page (FR-11, FR-12, FR-13, TC-05)', () => {
  it('shows the headline figures as text', async () => {
    setup();
    expect(await screen.findByRole('heading', { level: 1, name: event.title })).toBeInTheDocument();
    const summary = screen.getByText('Tickets issued').closest('dl');
    expect(within(summary).getByText('Tickets issued').nextElementSibling).toHaveTextContent(
      '62 paid · 1 free · 3 complimentary',
    );
    expect(within(summary).getByText('KES 2,000')).toBeInTheDocument();
    expect(within(summary).getByText('15%')).toBeInTheDocument();
    expect(within(summary).getByText('6 of 40 places')).toBeInTheDocument();
  });

  it('reports attendance from check-ins, with "not checked in yet" before completion (D4)', async () => {
    setup();
    const attendance = await region('Attendance');
    expect(attendance.getByText('Not checked in yet')).toBeInTheDocument();
    expect(attendance.queryByText('No-shows')).not.toBeInTheDocument();
    expect(
      attendance.getByText(/no-show rate appears once you mark the event as completed/),
    ).toBeInTheDocument();
    const table = attendance.getByRole('table', { name: 'Attendance by ticket kind' });
    const complimentary = within(table)
      .getByRole('rowheader', { name: 'Complimentary' })
      .closest('tr');
    expect(complimentary).toHaveTextContent(/Complimentary\s*31\s*33\.3%/);
    expect(attendance.getByText(/1 cancelled ticket isn’t counted/)).toBeInTheDocument();
  });

  it('shows the no-show rate once the event is completed', async () => {
    setup({
      report: sampleReport({
        event: { status: 'completed' },
        attendance: { final: true, noShowRate: 0.5 },
      }),
    });
    const attendance = await region('Attendance');
    expect(attendance.getByText('No-shows').nextElementSibling).toHaveTextContent('350%');
    expect(attendance.queryByText(/no-show rate appears/)).not.toBeInTheDocument();
  });

  it('shows arrivals, the peak, entrance load and rejected scans', async () => {
    setup();
    const arrivals = await region('Arrivals');
    expect(arrivals.getByText('Busiest interval').nextElementSibling).toHaveTextContent(
      '18:00–18:152 check-ins',
    );
    expect(arrivals.getByText('Peak hour').nextElementSibling).toHaveTextContent('18:00–19:00');
    const table = arrivals.getByRole('table', { name: 'Check-ins by interval' });
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    expect(within(table).getByRole('columnheader', { name: 'Side gate' })).toBeInTheDocument();

    const entrances = await region('Entrance load');
    expect(entrances.getByRole('rowheader', { name: 'Main gate' }).closest('tr')).toHaveTextContent(
      '66.7%',
    );
    expect(entrances.getByText(/Turned away at the gate: 2 scans/)).toBeInTheDocument();
    expect(entrances.getByText(/Already used:/)).toBeInTheDocument();
  });

  it('loads the charts on demand, each with a text summary and a data table (DEF-07)', async () => {
    setup();
    const arrivalsChart = await screen.findByRole('img', { name: /check-ins per interval/ });
    expect(arrivalsChart).toHaveAccessibleName(
      'Bar chart of check-ins per interval. Busiest: 18:00–18:15, with 2. Full figures are in the table below.',
    );
    expect(
      await screen.findByRole('img', {
        name: 'Bar chart of check-ins by entrance: Main gate, 2; Side gate, 1.',
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Check-ins by interval' })).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Check-ins by entrance' })).toBeInTheDocument();
  });

  it('keeps revenue, complimentary value and refunds due apart (D4)', async () => {
    setup();
    const sales = await region('Sales by ticket type');
    expect(sales.getByText(/1 more ticket is being held while attendees pay/)).toBeInTheDocument();
    expect(sales.getByRole('rowheader', { name: 'General' }).closest('tr')).toHaveTextContent(
      'KES 2,000',
    );

    const revenue = await region('Revenue');
    expect(revenue.getByText('Complimentary value').nextElementSibling).toHaveTextContent(
      'KES 10,500',
    );
    expect(await revenue.findByText('1 payment')).toBeInTheDocument();
    expect(revenue.getByText('Refunds due').nextElementSibling).toHaveTextContent('KES 1,000');
    // Only totals: never phone numbers or receipts on this page.
    expect(document.body).not.toHaveTextContent('2547****001');
    expect(document.body).not.toHaveTextContent('TSYNTH1');
  });

  it('labels synthetic data (AN-06)', async () => {
    setup();
    await screen.findByRole('heading', { level: 1 });
    expect(screen.getAllByText('Synthetic data').length).toBeGreaterThan(0);
    expect(screen.getByText(/This is test data, not a real event/)).toBeInTheDocument();
  });

  it('asks the server for a different interval (D7)', async () => {
    const report60 = sampleReport({ arrivals: { intervalMinutes: 60 } });
    const { calls } = setup({
      routes: {
        [`GET ${analyticsPath}?interval=60`]: () => [
          200,
          { report: report60, generatedAt: GENERATED_AT },
        ],
      },
    });
    const user = userEvent.setup();
    await user.selectOptions(await screen.findByLabelText('Interval'), '1 hour');
    await waitFor(() =>
      expect(calls.some((c) => c.path === `${analyticsPath}?interval=60`)).toBe(true),
    );
    expect(
      await screen.findByText('Check-ins per 1 hour, in East Africa Time.'),
    ).toBeInTheDocument();
  });

  it('explains when nobody has checked in and there are no ticket types', async () => {
    setup({
      report: sampleReport({
        arrivals: {
          series: [],
          peak: null,
          peakHour: null,
          firstCheckInAt: null,
          lastCheckInAt: null,
        },
        attendance: { checkedIn: 0, notCheckedIn: 0, attendanceRate: null },
        entrances: [],
        rejectedScans: { total: 0, byOutcome: [] },
      }),
    });
    expect(await screen.findByText(/No check-ins yet/)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Entrance load' })).not.toBeInTheDocument();
  });

  it('shows a not-found message for an event the organiser cannot see', async () => {
    setup({ status: 404 });
    expect(await screen.findByText('Event not found')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('offers to try again after a server error', async () => {
    setup({ status: 500 });
    expect(await screen.findByText('We couldn’t load these analytics')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('refreshes every 3 seconds while the event is ongoing (D8)', async () => {
    const { calls } = setup({ report: sampleReport({ event: { status: 'ongoing' } }) });
    await screen.findByText('Updates every few seconds while the event is live.', { exact: false });
    const count = () => calls.filter((c) => c.path === `${analyticsPath}?interval=15`).length;
    expect(count()).toBe(1);
    await waitFor(() => expect(count()).toBeGreaterThanOrEqual(2), { timeout: 4500 });
  });
});

describe('polling rule (D8)', () => {
  const at = (iso) => new Date(iso);

  it('polls ongoing events, and published events on their day in Nairobi', () => {
    expect(
      shouldPoll(
        { status: 'ongoing', startsAt: '2030-03-20T15:00:00Z' },
        at('2030-03-14T10:00:00Z'),
      ),
    ).toBe(true);
    expect(
      shouldPoll(
        { status: 'published', startsAt: '2030-03-14T15:00:00Z' },
        at('2030-03-14T06:00:00Z'),
      ),
    ).toBe(true);
    expect(
      shouldPoll(
        { status: 'published', startsAt: '2030-03-15T15:00:00Z' },
        at('2030-03-14T06:00:00Z'),
      ),
    ).toBe(false);
    for (const status of ['draft', 'completed', 'cancelled']) {
      expect(
        shouldPoll({ status, startsAt: '2030-03-14T15:00:00Z' }, at('2030-03-14T15:00:00Z')),
      ).toBe(false);
    }
    expect(shouldPoll(undefined)).toBe(false);
  });

  it('uses the Nairobi calendar day, not UTC', () => {
    // 00:30 on 15 March in Nairobi is 21:30 on 14 March in UTC.
    const event = { status: 'published', startsAt: '2030-03-14T21:30:00Z' };
    expect(nairobiDay(event.startsAt)).toBe('2030-03-15');
    expect(shouldPoll(event, at('2030-03-14T20:00:00Z'))).toBe(false); // 23:00 on the 14th
    expect(shouldPoll(event, at('2030-03-14T21:05:00Z'))).toBe(true); // 00:05 on the 15th
  });
});

const overviewEvent = (overrides = {}) => ({
  id: event.id,
  title: 'Synthetic Rooftop Sessions',
  venue: 'Test Venue',
  startsAt: '2030-03-14T15:00:00.000Z',
  endsAt: null,
  capacity: 40,
  status: 'completed',
  isSynthetic: true,
  tickets: { valid: 4, sold: 2, free: 1, complimentary: 1, cancelled: 0 },
  capacityUsed: 0.1,
  checkedIn: 3,
  notCheckedIn: 1,
  attendanceRate: 0.75,
  noShowRate: 0.25,
  final: true,
  grossKes: 2000,
  complimentaryValueKes: 500,
  ...overrides,
});

const totals = (overrides = {}) => ({
  events: 0,
  completedEvents: 0,
  cancelledEvents: 0,
  validTickets: 0,
  soldTickets: 0,
  freeTickets: 0,
  complimentaryTickets: 0,
  checkedIn: 0,
  grossKes: 0,
  complimentaryValueKes: 0,
  averageAttendanceRate: null,
  averageNoShowRate: null,
  ...overrides,
});

function setupOverview(events) {
  const overview = {
    events,
    totals: {
      real: totals(),
      synthetic: totals({
        events: events.length,
        completedEvents: 1,
        validTickets: 4,
        soldTickets: 2,
        freeTickets: 1,
        complimentaryTickets: 1,
        checkedIn: 3,
        grossKes: 2000,
        complimentaryValueKes: 500,
        averageAttendanceRate: 0.75,
        averageNoShowRate: 0.25,
      }),
    },
    truncated: false,
  };
  const backend = mockBackend({
    'GET /auth/session': () => [200, { user: organiser, csrfToken: 'session-token' }],
    'GET /organiser/analytics': () => [200, { overview, range: { from: null, to: null } }],
    'GET /organiser/analytics?from=2030-03-01&to=2030-03-31': () => [
      200,
      { overview: { ...overview, events: [] }, range: { from: '2030-03-01', to: '2030-03-31' } },
    ],
  });
  window.history.replaceState(null, '', '/organiser/analytics');
  renderWithProviders(<App />);
  return backend;
}

describe('analytics overview (FR-13, FR-14, AN-06)', () => {
  it('lists events with their measured figures and labels synthetic totals separately', async () => {
    setupOverview([
      overviewEvent(),
      overviewEvent({
        id: 'e2',
        title: 'Synthetic Upcoming',
        status: 'published',
        final: false,
        noShowRate: null,
      }),
    ]);
    expect(await screen.findByRole('heading', { level: 1, name: 'Analytics' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Analytics', current: 'page' })).toBeInTheDocument();

    const synthetic = await region('Synthetic test events');
    expect(synthetic.getByText('Average attendance').nextElementSibling).toHaveTextContent('75%');

    const table = screen.getByRole('table', { name: 'Your events' });
    const completed = within(table).getByRole('link', { name: 'Synthetic Rooftop Sessions' });
    expect(completed).toHaveAttribute('href', `/organiser/events/${event.id}/analytics`);
    expect(completed.closest('tr')).toHaveTextContent('25%');
    expect(
      within(table).getByRole('link', { name: 'Synthetic Upcoming' }).closest('tr'),
    ).toHaveTextContent('After the event');
  });

  it('filters by date and explains an empty result', async () => {
    const { calls } = setupOverview([overviewEvent()]);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('From'), '2030-03-01');
    await user.type(screen.getByLabelText('To'), '2030-03-31');
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText(/No events to show for these dates/)).toBeInTheDocument();
    expect(calls.map((c) => c.path)).toContain(
      '/organiser/analytics?from=2030-03-01&to=2030-03-31',
    );
  });

  it('refuses an end date before the start date without asking the server', async () => {
    const { calls } = setupOverview([overviewEvent()]);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('From'), '2030-03-31');
    await user.type(screen.getByLabelText('To'), '2030-03-01');
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(
      await screen.findByText('The end date can’t be before the start date.'),
    ).toBeInTheDocument();
    expect(calls.filter((c) => c.path.startsWith('/organiser/analytics?'))).toEqual([]);
  });
});
