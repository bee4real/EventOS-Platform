// Gate staff screens (Stage 11; FR-08, QR-01 to QR-07, ACC-04). Phone-first: big targets,
// one job per screen, and results that never rely on colour alone (icon + headline + text).
//   /gate                    the staff member's assigned events
//   /gate/events/:eventId    entrance label, then the scanner
// The server decides every result; this screen only shows it. Scanning is online only:
// nothing is queued or retried when the connection drops (QR-07).
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  CalendarDays,
  CalendarX2,
  CameraOff,
  CircleCheckBig,
  DoorOpen,
  MapPin,
  OctagonX,
  ScanLine,
  ShieldAlert,
  TicketX,
  TimerOff,
  WifiOff,
} from 'lucide-react';
import { useRef, useState } from 'react';
import { GateTabs } from './GateTools.jsx';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { QrCamera } from './QrCamera.jsx';
import { gateEventsKey, useGateEvents, useScanTicket } from './queries.js';
import { PageTitle } from '@/components/AppShell.jsx';
import { Link } from '@/components/Link.jsx';
import { Button, ButtonLink } from '@/components/ui/button.jsx';
import { Field, Input } from '@/components/ui/field.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { errorMessage, SCAN_RESULT_COPY, STATUS } from '@/content/copy.js';
import { ApiError } from '@/lib/api.js';
import { cn } from '@/lib/cn.js';
import { formatDate, formatTime } from '@/lib/datetime.js';

// The same code held in front of the camera after "Scan next" is ignored for this long.
const REPEAT_COOLDOWN_MS = 3000;
const RECENT_LIMIT = 5;

const RESULT_ICONS = {
  accepted: CircleCheckBig,
  already_used: OctagonX,
  ticket_cancelled: TicketX,
  invalid_token: ShieldAlert,
  wrong_event: CalendarX2,
  event_not_open: TimerOff,
  ticket_replaced: TicketX,
  offline: WifiOff,
  error: ShieldAlert,
};

const CAMERA_FAILURES = {
  denied: {
    title: 'Camera access is blocked',
    body: 'Allow camera access for EventOS in your browser’s site settings, then reload this page.',
  },
  no_camera: {
    title: 'No camera found',
    body: 'Scanning needs a phone or device with a camera.',
  },
  insecure: {
    title: 'Scanning needs a secure connection',
    body: 'Browsers only allow the camera on HTTPS pages. Open EventOS through its https:// address.',
  },
  busy: {
    title: 'The camera is busy',
    body: 'Another app may be using it. Close other camera apps, then try again.',
  },
  failed: {
    title: 'The camera didn’t start',
    body: 'Reload the page and try again.',
  },
};

const whenLong = (iso) => `${formatDate(iso)}, ${formatTime(iso)}`;

// Entrance labels last for this browser tab only (QR-05), per event.
const entranceKey = (eventId) => `eventos.entrance.${eventId}`;
function readEntrance(eventId) {
  try {
    return window.sessionStorage.getItem(entranceKey(eventId)) ?? '';
  } catch {
    return '';
  }
}
function saveEntrance(eventId, label) {
  try {
    if (label) window.sessionStorage.setItem(entranceKey(eventId), label);
    else window.sessionStorage.removeItem(entranceKey(eventId));
  } catch {
    // Storage unavailable (private mode): the label lives in memory only.
  }
}

function vibrate(admit) {
  try {
    navigator.vibrate?.(admit ? 120 : [80, 60, 80, 60, 80]);
  } catch {
    // Not supported.
  }
}

function BackToEvents() {
  return (
    <Link
      to="/gate"
      className="inline-flex w-fit items-center gap-1.5 rounded-lg text-sm font-semibold text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="size-4" aria-hidden="true" />
      My events
    </Link>
  );
}

// /gate ---------------------------------------------------------------------------------

function closedReason(event) {
  if (event.status === 'draft') return 'Check-in opens once the organiser publishes this event.';
  return `Check-in is closed: this event is ${STATUS[event.status].label.toLowerCase()}.`;
}

