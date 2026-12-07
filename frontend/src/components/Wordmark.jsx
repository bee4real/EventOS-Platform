// EventOS wordmark (DS-05): bold "Event" with a lime "OS" set on a ticket-like tab.
// The reveal animation is CSS-only and respects reduced motion (DEF-11; see index.css).
import { cn } from '@/lib/cn.js';

export function Wordmark({ className, size = 'md' }) {
  const sizes = { sm: 'text-lg', md: 'text-xl', lg: 'text-4xl sm:text-5xl' };
  return (
    <span
      className={cn(
        'wordmark inline-flex items-center font-extrabold tracking-tight',
        sizes[size],
        className,
      )}
      aria-label="EventOS"
      role="img"
    >
      <span aria-hidden="true">Event</span>
      <span
        aria-hidden="true"
        className="wordmark-os ml-0.5 rounded-[0.35em] bg-accent px-[0.22em] text-accent-foreground"
      >
        OS
      </span>
    </span>
  );
}
