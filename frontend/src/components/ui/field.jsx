// Form field primitives. Inputs have a visible boundary that meets 3:1 against their
// surface (muted-foreground border; DS-03a note on decorative borders), a label, an
// optional hint and an error that is announced and linked with aria-describedby.
import { CircleAlert } from 'lucide-react';
import { useId } from 'react';
import { cn } from '@/lib/cn.js';

export const inputClasses =
  'h-12 w-full rounded-xl border border-muted-foreground/80 bg-background px-4 text-base text-foreground placeholder:text-muted-foreground transition-colors hover:border-foreground focus-visible:border-accent-strong aria-[invalid=true]:border-danger aria-[invalid=true]:border-2 disabled:opacity-60';

export function Field({ label, hint, error, children, className }) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <label htmlFor={id} className="text-sm font-semibold text-foreground">
        {label}
      </label>
      {children({ id, 'aria-describedby': describedBy, 'aria-invalid': error ? true : undefined })}
      {hint && !error && (
        <p id={hintId} className="text-sm text-muted-foreground">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="flex items-start gap-1.5 text-sm font-medium text-danger">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {error}
        </p>
      )}
    </div>
  );
}

export function Input({ className, ...props }) {
  return <input className={cn(inputClasses, className)} {...props} />;
}

export function Textarea({ className, ...props }) {
  return (
    <textarea className={cn(inputClasses, 'h-auto min-h-24 resize-y py-3', className)} {...props} />
  );
}

// A labelled group of large, tappable radio options (each option has a title and a hint).
export function ChoiceGroup({ legend, name, options, register, error }) {
  const id = useId();
  return (
    <fieldset className="flex flex-col gap-2" aria-describedby={error ? `${id}-error` : undefined}>
      <legend className="mb-2 text-sm font-semibold text-foreground">{legend}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map(({ value, title, hint, Icon }) => (
          <label
            key={value}
            className="flex cursor-pointer items-start gap-3 rounded-xl border border-muted-foreground/60 bg-background p-3.5 transition-colors hover:border-foreground has-checked:border-2 has-checked:border-accent-strong has-checked:bg-elevated has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent-strong"
          >
            <input
              type="radio"
              value={value}
              {...register(name)}
              className="mt-1 size-4 shrink-0 accent-[var(--accent-strong)] focus-visible:outline-none"
            />
            <span className="flex flex-col gap-0.5">
              <span className="flex items-center gap-1.5 font-semibold">
                {Icon && <Icon className="size-4 text-accent-strong" aria-hidden="true" />}
                {title}
              </span>
              <span className="text-sm text-muted-foreground">{hint}</span>
            </span>
          </label>
        ))}
      </div>
      {error && (
        <p id={`${id}-error`} className="flex items-start gap-1.5 text-sm font-medium">
          <CircleAlert className="mt-0.5 size-4 shrink-0 text-accent-strong" aria-hidden="true" />
          {error}
        </p>
      )}
    </fieldset>
  );
}
