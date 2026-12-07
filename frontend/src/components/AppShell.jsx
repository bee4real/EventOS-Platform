// The app frame: top bar with the wordmark, primary navigation, theme and account. On phones
// and small tablets (below lg) the navigation and account actions move into a side menu that
// opens from the left (round 3), so the bar keeps only the wordmark, HOST AN EVENT for
// signed-out visitors, and the menu button.
import { Bell, CalendarDays, LogIn, LogOut, Menu, UserPlus, X } from 'lucide-react';
import { m } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { SiteFooter } from './SiteFooter.jsx';
import { ThemeSwitcher } from './ThemeSwitcher.jsx';
import { Wordmark } from './Wordmark.jsx';
import { Button, ButtonLink } from './ui/button.jsx';
import { useToast } from './ui/toast-context.js';
import { errorMessage, ROLE_LABELS } from '@/content/copy.js';
import { useLogout } from '@/features/auth/session.js';
import { useUnreadMessages } from '@/features/messages/unread.js';
import { cn } from '@/lib/cn.js';
import { Link } from '@/components/Link.jsx';
import { navigate, signInLink, usePathname } from '@/lib/router.js';

const isCurrent = (pathname, to) => pathname === to || pathname.startsWith(`${to}/`);

// Stands out from Sign in and Create account: the inverse of the page (white on navy in the
// dark theme, navy on near-white in the light theme), in capitals.
const HOST_CLASSES =
  'bg-foreground text-background uppercase tracking-wider font-extrabold hover:bg-foreground/90';

function UnreadBadge({ count, className }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'message-glow grid h-4 min-w-4 place-items-center rounded-full bg-accent px-1 text-[0.625rem] leading-none font-bold text-accent-foreground tabular-nums',
        className,
      )}
    >
      {count > 9 ? '9+' : count}
    </span>
  );
}

const unreadLabel = (count) => `, ${count} unread ${count === 1 ? 'message' : 'messages'}`;

