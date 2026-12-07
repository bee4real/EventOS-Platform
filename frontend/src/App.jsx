// Application routes. Anyone can browse published events; signing in unlocks each role's
// own screens. The backend enforces every permission (SEC-05); these redirects only keep
// people on screens that make sense for them.
import {
  CalendarDays,
  CalendarSearch,
  ChartColumn,
  Info,
  LayoutDashboard,
  MessageCircle,
  ScanLine,
  Ticket,
  UserRound,
  Users,
} from 'lucide-react';
import { lazy, Suspense, useEffect } from 'react';
import { AppShell, PageTitle } from '@/components/AppShell.jsx';
import { Wordmark } from '@/components/Wordmark.jsx';
import { ButtonLink } from '@/components/ui/button.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { errorMessage } from '@/content/copy.js';
import { PublicEventPage } from '@/features/attendee/PublicEventPage.jsx';
import { LoginPage } from '@/features/auth/LoginPage.jsx';
import { RegisterPage } from '@/features/auth/RegisterPage.jsx';
import { ResetPage } from '@/features/auth/ResetPage.jsx';
import { SetupPage } from '@/features/auth/SetupPage.jsx';
import { homeFor, useSession } from '@/features/auth/session.js';
import { AboutPage } from '@/features/discover/AboutPage.jsx';
import { LandingPage } from '@/features/discover/LandingPage.jsx';
import { OrganiserProfilePage } from '@/features/organisers/OrganiserProfilePage.jsx';
import { MessagesPage, NotificationSettingsPage } from '@/features/messages/MessagesPages.jsx';
import { matchPath, navigate, safeNextPath, signInLink, usePathname } from '@/lib/router.js';

// FB-26 performance: heavy screens (charts, the QR scanner, the admin console) are loaded
// only when first opened, keeping the first page small.
const named = (load, name) => lazy(() => load().then((m) => ({ default: m[name] })));
const AnalyticsOverviewPage = named(
  () => import('@/features/analytics/AnalyticsOverviewPage.jsx'),
  'AnalyticsOverviewPage',
);
const EventAnalyticsPage = named(
  () => import('@/features/analytics/EventAnalyticsPage.jsx'),
  'EventAnalyticsPage',
);
const AdminPage = named(() => import('@/features/admin/AdminPages.jsx'), 'AdminPage');
const HostApplicationPage = named(
  () => import('@/features/admin/AdminPages.jsx'),
  'HostApplicationPage',
);
const GateHomePage = named(() => import('@/features/gate/GatePages.jsx'), 'GateHomePage');
const ScanPage = named(() => import('@/features/gate/GatePages.jsx'), 'ScanPage');
const EventDetailPage = named(
  () => import('@/features/events/EventDetailPage.jsx'),
  'EventDetailPage',
);
const EventCreatePage = named(
  () => import('@/features/events/EventFormPages.jsx'),
  'EventCreatePage',
);
const EventEditPage = named(() => import('@/features/events/EventFormPages.jsx'), 'EventEditPage');
const EventsDashboard = named(
  () => import('@/features/events/EventsDashboard.jsx'),
  'EventsDashboard',
);
const ProfileEditorPage = named(
  () => import('@/features/organisers/ProfileEditorPage.jsx'),
  'ProfileEditorPage',
);
const TeamPage = named(() => import('@/features/organisers/TeamPage.jsx'), 'TeamPage');
const MyTicketsPage = named(
  () => import('@/features/attendee/MyTicketsPages.jsx'),
  'MyTicketsPage',
);
const TicketPage = named(() => import('@/features/attendee/MyTicketsPages.jsx'), 'TicketPage');
const OrderPage = named(() => import('@/features/attendee/OrderPage.jsx'), 'OrderPage');

