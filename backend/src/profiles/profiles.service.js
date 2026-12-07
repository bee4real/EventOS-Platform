// FB-01 organiser public profiles and FB-13 contact details. The public profile is the
// single source of an organiser's displayed name and contact details. Until the organiser
// saves a profile, the public page shows the account name only (no contact details).
import { z } from 'zod';
import { logActivity, orgActor } from '../activity/activity.service.js';
import { HttpError } from '../http/errors.js';
import { mediaUrl, storeImage } from '../media/media.service.js';

// Social platforms and the hosts their links may point to. Anything else is rejected, so a
// profile can never carry javascript: or look-alike links.
export const SOCIAL_PLATFORMS = Object.freeze({
  instagram: ['instagram.com'],
  tiktok: ['tiktok.com'],
  youtube: ['youtube.com', 'youtu.be'],
  x: ['x.com', 'twitter.com'],
  facebook: ['facebook.com'],
  linkedin: ['linkedin.com'],
  threads: ['threads.net', 'threads.com'],
});

const httpsUrl = z
  .string()
  .trim()
  .max(300)
  .refine(
    (value) => {
      try {
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password;
      } catch {
        return false;
      }
    },
    { error: 'must be a full https:// link' },
  );

const socialLink = (platform) =>
  httpsUrl.refine(
    (value) => {
      const host = new URL(value).hostname.toLowerCase().replace(/^www\.|^m\./, '');
      return SOCIAL_PLATFORMS[platform].some((h) => host === h || host.endsWith(`.${h}`));
    },
    { error: `must be a ${platform} link` },
  );

// Optional text fields: missing, null or blank all mean "not set" (stored as NULL).
const blankToNull = (schema) =>
  z.preprocess(
    (v) => (v === undefined || (typeof v === 'string' && v.trim() === '') ? null : v),
    schema.nullable(),
  );

export const profileSchema = z.strictObject({
  displayName: z.string().trim().min(1, { error: 'is required' }).max(120),
  bio: blankToNull(z.string().trim().max(2000)),
  contactEmail: blankToNull(z.email({ error: 'must be an email address' }).max(254)),
  contactPhone: blankToNull(
    z
      .string()
      .trim()
      .regex(/^\+?[0-9]{9,15}$/, { error: 'must be 9–15 digits, optionally starting with +' }),
  ),
  websiteUrl: blankToNull(httpsUrl),
  socialLinks: z
    .strictObject(
      Object.fromEntries(
        Object.keys(SOCIAL_PLATFORMS).map((p) => [p, blankToNull(socialLink(p)).optional()]),
      ),
    )
    .default({})
    .transform((links) => Object.fromEntries(Object.entries(links).filter(([, v]) => v))),
});

const toProfile = (user, profile, stats) => ({
  organiserId: user.id,
  displayName: profile?.display_name ?? user.full_name,
  bio: profile?.bio ?? null,
  contactEmail: profile?.contact_email ?? null,
  contactPhone: profile?.contact_phone ?? null,
  websiteUrl: profile?.website_url ?? null,
  socialLinks: profile?.social_links ?? {},
  avatarUrl: mediaUrl(profile?.avatar_media_id),
  avatarThumbUrl: mediaUrl(profile?.avatar_media_id, 'thumb'),
  coverUrl: mediaUrl(profile?.cover_media_id),
  coverThumbUrl: mediaUrl(profile?.cover_media_id, 'thumb'),
  saved: Boolean(profile),
  followers: stats?.followers ?? 0,
  isFollowing: stats?.isFollowing ?? false,
});

