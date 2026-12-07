// Screen-level tests of the organiser experience with a fake backend.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import App from './App.jsx';
import { mockBackend, organiser, renderWithProviders, sampleEvent } from '@/test/render.jsx';

const signedIn = { user: organiser, csrfToken: 'session-token' };

function go(path) {
  window.history.replaceState(null, '', path);
}

describe('signing in', () => {
  it('sends signed-out visitors to sign-in and organisers to their events', async () => {
    let session = { user: null, csrfToken: 'pre' };
    const { calls } = mockBackend({
      'GET /auth/session': () => [200, session],
      'POST /auth/login': ({ body }) => {
        session = signedIn;
        return body.password === 'right password here'
          ? [200, signedIn]
          : [401, { error: 'invalid_credentials' }];
      },
      'GET /organiser/events': () => [200, { events: [] }],
    });
    go('/organiser/events');
    renderWithProviders(<App />);

    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/login');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByText('Enter your email address.')).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/auth/login')).toBe(false);

    await user.type(screen.getByLabelText('Email'), 'organiser@example.test');
    await user.type(screen.getByLabelText('Password'), 'wrong');
    await user.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('don’t match an account');

    await user.clear(screen.getByLabelText('Password'));
    await user.type(screen.getByLabelText('Password'), 'right password here');
    await user.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByRole('heading', { name: 'Your events' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/organiser/events');
  });
});

describe('organiser dashboard', () => {
  it('shows an inviting empty state', async () => {
    mockBackend({
      'GET /auth/session': () => [200, signedIn],
      'GET /organiser/events': () => [200, { events: [] }],
    });
    go('/organiser/events');
    renderWithProviders(<App />);
    expect(await screen.findByText('Your first event starts here')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /create an event/i })).toHaveAttribute(
      'href',
      '/organiser/events/new',
    );
  });

  it('lists events with status labels, and filters by status', async () => {
    mockBackend({
      'GET /auth/session': () => [200, signedIn],
      'GET /organiser/events': () => [
        200,
        {
          events: [
            sampleEvent({ id: 'a', title: 'Draft Night' }),
            sampleEvent({
              id: 'b',
              title: 'Live Night',
              status: 'published',
              nextStatuses: ['ongoing', 'cancelled'],
            }),
          ],
        },
      ],
    });
    go('/organiser/events');
    renderWithProviders(<App />);
    const list = await screen.findByRole('list', { name: 'Events' });
    expect(within(list).getAllByRole('link')).toHaveLength(2);
    expect(within(list).getByText('Draft')).toBeInTheDocument();
    expect(within(list).getByText('Published')).toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole('button', { name: /^Published/ }));
    expect(within(list).getAllByRole('link')).toHaveLength(1);
    expect(within(list).getByText('Live Night')).toBeInTheDocument();
  });

  it('shows an error with a retry when events fail to load', async () => {
    let fail = true;
    mockBackend({
      'GET /auth/session': () => [200, signedIn],
      'GET /organiser/events': () =>
        fail ? [500, { error: 'internal_error' }] : [200, { events: [] }],
    });
    go('/organiser/events');
    renderWithProviders(<App />);
    expect(await screen.findByText('We couldn’t load your events')).toBeInTheDocument();
    fail = false;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Your first event starts here')).toBeInTheDocument();
  });

  it('returns to sign-in when the session has ended', async () => {
    mockBackend({
      'GET /auth/session': () => [200, signedIn],
      'GET /organiser/events': () => [401, { error: 'unauthenticated' }],
    });
    go('/organiser/events');
    renderWithProviders(<App />);
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
  });
});

