// Messaging (round 3, 2026-11-17): one polished inbox for every role, laid out like a chat
// app. Conversations are grouped by who they are with, so an attendee's question never sits
// beside a message from the EventOS team:
//   organiser side — Attendees · Gate staff · EventOS team (owner only)
//   attendee / gate staff — Organisers;  admin — Organisers
// Each own message shows sent / delivered / seen ticks; the last one also says it in words.
// Attendee conversations close once their event is completed (read-only on both sides).
//
//   /messages                  the inbox (phones: the list; wider screens: list + thread)
//   /messages/:conversationId  one conversation
//   EventMessages              a short summary card on an organiser's event page
//   /settings/notifications    email preferences (every role)
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Check,
  CheckCheck,
  Lock,
  MessageCircle,
  MessageCirclePlus,
  SendHorizontal,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { PageTitle } from '@/components/AppShell.jsx';
import { Link } from '@/components/Link.jsx';
import { Button, ButtonLink } from '@/components/ui/button.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { errorMessage } from '@/content/copy.js';
import { INBOX_KEY, useInbox, useStartConversation } from '@/features/messages/unread.js';
import { api } from '@/lib/api.js';
import { cn } from '@/lib/cn.js';
import { formatShortDate, formatTime, TIME_ZONE } from '@/lib/datetime.js';

const enc = encodeURIComponent;
const ORGANISER_SIDE = new Set(['organiser', 'sub_organiser']);

// The groups a role sees, in order: [key, label, which conversation kinds belong to it].
function groupsFor(role) {
  if (ORGANISER_SIDE.has(role)) {
    return [
      ['attendees', 'Attendees', ['attendee']],
      ['staff', 'Gate staff', ['staff']],
      ...(role === 'organiser' ? [['team', 'EventOS team', ['admin']]] : []),
    ];
  }
  return [['organisers', 'Organisers', ['attendee', 'staff', 'admin']]];
}

const EMPTY_TEXT = {
  attendees: 'Questions from your ticket holders appear here.',
  staff: 'Messages from your gate staff appear here.',
  team: 'Need help or want to be featured? Message the EventOS team.',
  organisers: {
    attendee: 'To ask an organiser something, open your ticket and choose “Message the organiser”.',
    gate_staff: 'To message the organiser team, open your event’s scanner and choose Messages.',
    admin: 'Messages from organisers appear here.',
  },
};

const nairobiDay = (iso) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(new Date(iso));

function dayLabel(iso) {
  const day = nairobiDay(iso);
  const today = nairobiDay(new Date().toISOString());
  const yesterday = nairobiDay(new Date(Date.now() - 864e5).toISOString());
  if (day === today) return 'Today';
  if (day === yesterday) return 'Yesterday';
  return formatShortDate(iso);
}

const listTime = (iso) =>
  nairobiDay(iso) === nairobiDay(new Date().toISOString()) ? formatTime(iso) : dayLabel(iso);

const STATUS_WORDS = { sent: 'Sent', delivered: 'Delivered', seen: 'Seen' };

// Ticks: one (sent), two (delivered), two bold (seen). The shape differs between sent and
// delivered; seen is also stated in words under the last message, so nothing relies on colour
// alone. No opacity: on the light theme's lime bubble a faded tick would fall below 3:1.
function Ticks({ status, className }) {
  if (!status) return null;
  const Icon = status === 'sent' ? Check : CheckCheck;
  return (
    <span className={cn('inline-flex', className)}>
      <Icon className="size-4" strokeWidth={status === 'seen' ? 3 : 2} aria-hidden="true" />
      <span className="sr-only">{STATUS_WORDS[status]}</span>
    </span>
  );
}

function Avatar({ name, className }) {
  const initials = (name ?? '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid size-11 shrink-0 place-items-center rounded-full bg-elevated text-sm font-bold text-foreground',
        className,
      )}
    >
      {initials}
    </span>
  );
}

export function MessageButton({ start, children = 'Message the organiser', ...props }) {
  const mutation = useStartConversation();
  return (
    <Button
      variant="secondary"
      loading={mutation.isPending}
      onClick={() => mutation.mutate(start)}
      {...props}
    >
      {!mutation.isPending && <MessageCircle aria-hidden="true" />}
      {children}
    </Button>
  );
}