export function createProfilesService({ db }) {
  async function load(knex, organiserId) {
    const user = await knex('users')
      .where({ id: organiserId, role: 'organiser', is_active: true })
      .first('id', 'full_name');
    if (!user) throw new HttpError(404, 'not_found');
    const profile = await knex('organiser_profiles').where({ organiser_id: organiserId }).first();
    return { user, profile };
  }

  async function stats(knex, organiserId, attendeeId) {
    const [{ n }] = await knex('organiser_follows')
      .where({ organiser_id: organiserId })
      .count({ n: '*' });
    const isFollowing = attendeeId
      ? Boolean(
          await knex('organiser_follows')
            .where({ organiser_id: organiserId, attendee_id: attendeeId })
            .first('organiser_id'),
        )
      : false;
    return { followers: Number(n), isFollowing };
  }

  return Object.freeze({
    async publicProfile(organiserId, { attendeeId } = {}) {
      const knex = db();
      const { user, profile } = await load(knex, organiserId);
      return toProfile(user, profile, await stats(knex, organiserId, attendeeId));
    },

    async ownProfile(organiserId) {
      const knex = db();
      const { user, profile } = await load(knex, organiserId);
      return toProfile(user, profile, await stats(knex, organiserId));
    },

    async save(org, input) {
      return db().transaction(async (trx) => {
        const row = {
          display_name: input.displayName,
          bio: input.bio,
          contact_email: input.contactEmail,
          contact_phone: input.contactPhone,
          website_url: input.websiteUrl,
          social_links: input.socialLinks,
        };
        await trx('organiser_profiles')
          .insert({ organiser_id: org.organiserId, ...row })
          .onConflict('organiser_id')
          .merge(row);
        await logActivity(trx, { ...orgActor(org), action: 'account.profile_updated' });
        const { user, profile } = await load(trx, org.organiserId);
        return toProfile(user, profile, await stats(trx, org.organiserId));
      });
    },

    // kind: 'avatar' | 'cover'. Replaces (and deletes) the previous image.
    async setImage(org, kind, buffer) {
      return db().transaction(async (trx) => {
        const { user } = await load(trx, org.organiserId);
        const column = kind === 'avatar' ? 'avatar_media_id' : 'cover_media_id';
        const existing = await trx('organiser_profiles')
          .where({ organiser_id: org.organiserId })
          .forUpdate()
          .first(column);
        const media = await storeImage(trx, org.organiserId, buffer, kind);
        if (existing) {
          await trx('organiser_profiles')
            .where({ organiser_id: org.organiserId })
            .update({ [column]: media.id });
          if (existing[column]) await trx('media').where({ id: existing[column] }).del();
        } else {
          await trx('organiser_profiles').insert({
            organiser_id: org.organiserId,
            display_name: user.full_name,
            [column]: media.id,
          });
        }
        await logActivity(trx, { ...orgActor(org), action: `account.${kind}_updated` });
        const { profile } = await load(trx, org.organiserId);
        return toProfile(user, profile, await stats(trx, org.organiserId));
      });
    },

    async removeImage(org, kind) {
      return db().transaction(async (trx) => {
        const column = kind === 'avatar' ? 'avatar_media_id' : 'cover_media_id';
        const existing = await trx('organiser_profiles')
          .where({ organiser_id: org.organiserId })
          .forUpdate()
          .first(column);
        if (existing?.[column]) await trx('media').where({ id: existing[column] }).del();
        const { user, profile } = await load(trx, org.organiserId);
        return toProfile(user, profile, await stats(trx, org.organiserId));
      });
    },

    async follow(attendeeId, organiserId) {
      const knex = db();
      await load(knex, organiserId);
      await knex('organiser_follows')
        .insert({ attendee_id: attendeeId, organiser_id: organiserId })
        .onConflict(['attendee_id', 'organiser_id'])
        .ignore();
      return stats(knex, organiserId, attendeeId);
    },

    async unfollow(attendeeId, organiserId) {
      const knex = db();
      await load(knex, organiserId);
      await knex('organiser_follows')
        .where({ attendee_id: attendeeId, organiser_id: organiserId })
        .del();
      return stats(knex, organiserId, attendeeId);
    },

    async following(attendeeId) {
      const rows = await db()('organiser_follows as f')
        .join('users as u', 'u.id', 'f.organiser_id')
        .leftJoin('organiser_profiles as p', 'p.organiser_id', 'f.organiser_id')
        .where('f.attendee_id', attendeeId)
        .orderBy('f.created_at', 'desc')
        .select('u.id', 'u.full_name', 'p.display_name', 'p.avatar_media_id');
      return rows.map((r) => ({
        id: r.id,
        name: r.display_name ?? r.full_name,
        avatarUrl: mediaUrl(r.avatar_media_id, 'thumb'),
      }));
    },
  });
}