describe('creating an event', () => {
  it('validates, sends Nairobi times, and opens the new draft', async () => {
    const created = sampleEvent({ id: 'new-id', title: 'Rooftop Sessions' });
    const { calls } = mockBackend({
      'GET /auth/session': () => [200, signedIn],
      'GET /organiser/events': () => [200, { events: [] }],
      'POST /organiser/events': () => [201, { event: created }],
      'GET /organiser/events/new-id': () => [200, { event: created }],
    });
    go('/organiser/events/new');
    renderWithProviders(<App />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Give your event a name.')).toBeInTheDocument();
    expect(screen.getByLabelText('Event name')).toHaveAttribute('aria-invalid', 'true');

    await user.type(screen.getByLabelText('Event name'), 'Rooftop Sessions');
    await user.type(screen.getByLabelText('Venue'), 'Westlands');
    await user.type(screen.getByLabelText('Starts'), '2030-03-14T18:00');
    await user.type(screen.getByLabelText('Capacity'), '250');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));

    expect(await screen.findByRole('heading', { name: 'Rooftop Sessions' })).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST').body).toEqual({
      title: 'Rooftop Sessions',
      venue: 'Westlands',
      startsAt: '2030-03-14T18:00:00+03:00',
      endsAt: null,
      capacity: 250,
      // FB-03, FB-05, FB-20 defaults: typed venue (no map location), no categories, private capacity.
      venueDetails: null,
      categories: [],
      showRemaining: false,
    });
    expect(window.location.pathname).toBe('/organiser/events/new-id');
    expect(screen.getByText('Draft saved. Publish it when you’re ready.')).toBeInTheDocument();
  });

  it('shows server field errors next to the field', async () => {
    mockBackend({
      'GET /auth/session': () => [200, signedIn],
      'POST /organiser/events': () => [409, { error: 'event_start_in_past' }],
    });
    go('/organiser/events/new');
    renderWithProviders(<App />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Event name'), 'Late');
    await user.type(screen.getByLabelText('Venue'), 'Somewhere');
    await user.type(screen.getByLabelText('Starts'), '2030-03-14T18:00');
    await user.type(screen.getByLabelText('Capacity'), '10');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(
      await screen.findByText('The start time needs to be in the future.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Starts')).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('event detail and lifecycle (EVT-01)', () => {
  it('publishes after confirmation and updates the status', async () => {
    let event = sampleEvent();
    const { calls } = mockBackend({
      'GET /auth/session': () => [200, signedIn],
      'GET /organiser/events/:id': () => [200, { event }],
      'POST /organiser/events/:id/status': ({ body }) => {
        event = sampleEvent({ status: body.status, nextStatuses: ['ongoing', 'cancelled'] });
        return [200, { event }];
      },
    });
    go(`/organiser/events/${event.id}`);
    renderWithProviders(<App />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Publish event' }));
    const dialog = screen.getByRole('dialog', { name: 'Publish this event?' });
    await user.click(within(dialog).getByRole('button', { name: 'Publish event' }));

    expect(await screen.findByText('Your event is live.')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST').body).toEqual({ status: 'published' });
    expect(screen.getByRole('button', { name: 'Start now' })).toBeInTheDocument();
    expect(screen.getByText('Published', { selector: 'li span' })).toBeInTheDocument();
  });

  it('can back out of the confirmation without changing anything', async () => {
    const { calls } = mockBackend({
      'GET /auth/session': () => [200, signedIn],
      'GET /organiser/events/:id': () => [200, { event: sampleEvent() }],
    });
    go(`/organiser/events/${sampleEvent().id}`);
    renderWithProviders(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Cancel event' }));
    await user.click(screen.getByRole('button', { name: 'Keep it as is' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('offers no actions once an event is cancelled', async () => {
    mockBackend({
      'GET /auth/session': () => [200, signedIn],
      'GET /organiser/events/:id': () => [
        200,
        { event: sampleEvent({ status: 'cancelled', editable: false, nextStatuses: [] }) },
      ],
    });
    go(`/organiser/events/${sampleEvent().id}`);
    renderWithProviders(<App />);
    expect(await screen.findByText(/This event was cancelled/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /publish|ongoing|cancel event/i })).toBeNull();
    expect(screen.queryByRole('link', { name: /edit details/i })).toBeNull();
  });

  it('shows not-found for events the organiser cannot see', async () => {
    mockBackend({
      'GET /auth/session': () => [200, signedIn],
      'GET /organiser/events/:id': () => [404, { error: 'not_found' }],
    });
    go('/organiser/events/someone-elses');
    renderWithProviders(<App />);
    expect(await screen.findByText('Event not found')).toBeInTheDocument();
  });
});

describe('editing an event', () => {
  it('sends only the changed fields', async () => {
    const event = sampleEvent();
    const { calls } = mockBackend({
      'GET /auth/session': () => [200, signedIn],
      'GET /organiser/events/:id': () => [200, { event }],
      'PATCH /organiser/events/:id': ({ body }) => [200, { event: { ...event, ...body } }],
    });
    go(`/organiser/events/${event.id}/edit`);
    renderWithProviders(<App />);
    const user = userEvent.setup();
    const capacity = await screen.findByLabelText('Capacity');
    expect(screen.getByLabelText('Starts')).toHaveValue('2030-03-14T18:00');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    await user.clear(capacity);
    await user.type(capacity, '300');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(window.location.pathname).toBe(`/organiser/events/${event.id}`));
    expect(calls.find((c) => c.method === 'PATCH').body).toEqual({ capacity: 300 });
  });
});
