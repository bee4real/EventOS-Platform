// FB-25 with a fake backend (synthetic data): applying to host, and an administrator approving.
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import App from '@/App.jsx';
import { mockBackend, renderWithProviders } from '@/test/render.jsx';

function go(path) {
  window.history.replaceState(null, '', path);
}
const session = (user) => () => [200, { user, csrfToken: 'token' }];

describe('organiser applications (FB-25)', () => {
  it('lets a visitor apply to host', async () => {
    const { calls } = mockBackend({
      'GET /auth/session': session(null),
      'POST /organiser-applications': () => [201, { received: true }],
    });
    go('/host');
    const user = userEvent.setup();
    renderWithProviders(<App />);
    await user.type(await screen.findByLabelText('Your name'), 'Amani Applicant');
    await user.type(screen.getByLabelText('Email'), 'Amani@Example.test');
    await user.type(screen.getByLabelText('Organiser or organisation name'), 'Synthetic Live');
    await user.type(
      screen.getByLabelText('About your events'),
      'Small synthetic gigs every month.',
    );
    await user.click(screen.getByRole('button', { name: 'Send application' }));
    expect(
      await screen.findByRole('heading', { name: 'Application received' }),
    ).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST').body).toEqual({
      fullName: 'Amani Applicant',
      email: 'amani@example.test',
      organisationName: 'Synthetic Live',
      about: 'Small synthetic gigs every month.',
    });
  });

  it('shows the administrator the queue and the one-time setup code on approval', async () => {
    const admin = { id: 'ad1', email: 'admin@example.test', fullName: 'Ada Admin', role: 'admin' };
    const application = {
      id: 'ap1',
      fullName: 'Amani Applicant',
      email: 'amani@example.test',
      phone: null,
      organisationName: 'Synthetic Live',
      about: 'Small synthetic gigs.',
      websiteUrl: null,
      status: 'pending',
      reviewedAt: null,
      decisionNote: null,
      createdAt: '2030-01-01T10:00:00.000Z',
    };
    mockBackend({
      'GET /auth/session': session(admin),
      'GET /admin/overview': () => [
        200,
        {
          counts: {
            organisers: 3,
            attendees: 40,
            live_events: 2,
            pending_applications: 1,
            refund_obligations: 0,
            failed_notifications: 0,
          },
          recent: [],
        },
      ],
      'GET /admin/applications?status=pending': () => [200, { applications: [application] }],
      'GET /admin/top-picks': () => [200, { picks: [], candidates: [] }],
      'GET /admin/organisers': () => [200, { organisers: [] }],
      'POST /admin/applications/ap1/approve': () => [
        200,
        {
          organiser: { id: 'o9', fullName: 'Amani Applicant' },
          setupCode: 'ABCD-EFGH-JKMN-PQRS-TVWX',
          setupCodeExpiresAt: '2030-01-04T10:00:00.000Z',
        },
      ],
    });
    go('/');
    const user = userEvent.setup();
    renderWithProviders(<App />);
    expect(await screen.findByRole('heading', { name: 'Platform overview' })).toBeInTheDocument();
    const queue = await screen.findByRole('region', { name: 'Organiser applications' });
    await user.click(await within(queue).findByRole('button', { name: 'Approve' }));
    expect(await within(queue).findByText('ABCD-EFGH-JKMN-PQRS-TVWX')).toBeInTheDocument();
  });
});
