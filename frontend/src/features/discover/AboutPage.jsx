// FB-20: a concise, visual About page — what EventOS is, who it helps and what it does.
import {
  ArrowRight,
  ChartColumn,
  DoorOpen,
  QrCode,
  ShieldCheck,
  Smartphone,
  Ticket,
  TrendingUp,
  Users,
} from 'lucide-react';
import { m } from 'motion/react';
import { PageTitle } from '@/components/AppShell.jsx';
import { ButtonLink } from '@/components/ui/button.jsx';

const FEATURES = [
  [
    Ticket,
    'Tickets in minutes',
    'Paid, free, group and guest-list tickets, with capacity always enforced.',
  ],
  [
    Smartphone,
    'M-Pesa checkout',
    'Attendees pay with an STK prompt on their phone. No cards needed.',
  ],
  [
    QrCode,
    'Fast, safe check-in',
    'Every ticket has a secure QR code that works once — no duplicates at the door.',
  ],
  [
    DoorOpen,
    'Entrance load',
    'See arrivals per entrance as they happen, with clear warnings when one gets busy.',
  ],
  [
    TrendingUp,
    'Attendance forecasts',
    'An explainable estimate of who will actually turn up, checked against reality afterwards.',
  ],
  [
    ChartColumn,
    'Reports that matter',
    'Sales, no-shows, peak arrival times and a clear financial summary you can print.',
  ],
];

const AUDIENCES = [
  [
    Users,
    'For attendees',
    'Discover events, follow organisers you love and keep every ticket in one place.',
  ],
  [
    ShieldCheck,
    'For organisers',
    'Run the whole event — team, gate staff and payments — from one dashboard.',
  ],
  [
    DoorOpen,
    'For gate staff',
    'A simple phone-first scanner with big, clear accept and reject screens.',
  ],
];

const card = (i) => ({
  initial: { opacity: 0, y: 14 },
  whileInView: { opacity: 1, y: 0 },
  viewport: { once: true, margin: '-40px' },
  transition: { duration: 0.4, delay: (i % 3) * 0.06 },
});

export function AboutPage() {
  return (
    <div className="flex flex-col gap-16">
      <section className="flex max-w-3xl flex-col gap-5">
        <p className="text-sm font-semibold text-accent-strong">About EventOS</p>
        <PageTitle className="text-4xl leading-tight sm:text-5xl">
          More than “how many tickets were sold”.
        </PageTitle>
        <p className="text-lg text-muted-foreground">
          EventOS is an event management and analytics platform for independent organisers. It
          brings ticketing, M-Pesa payments and QR check-in together — and then shows organisers
          what really happened: who came, when they arrived, and through which door.
        </p>
      </section>

      <section aria-labelledby="audiences-heading" className="flex flex-col gap-5">
        <h2 id="audiences-heading" className="sr-only">
          Who it’s for
        </h2>
        <ul className="grid gap-3 md:grid-cols-3">
          {AUDIENCES.map(([Icon, title, text], i) => (
            <m.li
              key={title}
              {...card(i)}
              className="flex flex-col gap-3 rounded-3xl border border-border bg-card p-6"
            >
              <span className="grid size-11 place-items-center rounded-2xl bg-accent text-accent-foreground">
                <Icon className="size-5" aria-hidden="true" />
              </span>
              <h3 className="text-lg font-bold">{title}</h3>
              <p className="text-muted-foreground">{text}</p>
            </m.li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="features-heading" className="flex flex-col gap-6">
        <h2 id="features-heading" className="text-2xl font-extrabold tracking-tight sm:text-3xl">
          What it does
        </h2>
        <ul className="grid gap-x-8 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map(([Icon, title, text], i) => (
            <m.li key={title} {...card(i)} className="flex gap-4">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-elevated text-accent-strong">
                <Icon className="size-5" aria-hidden="true" />
              </span>
              <div className="flex flex-col gap-1">
                <h3 className="font-bold">{title}</h3>
                <p className="text-sm text-muted-foreground">{text}</p>
              </div>
            </m.li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col items-start gap-4 rounded-3xl border border-border bg-card p-8 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-1">
          <h2 className="text-xl font-bold">Ready when you are</h2>
          <p className="text-muted-foreground">Find an event, or apply to host your own.</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <ButtonLink to="/events">
            Browse events
            <ArrowRight aria-hidden="true" />
          </ButtonLink>
          <ButtonLink to="/host" variant="secondary">
            Host an event
          </ButtonLink>
        </div>
      </section>
    </div>
  );
}
