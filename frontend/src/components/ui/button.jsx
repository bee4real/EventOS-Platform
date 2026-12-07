// Button (shadcn/ui pattern: cva variants + cn). Colours come from theme tokens only.
import { cva } from 'class-variance-authority';
import { LoaderCircle } from 'lucide-react';
import { cn } from '@/lib/cn.js';
import { Link } from '@/components/Link.jsx';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 rounded-xl font-semibold whitespace-nowrap transition-[background-color,border-color,color,transform,box-shadow] duration-150 select-none active:translate-y-px active:scale-[0.98] motion-reduce:active:scale-100 disabled:pointer-events-none disabled:opacity-55 [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        // Accent fill with navy text: 14.5:1 dark, 6.05:1 light (DS-03a).
        primary:
          'bg-accent text-accent-foreground hover:brightness-95 shadow-[0_1px_0_0_rgb(0_0_0/0.15)]',
        secondary:
          'border border-muted-foreground/70 bg-card text-foreground hover:border-foreground hover:bg-elevated',
        ghost: 'text-muted-foreground hover:bg-elevated hover:text-foreground',
        // Destructive actions use a strong outline and an icon rather than a colour alone.
        danger:
          'border border-foreground/80 bg-transparent text-foreground hover:bg-foreground hover:text-background',
      },
      size: {
        sm: 'h-9 px-3 text-sm',
        md: 'h-11 px-5 text-sm',
        lg: 'h-12 px-6 text-base',
        icon: 'size-10',
      },
    },
    defaultVariants: { variant: 'primary', size: 'md' },
  },
);

export function Button({
  className,
  variant,
  size,
  loading = false,
  children,
  disabled,
  ...props
}) {
  return (
    <button
      type="button"
      className={cn(buttonVariants({ variant, size }), className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading && <LoaderCircle className="animate-spin" aria-hidden="true" />}
      {children}
    </button>
  );
}

export function ButtonLink({ className, variant, size, ...props }) {
  return <Link className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
