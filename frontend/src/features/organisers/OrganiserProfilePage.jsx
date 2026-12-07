// FB-01 public organiser profile: cover, picture, name, biography, contact details (FB-13),
// social links, follow, share, and the organiser's upcoming and past events.
import {
  Check,
  Copy,
  ExternalLink,
  Globe,
  Mail,
  Phone,
  Share2,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import { m } from 'motion/react';
import { useState } from 'react';
import { useFollow, usePublicProfile } from './queries.js';
import { PageTitle } from '@/components/AppShell.jsx';
import { EventCard } from '@/components/EventCard.jsx';
import { Button, ButtonLink } from '@/components/ui/button.jsx';
import { Notice, Skeleton } from '@/components/ui/feedback.jsx';
import { useToast } from '@/components/ui/toast-context.js';
import { errorMessage, SOCIAL_LABELS } from '@/content/copy.js';
import { formatCount } from '@/lib/money.js';
import { signInLink } from '@/lib/router.js';

export function Avatar({ src, name, className = 'size-24 text-3xl' }) {
  return src ? (
    <img src={src} alt="" className={`${className} shrink-0 rounded-full object-cover`} />
  ) : (
    <span
      aria-hidden="true"
      className={`${className} grid shrink-0 place-items-center rounded-full bg-accent font-black text-accent-foreground`}
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

function ShareButton({ name }) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const share = async () => {
    const url = window.location.href;
    if (navigator.share) {
      try {
        await navigator.share({ title: `${name} on EventOS`, url });
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      toast.show('Profile link copied.', 'success');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.show('Copy the link from your browser’s address bar.', 'error');
    }
  };
  return (
    <Button variant="secondary" onClick={share}>
      {copied ? (
        <Check aria-hidden="true" />
      ) : navigator.share ? (
        <Share2 aria-hidden="true" />
      ) : (
        <Copy aria-hidden="true" />
      )}
      Share
    </Button>
  );
}

function FollowButton({ organiserId, profile, user }) {
  const follow = useFollow(organiserId);
  const toast = useToast();
  if (user && user.role !== 'attendee') return null;
  if (!user) {
    return (
      <ButtonLink to={signInLink(window.location.pathname)}>
        <UserPlus aria-hidden="true" />
        Sign in to follow
      </ButtonLink>
    );
  }
  const following = profile.isFollowing;
  return (
    <Button
      variant={following ? 'secondary' : 'primary'}
      aria-pressed={following}
      loading={follow.isPending}
      onClick={() =>
        follow.mutate(!following, { onError: (error) => toast.show(errorMessage(error), 'error') })
      }
    >
      {!follow.isPending &&
        (following ? <UserCheck aria-hidden="true" /> : <UserPlus aria-hidden="true" />)}
      {following ? 'Following' : 'Follow'}
    </Button>
  );
}

function EventSection({ title, events, empty }) {
  return (
    <section aria-label={title} className="flex flex-col gap-4">
      <h2 className="text-xl font-bold">{title}</h2>
      {events.length === 0 ? (
        <p className="text-muted-foreground">{empty}</p>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {events.map((event, i) => (
            <EventCard key={event.id} event={event} index={i} />
          ))}
        </ul>
      )}
    </section>
  );
}

export function OrganiserProfilePage({ organiserId, user }) {
  const query = usePublicProfile(organiserId);

  if (query.isPending) {
    return (
      <div className="flex flex-col gap-6" aria-busy="true" aria-label="Loading profile">
        <Skeleton className="h-48 rounded-3xl sm:h-64" />
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-24 w-full max-w-xl" />
      </div>
    );
  }
  if (query.isError) {
    return (
      <Notice tone="error" title="We couldn’t load this organiser">
        {query.error?.status === 404
          ? 'This organiser profile doesn’t exist.'
          : errorMessage(query.error)}
      </Notice>
    );
  }

  const { profile, upcoming, past } = query.data;
  const socials = Object.entries(profile.socialLinks ?? {});

  return (
    <div className="flex flex-col gap-10">
      <header className="relative -mx-4 -mt-8 sm:-mx-6 sm:-mt-12">
        <div className="relative h-44 overflow-hidden bg-elevated sm:h-72 sm:rounded-b-3xl">
          {profile.coverUrl ? (
            <m.img
              src={profile.coverUrl}
              alt=""
              initial={{ scale: 1.06, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ duration: 0.8, ease: [0.2, 0.8, 0.2, 1] }}
              className="cover-photo size-full object-cover"
            />
          ) : (
            <div aria-hidden="true" className="ticket-pattern absolute inset-0" />
          )}
        </div>
        <div className="relative mx-4 -mt-14 flex flex-col gap-4 sm:mx-6 sm:-mt-16 sm:flex-row sm:items-end sm:justify-between">
          <m.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, delay: 0.1 }}
            className="flex flex-col gap-3 sm:flex-row sm:items-end sm:gap-5"
          >
            <span className="rounded-full bg-background p-1.5 shadow-lg">
              <Avatar
                src={profile.avatarUrl}
                name={profile.displayName}
                className="size-24 text-3xl sm:size-32 sm:text-4xl"
              />
            </span>
            <div className="flex flex-col gap-1 pb-1">
              <p className="text-sm font-semibold text-accent-strong">Organiser</p>
              <PageTitle>{profile.displayName}</PageTitle>
              <p className="text-sm text-muted-foreground">
                {formatCount(profile.followers)} follower{profile.followers === 1 ? '' : 's'} ·{' '}
                {formatCount(upcoming.length)} upcoming event{upcoming.length === 1 ? '' : 's'}
              </p>
            </div>
          </m.div>
          <div className="flex flex-wrap gap-2">
            <FollowButton organiserId={organiserId} profile={profile} user={user} />
            <ShareButton name={profile.displayName} />
          </div>
        </div>
      </header>

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex flex-col gap-10">
          {profile.bio && (
            <section aria-label="About" className="max-w-2xl">
              <p className="text-lg leading-relaxed whitespace-pre-line text-foreground">
                {profile.bio}
              </p>
            </section>
          )}
          <EventSection
            title="Upcoming events"
            events={upcoming}
            empty="No upcoming events right now — follow to hear about new ones."
          />
          <EventSection title="Past events" events={past} empty="No past events yet." />
        </div>

        {(profile.contactEmail ||
          profile.contactPhone ||
          profile.websiteUrl ||
          socials.length > 0) && (
          <aside
            aria-label="Contact and links"
            className="flex flex-col gap-4 self-start rounded-3xl border border-border bg-card p-5 lg:sticky lg:top-24"
          >
            <h2 className="text-base font-bold">Get in touch</h2>
            <div className="flex flex-col gap-2">
              {profile.contactEmail && (
                <ButtonLink
                  to={`mailto:${profile.contactEmail}`}
                  variant="primary"
                  className="justify-start"
                >
                  <Mail aria-hidden="true" />
                  Contact the organiser
                </ButtonLink>
              )}
              {profile.contactPhone && (
                <a
                  href={`tel:${profile.contactPhone}`}
                  className="inline-flex items-center gap-2 rounded-lg py-1 text-sm font-semibold hover:underline"
                >
                  <Phone className="size-4 text-accent-strong" aria-hidden="true" />
                  {profile.contactPhone}
                </a>
              )}
              {profile.websiteUrl && (
                <a
                  href={profile.websiteUrl}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className="inline-flex min-w-0 items-center gap-2 rounded-lg py-1 text-sm font-semibold hover:underline"
                >
                  <Globe className="size-4 shrink-0 text-accent-strong" aria-hidden="true" />
                  <span className="truncate">{new URL(profile.websiteUrl).hostname}</span>
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              )}
            </div>
            {socials.length > 0 && (
              <ul className="flex flex-wrap gap-2" aria-label="Social media">
                {socials.map(([platform, url]) => (
                  <li key={platform}>
                    <a
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer nofollow"
                      className="inline-flex h-9 items-center gap-1.5 rounded-full border border-muted-foreground/60 px-3 text-sm font-semibold transition-colors hover:border-foreground"
                    >
                      {SOCIAL_LABELS[platform] ?? platform}
                      <ExternalLink className="size-3.5" aria-hidden="true" />
                      <span className="sr-only">(opens in a new tab)</span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