function SideMenu({ open, onClose, user, nav, unread, pathname, onSignOut, signingOut }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal?.();
    if (!open && dialog.open) dialog.close?.();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-label="Menu"
      onClose={onClose}
      // A click on the backdrop (outside the panel) closes the menu.
      onClick={(e) => e.target === ref.current && onClose()}
      className="side-menu m-0 h-dvh max-h-dvh w-[min(20rem,86vw)] border-r border-border bg-card p-0 text-foreground shadow-2xl backdrop:bg-background/70 backdrop:backdrop-blur-sm"
    >
      {open && (
        <div className="flex h-full flex-col">
          <div className="flex h-16 items-center justify-between border-b border-border px-4">
            <Wordmark size="sm" />
            <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close menu">
              <X aria-hidden="true" />
            </Button>
          </div>
          <nav aria-label="Main" className="flex-1 overflow-y-auto p-3">
            <ul className="flex flex-col gap-1">
              {nav.map(({ to, label, Icon = CalendarDays, messages = false }) => {
                const current = isCurrent(pathname, to);
                const badge = messages && unread > 0;
                return (
                  <li key={to}>
                    <Link
                      to={to}
                      aria-current={current ? 'page' : undefined}
                      className={cn(
                        'flex h-12 items-center gap-3 rounded-xl px-3 font-semibold transition-colors',
                        current
                          ? 'bg-elevated text-foreground'
                          : 'text-muted-foreground hover:bg-elevated/60 hover:text-foreground',
                      )}
                    >
                      <Icon className="size-5" aria-hidden="true" />
                      <span className="flex-1">{label}</span>
                      {badge && (
                        <>
                          <UnreadBadge count={unread} className="h-5 min-w-5 text-xs" />
                          <span className="sr-only">{unreadLabel(unread)}</span>
                        </>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
          <div className="flex flex-col gap-3 border-t border-border p-4">
            <ThemeSwitcher />
            {user ? (
              <>
                <div className="leading-tight">
                  <p className="font-semibold">{user.fullName}</p>
                  <p className="text-sm text-muted-foreground">{ROLE_LABELS[user.role]}</p>
                </div>
                <ButtonLink to="/settings/notifications" variant="secondary">
                  <Bell aria-hidden="true" />
                  Email notifications
                </ButtonLink>
                <Button variant="ghost" onClick={onSignOut} loading={signingOut}>
                  {!signingOut && <LogOut aria-hidden="true" />}
                  Sign out
                </Button>
              </>
            ) : (
              <>
                <ButtonLink to="/host" className={HOST_CLASSES}>
                  Host an event
                </ButtonLink>
                <ButtonLink to={signInLink(pathname)} variant="secondary">
                  <LogIn aria-hidden="true" />
                  Sign in
                </ButtonLink>
                <ButtonLink to={`/register?next=${encodeURIComponent(pathname)}`}>
                  <UserPlus aria-hidden="true" />
                  Create account
                </ButtonLink>
              </>
            )}
          </div>
        </div>
      )}
    </dialog>
  );
}

export function AppShell({ user, nav = [], footer = false, children }) {
  const pathname = usePathname();
  const logout = useLogout();
  const toast = useToast();
  const unread = useUnreadMessages(user);
  // The menu belongs to the page it was opened on, so following a link closes it.
  const [menuPage, setMenuPage] = useState(null);
  const menuOpen = menuPage === pathname;
  const setMenuOpen = (open) => setMenuPage(open ? pathname : null);

  const signOut = () =>
    logout.mutate(undefined, {
      onSuccess: () => {
        setMenuOpen(false);
        navigate('/login', { replace: true });
      },
      onError: (error) => toast.show(errorMessage(error), 'error'),
    });

  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-accent focus:px-4 focus:py-2 focus:text-accent-foreground"
      >
        Skip to content
      </a>
      {/* Solid background: content scrolling underneath must never lower the contrast of the
          header's text (WCAG 1.4.3). */}
      <header className="sticky top-0 z-30 border-b border-border bg-background print:hidden">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-3 px-4 sm:px-6 lg:gap-4">
          <Button
            variant="ghost"
            size="icon"
            className="relative -ml-2 lg:hidden"
            onClick={() => setMenuOpen(true)}
            aria-label={`Open menu${unread > 0 ? unreadLabel(unread) : ''}`}
            aria-haspopup="dialog"
            aria-expanded={menuOpen}
          >
            <Menu aria-hidden="true" />
            {unread > 0 && <UnreadBadge count={unread} className="absolute top-0.5 right-0.5" />}
          </Button>
          <Link
            to={user && user.role !== 'attendee' ? (nav[0]?.to ?? '/') : '/'}
            className="rounded-lg"
          >
            <Wordmark size="sm" />
          </Link>
          <nav aria-label="Main" className="ml-2 hidden lg:block">
            <ul className="flex items-center gap-1">
              {nav.map(({ to, label, Icon = CalendarDays, messages = false }) => {
                const current = isCurrent(pathname, to);
                const badge = messages && unread > 0;
                return (
                  <li key={to}>
                    <Link
                      to={to}
                      aria-current={current ? 'page' : undefined}
                      className={cn(
                        'inline-flex h-9 items-center gap-2 rounded-lg px-3 text-sm font-semibold transition-colors',
                        current
                          ? 'bg-elevated text-foreground'
                          : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      <span className="relative inline-flex">
                        <Icon className="size-4" aria-hidden="true" />
                        {/* Unread messages: a glowing count (the number, not only the glow or
                            colour, carries the meaning; reduced motion keeps a static ring). */}
                        {badge && (
                          <UnreadBadge count={unread} className="absolute -top-2 -right-2.5" />
                        )}
                      </span>
                      {label}
                      {badge && <span className="sr-only">{unreadLabel(unread)}</span>}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
          <div className="ml-auto flex items-center gap-2 sm:gap-3">
            <ThemeSwitcher className="hidden lg:inline-flex" />
            {user ? (
              <div className="hidden items-center gap-2 lg:flex">
                <div className="hidden text-right leading-tight lg:block">
                  <p className="text-sm font-semibold">{user.fullName}</p>
                  <p className="text-xs text-muted-foreground">{ROLE_LABELS[user.role]}</p>
                </div>
                <ButtonLink
                  to="/settings/notifications"
                  variant="ghost"
                  size="icon"
                  aria-label="Email notifications"
                >
                  <Bell aria-hidden="true" />
                </ButtonLink>
                <Button variant="ghost" size="sm" onClick={signOut} loading={logout.isPending}>
                  {!logout.isPending && <LogOut aria-hidden="true" />}
                  Sign out
                </Button>
              </div>
            ) : (
              <>
                <ButtonLink to="/host" size="sm" className={HOST_CLASSES}>
                  Host an event
                </ButtonLink>
                <ButtonLink
                  to={signInLink(pathname)}
                  variant="ghost"
                  size="sm"
                  className="hidden lg:inline-flex"
                >
                  Sign in
                </ButtonLink>
                <ButtonLink
                  to={`/register?next=${encodeURIComponent(pathname)}`}
                  size="sm"
                  className="hidden lg:inline-flex"
                >
                  Create account
                </ButtonLink>
              </>
            )}
          </div>
        </div>
      </header>
      <SideMenu
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        user={user}
        nav={nav}
        unread={unread}
        pathname={pathname}
        onSignOut={signOut}
        signingOut={logout.isPending}
      />
      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 pt-8 pb-24 sm:px-6 sm:pt-12">
        {/* FB-26: a gentle page transition (reduced-motion users get none, via MotionConfig). */}
        <m.div
          key={pathname}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25, ease: [0.2, 0.8, 0.2, 1] }}
        >
          {children}
        </m.div>
      </main>
      {footer && <SiteFooter />}
    </div>
  );
}

// A page title that receives focus on navigation, so screen-reader users hear where they are.
export function PageTitle({ children, className }) {
  const ref = useRef(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, []);
  return (
    <h1
      tabIndex={-1}
      ref={ref}
      className={cn('text-3xl font-extrabold tracking-tight outline-none sm:text-4xl', className)}
    >
      {children}
    </h1>
  );
}
