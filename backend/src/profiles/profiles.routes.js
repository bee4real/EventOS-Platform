// FB-01 organiser profiles:
//   /api/organisers/:organiserId          public profile with upcoming and past events
//   /api/organisers/:organiserId/follow   attendees follow (POST) or unfollow (DELETE)
//   /api/me/following                     attendees: organisers they follow
//   /api/organiser/profile                the owner edits the profile and its images
import express from 'express';
import { z } from 'zod';
import { createProfilesService, profileSchema } from './profiles.service.js';
import {
  createPublicEventsService,
  publicEventsQuerySchema,
} from '../attendee/public-events.service.js';
import { requireOrganiserSide } from '../authz/event-access.js';
import { requireRole } from '../authz/require-auth.js';
import { HttpError } from '../http/errors.js';
import { parseBody } from '../http/validate.js';
import { imageBody } from '../media/media.service.js';

const uuid = z.uuid();
function idParam(req, name) {
  const parsed = uuid.safeParse(req.params[name]);
  if (!parsed.success) throw new HttpError(404, 'not_found');
  return parsed.data;
}

export function createPublicProfilesRouter({ db }) {
  const router = express.Router();
  const profiles = createProfilesService({ db });
  const events = createPublicEventsService({ db });

  router.get('/:organiserId', async (req, res) => {
    const organiserId = idParam(req, 'organiserId');
    const attendeeId = req.auth?.role === 'attendee' ? req.auth.userId : undefined;
    const profile = await profiles.publicProfile(organiserId, { attendeeId });
    const [upcoming, past] = await Promise.all([
      events.list(publicEventsQuerySchema.parse({ scope: 'upcoming', organiserId })),
      events.list(publicEventsQuerySchema.parse({ scope: 'past', organiserId, limit: 50 })),
    ]);
    res.json({ profile, upcoming, past });
  });

  router.post('/:organiserId/follow', requireRole('attendee'), async (req, res) => {
    parseBody(z.strictObject({}), req.body);
    res.json(await profiles.follow(req.auth.userId, idParam(req, 'organiserId')));
  });

  router.delete('/:organiserId/follow', requireRole('attendee'), async (req, res) => {
    res.json(await profiles.unfollow(req.auth.userId, idParam(req, 'organiserId')));
  });

  return router;
}

export function createFollowingRouter({ db }) {
  const router = express.Router();
  const profiles = createProfilesService({ db });
  router.get('/', requireRole('attendee'), async (req, res) => {
    res.json({ organisers: await profiles.following(req.auth.userId) });
  });
  return router;
}

// The public profile is owner-only (FB-14: sub-organisers cannot change it).
export function createOwnProfileRouter({ db }) {
  const router = express.Router();
  const profiles = createProfilesService({ db });

  router.get('/', ...requireOrganiserSide(db, null), async (req, res) => {
    res.json({ profile: await profiles.ownProfile(req.org.organiserId) });
  });

  router.put('/', ...requireOrganiserSide(db, 'owner'), async (req, res) => {
    const input = parseBody(profileSchema, req.body);
    res.json({ profile: await profiles.save(req.org, input) });
  });

  for (const kind of ['avatar', 'cover']) {
    router.put(`/${kind}`, ...requireOrganiserSide(db, 'owner'), imageBody, async (req, res) => {
      if (!Buffer.isBuffer(req.body)) throw new HttpError(415, 'unsupported_image_type');
      res.json({ profile: await profiles.setImage(req.org, kind, req.body) });
    });
    router.delete(`/${kind}`, ...requireOrganiserSide(db, 'owner'), async (req, res) => {
      res.json({ profile: await profiles.removeImage(req.org, kind) });
    });
  }

  return router;
}