// Every account with messaging has a Messages tab (FB-13 / FB-17); `messages` adds the
// header's unread badge.
const SUB_ORGANISER_NAV = [
  { to: '/organiser/events', label: 'Events', Icon: CalendarDays },
  { to: '/organiser/analytics', label: 'Analytics', Icon: ChartColumn },
  { to: '/messages', label: 'Messages', Icon: MessageCircle, messages: true },
];
const ORGANISER_NAV = [
  ...SUB_ORGANISER_NAV,
  { to: '/organiser/team', label: 'Team', Icon: Users },
  { to: '/organiser/profile', label: 'Profile', Icon: UserRound },
];
const BROWSE_NAV = [
  { to: '/events', label: 'Events', Icon: CalendarSearch },
  { to: '/about', label: 'About', Icon: Info },
];
// Signed-out visitors also get the header's HOST AN EVENT button (AppShell).
const PUBLIC_NAV = BROWSE_NAV;
const ATTENDEE_NAV = [
  ...BROWSE_NAV,
  { to: '/tickets', label: 'My tickets', Icon: Ticket },
  { to: '/messages', label: 'Messages', Icon: MessageCircle, messages: true },
];

const GATE_NAV = [
  { to: '/gate', label: 'Scan tickets', Icon: ScanLine },
  { to: '/messages', label: 'Messages', Icon: MessageCircle, messages: true },
];
const ADMIN_NAV = [
  { to: '/admin', label: 'Overview', Icon: LayoutDashboard },
  { to: '/messages', label: 'Messages', Icon: MessageCircle, messages: true },
];

const navFor = (user) =>
  ({
    organiser: ORGANISER_NAV,
    sub_organiser: SUB_ORGANISER_NAV,
    attendee: ATTENDEE_NAV,
    gate_staff: GATE_NAV,
    admin: ADMIN_NAV,
  })[user?.role] ?? (user ? [] : PUBLIC_NAV);

// Open to everyone, signed in or not.
const PUBLIC_ROUTES = [
  ['/', (_params, user) => <LandingPage user={user} />],
  ['/about', () => <AboutPage />],
  ['/host', () => <HostApplicationPage />],
  [
    '/organisers/:organiserId',
    ({ organiserId }, user) => (
      <OrganiserProfilePage key={organiserId} organiserId={organiserId} user={user} />
    ),
  ],
  // Round 3: the events page IS the landing page (one design, one explorer).
  ['/events', (_params, user) => <LandingPage user={user} />],
  [
    '/events/:eventId',
    ({ eventId }, user) => <PublicEventPage key={eventId} eventId={eventId} user={user} />,
  ],
];

const ATTENDEE_ROUTES = [
  ['/tickets', () => <MyTicketsPage />],
  ['/tickets/:ticketId', ({ ticketId }) => <TicketPage key={ticketId} ticketId={ticketId} />],
  ['/orders/:orderId', ({ orderId }) => <OrderPage key={orderId} orderId={orderId} />],
];

// Every signed-in account (FB-23). Messages: one inbox for every role (round 3); the
// backend decides which conversations each account may see.
const ACCOUNT_ROUTES = [
  ['/settings/notifications', () => <NotificationSettingsPage />],
  ['/messages', (_params, user) => <MessagesPage user={user} />],
  [
    '/messages/:conversationId',
    ({ conversationId }, user) => <MessagesPage user={user} conversationId={conversationId} />,
  ],
];

function matchRoute(routes, pathname) {
  for (const [pattern, render] of routes) {
    const params = matchPath(pattern, pathname);
    if (params) return (user) => render(params, user);
  }
  return null;
}

