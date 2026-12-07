// Stage 13: forecast and accuracy displays (AN-01, AN-04, AN-05, D1, D2, U4, U8). All data
// is synthetic test data.
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AnalyticsOverviewPage } from './AnalyticsOverviewPage.jsx';
import { ForecastSection } from './ForecastSection.jsx';
import { FORECAST } from '@/content/copy.js';
import { mockBackend, renderWithProviders } from '@/test/render.jsx';

const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const PATH = `/organiser/events/${EVENT_ID}/forecast`;

const forecast = (overrides = {}) => ({
  id: '33333333-3333-4333-8333-333333333333',
  generatedAt: '2030-03-10T09:00:00.000Z',
  modelVersion: 'baseline-rate-v1',
  method: 'baseline',
  training: { source: 'own_real', events: 4, excluded: { cancelled: 1 } },
  inputs: {
    validTickets: 100,
    paid: 80,
    free: 20,
    complimentary: 0,
    capacity: 200,
    weekend: false,
    evening: true,
  },
  expectedAttendance: 78,
  expectedRate: 0.78,
  expectedNoShowRate: 0.22,
  range: null,
  validation: { scheme: 'time_ordered_event_level', outOfSampleEvents: 1, chosen: 'baseline' },
  explanation: { kind: 'historical_rate', historicalRate: 0.78, events: 4 },
  warnings: ['range_unavailable'],
  ...overrides,
});

const view = (overrides = {}) => ({
  eligible: true,
  frozen: false,
  forecast: forecast(),
  comparison: null,
  available: true,
  ...overrides,
});

function setup(status, response) {
  const backend = mockBackend({
    // The API utility fetches a CSRF token before the first POST (the app loads it at start).
    'GET /auth/session': () => [200, { user: null, csrfToken: 'session-token' }],
    [`POST ${PATH}`]: () => response,
    [`GET ${PATH}`]: () => response,
  });
  renderWithProviders(<ForecastSection event={{ id: EVENT_ID, status }} />);
  return backend;
}

const section = async () => within(await screen.findByRole('region', { name: FORECAST.title }));

