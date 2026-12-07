// Small building blocks shared by the attendee screens.
import { Ban, CircleArrowUp, CircleCheckBig, CircleSlash, Flame, Ticket } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { Skeleton } from '@/components/ui/feedback.jsx';
import { CANCELLATION } from '@/content/copy.js';
import { cn } from '@/lib/cn.js';
import { dateBlock } from '@/lib/datetime.js';
import { formatCount } from '@/lib/money.js';

// The calendar "ticket stub" date, as on the organiser dashboard.
export function DateStub({ iso, muted = false, className }) {
  const { day, month, weekday } = dateBlock(iso);
  return (
    <div
      className={cn(
        'flex w-20 shrink-0 flex-col items-center justify-center border-r-2 border-dashed border-background py-4 sm:w-24',
        muted ? 'bg-elevated text-muted-foreground' : 'bg-accent text-accent-foreground',
        className,
      )}
    >
      <span className="text-xs font-bold tracking-widest uppercase">{month}</span>
      <span className="text-3xl leading-none font-black tabular-nums sm:text-4xl">{day}</span>
      <span className="text-xs font-semibold">{weekday}</span>
    </div>
  );
}

// Approved public availability labels (Stage 9): never an exact count above 10.
export function AvailabilityLabel({ availability, remaining }) {
  const styles = {
    available: ['text-muted-foreground', CircleCheckBig, 'Available'],
    low: ['text-foreground font-bold', Flame, `Only ${formatCount(remaining)} left`],
    sold_out: ['text-muted-foreground', CircleSlash, 'Sold out'],
  };
  const [className, Icon, label] = styles[availability];
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-sm', className)}>
      <Icon className="size-4 text-accent-strong" aria-hidden="true" />
      {label}
    </span>
  );
}

// A scannable QR code for a ticket token (SEC-07: the token is random and contains no
// personal data). Always dark modules on white, in both themes, for reliable scanning.
export function TicketQr({ token, size = 280 }) {
  const [src, setSrc] = useState(null);
  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(token, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: size * 2, // crisp on high-density screens
      color: { dark: '#071426', light: '#ffffff' },
    }).then((url) => {
      if (!cancelled) setSrc(url);
    });
    return () => {
      cancelled = true;
    };
  }, [token, size]);

  return (
    <div className="rounded-3xl bg-white p-3 shadow-lg" style={{ width: size + 24 }}>
      {src ? (
        <img
          src={src}
          width={size}
          height={size}
          alt="Ticket QR code for scanning at the entrance"
        />
      ) : (
        <Skeleton className="rounded-2xl bg-black/10" style={{ width: size, height: size }} />
      )}
    </div>
  );
}

const TICKET_STATUS = {
  valid: { label: 'Valid', Icon: Ticket, className: 'bg-accent text-accent-foreground' },
  checked_in: {
    label: 'Checked in',
    Icon: CircleCheckBig,
    className: 'border border-border bg-elevated text-foreground',
  },
  // FB-12: replaced by an upgraded ticket (its QR code no longer admits anyone).
  upgraded: {
    label: 'Upgraded',
    Icon: CircleArrowUp,
    className: 'border border-border text-muted-foreground',
  },
  cancelled: {
    label: 'Cancelled',
    Icon: CircleSlash,
    className: 'border border-border text-muted-foreground',
  },
};

// Stage 14 phase 3: a ticket whose EVENT was cancelled. Icon and text, never colour alone.
export function EventCancelledBadge({ className }) {
  return (
    <span
      className={cn(
        'inline-flex h-7 items-center gap-1.5 rounded-full border border-foreground/60 px-2.5 text-xs font-bold tracking-wide text-foreground uppercase',
        className,
      )}
    >
      <Ban className="size-3.5" aria-hidden="true" />
      {CANCELLATION.attendeeBadge}
    </span>
  );
}

export function TicketStatus({ status, className }) {
  const { label, Icon, className: style } = TICKET_STATUS[status];
  return (
    <span
      className={cn(
        'inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-bold tracking-wide uppercase',
        style,
        className,
      )}
    >
      <Icon className="size-3.5" aria-hidden="true" />
      {label}
    </span>
  );
}