function ConversationList({ conversations, current, role }) {
  const groups = groupsFor(role);
  const counts = Object.fromEntries(
    groups.map(([key, , kinds]) => [
      key,
      conversations.filter((c) => kinds.includes(c.kind)).reduce((n, c) => n + c.unread, 0),
    ]),
  );
  const firstUnread = groups.find(([key]) => counts[key] > 0)?.[0];
  const currentGroup = groups.find(([, , kinds]) =>
    kinds.includes(conversations.find((c) => c.id === current)?.kind),
  )?.[0];
  const [chosen, setChosen] = useState(null);
  const active = chosen ?? currentGroup ?? firstUnread ?? groups[0][0];
  const kinds = groups.find(([key]) => key === active)[2];
  const shown = conversations.filter((c) => kinds.includes(c.kind));
  const empty = EMPTY_TEXT[active];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {groups.length > 1 && (
        <div role="group" aria-label="Conversation groups" className="flex gap-1 px-3 pb-3">
          {groups.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={active === key}
              onClick={() => setChosen(key)}
              className={cn(
                'inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-full px-2 text-xs font-bold whitespace-nowrap transition-colors sm:text-sm',
                active === key
                  ? 'bg-foreground text-background'
                  : 'bg-elevated text-muted-foreground hover:text-foreground',
              )}
            >
              {label}
              {counts[key] > 0 && (
                <span className="rounded-full bg-accent px-1.5 text-[0.7rem] text-accent-foreground tabular-nums">
                  {counts[key]}
                  <span className="sr-only"> unread</span>
                </span>
              )}
            </button>
          ))}
        </div>
      )}
      {shown.length === 0 ? (
        <p className="px-5 py-10 text-center text-sm text-muted-foreground">
          {typeof empty === 'string' ? empty : empty[role]}
        </p>
      ) : (
        <ul className="min-h-0 flex-1 overflow-y-auto" aria-label="Conversations">
          {shown.map((c) => (
            <li key={c.id}>
              <Link
                to={`/messages/${c.id}`}
                aria-current={c.id === current ? 'page' : undefined}
                className={cn(
                  'flex items-center gap-3 border-b border-border/60 px-4 py-3 transition-colors',
                  c.id === current ? 'bg-elevated' : 'hover:bg-elevated/50',
                )}
              >
                <Avatar name={c.with.name} />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="truncate font-semibold">{c.with.name}</span>
                    <span
                      className={cn(
                        'shrink-0 text-xs',
                        c.unread > 0 ? 'font-bold text-accent-strong' : 'text-muted-foreground',
                      )}
                    >
                      {listTime(c.lastMessageAt)}
                    </span>
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {c.event ? c.event.title : c.with.label}
                    {c.closed && ' · Closed'}
                  </span>
                  <span className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1 text-sm text-muted-foreground">
                      {c.lastMessage?.fromMe && <Ticks status={c.lastMessage.status} />}
                      <span className="truncate">
                        {c.lastMessage ? c.lastMessage.body : 'No messages yet'}
                      </span>
                    </span>
                    {c.unread > 0 && (
                      <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-accent px-1.5 text-xs font-bold text-accent-foreground tabular-nums">
                        {c.unread}
                        <span className="sr-only"> unread</span>
                      </span>
                    )}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Composer({ conversationId }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [body, setBody] = useState('');
  const send = useMutation({
    mutationFn: (text) =>
      api(`/me/conversations/${enc(conversationId)}/messages`, {
        method: 'POST',
        body: { body: text },
      }),
    onSuccess: () => {
      setBody('');
      queryClient.invalidateQueries({ queryKey: ['thread', conversationId] });
      queryClient.invalidateQueries({ queryKey: INBOX_KEY });
    },
    onError: (error) => toast.show(errorMessage(error), 'error'),
  });
  const submit = () => {
    const text = body.trim();
    if (text && !send.isPending) send.mutate(text);
  };
  return (
    <form
      className="flex items-end gap-2 border-t border-border bg-card p-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label htmlFor="message-body" className="sr-only">
        Message
      </label>
      <textarea
        id="message-body"
        rows={1}
        value={body}
        maxLength={2000}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          // Enter sends; Shift+Enter starts a new line.
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
        placeholder="Type a message"
        className="field-sizing-content max-h-40 min-h-11 flex-1 resize-none rounded-2xl border border-muted-foreground/80 bg-background px-4 py-2.5 text-base text-foreground placeholder:text-muted-foreground focus-visible:border-accent-strong"
      />
      <Button
        type="submit"
        size="icon"
        className="size-11 rounded-full"
        loading={send.isPending}
        disabled={!body.trim()}
        aria-label="Send message"
      >
        {!send.isPending && <SendHorizontal aria-hidden="true" />}
      </Button>
    </form>
  );
}

function Thread({ conversationId, selfId }) {
  const queryClient = useQueryClient();
  const thread = useQuery({
    queryKey: ['thread', conversationId],
    queryFn: () => api(`/me/conversations/${enc(conversationId)}/messages`),
    refetchInterval: 4000,
  });
  // Opening a thread marks it read: refresh the unread counts.
  const loaded = Boolean(thread.data);
  useEffect(() => {
    if (loaded) queryClient.invalidateQueries({ queryKey: INBOX_KEY });
  }, [loaded, queryClient]);

  const messages = useMemo(() => thread.data?.messages ?? [], [thread.data]);
  const bottom = useRef(null);
  const lastId = messages.at(-1)?.id;
  useEffect(() => {
    bottom.current?.scrollIntoView?.({ block: 'end' });
  }, [lastId]);

  if (thread.isPending) {
    return (
      <div className="flex flex-1 flex-col gap-3 p-5" aria-busy="true" aria-label="Loading">
        <Skeleton className="h-12 w-2/3 rounded-2xl" />
        <Skeleton className="ml-auto h-12 w-1/2 rounded-2xl" />
      </div>
    );
  }
  if (thread.isError) {
    return (
      <div className="p-5">
        <Notice tone="error" title="We couldn’t open this conversation">
          {errorMessage(thread.error)}
        </Notice>
      </div>
    );
  }

  const { conversation } = thread.data;
  const lastMine = [...messages].reverse().find((m) => m.mine);
  // Every message names its actual sender (FB-13): shown at the start of a run whenever the
  // writer isn't you and isn't simply the person named at the top (an organiser's team
  // member, an administrator, or a colleague on your side).
  const showName = (m, i) =>
    m.sender.id !== selfId &&
    m.sender.name !== conversation.with.name &&
    (i === 0 || messages[i - 1].sender.id !== m.sender.id);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-3 border-b border-border px-3 py-2.5 sm:px-4">
        <ButtonLink
          to="/messages"
          variant="ghost"
          size="icon"
          className="lg:hidden"
          aria-label="Back to conversations"
        >
          <ArrowLeft aria-hidden="true" />
        </ButtonLink>
        <Avatar name={conversation.with.name} className="size-10" />
        <div className="min-w-0 leading-tight">
          <h2 className="truncate font-bold">{conversation.with.name}</h2>
          <p className="truncate text-xs text-muted-foreground">
            {conversation.event ? conversation.event.title : conversation.with.label}
          </p>
        </div>
      </div>
      <div
        className="chat-wall min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-6"
        tabIndex={0}
        aria-label={`Messages with ${conversation.with.name}`}
      >
        {messages.length === 0 ? (
          <p className="mx-auto mt-10 max-w-xs rounded-2xl bg-card/90 p-4 text-center text-sm text-muted-foreground">
            Say hello. Only the people in this conversation can read it.
          </p>
        ) : (
          <ol className="flex flex-col gap-1" aria-live="polite" aria-relevant="additions">
            {messages.map((m, i) => {
              const newDay = i === 0 || dayLabel(messages[i - 1].sentAt) !== dayLabel(m.sentAt);
              return (
                <li key={m.id} className="flex flex-col">
                  {newDay && (
                    <span className="mx-auto my-3 rounded-full bg-elevated px-3 py-1 text-xs font-semibold text-muted-foreground">
                      {dayLabel(m.sentAt)}
                    </span>
                  )}
                  <div
                    className={cn(
                      'flex max-w-[85%] flex-col gap-0.5 rounded-2xl px-3.5 py-2 text-[0.95rem] shadow-sm sm:max-w-[70%]',
                      m.mine
                        ? 'ml-auto rounded-br-md bg-accent text-accent-foreground'
                        : 'mr-auto rounded-bl-md bg-elevated text-foreground',
                      !newDay && i > 0 && messages[i - 1].mine === m.mine ? 'mt-0.5' : 'mt-2',
                    )}
                  >
                    {showName(m, i) && (
                      <span className={cn('text-xs font-bold', !m.mine && 'text-accent-strong')}>
                        {m.sender.name}
                      </span>
                    )}
                    <span className="break-words whitespace-pre-wrap">{m.body}</span>
                    <span
                      className={cn(
                        'flex items-center justify-end gap-1 text-[0.7rem]',
                        !m.mine && 'text-muted-foreground',
                      )}
                    >
                      <time dateTime={m.sentAt}>{formatTime(m.sentAt)}</time>
                      {m.mine && <Ticks status={m.status} />}
                    </span>
                  </div>
                  {m === lastMine && i === messages.length - 1 && (
                    <span className="mt-0.5 mr-1 self-end text-xs font-semibold text-muted-foreground">
                      {STATUS_WORDS[m.status]}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        )}
        <div ref={bottom} />
      </div>
      {conversation.closed ? (
        <p className="flex items-center justify-center gap-2 border-t border-border bg-card p-4 text-sm text-muted-foreground">
          <Lock className="size-4" aria-hidden="true" />
          This event has ended, so the conversation is closed.
        </p>
      ) : (
        <Composer conversationId={conversation.id} />
      )}
    </div>
  );
}

export function MessagesPage({ user, conversationId }) {
  const inbox = useInbox(user, { refetchInterval: 6000 });
  const conversations = inbox.data ?? [];

  return (
    <div className="flex flex-col gap-4">
      <div
        className={cn(
          'flex flex-wrap items-end justify-between gap-3',
          conversationId && 'max-lg:hidden',
        )}
      >
        <PageTitle>Messages</PageTitle>
        {user.role === 'organiser' && (
          <MessageButton start={{ withAdmins: true }} size="sm">
            Message the EventOS team
          </MessageButton>
        )}
      </div>
      {inbox.isError && inbox.error?.status === 403 && (
        <Notice title="Messages aren’t part of your access">
          Ask your organiser to give you the “reply to messages” permission.
        </Notice>
      )}
      {inbox.isError && inbox.error?.status !== 403 && (
        <Notice tone="error">{errorMessage(inbox.error)}</Notice>
      )}
      {!inbox.isError && (
        <div className="grid h-[calc(100dvh-13rem)] min-h-[28rem] overflow-hidden rounded-3xl border border-border bg-card lg:grid-cols-[22rem_minmax(0,1fr)]">
          <div
            className={cn(
              'flex min-h-0 flex-col border-border pt-3 lg:border-r',
              conversationId && 'max-lg:hidden',
            )}
          >
            {inbox.isPending ? (
              <div className="flex flex-col gap-3 p-4" aria-busy="true" aria-label="Loading">
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} className="h-16 rounded-2xl" />
                ))}
              </div>
            ) : (
              <ConversationList
                conversations={conversations}
                current={conversationId}
                role={user.role}
              />
            )}
          </div>
          <div className={cn('flex min-h-0 flex-col', !conversationId && 'max-lg:hidden')}>
            {conversationId ? (
              <Thread key={conversationId} conversationId={conversationId} selfId={user.id} />
            ) : (
              <div className="chat-wall flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
                <span className="grid size-14 place-items-center rounded-2xl bg-elevated text-accent-strong">
                  <MessageCirclePlus className="size-7" aria-hidden="true" />
                </span>
                <p className="max-w-xs text-sm text-muted-foreground">
                  Choose a conversation to read and reply.
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// On an organiser's event page: how many conversations this event has, and a way in.
export function EventMessages({ eventId }) {
  const list = useQuery({
    queryKey: ['conversations', eventId],
    queryFn: () => api(`/organiser/events/${enc(eventId)}/conversations`),
    refetchInterval: 15_000,
  });
  if (list.error?.status === 403 || list.error?.status === 404) return null;
  const conversations = list.data?.conversations ?? [];
  const unread = conversations.reduce((n, c) => n + c.unread, 0);
  return (
    <section
      aria-labelledby="messages-heading"
      className="flex flex-wrap items-center justify-between gap-4 rounded-3xl border border-border bg-card p-5 sm:p-7"
    >
      <div className="flex items-center gap-3">
        <span className="grid size-11 place-items-center rounded-2xl bg-elevated text-accent-strong">
          <MessageCircle className="size-5" aria-hidden="true" />
        </span>
        <div>
          <h2 id="messages-heading" className="text-lg font-bold">
            Messages
          </h2>
          <p className="text-sm text-muted-foreground">
            {list.isPending
              ? 'Loading…'
              : conversations.length === 0
                ? 'No messages about this event yet.'
                : `${conversations.length} conversation${conversations.length === 1 ? '' : 's'}${unread ? `, ${unread} unread` : ''}.`}
          </p>
        </div>
      </div>
      <ButtonLink to="/messages" variant="secondary">
        Open messages
      </ButtonLink>
    </section>
  );
}

export function NotificationSettingsPage() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const prefs = useQuery({
    queryKey: ['notification-prefs'],
    queryFn: () => api('/me/notifications'),
  });
  const save = useMutation({
    mutationFn: (body) => api('/me/notifications', { method: 'PUT', body }),
    onSuccess: (data) => {
      queryClient.setQueryData(['notification-prefs'], data);
      toast.show('Email preferences saved.');
    },
  });
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <PageTitle>Email notifications</PageTitle>
      <p className="text-muted-foreground">
        Choose what EventOS emails you about. Emails never include your QR codes. Account security
        emails are always sent.
      </p>
      {prefs.isPending && <Skeleton className="h-48 rounded-3xl" />}
      {prefs.isError && <Notice tone="error">{errorMessage(prefs.error)}</Notice>}
      {prefs.data && (
        <ul className="flex flex-col divide-y divide-border rounded-3xl border border-border bg-card">
          {prefs.data.preferences.map((p) => (
            <li key={p.key} className="flex items-center justify-between gap-4 p-4">
              <label htmlFor={`pref-${p.key}`} className="text-sm font-semibold">
                {p.label}
              </label>
              <input
                id={`pref-${p.key}`}
                type="checkbox"
                role="switch"
                checked={p.enabled}
                disabled={save.isPending}
                onChange={(e) => save.mutate({ [p.key]: e.target.checked })}
                className="size-5 accent-[var(--accent-strong)]"
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
