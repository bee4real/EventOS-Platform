// Event status pill. Every status has an icon AND a text label, so it never relies on
// colour alone (WCAG 1.4.1). Colours are theme tokens with checked text contrast.
import { Ban, CircleCheckBig, PencilLine, Radio } from 'lucide-react';
import { STATUS } from '@/content/copy.js';
import { cn } from '@/lib/cn.js';

const STYLES = {
  draft: 'border border-dashed border-muted-foreground text-muted-foreground bg-transparent',
  published: 'bg-accent text-accent-foreground',
  ongoing: 'bg-muted-accent text-accent-foreground',
  completed: 'border border-border bg-elevated text-foreground',
  cancelled: 'border border-border bg-transparent text-muted-foreground',
};

function LiveDot() {
  return (
    <span className="relative flex size-2" aria-hidden="true">
      <span className="absolute inline-flex size-full animate-ping rounded-full bg-accent-foreground opacity-60" />
      <span className="relative inline-flex size-2 rounded-full bg-accent-foreground" />
    </span>
  );
}

const ICONS = { draft: PencilLine, published: Radio, completed: CircleCheckBig, cancelled: Ban };

export function StatusBadge({ status, className }) {
  const Icon = ICONS[status];
  return (
    <span
      className={cn(
        'inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-bold tracking-wide uppercase',
        STYLES[status],
        className,
      )}
    >
      {status === 'ongoing' ? <LiveDot /> : <Icon className="size-3.5" aria-hidden="true" />}
      {STATUS[status].label}
    </span>
  );
}
