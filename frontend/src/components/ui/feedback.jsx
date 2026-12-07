// Inline messages, loading placeholders and empty states.
import { CircleAlert, CircleCheck, Info } from 'lucide-react';
import { cn } from '@/lib/cn.js';

const ICONS = { error: CircleAlert, success: CircleCheck, info: Info };

// role="alert" for errors (announced at once); role="status" otherwise.
export function Notice({ tone = 'info', title, children, action, className }) {
  const Icon = ICONS[tone];
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'flex items-start gap-3 rounded-2xl border p-4 text-sm',
        tone === 'error' ? 'border-2 border-danger bg-danger-surface' : 'border-border bg-card',
        className,
      )}
    >
      <Icon
        className={cn(
          'mt-0.5 size-5 shrink-0',
          tone === 'error' ? 'text-danger' : 'text-accent-strong',
        )}
        aria-hidden="true"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {title && (
          <p className={cn('font-semibold', tone === 'error' ? 'text-danger' : 'text-foreground')}>
            {title}
          </p>
        )}
        {children && <div className="text-muted-foreground">{children}</div>}
      </div>
      {action}
    </div>
  );
}

export function Skeleton({ className, style }) {
  return (
    <div
      aria-hidden="true"
      style={style}
      className={cn('animate-pulse rounded-xl bg-elevated', className)}
    />
  );
}
