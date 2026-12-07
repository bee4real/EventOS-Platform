// The event lifecycle as a track: Draft → Published → Ongoing → Completed, with Cancelled
// shown as a terminal branch (EVT-01). The current step is marked with text and
// aria-current, not only colour.
import { Check } from 'lucide-react';
import { STATUS } from '@/content/copy.js';
import { cn } from '@/lib/cn.js';

const STEPS = ['draft', 'published', 'ongoing', 'completed'];

export function LifecycleTrack({ status }) {
  const cancelled = status === 'cancelled';
  const currentIndex = STEPS.indexOf(status);

  return (
    <div className="flex flex-col gap-3">
      <ol className="grid grid-cols-4 gap-2" aria-label="Event lifecycle">
        {STEPS.map((step, index) => {
          const done = !cancelled && index < currentIndex;
          const current = !cancelled && index === currentIndex;
          return (
            <li
              key={step}
              aria-current={current ? 'step' : undefined}
              className="flex flex-col gap-2"
            >
              <span
                className={cn(
                  'h-1.5 rounded-full',
                  done || current ? 'bg-accent-strong' : 'bg-elevated',
                  cancelled && 'bg-elevated',
                )}
                aria-hidden="true"
              />
              <span
                className={cn(
                  'flex items-center gap-1 text-xs font-semibold sm:text-sm',
                  current ? 'text-foreground' : 'text-muted-foreground',
                )}
              >
                {done && <Check className="size-3.5 text-accent-strong" aria-hidden="true" />}
                {STATUS[step].label}
                {current && <span className="sr-only"> (current)</span>}
                {done && <span className="sr-only"> (done)</span>}
              </span>
            </li>
          );
        })}
      </ol>
      {cancelled && (
        <p className="text-sm font-semibold text-muted-foreground">
          This event was cancelled. {STATUS.cancelled.description}
        </p>
      )}
    </div>
  );
}
