// /api/organiser/context: who the signed-in organiser-side account acts for, and what it may
// do (the UI uses it to show only permitted actions; the backend checks every request anyway).
// /api/organiser/team: the owner manages sub-organisers (FB-14). Setup codes appear only in
// the response to the owner (Cache-Control: no-store, set for every /api response).
import express from 'express';
import { z } from 'zod';
import { createTeamService } from './team.service.js';
import { createActivityService, activityQuerySchema } from '../activity/activity.service.js';
import { createUnusablePasswordHash } from '../auth/password.js';
import { emailSchema, fullNameSchema, phoneSchema } from '../auth/auth.schemas.js';
import { formatSetupCode, generateSetupCode } from '../auth/setup-codes.js';
import { requireOrganiserSide } from '../authz/event-access.js';
import { MEMBER_PERMISSIONS } from '../authz/permissions.js';
import { HttpError } from '../http/errors.js';
import { parseBody } from '../http/validate.js';

const permissionsSchema = z
  .array(z.enum(MEMBER_PERMISSIONS))
  .min(1, { error: 'choose at least one permission' })
  .transform((list) => MEMBER_PERMISSIONS.filter((p) => list.includes(p)));

const createMemberSchema = z.strictObject({
  email: emailSchema,
  fullName: fullNameSchema,
  phone: phoneSchema.optional(),
  permissions: permissionsSchema,
});
const permissionsBodySchema = z.strictObject({ permissions: permissionsSchema });
const memberIdSchema = z.uuid();

function memberId(req) {
  const parsed = memberIdSchema.safeParse(req.params.memberId);
  if (!parsed.success) throw new HttpError(404, 'not_found');
  return parsed.data;
}

export function createOrganiserContextRouter({ db }) {
  const router = express.Router();
  const activity = createActivityService({ db });

  router.get('/context', ...requireOrganiserSide(db, null), async (req, res) => {
    const owner = await db()('users as u')
      .leftJoin('organiser_profiles as p', 'p.organiser_id', 'u.id')
      .where('u.id', req.org.organiserId)
      .first('u.full_name', 'p.display_name');
    res.json({
      context: {
        organiserId: req.org.organiserId,
        organiserName: owner.display_name ?? owner.full_name,
        isOwner: req.org.isOwner,
        permissions: req.org.permissions,
      },
    });
  });

  // FB-15: the live activity feed of the organiser's events and team.
  router.get('/activity', ...requireOrganiserSide(db, 'analytics.view'), async (req, res) => {
    const parsed = activityQuerySchema.safeParse(req.query);
    if (!parsed.success) throw new HttpError(400, 'validation_failed');
    res.json(await activity.feed(req.org.organiserId, parsed.data));
  });

  return router;
}

export function createTeamRouter({ db, auth, now }) {
  const router = express.Router();
  const team = createTeamService({ db, auth });

  router.use(...requireOrganiserSide(db, 'owner'));

  router.get('/', async (req, res) => {
    res.json({ members: await team.list(req.org.organiserId), permissions: MEMBER_PERMISSIONS });
  });

  router.post('/', async (req, res) => {
    const input = parseBody(createMemberSchema, req.body);
    const code = generateSetupCode();
    const { member, expiresAt } = await team.create(req.org, input, {
      passwordHash: await createUnusablePasswordHash(),
      codeHash: auth.hashSetupCode(code),
      at: now(),
    });
    res.status(201).json({
      member,
      setupCode: formatSetupCode(code),
      setupCodeExpiresAt: expiresAt.toISOString(),
    });
  });

  router.put('/:memberId/permissions', async (req, res) => {
    const { permissions } = parseBody(permissionsBodySchema, req.body);
    res.json({ member: await team.updatePermissions(req.org, memberId(req), permissions) });
  });

  router.post('/:memberId/revoke', async (req, res) => {
    parseBody(z.strictObject({}), req.body);
    res.json({ member: await team.revoke(req.org, memberId(req)) });
  });

  router.post('/:memberId/reinstate', async (req, res) => {
    const { permissions } = parseBody(permissionsBodySchema, req.body);
    res.json({ member: await team.reinstate(req.org, memberId(req), permissions) });
  });

  router.post('/:memberId/setup-code', async (req, res) => {
    parseBody(z.strictObject({}), req.body);
    const code = generateSetupCode();
    const expiresAt = await team.reissueSetupCode(req.org, memberId(req), {
      codeHash: auth.hashSetupCode(code),
      at: now(),
    });
    res.json({ setupCode: formatSetupCode(code), setupCodeExpiresAt: expiresAt.toISOString() });
  });

  return router;
}
