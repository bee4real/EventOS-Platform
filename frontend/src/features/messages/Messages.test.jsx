// Round-3 messaging screen with a fake backend (synthetic data): grouped inbox, actual sender
// names, sent/delivered/seen ticks, Enter to send, and closed conversations.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { MessagesPage } from '@/features/messages/MessagesPages.jsx';
import { mockBackend, renderWithProviders } from '@/test/render.jsx';

const organiser = { id: 'me', fullName: 'Wanjiku Kamau', role: 'organiser' };
const now = new Date().toISOString();

const conversation = (overrides) => ({
  event: { id: 'e1', title: 'Synthetic Night' },
  closed: false,
  lastMessageAt: now,
  lastMessage: { body: 'Hello', fromMe: false, status: null },
  unread: 0,
  ...overrides,
});

const inbox = [
  conversation({
    id: 'c1',
    kind: 'attendee',
    with: { name: 'Amani Wanjiru', label: 'Ticket holder' },
    lastMessage: { body: 'Is there parking?', fromMe: false, status: null },
    unread: 2,
  }),
  conversation({
    id: 'c2',
    kind: 'staff',
    with: { name: 'Gate Person', label: 'Gate staff' },
  }),
  conversation({
    id: 'c3',
    kind: 'admin',
    event: null,
    with: { name: 'EventOS team', label: 'Administrators' },
    lastMessage: { body: 'Welcome aboard', fromMe: false, status: null },
  }),
];

const thread = (closed = false) => ({
  conversation: {
    id: 'c1',
    kind: 'attendee',
    event: { id: 'e1', title: 'Synthetic Night' },
    with: { name: 'Amani Wanjiru', label: 'Ticket holder' },
    closed,
  },
  messages: [
    {
      id: 1,
      body: 'Is there parking?',
      sentAt: now,
      sender: { id: 'a1', name: 'Amani Wanjiru', role: 'attendee' },
      mine: false,
      status: null,
    },
    {
      id: 2,
      body: 'Yes, free parking.',
      sentAt: now,
      sender: { id: 'm1', name: 'Mumbi Member', role: 'sub_organiser' },
      mine: true,
      status: 'seen',
    },
  ],
});

describe('messages (round 3)', () => {
  it('groups conversations, names the actual sender, shows ticks and sends with Enter', async () => {
    const { calls } = mockBackend({
      'GET /auth/session': () => [200, { user: null, csrfToken: 'token' }],
      'GET /me/conversations': () => [200, { conversations: inbox }],
      'GET /me/conversations/c1/messages': () => [200, thread()],
      'POST /me/conversations/c1/messages': ({ body }) => [
        201,
        {
          message: {
            id: 3,
            body: body.body,
            sentAt: now,
            sender: { id: 'me', name: 'Wanjiku Kamau', role: 'organiser' },
            mine: true,
            status: 'sent',
          },
        },
      ],
    });
    const user = userEvent.setup();
    renderWithProviders(<MessagesPage user={organiser} conversationId="c1" />);

    // Grouped: the attendee's conversation is in Attendees, the team's elsewhere.
    const groups = await screen.findByRole('group', { name: 'Conversation groups' });
    expect(within(groups).getByRole('button', { name: /Attendees/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const list = screen.getByRole('list', { name: 'Conversations' });
    expect(within(list).getByText('Amani Wanjiru')).toBeInTheDocument();
    expect(within(list).queryByText('Welcome aboard')).toBeNull();
    await user.click(within(groups).getByRole('button', { name: /EventOS team/ }));
    expect(
      within(screen.getByRole('list', { name: 'Conversations' })).getByText('Welcome aboard'),
    ).toBeInTheDocument();

    // The thread: a colleague's reply names them, and its status is stated in words.
    const messages = await screen.findByLabelText('Messages with Amani Wanjiru');
    expect(within(messages).getByText('Mumbi Member')).toBeInTheDocument();
    expect(within(messages).getAllByText('Seen').length).toBeGreaterThan(0);

    await user.type(screen.getByLabelText('Message'), 'Gates open at six.{Enter}');
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ body: 'Gates open at six.' }),
    );
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''));
  });

  it('shows a closed conversation as read-only', async () => {
    mockBackend({
      'GET /auth/session': () => [200, { user: null, csrfToken: 'token' }],
      'GET /me/conversations': () => [200, { conversations: inbox }],
      'GET /me/conversations/c1/messages': () => [200, thread(true)],
    });
    renderWithProviders(<MessagesPage user={organiser} conversationId="c1" />);
    expect(
      await screen.findByText('This event has ended, so the conversation is closed.'),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Message')).toBeNull();
  });
});