describe('expected attendance (AN-01, AN-05)', () => {
  it('opens a Published event with one generate request and labels the estimate', async () => {
    const { calls } = setup('published', [200, { ...view(), generation: 'current' }]);
    const s = await section();
    expect(await s.findByText('About 78')).toBeInTheDocument();
    expect(s.getByText(FORECAST.estimate)).toBeInTheDocument();
    expect(
      s.getByText(/of 100 tickets issued so far · about 22% may not come/),
    ).toBeInTheDocument();
    expect(s.getByText(FORECAST.noRange)).toBeInTheDocument();
    expect(
      s.getByText(
        /Historical average, trained on your 4 completed events\. Not used: 1 \(cancelled\)\./,
      ),
    ).toBeInTheDocument();
    expect(s.getByText('Your 4 completed events averaged 78% turnout.')).toBeInTheDocument();
    expect(s.getByText(/This is an estimate, not a guarantee\./)).toBeInTheDocument();
    // Exactly one forecast request: a generate (POST) with an empty body; never polled.
    expect(calls.filter((c) => c.path === PATH)).toEqual([
      expect.objectContaining({ method: 'POST', path: PATH, body: {} }),
    ]);
  });

  it('shows a range and the biggest effects for a regression forecast', async () => {
    setup('published', [
      200,
      view({
        forecast: forecast({
          method: 'ridge',
          modelVersion: 'ridge-v1',
          training: { source: 'own_real', events: 25, excluded: {} },
          range: { level: 0.8, low: 70, high: 85 },
          explanation: {
            kind: 'regression',
            effects: [
              { input: 'weekend', label: 'Weekend event', effect: 0.042 },
              { input: 'share_free', label: 'Share of free tickets', effect: -0.031 },
              { input: 'evening', label: 'Evening start', effect: 0.001 },
            ],
          },
          warnings: [],
        }),
      }),
    ]);
    const s = await section();
    expect(await s.findByText('Likely between 70 and 85 people (80% range).')).toBeInTheDocument();
    expect(
      s.getByText(/Ridge regression, trained on your 25 completed events/),
    ).toBeInTheDocument();
    expect(
      s.getByText('Weekend event: raises the expected turnout by 4.2 points'),
    ).toBeInTheDocument();
    expect(
      s.getByText('Share of free tickets: lowers the expected turnout by 3.1 points'),
    ).toBeInTheDocument();
    expect(s.queryByText(/Evening start/)).not.toBeInTheDocument(); // negligible effects hidden
  });

  it('labels the simulated-data fallback exactly, with no range (D2)', async () => {
    setup('published', [
      200,
      view({
        forecast: forecast({
          method: 'synthetic_prior',
          modelVersion: 'prior-synthetic-v1',
          training: { source: 'synthetic_prior', events: 600, excluded: {} },
          explanation: { kind: 'regression', effects: [] },
          warnings: ['insufficient_history'],
        }),
      }),
    ]);
    const s = await section();
    expect(
      await s.findByText('Indicative estimate — based on simulated data, not your event history'),
    ).toBeInTheDocument();
    expect(
      s.getByText(/Simulated-data model, trained on 600 simulated events/),
    ).toBeInTheDocument();
    expect(s.getByText(FORECAST.noRange)).toBeInTheDocument();
  });

  it.each([
    [
      'the service is not configured',
      [200, view({ forecast: null, available: false, generation: 'unavailable' })],
    ],
    ['the request fails', [500, { error: 'internal_error' }]],
  ])('says forecasts are unavailable when %s', async (_, response) => {
    setup('published', response);
    expect(await (await section()).findByText(FORECAST.unavailable)).toBeInTheDocument();
  });

  it('explains that synthetic test events never get a range (real history only)', async () => {
    mockBackend({
      'GET /auth/session': () => [200, { user: null, csrfToken: 'session-token' }],
      [`POST ${PATH}`]: () => [200, view()],
    });
    renderWithProviders(
      <ForecastSection event={{ id: EVENT_ID, status: 'published', isSynthetic: true }} />,
    );
    const s = await section();
    expect(await s.findByText(FORECAST.noRangeSynthetic)).toBeInTheDocument();
    expect(s.queryByText(FORECAST.noRange)).not.toBeInTheDocument();
  });

  it('explains when a newer forecast is waiting for the one-minute limit (U4)', async () => {
    setup('published', [200, { ...view(), generation: 'throttled' }]);
    expect(await (await section()).findByText(FORECAST.throttled)).toBeInTheDocument();
  });

  it('only reads (never generates) once check-in has started, and says it is frozen', async () => {
    const { calls } = setup('ongoing', [200, view({ eligible: false, frozen: true })]);
    expect(await (await section()).findByText(FORECAST.frozen)).toBeInTheDocument();
    expect(calls.map((c) => c.method)).toEqual(['GET']);
  });

  it('does not ask for a forecast for a draft event', async () => {
    const { calls } = setup('draft', [200, view()]);
    expect(await (await section()).findByText(FORECAST.notPublished)).toBeInTheDocument();
    expect(calls).toEqual([]);
  });
});

