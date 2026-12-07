// Two-panel layout for sign-in and registration: brand panel on large screens, form on the
// right (full width on phones).
import { ArrowLeft } from 'lucide-react';
import { Link } from '@/components/Link.jsx';
import { ThemeSwitcher } from '@/components/ThemeSwitcher.jsx';
import { Wordmark } from '@/components/Wordmark.jsx';

export function AuthLayout({ title, intro, children }) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.1fr_1fr]">
      <aside className="relative hidden overflow-hidden border-r border-border bg-card lg:flex lg:flex-col lg:justify-between lg:p-12">
        <Wordmark size="lg" />
        <div className="relative z-10 flex max-w-md flex-col gap-4">
          <p className="text-4xl leading-tight font-extrabold tracking-tight">
            Run the night, <span className="text-accent-strong">not the spreadsheet.</span>
          </p>
          <p className="text-lg text-muted-foreground">
            Events, tickets, the door and the numbers that matter, all in one place.
          </p>
        </div>
        <p className="text-sm text-muted-foreground">Made for independent organisers.</p>
        <div aria-hidden="true" className="ticket-pattern pointer-events-none absolute inset-0" />
      </aside>

      <main id="main" className="flex flex-col px-4 py-6 sm:px-8">
        <div className="flex items-center justify-between gap-3">
          <Link
            to="/events"
            className="inline-flex items-center gap-1.5 rounded-lg text-sm font-semibold text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            Browse events
          </Link>
          <ThemeSwitcher />
        </div>
        <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-8 py-10">
          <Wordmark size="sm" className="lg:hidden" />
          <div className="flex flex-col gap-2">
            <h1 className="text-3xl font-extrabold tracking-tight">{title}</h1>
            <p className="text-muted-foreground">{intro}</p>
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
