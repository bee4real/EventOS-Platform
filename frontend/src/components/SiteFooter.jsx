// FB-22: the footer shared by public-facing pages. Theme tokens only, so it works in both
// themes; stacks into columns on phones.
import { Link } from '@/components/Link.jsx';
import { ThemeSwitcher } from '@/components/ThemeSwitcher.jsx';
import { Wordmark } from '@/components/Wordmark.jsx';

const COLUMNS = [
  [
    'Discover',
    [
      ['/events', 'All events'],
      ['/events?view=calendar', 'Calendar'],
      ['/events?scope=past', 'Past events'],
    ],
  ],
  [
    'Organisers',
    [
      ['/host', 'Host an event'],
      ['/login', 'Organiser sign in'],
      ['/setup', 'Set up a staff account'],
    ],
  ],
  [
    'EventOS',
    [
      ['/about', 'About'],
      ['/register', 'Create an account'],
      ['/tickets', 'My tickets'],
    ],
  ],
];

export function SiteFooter() {
  return (
    <footer className="mt-16 border-t border-border bg-card print:hidden">
      <div className="mx-auto grid max-w-6xl gap-10 px-4 py-12 sm:px-6 md:grid-cols-[1.3fr_2fr]">
        <div className="flex flex-col gap-4">
          <Wordmark size="sm" />
          <p className="max-w-xs text-sm text-muted-foreground">
            Events made simple — tickets, M-Pesa payments, QR check-in and attendance insights for
            independent organisers.
          </p>
          <ThemeSwitcher className="w-fit" />
        </div>
        <nav aria-label="Footer" className="grid grid-cols-2 gap-8 sm:grid-cols-3">
          {COLUMNS.map(([title, links]) => (
            <div key={title} className="flex flex-col gap-3">
              <h2 className="text-xs font-bold tracking-widest text-muted-foreground uppercase">
                {title}
              </h2>
              <ul className="flex flex-col gap-2">
                {links.map(([to, label]) => (
                  <li key={to}>
                    <Link
                      to={to}
                      className="text-sm font-medium transition-colors hover:text-accent-strong"
                    >
                      {label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </div>
      <div className="border-t border-border">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-4 py-5 text-xs text-muted-foreground sm:flex-row sm:justify-between sm:px-6">
          <p>© {new Date().getFullYear()} EventOS · A USIU-Africa final-year project</p>
          <p>Times in East Africa Time (EAT) · Venue data © OpenStreetMap contributors</p>
        </div>
      </div>
    </footer>
  );
}