export function GateHomePage({ user }) {
  const events = useGateEvents();
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <PageTitle>Hi {user.fullName.split(' ')[0]}</PageTitle>
        <p className="text-muted-foreground">Pick an event to start scanning tickets.</p>
      </div>

      {events.isPending ? (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading your events">
          <Skeleton className="h-36 rounded-3xl" />
          <Skeleton className="h-36 rounded-3xl" />
        </div>
      ) : events.isError ? (
        <Notice
          tone="error"
          title="We couldn’t load your events"
          action={
            <Button variant="secondary" size="sm" onClick={() => events.refetch()}>
              Try again
            </Button>
          }
        >
          {errorMessage(events.error)}
        </Notice>
      ) : events.data.length === 0 ? (
        <div className="flex flex-col gap-2 rounded-3xl border border-border bg-card p-6">
          <p className="font-semibold">You’re not on any gate team yet</p>
          <p className="text-sm text-muted-foreground">
            When an organiser adds you to an event, it’ll show up here.
          </p>
        </div>
      ) : (
        <ul className="grid gap-4 md:grid-cols-2" aria-label="Your events">
          {events.data.map((event) => (
            <li
              key={event.id}
              className="flex flex-col gap-4 rounded-3xl border border-border bg-card p-5"
            >
              <div className="flex flex-col gap-2">
                <h2 className="text-xl font-bold tracking-tight break-words">{event.title}</h2>
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <CalendarDays className="size-4 text-accent-strong" aria-hidden="true" />
                  {whenLong(event.startsAt)}
                </p>
                <p className="flex items-center gap-2 text-sm break-words text-muted-foreground">
                  <MapPin className="size-4 shrink-0 text-accent-strong" aria-hidden="true" />
                  {event.venue}
                </p>
              </div>
              {event.scanningOpen ? (
                <ButtonLink
                  to={`/gate/events/${event.id}`}
                  size="lg"
                  className="w-full"
                  aria-label={`Start scanning for ${event.title}`}
                >
                  <ScanLine aria-hidden="true" />
                  Start scanning
                </ButtonLink>
              ) : (
                <p className="rounded-2xl bg-elevated/60 px-4 py-3 text-sm">
                  {closedReason(event)}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// /gate/events/:eventId ---------------------------------------------------------------

const entranceSchema = z.object({
  label: z
    .string()
    .trim()
    .min(1, 'Name this entrance, for example “Main gate”.')
    .max(60, 'Keep it under 60 characters.'),
});

function EntranceStep({ initial, onSave }) {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm({ resolver: zodResolver(entranceSchema), defaultValues: { label: initial } });
  return (
    <form
      onSubmit={handleSubmit(({ label }) => onSave(label.trim()))}
      noValidate
      className="flex flex-col gap-5 rounded-3xl border border-border bg-card p-5 sm:p-7"
    >
      <div className="flex flex-col gap-1">
        <h2 className="flex items-center gap-2 text-lg font-bold">
          <DoorOpen className="size-5 text-accent-strong" aria-hidden="true" />
          Which entrance are you at?
        </h2>
        <p className="text-sm text-muted-foreground">
          Every check-in records it, so the organiser can see how busy each entrance gets.
        </p>
      </div>
      <Field label="Entrance name" error={errors.label?.message}>
        {(a11y) => (
          <Input {...a11y} {...register('label')} autoComplete="off" placeholder="Main gate" />
        )}
      </Field>
      <Button type="submit" size="lg">
        <ScanLine aria-hidden="true" />
        Start scanning
      </Button>
    </form>
  );
}

function ResultPanel({ scan, onNext }) {
  const copy = SCAN_RESULT_COPY[scan.result] ?? SCAN_RESULT_COPY.offline;
  const Icon = RESULT_ICONS[scan.result] ?? ShieldAlert;
  const admit = scan.result === 'accepted';
  const headline = scan.result === 'error' ? 'Not checked' : copy.headline;
  const detail = scan.result === 'error' ? scan.message : copy.detail;
  return (
    <section
      aria-label="Scan result"
      className={cn(
        'absolute inset-0 z-10 flex flex-col items-center justify-center gap-5 overflow-y-auto p-6 text-center',
        admit ? 'bg-accent text-accent-foreground' : 'bg-foreground text-background',
      )}
    >
      {/* Announced at once; the icon, headline and words carry the meaning, not the colour. */}
      <div role={admit ? 'status' : 'alert'} className="flex flex-col items-center gap-3">
        <Icon className="size-20 sm:size-24" strokeWidth={2.25} aria-hidden="true" />
        <p className="text-5xl font-extrabold tracking-tight sm:text-6xl">{headline}</p>
        {scan.ticketTypeName && (
          <p className="text-xl font-bold break-words">{scan.ticketTypeName}</p>
        )}
        <p className="max-w-sm text-base font-medium">{detail}</p>
        {scan.firstCheckIn && (
          <p className="max-w-sm text-base font-semibold">
            First checked in at {formatTime(scan.firstCheckIn.at)} ·{' '}
            {scan.firstCheckIn.entranceLabel}
          </p>
        )}
      </div>
      <button
        type="button"
        autoFocus
        onClick={onNext}
        className={cn(
          'inline-flex h-14 w-full max-w-xs items-center justify-center gap-2 rounded-2xl text-lg font-bold outline-offset-4 focus-visible:outline-3',
          admit
            ? 'bg-accent-foreground text-accent focus-visible:outline-accent-foreground'
            : 'bg-background text-foreground focus-visible:outline-background',
        )}
      >
        <ScanLine className="size-5" aria-hidden="true" />
        Scan next
      </button>
    </section>
  );
}

function RecentScans({ scans }) {
  if (scans.length === 0) return null;
  return (
    <section aria-labelledby="recent-scans-heading" className="flex flex-col gap-3">
      <h2 id="recent-scans-heading" className="text-sm font-bold text-muted-foreground">
        Recent scans
      </h2>
      <ul className="flex flex-col divide-y divide-border rounded-2xl border border-border bg-card">
        {scans.map((scan) => {
          const Icon = RESULT_ICONS[scan.result] ?? ShieldAlert;
          const copy = SCAN_RESULT_COPY[scan.result];
          return (
            <li key={scan.id} className="flex items-center gap-3 px-4 py-3 text-sm">
              <Icon
                className={cn(
                  'size-5 shrink-0',
                  scan.result === 'accepted' ? 'text-accent-strong' : 'text-foreground',
                )}
                aria-hidden="true"
              />
              <span className="font-semibold">
                {scan.result === 'error' ? 'Not checked' : copy.headline}
              </span>
              {scan.ticketTypeName && (
                <span className="min-w-0 truncate text-muted-foreground">
                  {scan.ticketTypeName}
                </span>
              )}
              <span className="ml-auto text-muted-foreground tabular-nums">
                {formatTime(scan.at)}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Scanner({ event, entrance, onChangeEntrance, onAccessLost }) {
  const scanTicket = useScanTicket(event.id);
  const [result, setResult] = useState(null);
  const [recent, setRecent] = useState([]);
  const [cameraFailure, setCameraFailure] = useState(null);
  // Decodes arrive several times a second, faster than React re-renders, so the "one scan at a
  // time" gate is a ref, checked and set synchronously. Without it, two decodes of one QR
  // code could both be sent and the second would come back "Already used".
  const gate = useRef({ busy: false, lastToken: null, ignoreUntil: 0 });

  const show = (scan) => {
    vibrate(scan.result === 'accepted');
    setResult(scan);
    setRecent((list) =>
      [{ ...scan, id: crypto.randomUUID(), at: new Date().toISOString() }, ...list].slice(
        0,
        RECENT_LIMIT,
      ),
    );
  };

  const handleDecode = (token) => {
    const state = gate.current;
    if (state.busy) return;
    if (state.lastToken === token && Date.now() < state.ignoreUntil) return;
    state.busy = true;
    state.lastToken = token;
    scanTicket.mutate(
      { token, entranceLabel: entrance },
      {
        onSuccess: show,
        onError: (error) => {
          // Access removed or event no longer assigned: stop scanning (releases the camera).
          if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
            onAccessLost();
            return;
          }
          // 401 is handled app-wide: the session ends and the sign-in page replaces this one.
          if (error instanceof ApiError && error.status === 401) return;
          show(
            error instanceof ApiError
              ? { result: 'error', message: errorMessage(error) }
              : { result: 'offline' },
          );
        },
      },
    );
  };

  // Ready for the next ticket; the one just scanned is ignored for a moment in case it is
  // still in front of the camera.
  const next = () => {
    gate.current.ignoreUntil = Date.now() + REPEAT_COOLDOWN_MS;
    gate.current.busy = false;
    setResult(null);
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-elevated/60 px-4 py-3">
        <p className="flex min-w-0 items-center gap-2 text-sm">
          <DoorOpen className="size-4 shrink-0 text-accent-strong" aria-hidden="true" />
          <span className="text-muted-foreground">Entrance:</span>
          <span className="truncate font-semibold">{entrance}</span>
        </p>
        <Button variant="ghost" size="sm" onClick={onChangeEntrance}>
          Change
        </Button>
      </div>

      {cameraFailure ? (
        <Notice tone="error" title={CAMERA_FAILURES[cameraFailure].title}>
          <span className="flex items-start gap-2">
            <CameraOff className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {CAMERA_FAILURES[cameraFailure].body}
          </span>
        </Notice>
      ) : (
        <QrCamera
          onDecode={handleDecode}
          onFailure={setCameraFailure}
          label={`Camera viewfinder. Hold a ticket’s QR code inside the frame.`}
        >
          {result && <ResultPanel scan={result} onNext={next} />}
          {scanTicket.isPending && !result && (
            <p
              role="status"
              className="absolute top-4 left-1/2 -translate-x-1/2 rounded-full bg-card px-3 py-1.5 text-sm font-semibold text-foreground"
            >
              Checking ticket…
            </p>
          )}
        </QrCamera>
      )}

      {!cameraFailure && !result && (
        <p className="text-center text-sm text-muted-foreground">
          Hold the ticket’s QR code inside the frame. It scans by itself.
        </p>
      )}

      <RecentScans scans={recent} />
    </div>
  );
}

export function ScanPage({ eventId }) {
  const events = useGateEvents();
  const queryClient = useQueryClient();
  const [entrance, setEntrance] = useState(() => readEntrance(eventId));
  const [editingEntrance, setEditingEntrance] = useState(false);
  const [accessLost, setAccessLost] = useState(false);

  if (events.isPending) {
    return (
      <div className="flex flex-col gap-6" aria-busy="true" aria-label="Loading event">
        <Skeleton className="h-5 w-24" />
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="h-80 rounded-3xl" />
      </div>
    );
  }
  if (events.isError) {
    return (
      <div className="flex flex-col gap-6">
        <BackToEvents />
        <Notice
          tone="error"
          title="We couldn’t load this event"
          action={
            <Button variant="secondary" size="sm" onClick={() => events.refetch()}>
              Try again
            </Button>
          }
        >
          {errorMessage(events.error)}
        </Notice>
      </div>
    );
  }

  const event = events.data.find((e) => e.id === eventId);
  if (!event || accessLost) {
    return (
      <div className="flex flex-col gap-6">
        <BackToEvents />
        <PageTitle>You can’t scan for this event</PageTitle>
        <Notice tone="error" title="No access">
          You’re not on this event’s gate team any more. If that’s a mistake, ask the organiser to
          add you again.
        </Notice>
      </div>
    );
  }

  const save = (label) => {
    saveEntrance(eventId, label);
    setEntrance(label);
    setEditingEntrance(false);
  };

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-6">
      <div className="flex flex-col gap-3">
        <BackToEvents />
        <PageTitle className="text-2xl break-words sm:text-3xl">{event.title}</PageTitle>
      </div>
      {!event.scanningOpen ? (
        <Notice tone="info" title="Check-in isn’t open">
          {closedReason(event)}
        </Notice>
      ) : !entrance || editingEntrance ? (
        <EntranceStep initial={entrance} onSave={save} />
      ) : (
        <GateTabs
          eventId={eventId}
          entrance={entrance}
          scanner={
            <Scanner
              event={event}
              entrance={entrance}
              onChangeEntrance={() => setEditingEntrance(true)}
              onAccessLost={() => {
                setAccessLost(true);
                queryClient.invalidateQueries({ queryKey: gateEventsKey });
              }}
            />
          }
        />
      )}
    </div>
  );
}
