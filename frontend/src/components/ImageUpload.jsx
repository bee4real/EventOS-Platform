// A file picker for one image (FB-01, FB-02). Shows the current image, checks the type and
// size before uploading (the server re-checks and re-encodes everything), and is fully
// keyboard and screen-reader operable.
import { ImagePlus, Trash2 } from 'lucide-react';
import { useId, useRef } from 'react';
import { Button } from '@/components/ui/button.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { errorMessage } from '@/content/copy.js';
import { cn } from '@/lib/cn.js';
import { checkImageFile, ACCEPTED_IMAGES } from '@/lib/images.js';

export function ImageUpload({
  label,
  hint,
  src,
  onUpload,
  onRemove,
  busy,
  shape = 'wide',
  multiple = false,
}) {
  const id = useId();
  const input = useRef(null);
  const toast = useToast();

  const choose = async (event) => {
    const files = [...(event.target.files ?? [])];
    event.target.value = '';
    for (const file of files) {
      const problem = checkImageFile(file);
      if (problem) {
        toast.show(problem, 'error');
        continue;
      }
      try {
        await onUpload(file);
      } catch (error) {
        toast.show(errorMessage(error), 'error');
      }
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <p id={`${id}-label`} className="text-sm font-semibold">
          {label}
        </p>
        {hint && (
          <p id={`${id}-hint`} className="text-sm text-muted-foreground">
            {hint}
          </p>
        )}
      </div>
      {src !== undefined && (
        <div
          className={cn(
            'relative overflow-hidden border border-border bg-elevated',
            shape === 'round' ? 'size-28 rounded-full' : 'aspect-[3/1] w-full rounded-2xl',
          )}
        >
          {src ? (
            <img src={src} alt="" className="size-full object-cover" />
          ) : (
            <div aria-hidden="true" className="ticket-pattern absolute inset-0" />
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <input
          ref={input}
          id={id}
          type="file"
          accept={ACCEPTED_IMAGES}
          multiple={multiple}
          className="sr-only"
          aria-labelledby={`${id}-label`}
          aria-describedby={hint ? `${id}-hint` : undefined}
          onChange={choose}
          disabled={busy}
        />
        <Button variant="secondary" onClick={() => input.current?.click()} loading={busy}>
          {!busy && <ImagePlus aria-hidden="true" />}
          {src ? 'Replace' : multiple ? 'Add photos' : 'Upload'}
        </Button>
        {src && onRemove && (
          <Button variant="ghost" onClick={onRemove} disabled={busy}>
            <Trash2 aria-hidden="true" />
            Remove
          </Button>
        )}
      </div>
    </div>
  );
}
