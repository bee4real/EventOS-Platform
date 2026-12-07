// Modal dialog on the native <dialog> element: the browser traps focus, makes the rest of
// the page inert and closes it with Escape, with no extra dependency. Content is only
// rendered while open, so forms inside start fresh each time.
import { X } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import { cn } from '@/lib/cn.js';

export function Dialog({
  open,
  onClose,
  title,
  description,
  busy = false,
  wide = false,
  children,
}) {
  const ref = useRef(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal?.();
    if (!open && dialog.open) dialog.close?.();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onClose={onClose}
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      className={cn(
        'm-auto max-h-[calc(100dvh-2rem)] rounded-3xl border border-border bg-card p-0 text-foreground shadow-2xl backdrop:bg-background/80 backdrop:backdrop-blur-sm',
        wide ? 'w-[min(36rem,calc(100vw-2rem))]' : 'w-[min(28rem,calc(100vw-2rem))]',
      )}
    >
      {open && (
        <div className="flex flex-col gap-5 p-6">
          <div className="flex items-start gap-4">
            <div className="flex flex-1 flex-col gap-2">
              <h2 id={titleId} className="text-xl font-bold tracking-tight">
                {title}
              </h2>
              {description && (
                <p id={descriptionId} className="text-muted-foreground">
                  {description}
                </p>
              )}
            </div>
            {wide && (
              <button
                type="button"
                onClick={onClose}
                disabled={busy}
                aria-label="Close"
                className="-mt-1 -mr-2 grid size-9 place-items-center rounded-lg text-muted-foreground hover:bg-elevated hover:text-foreground"
              >
                <X className="size-5" aria-hidden="true" />
              </button>
            )}
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}
