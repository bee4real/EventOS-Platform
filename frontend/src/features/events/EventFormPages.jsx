// Create and edit screens around the shared EventForm.
import { ArrowLeft } from 'lucide-react';
import { EventForm } from './EventForm.jsx';
import { EventImagesManager } from './EventImagesManager.jsx';
import { uploadEventImage } from './images.js';
import { useCreateEvent, useOrganiserEvent, useUpdateEvent } from './queries.js';
import { PageTitle } from '@/components/AppShell.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { errorMessage } from '@/content/copy.js';
import { Link } from '@/components/Link.jsx';
import { navigate } from '@/lib/router.js';

function FormLayout({ back, eyebrow, title, intro, children }) {
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-8">
      <div className="flex flex-col gap-4">
        <Link
          to={back.to}
          className="inline-flex w-fit items-center gap-1.5 rounded-lg text-sm font-semibold text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          {back.label}
        </Link>
        <div className="flex flex-col gap-2">
          <p className="text-sm font-semibold text-accent-strong">{eyebrow}</p>
          <PageTitle>{title}</PageTitle>
          <p className="text-muted-foreground">{intro}</p>
        </div>
      </div>
      {children}
    </div>
  );
}

export function EventCreatePage() {
  const create = useCreateEvent();
  const toast = useToast();
  return (
    <FormLayout
      back={{ to: '/organiser/events', label: 'All events' }}
      eyebrow="New event"
      title="Create an event"
      intro="It’s saved as a draft that only you can see. Publish it when you’re ready."
    >
      <EventForm
        submitLabel="Save draft"
        cancelTo="/organiser/events"
        onSubmit={async (payload, photos = []) => {
          const { event } = await create.mutateAsync(payload);
          // FB-02: photos chosen in the form; the first becomes the main photo.
          let failed = 0;
          for (const file of photos) {
            try {
              await uploadEventImage(event.id, file);
            } catch {
              failed += 1;
            }
          }
          toast.show(
            failed
              ? `Draft saved, but ${failed} photo${failed > 1 ? 's' : ''} couldn’t be uploaded. Add them from the edit page.`
              : 'Draft saved. Publish it when you’re ready.',
            failed ? 'error' : 'success',
          );
          navigate(`/organiser/events/${event.id}`);
        }}
      />
    </FormLayout>
  );
}

export function EventEditPage({ eventId }) {
  const { data: event, isPending, isError, error } = useOrganiserEvent(eventId);
  const update = useUpdateEvent(eventId);
  const toast = useToast();
  const back = { to: `/organiser/events/${eventId}`, label: 'Back to event' };

  if (isPending) {
    return <Skeleton className="mx-auto h-96 w-full max-w-3xl rounded-3xl" />;
  }
  if (isError && !event) {
    return (
      <FormLayout
        back={{ to: '/organiser/events', label: 'All events' }}
        eyebrow="Edit"
        title="Event unavailable"
        intro=""
      >
        <Notice tone="error">{errorMessage(error)}</Notice>
      </FormLayout>
    );
  }
  if (!event.editable) {
    return (
      <FormLayout back={back} eyebrow="Edit" title={event.title} intro="">
        <Notice tone="info" title="Details are locked">
          {errorMessage({ code: 'event_not_editable' })}
        </Notice>
      </FormLayout>
    );
  }

  return (
    <FormLayout
      back={back}
      eyebrow="Edit event"
      title={event.title}
      intro="Changes are saved when you press Save changes."
    >
      <EventForm
        event={event}
        submitLabel="Save changes"
        cancelTo={back.to}
        onSubmit={async (changes) => {
          await update.mutateAsync(changes);
          toast.show('Changes saved.');
          navigate(back.to);
        }}
      />
      <EventImagesManager eventId={eventId} />
    </FormLayout>
  );
}
