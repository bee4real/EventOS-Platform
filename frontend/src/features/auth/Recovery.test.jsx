// Stage 14 phase 2: account recovery screens (OPEN-16; R1–R4). All data is synthetic.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import App from '@/App.jsx';
import { RECOVERY } from '@/content/copy.js';
import { GateStaffSection } from '@/features/gate/GateStaffSection.jsx';
import { mockBackend, renderWithProviders, sampleEvent } from '@/test/render.jsx';

const CODE = 'ABCD-EFGH-JKMN-PQRS-TVWX';
const NEW_PASSWORD = 'a brand new synthetic phrase';
const attendee = {
  id: '66666666-6666-4666-8666-666666666666',
  email: 'reader@example.test',
  fullName: 'Achieng Reader',
  role: 'attendee',
};

const cachedMutationText = (queryClient) =>
  JSON.stringify(
    queryClient
      .getMutationCache()
      .getAll()
      .map((m) => [m.state.variables, m.state.data]),
  );

function resetSetup(resetResponse) {
  let signedIn = null;
  const backend = mockBackend({
    'GET /auth/session': () => [200, { user: signedIn, csrfToken: 'session-token' }],
    'POST /auth/reset': () => {
      const [status, body] = resetResponse;
      if (status === 200) signedIn = body.user;
      return resetResponse;
    },
    'GET /events': () => [200, { events: [] }],
    'GET /top-picks': () => [200, { events: [] }],
    'GET /me/conversations': () => [200, { conversations: [] }],
  });
  window.history.replaceState(null, '', '/reset');
  const { queryClient } = renderWithProviders(<App />);
  return { ...backend, queryClient };
}

async function fillReset(user, { confirm = NEW_PASSWORD } = {}) {
  await user.type(await screen.findByLabelText('Email'), 'reader@example.test');
  await user.type(screen.getByLabelText('Recovery code'), CODE);
  await user.type(screen.getByLabelText('New password'), NEW_PASSWORD);
  await user.type(screen.getByLabelText('Repeat new password'), confirm);
  await user.click(screen.getByRole('button', { name: 'Reset and sign in' }));
}

describe('reset page (R3, R4)', () => {
  it('explains who gives codes without inventing a support contact', async () => {
    resetSetup([200, {}]);
    expect(await screen.findByRole('heading', { name: 'Reset your password' })).toBeInTheDocument();
    expect(screen.getByText(/EventOS project operator/)).toBeInTheDocument();
    expect(screen.getByText(/from their event organiser/)).toBeInTheDocument();
  });

  it('resets, signs in, and keeps no copy of the code or password', async () => {
    const { calls, queryClient } = resetSetup([200, { user: attendee, csrfToken: 'fresh' }]);
    const user = userEvent.setup();
    await fillReset(user);
    await waitFor(() => expect(window.location.pathname).toBe('/'));
    expect(calls.find((c) => c.path === '/auth/reset').body).toEqual({
      email: 'reader@example.test',
      recoveryCode: CODE,
      newPassword: NEW_PASSWORD,
    });
    expect(await screen.findByText('Password reset. Welcome back, Achieng!')).toBeInTheDocument();
    await waitFor(() => expect(cachedMutationText(queryClient)).not.toContain('ABCD-EFGH'));
    expect(cachedMutationText(queryClient)).not.toContain(NEW_PASSWORD);
    expect(JSON.stringify(window.sessionStorage)).not.toContain('ABCD');
    expect(JSON.stringify(window.localStorage)).not.toContain('ABCD');
  });

  it('shows one generic message whatever was wrong', async () => {
    resetSetup([401, { error: 'invalid_recovery_code' }]);
    await fillReset(userEvent.setup());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'don’t match, or the code has expired or was already used',
    );
  });

  it('checks the passwords match before asking the server', async () => {
    const { calls } = resetSetup([200, {}]);
    await fillReset(userEvent.setup(), { confirm: 'something else entirely' });
    expect(await screen.findByText('The passwords don’t match.')).toBeInTheDocument();
    expect(calls.filter((c) => c.path === '/auth/reset')).toEqual([]);
  });

  it('is linked from the sign-in page', async () => {
    mockBackend({ 'GET /auth/session': () => [200, { user: null, csrfToken: 't' }] });
    window.history.replaceState(null, '', '/login');
    renderWithProviders(<App />);
    expect(await screen.findByRole('link', { name: RECOVERY.forgotLink })).toHaveAttribute(
      'href',
      '/reset',
    );
  });
});

describe('organiser recovery codes for gate staff (R1, R2)', () => {
  const event = sampleEvent({ status: 'published' });
  const staffPath = `/organiser/events/${event.id}/staff`;
  const assignment = (staff = {}) => ({
    id: '55555555-5555-4555-8555-555555555555',
    staff: {
      id: 's1',
      fullName: 'Wafula Gate',
      email: 'wafula@example.test',
      setupComplete: true,
      isActive: true,
      ...staff,
    },
    assignedAt: '2026-11-13T08:00:00.000Z',
    revokedAt: null,
    active: true,
  });

  function setup(post, assignments = [assignment()]) {
    const backend = mockBackend({
      'GET /auth/session': () => [200, { user: null, csrfToken: 't' }],
      [`GET ${staffPath}`]: () => [200, { assignments }],
      [`POST ${staffPath}/${assignments[0].id}/recovery-code`]: post,
    });
    const { queryClient } = renderWithProviders(<GateStaffSection event={event} />);
    return { ...backend, queryClient };
  }

  it('offers codes only to staff who have finished setup', async () => {
    setup(() => [201, {}], [assignment({ setupComplete: false })]);
    const team = await screen.findByRole('list', { name: 'Gate team' });
    expect(
      within(team).queryByRole('button', { name: /New recovery code/ }),
    ).not.toBeInTheDocument();
  });

  it('confirms, shows the code once, and forgets it when closed', async () => {
    const { calls, queryClient } = setup(() => [
      201,
      { code: CODE, expiresAt: '2030-03-02T09:00:00.000Z' },
    ]);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: 'New recovery code for Wafula Gate' }),
    );
    const dialog = within(
      screen.getByRole('dialog', { name: 'Give Wafula Gate a recovery code?' }),
    );
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]); // nothing until confirmed
    await user.click(dialog.getByRole('button', { name: 'Make recovery code' }));
    const shown = within(await screen.findByRole('dialog', { name: 'Share the recovery code' }));
    expect(shown.getByText(CODE)).toBeInTheDocument();
    expect(shown.getByText(/It works once and expires/)).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST').body).toEqual({});

    await user.click(shown.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText(CODE)).not.toBeInTheDocument();
    await waitFor(() => expect(cachedMutationText(queryClient)).not.toContain('ABCD-EFGH'));
    expect(JSON.stringify(window.sessionStorage)).not.toContain('ABCD');
  });

  it('explains when R1 does not allow a code', async () => {
    setup(() => [409, { error: 'recovery_not_allowed' }]);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: 'New recovery code for Wafula Gate' }),
    );
    await user.click(screen.getByRole('button', { name: 'Make recovery code' }));
    expect(
      await screen.findByText(/only give recovery codes to staff you created/),
    ).toBeInTheDocument();
  });
});
