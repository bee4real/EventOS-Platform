// FB-20 landing page: search, categories, Top Picks chosen by the EventOS team, what's coming
// up, and a way in for organisers (FB-25). Visual rather than text-heavy. Served at both / and
// /events (round 3): the "Coming up" section is the full event explorer, so search, category
// and calendar choices stay on this page and scroll to the results.
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, CalendarDays, Star } from 'lucide-react';
import { m } from 'motion/react';
import { useEffect } from 'react';
import { EventCard } from '@/components/EventCard.jsx';
import { Link } from '@/components/Link.jsx';
import { Button } from '@/components/ui/button.jsx';
import { CATEGORY_ICONS } from '@/content/category-icons.js';
import { CATEGORIES } from '@/content/copy.js';
import { EventsExplorer, SearchBox } from '@/features/attendee/EventsBrowsePage.jsx';
import { api } from '@/lib/api.js';
import { useSearchParams } from '@/lib/router.js';
import { scrollToSection } from '@/lib/scroll.js';
import { updateSearch } from '@/lib/search-params.js';

const rise = (delay = 0) => ({
  initial: { opacity: 0, y: 16 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.5, delay, ease: [0.2, 0.8, 0.2, 1] },
});

// A decorative stack of tickets for the hero (hidden from assistive technology).
function TicketStack() {
  const tickets = [
    { rotate: -9, x: -18, y: 22, tone: 'bg-elevated', delay: 0.15 },
    { rotate: 5, x: 22, y: 8, tone: 'bg-card', delay: 0.25 },
    { rotate: -2, x: 0, y: -12, tone: 'bg-accent', delay: 0.35 },
  ];
  return (
    <div aria-hidden="true" className="relative mx-auto h-64 w-72 sm:h-80 sm:w-80">
      {tickets.map((t, i) => (
        <m.div
          key={i}
          initial={{ opacity: 0, y: 40, rotate: 0 }}
          animate={{ opacity: 1, y: t.y, x: t.x, rotate: t.rotate }}
          transition={{ type: 'spring', stiffness: 120, damping: 16, delay: t.delay }}
          whileHover={{ y: t.y - 8 }}
          className={`absolute inset-x-6 top-10 flex h-40 overflow-hidden rounded-3xl border border-border shadow-xl ${t.tone}`}
        >
          <div className="flex w-20 flex-col items-center justify-center border-r-2 border-dashed border-background">
            <span
              className={
                i === 2
                  ? 'text-xs font-bold text-accent-foreground'
                  : 'text-xs font-bold text-muted-foreground'
              }
            >
              NOV
            </span>
            <span
              className={
                i === 2 ? 'text-4xl font-black text-accent-foreground' : 'text-4xl font-black'
              }
            >
              {[14, 21, 28][i]}
            </span>
          </div>
          <div className="flex flex-1 flex-col justify-between p-4">
            <div className="flex flex-col gap-2">
              <span
                className={
                  i === 2
                    ? 'h-3 w-28 rounded-full bg-accent-foreground/70'
                    : 'h-3 w-28 rounded-full bg-foreground/30'
                }
              />
              <span
                className={
                  i === 2
                    ? 'h-2.5 w-20 rounded-full bg-accent-foreground/40'
                    : 'h-2.5 w-20 rounded-full bg-foreground/15'
                }
              />
            </div>
            <div className="grid size-12 grid-cols-3 gap-0.5 self-end rounded-md bg-white p-1">
              {Array.from({ length: 9 }, (_, j) => (
                <span
                  key={j}
                  className={[0, 2, 4, 6, 7].includes(j) ? 'bg-black/90' : 'bg-white'}
                />
              ))}
            </div>
          </div>
        </m.div>
      ))}
    </div>
  );
}

const useTopPicks = () =>
  useQuery({
    queryKey: ['top-picks'],
    queryFn: async () => (await api('/top-picks')).events,
    retry: false,
  });