const ORGANISER_ROUTES = [
  ['/organiser/events', () => <EventsDashboard />],
  ['/organiser/events/new', () => <EventCreatePage />],
  [
    '/organiser/events/:eventId',
    ({ eventId }) => <EventDetailPage key={eventId} eventId={eventId} />,
  ],
  [
    '/organiser/events/:eventId/edit',
    ({ eventId }) => <EventEditPage key={eventId} eventId={eventId} />,
  ],
  [
    '/organiser/events/:eventId/analytics',
    ({ eventId }) => <EventAnalyticsPage key={eventId} eventId={eventId} />,
  ],
  ['/organiser/analytics', () => <AnalyticsOverviewPage />],
  ['/organiser/profile', () => <ProfileEditorPage />],
  ['/organiser/team', (_params, user) => <TeamPage isOwner={user.role === 'organiser'} />],
];

// Gate staff: their assigned events, then the scanner for one of them.
const GATE_ROUTES = [
  ['/gate', (_params, user) => <GateHomePage user={user} />],
  ['/gate/events/:eventId', ({ eventId }) => <ScanPage key={eventId} eventId={eventId} />],
];

function Redirect({ to }) {
  useEffect(() => navigate(to, { replace: true }), [to]);
  return null;
}

function NotFound({ home }) {
  return (
    <div className="flex flex-col items-start gap-4">
      <PageTitle>We couldn’t find that page</PageTitle>
      <p className="text-muted-foreground">The link may be old, or the page may have moved.</p>
      <ButtonLink to={home}>Go to your home page</ButtonLink>
    </div>
  );
}

function PageLoading() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading">
      <Skeleton className="h-10 w-2/3" />
      <Skeleton className="h-64 rounded-3xl" />
    </div>
  );
}

function SplashLoading() {
  return (
    <div
      className="grid min-h-dvh place-items-center"
      aria-busy="true"
      aria-label="Loading EventOS"
    >
      <div className="flex flex-col items-center gap-6">
        <Wordmark size="lg" />
        <Skeleton className="h-1.5 w-40 rounded-full" />
      </div>
    </div>
  );
}

export default function App() {
  const pathname = usePathname();
  const session = useSession();

  if (session.isPending) return <SplashLoading />;
  if (session.isError) {
    return (
      <main
        id="main"
        className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 px-4"
      >
        <Wordmark size="lg" />
        <Notice tone="error" title="EventOS isn’t responding">
          {errorMessage(session.error)}
        </Notice>
      </main>
    );
  }

  const user = session.data.user;
  const home = user ? homeFor(user.role) : '/';

  if (['/login', '/register', '/setup', '/reset'].includes(pathname)) {
    if (user) return <Redirect to={safeNextPath() ?? home} />;
    if (pathname === '/setup') return <SetupPage />;
    if (pathname === '/reset') return <ResetPage />;
    return pathname === '/login' ? <LoginPage /> : <RegisterPage />;
  }
  // The landing page is for visitors and attendees; staff roles go straight to their home.
  if (pathname === '/' && user && user.role !== 'attendee') return <Redirect to={home} />;

  const shell = (content, { footer = false } = {}) => (
    <AppShell user={user} nav={navFor(user)} footer={footer}>
      <Suspense fallback={<PageLoading />}>{content}</Suspense>
    </AppShell>
  );

  // FB-22: public pages share the site footer.
  const publicPage = matchRoute(PUBLIC_ROUTES, pathname);
  if (publicPage) return shell(publicPage(user), { footer: true });

  // Everything else needs an account; come back here after signing in.
  if (!user) return <Redirect to={signInLink(pathname)} />;

  const rolePage =
    (['organiser', 'sub_organiser'].includes(user.role) &&
      matchRoute(ORGANISER_ROUTES, pathname)) ||
    (user.role === 'attendee' && matchRoute(ATTENDEE_ROUTES, pathname)) ||
    (user.role === 'gate_staff' && matchRoute(GATE_ROUTES, pathname)) ||
    (user.role === 'admin' && pathname === '/admin' && (() => <AdminPage />)) ||
    matchRoute(ACCOUNT_ROUTES, pathname);
  if (rolePage) return shell(rolePage(user), { footer: user.role === 'attendee' });

  return shell(<NotFound home={home} />);
}
