// FB-02: an event's photographs (up to 8). The main photo is the one on the public card.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Star, Trash2 } from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { ImageUpload } from '@/components/ImageUpload.jsx';
import { Button } from '@/components/ui/button.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { errorMessage } from '@/content/copy.js';
import { api } from '@/lib/api.js';
import { cn } from '@/lib/cn.js';
import { imagesKey, uploadEventImage, useEventImages } from './images.js';

export function EventImagesManager({ eventId }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const query = useEventImages(eventId);
  const settle = ({ images }) => {
    queryClient.setQueryData(imagesKey(eventId), images);
    queryClient.invalidateQueries({ queryKey: ['organiser-events'] });
    queryClient.invalidateQueries({ queryKey: ['public-events'] });
  };
  const upload = useMutation({
    mutationFn: (file) => uploadEventImage(eventId, file),
    onSuccess: settle,
  });
  const makeMain = useMutation({
    mutationFn: (id) =>
      api(`/organiser/events/${eventId}/images/${id}/main`, { method: 'POST', body: {} }),
    onSuccess: settle,
  });
  const remove = useMutation({
    mutationFn: (id) => api(`/organiser/events/${eventId}/images/${id}`, { method: 'DELETE' }),
    onSuccess: settle,
  });
  const onError = (error) => toast.show(errorMessage(error), 'error');
  const images = query.data ?? [];

  return (
    <section
      aria-labelledby="photos-heading"
      className="flex flex-col gap-4 rounded-3xl border border-border bg-card p-5 sm:p-7"
    >
      <div className="flex flex-col gap-1">
        <h2 id="photos-heading" className="text-lg font-bold">
          Photos
        </h2>
        <p className="text-sm text-muted-foreground">
          Up to 8 photos. The main photo appears on your event card; landscape photos work best.
        </p>
      </div>
      {query.isPending && <Skeleton className="h-32 rounded-2xl" />}
      {query.isError && <Notice tone="error">{errorMessage(query.error)}</Notice>}
      {images.length > 0 && (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <AnimatePresence initial={false}>
            {images.map((image) => (
              <m.li
                key={image.id}
                layout
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.95 }}
                className={cn(
                  'relative flex flex-col overflow-hidden rounded-2xl border bg-elevated',
                  image.isMain ? 'border-2 border-accent-strong' : 'border-border',
                )}
              >
                <img
                  src={image.thumbUrl}
                  alt=""
                  className="aspect-[4/3] w-full object-cover"
                  loading="lazy"
                />
                <div className="flex items-center justify-between gap-1 p-1.5">
                  {image.isMain ? (
                    <span className="inline-flex items-center gap-1 px-1.5 text-xs font-bold">
                      <Star
                        className="size-3.5 fill-current text-accent-strong"
                        aria-hidden="true"
                      />
                      Main photo
                    </span>
                  ) : (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => makeMain.mutate(image.id, { onError })}
                      disabled={makeMain.isPending}
                    >
                      <Star aria-hidden="true" />
                      Make main
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={image.isMain ? 'Remove the main photo' : 'Remove this photo'}
                    onClick={() => remove.mutate(image.id, { onError })}
                    disabled={remove.isPending}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </div>
              </m.li>
            ))}
          </AnimatePresence>
        </ul>
      )}
      {images.length < 8 && (
        <ImageUpload
          label={images.length ? 'Add more photos' : 'Add photos'}
          hint="JPG, PNG, WebP or AVIF, up to 8 MB each."
          multiple
          busy={upload.isPending}
          onUpload={(file) => upload.mutateAsync(file)}
        />
      )}
    </section>
  );
}