function Section({ id, eyebrow, title, action, children }) {
  return (
    <section id={id} aria-labelledby={`${id}-heading`} className="flex scroll-mt-24 flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          {eyebrow && <p className="text-sm font-semibold text-accent-strong">{eyebrow}</p>}
          <h2
            id={`${id}-heading`}
            tabIndex={-1}
            className="text-2xl font-extrabold tracking-tight outline-none sm:text-3xl"
          >
            {title}
          </h2>
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

// After a filter change, wait for the new URL to render before scrolling to the results.
const showResults = () => requestAnimationFrame(() => scrollToSection('coming-up'));

export function LandingPage({ user }) {
  const params = useSearchParams();
  const picks = useTopPicks();
  const hasPicks = picks.data?.length > 0;

  // Arriving with filters in the link (a shared search, a category, the calendar): start at
  // the results rather than the top of the page.
  useEffect(() => {
    const linked = ['q', 'categories', 'scope', 'view'].some((key) => params.has(key));
    if (linked) showResults();
    // Only on arrival; later filter changes scroll on their own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="flex flex-col gap-16 sm:gap-20">
      <section className="grid items-center gap-10 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <div className="flex flex-col gap-6">
          <m.p
            {...rise()}
            className="inline-flex w-fit items-center gap-2 rounded-full border border-border bg-card px-3 py-1 text-sm font-semibold"
          >
            <span className="size-2 rounded-full bg-accent-strong" aria-hidden="true" />
            Independent events from local organisers
          </m.p>
          <m.h1
            {...rise(0.05)}
            className="text-4xl leading-[1.05] font-black tracking-tight text-balance sm:text-6xl"
          >
            Find something worth <span className="text-accent-strong">showing up</span> for.
          </m.h1>
          <m.p {...rise(0.1)} className="max-w-xl text-lg text-muted-foreground">
            Live music, food, workshops and nights out from local organisers. Tickets on your phone,
            paid with M-Pesa, scanned at the door.
          </m.p>
          <m.div {...rise(0.15)}>
            <SearchBox
              id="hero-search"
              onSearch={(q) => {
                updateSearch(params, { q });
                showResults();
              }}
            />
          </m.div>
          <m.div {...rise(0.2)} className="flex flex-wrap gap-3">
            {/* Straight to the Top Picks, or to what's coming up when there are none. */}
            <Button size="lg" onClick={() => scrollToSection(hasPicks ? 'top-picks' : 'coming-up')}>
              Browse events
              <ArrowRight aria-hidden="true" />
            </Button>
            <Button
              variant="secondary"
              size="lg"
              onClick={() => {
                updateSearch(params, { view: 'calendar' });
                showResults();
              }}
            >
              <CalendarDays aria-hidden="true" />
              Calendar
            </Button>
          </m.div>
        </div>
        <TicketStack />
      </section>

      <Section id="categories" title="Browse by category">
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {Object.entries(CATEGORIES).map(([key, label], i) => {
            const Icon = CATEGORY_ICONS[key];
            return (
              <m.li
                key={key}
                initial={{ opacity: 0, y: 10 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, margin: '-40px' }}
                transition={{ duration: 0.35, delay: i * 0.03 }}
              >
                <button
                  type="button"
                  onClick={() => {
                    updateSearch(params, { categories: [key], scope: '', view: '' });
                    showResults();
                  }}
                  className="group flex h-full w-full flex-col gap-3 rounded-2xl border border-border bg-card p-4 text-left transition-[border-color,transform] hover:-translate-y-0.5 hover:border-muted-foreground"
                >
                  <span className="grid size-10 place-items-center rounded-xl bg-elevated text-accent-strong transition-colors group-hover:bg-accent group-hover:text-accent-foreground">
                    <Icon className="size-5" aria-hidden="true" />
                  </span>
                  <span className="font-semibold">{label}</span>
                </button>
              </m.li>
            );
          })}
        </ul>
      </Section>

      {hasPicks && (
        <Section
          id="top-picks"
          eyebrow={
            <span className="inline-flex items-center gap-1.5">
              <Star className="size-4 fill-current" aria-hidden="true" />
              Chosen by the EventOS team
            </span>
          }
          title="Top picks"
        >
          <ul className="grid gap-3 md:grid-cols-2">
            {picks.data.map((event, i) => (
              <EventCard key={event.id} event={event} index={i} />
            ))}
          </ul>
        </Section>
      )}

      <EventsExplorer />

      {(!user || user.role === 'attendee') && (
        <m.section
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          transition={{ duration: 0.5 }}
          aria-labelledby="host-heading"
          className="relative overflow-hidden rounded-3xl bg-accent p-8 text-accent-foreground sm:p-12"
        >
          <div className="relative flex max-w-xl flex-col gap-4">
            <h2 id="host-heading" className="text-3xl font-black tracking-tight">
              Hosting an event?
            </h2>
            <p className="text-lg">
              Sell tickets with M-Pesa, scan QR codes at the door, and see who actually turned up —
              arrivals by hour, by entrance, and how close your forecast was.
            </p>
            <div className="flex flex-wrap gap-3">
              <Link
                to="/host"
                className="inline-flex h-12 items-center gap-2 rounded-xl bg-accent-foreground px-6 font-semibold text-accent transition-transform active:translate-y-px"
              >
                Get an organiser account
                <ArrowRight className="size-4" aria-hidden="true" />
              </Link>
              <Link
                to="/about"
                className="inline-flex h-12 items-center rounded-xl px-4 font-semibold underline underline-offset-4"
              >
                How EventOS works
              </Link>
            </div>
          </div>
        </m.section>
      )}
    </div>
  );
}
