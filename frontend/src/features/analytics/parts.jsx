// Building blocks for the analytics pages. Every figure is shown as text; bars are a visual
// aid only, so nothing depends on colour or shape alone (WCAG 1.4.1). Bars use the
// chart-safe accent (accent-strong, DS-03a) in both themes.
import { FlaskConical } from 'lucide-react';
import { ANALYTICS } from '@/content/copy.js';
import { cn } from '@/lib/cn.js';
import { AnimatedValue } from '@/components/AnimatedValue.jsx';

export function Section({ id, title, description, action, children, className }) {
  return (
    <section
      aria-labelledby={id}
      className={cn(
        'flex flex-col gap-5 rounded-3xl border border-border bg-card p-5 break-inside-avoid sm:p-7',
        className,
      )}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-1">
          <h2 id={id} className="text-lg font-bold">
            {title}
          </h2>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

// A headline figure. `detail` is a short supporting line under the value.
export function StatCard({ icon: Icon, label, value, detail }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-3xl border border-border bg-card p-5 break-inside-avoid">
      <dt className="flex items-center gap-2 text-sm font-semibold text-muted-foreground">
        {Icon && <Icon className="size-4 shrink-0 text-accent-strong" aria-hidden="true" />}
        {label}
      </dt>
      <dd className="flex flex-col gap-1">
        <span className="text-3xl font-extrabold tracking-tight tabular-nums">
          <AnimatedValue value={value} />
        </span>
        {detail && <span className="text-sm text-muted-foreground">{detail}</span>}
      </dd>
    </div>
  );
}

// A proportion bar. Decorative: the value it shows is always written next to it.
export function Meter({ value, className }) {
  const width = Math.max(0, Math.min(1, value ?? 0)) * 100;
  return (
    <div
      aria-hidden="true"
      className={cn('h-2 w-full overflow-hidden rounded-full bg-elevated', className)}
    >
      <div className="h-full rounded-full bg-accent-strong" style={{ width: `${width}%` }} />
    </div>
  );
}

// AN-06: synthetic records are labelled wherever they are shown.
export function SyntheticBadge({ className }) {
  return (
    <span
      className={cn(
        'inline-flex h-7 w-fit items-center gap-1.5 rounded-full border border-dashed border-muted-foreground px-2.5 text-xs font-bold tracking-wide text-muted-foreground uppercase',
        className,
      )}
    >
      <FlaskConical className="size-3.5" aria-hidden="true" />
      {ANALYTICS.synthetic.label}
    </span>
  );
}

// A data table that scrolls sideways inside its own box on small screens, so the page
// itself never scrolls horizontally. The caption names the table for screen readers. The
// scroll box is focusable and named, so keyboard users can scroll it too (WCAG 2.1.1).
export function DataTable({ caption, captionHidden = false, columns, rows, rowKey }) {
  return (
    <div
      role="group"
      aria-label={caption}
      tabIndex={0}
      className="-mx-1 overflow-x-auto rounded-lg px-1 focus-visible:outline-2 focus-visible:outline-accent-strong"
    >
      <table className="w-full min-w-max border-collapse text-sm">
        <caption className={cn('pb-3 text-left text-sm font-semibold', captionHidden && 'sr-only')}>
          {caption}
        </caption>
        <thead>
          <tr className="border-b border-border text-muted-foreground">
            {columns.map((col) => (
              <th
                key={col.key}
                scope="col"
                className={cn(
                  'px-3 py-2 font-semibold first:pl-0 last:pr-0',
                  col.numeric ? 'text-right' : 'text-left',
                )}
              >
                {col.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)} className="border-b border-border last:border-0">
              {columns.map((col, i) => {
                const Cell = i === 0 ? 'th' : 'td';
                return (
                  <Cell
                    key={col.key}
                    scope={i === 0 ? 'row' : undefined}
                    className={cn(
                      'px-3 py-2.5 first:pl-0 last:pr-0',
                      i === 0 && 'text-left font-semibold',
                      col.numeric && 'text-right tabular-nums',
                    )}
                  >
                    {col.render(row)}
                  </Cell>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
