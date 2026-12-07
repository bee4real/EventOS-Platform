// FB-09 / FB-10 report parts with synthetic figures.
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LiveEntranceLoad, Reconciliation, ReportHeader } from './ReportParts.jsx';
import { mockBackend, renderWithProviders } from '@/test/render.jsx';

const report = {
  header: {
    eventName: 'Synthetic Night',
    organiserName: 'Synthetic Sounds',
    startsAt: '2030-10-14T16:00:00.000Z',
    endsAt: null,
    venue: 'Test Hall',
    venueAddress: null,
    status: 'completed',
    isSynthetic: true,
  },
  fileName: '2030 October 14th, Synthetic Night, Test Hall, Event Report by EventOS',
  reconciliation: {
    complete: false,
    grossCollectionsKes: 12000,
    grossCollectionsCount: 6,
    refundsRecordedKes: null,
    feesRecordedKes: null,
    netAfterKnownDeductionsKes: 12000,
    refundObligationsKes: 2000,
    refundObligationsCount: 1,
    grossLessRefundObligationsKes: 10000,
    confirmedRevenueKes: 10000,
    upgradeBalancesKes: 1500,
    consistent: true,
    pendingPaymentsKes: 3000,
    pendingPaymentsCount: 1,
    cashRecordedKes: 1600,
    cashTickets: 2,
    complimentaryFaceValueKes: 5000,
    complimentaryTickets: 2,
  },
};

describe('printable report (FB-10)', () => {
  it('shows who, when and where, and labels synthetic data', () => {
    renderWithProviders(<ReportHeader report={report} />);
    expect(screen.getByRole('heading', { name: 'Synthetic Night' })).toBeInTheDocument();
    expect(screen.getByText('Synthetic Sounds')).toBeInTheDocument();
    expect(screen.getByText(/Synthetic test data/)).toBeInTheDocument();
  });

  it('deducts only recorded values, keeps obligations apart and never claims final net revenue', () => {
    renderWithProviders(<Reconciliation report={report} />);
    expect(screen.getByText('Incomplete reconciliation')).toBeInTheDocument();
    const [recorded, obligations, other] = screen.getAllByRole('table');
    const rows = within(recorded)
      .getAllByRole('row')
      .map((r) => r.textContent);
    expect(rows[0]).toMatch(/Gross M-Pesa collections.*KES 12,000/);
    expect(rows[1]).toMatch(/refunds recorded.*Not recorded/);
    expect(rows[2]).toMatch(/Safaricom fees recorded.*Not recorded/);
    expect(rows[3]).toMatch(/Net after known deductions.*KES 12,000/);
    expect(within(obligations).getByText('Refunds owed').closest('tr')).toHaveTextContent(
      'KES 2,000',
    );
    expect(within(other).getByText(/not verified by EventOS/)).toBeInTheDocument();
    expect(within(other).getByText(/potential revenue waived, not money lost/)).toBeInTheDocument();
    expect(screen.queryByText(/net revenue after/i)).not.toBeInTheDocument();
  });
});

describe('entrance load (FB-09)', () => {
  it('announces a warning with the rule that fired and a suggestion', async () => {
    mockBackend({
      'GET /x/entrance-load': () => [
        200,
        {
          load: {
            windowMinutes: 10,
            rules: { sharePct: 60, minArrivals: 20, ratePerWindow: null, shareRuleActive: true },
            arrivalsInWindow: 40,
            entrances: [
              {
                label: 'North gate',
                arrivalsInWindow: 32,
                shareOfWindow: 0.8,
                perMinute: 3.2,
                staffScanning: 1,
                totalAdmitted: 90,
                warning: true,
                rules: ['share'],
              },
              {
                label: 'South gate',
                arrivalsInWindow: 8,
                shareOfWindow: 0.2,
                perMinute: 0.8,
                staffScanning: 2,
                totalAdmitted: 40,
                warning: false,
                rules: [],
              },
            ],
            warning: true,
            suggestions: [{ kind: 'redirect', from: 'North gate', to: 'South gate' }],
            live: true,
          },
        },
      ],
    });
    renderWithProviders(<LiveEntranceLoad eventId="e1" path="/x/entrance-load" />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('North gate: 80% of arrivals (rule: 60%).');
    expect(alert).toHaveTextContent('Direct new arrivals from North gate to South gate.');
    expect(screen.getByText(/not safety limits/)).toBeInTheDocument();
  });
});