describe('forecast vs actual (AN-04, U8)', () => {
  it('compares the frozen forecast with actual check-ins', async () => {
    setup('completed', [
      200,
      view({
        eligible: false,
        frozen: true,
        comparison: {
          id: 'c1',
          forecastReportId: '33333333-3333-4333-8333-333333333333',
          forecastGeneratedAt: '2030-03-10T09:00:00.000Z',
          forecast: {
            expectedAttendance: 78,
            range: null,
            method: 'baseline',
            modelVersion: 'baseline-rate-v1',
          },
          actual: { checkedIn: 70, validTickets: 101 },
          error: 8,
          absoluteError: 8,
          percentageError: 0.1143,
          withinRange: null,
          ticketsIssuedAfterForecast: 1,
        },
      }),
    ]);
    const s = await section();
    const table = (await s.findByRole('heading', { name: FORECAST.comparisonTitle })).parentElement;
    expect(within(table).getByText('Actually checked in').nextElementSibling).toHaveTextContent(
      '70',
    );
    expect(
      within(table).getByText('Difference (forecast − actual)').nextElementSibling,
    ).toHaveTextContent('+8');
    expect(within(table).getByText('Error').nextElementSibling).toHaveTextContent(
      '11.4% of actual',
    );
    expect(within(table).getByText('Inside the 80% range').nextElementSibling).toHaveTextContent(
      'No range was available',
    );
  });

  it('never shows a comparison when no forecast was made before the start', async () => {
    setup('completed', [
      200,
      view({ eligible: false, frozen: true, forecast: null, comparison: null }),
    ]);
    const s = await section();
    expect(await s.findAllByText(FORECAST.noForecastBeforeStart)).toHaveLength(1);
    expect(s.queryByRole('heading', { name: FORECAST.comparisonTitle })).not.toBeInTheDocument();
  });
});

describe('forecast accuracy on the overview (AN-06)', () => {
  const stats = (events, mae) => ({
    events,
    mae,
    wape: 0.1,
    bias: -2,
    rangeEvents: 0,
    withinRange: 0,
  });
  const totals = {
    events: 1,
    completedEvents: 1,
    cancelledEvents: 0,
    validTickets: 10,
    soldTickets: 10,
    freeTickets: 0,
    complimentaryTickets: 0,
    checkedIn: 8,
    grossKes: 0,
    complimentaryValueKes: 0,
    averageAttendanceRate: 0.8,
    averageNoShowRate: 0.2,
  };

  function overview(forecastAccuracy) {
    mockBackend({
      'GET /organiser/analytics': () => [
        200,
        {
          overview: {
            events: [
              {
                id: EVENT_ID,
                title: 'Synthetic Rooftop Sessions',
                startsAt: '2030-03-14T15:00:00.000Z',
                status: 'completed',
                isSynthetic: false,
                tickets: { valid: 10 },
                checkedIn: 8,
                attendanceRate: 0.8,
                noShowRate: 0.2,
                final: true,
                capacityUsed: 0.1,
                grossKes: 0,
              },
            ],
            totals: { real: totals, synthetic: { ...totals, events: 0 } },
            truncated: false,
            forecastAccuracy,
          },
          range: { from: null, to: null },
        },
      ],
    });
    renderWithProviders(<AnalyticsOverviewPage />);
  }

  it('keeps real, synthetic and simulated-data forecasts apart', async () => {
    overview({
      real: { own_real: stats(3, 4.5), synthetic_prior: stats(1, 9) },
      synthetic: { own_synthetic: stats(5, 2) },
    });
    const s = within(await screen.findByRole('region', { name: FORECAST.accuracyTitle }));
    const tables = s.getAllByRole('table', { name: 'Forecast accuracy by forecast type' });
    expect(tables).toHaveLength(2);
    expect(
      within(tables[0]).getByRole('rowheader', { name: 'From your event history' }).closest('tr'),
    ).toHaveTextContent(/3\s*4\.5\s*10%\s*Under-forecast by 2/);
    expect(
      within(tables[0]).getByRole('rowheader', { name: 'Indicative estimates (simulated data)' }),
    ).toBeInTheDocument();
    expect(s.getByText(FORECAST.accuracySynthetic)).toBeInTheDocument();
    expect(
      within(tables[1]).getByRole('rowheader', { name: 'From your synthetic test history' }),
    ).toBeInTheDocument();
  });

  it('explains when there is nothing to measure yet', async () => {
    overview({ real: {}, synthetic: {} });
    expect(await screen.findByText(FORECAST.accuracyEmpty)).toBeInTheDocument();
  });
});
