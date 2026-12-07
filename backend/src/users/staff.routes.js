// /api/staff: organisers create gate-staff accounts and reissue setup codes (FR-03, D4).
// The plaintext setup code appears only in the response to the organiser who created it
// (Cache-Control: no-store); the database keeps an HMAC of it.
import express from 'express';
import { createStaffSchema, reissueSchema, staffIdSchema } from './staff.schemas.js';
import { createStaffService } from './staff.service.js';
import { createUnusablePasswordHash } from '../auth/password.js';
import { formatSetupCode, generateSetupCode } from '../auth/setup-codes.js';
import { requireOrganiserSide } from '../authz/event-access.js';
import { HttpError } from '../http/errors.js';
import { parseBody } from '../http/validate.js';

export function createStaffRouter({ auth, db, now }) {
  const router = express.Router();
  const staff = createStaffService();

  router.use(...requireOrganiserSide(db, 'staff.manage'));

  router.post('/', async (req, res) => {
    const input = parseBody(createStaffSchema, req.body);
    const passwordHash = await createUnusablePasswordHash();
    const code = generateSetupCode();
    const { staff: account, expiresAt } = await db().transaction((trx) =>
      staff.createStaffAccount(trx, {
        ...input,
        organiserId: req.org.organiserId,
        passwordHash,
        codeHash: auth.hashSetupCode(code),
        at: now(),
      }),
    );
    res.status(201).json({
      staff: account,
      setupCode: formatSetupCode(code),
      setupCodeExpiresAt: expiresAt.toISOString(),
    });
  });

  router.post('/:id/setup-code', async (req, res) => {
    const id = staffIdSchema.safeParse(req.params.id);
    if (!id.success) throw new HttpError(404, 'not_found');
    parseBody(reissueSchema, req.body);

    const code = generateSetupCode();
    const expiresAt = await db().transaction((trx) =>
      staff.reissueSetupCode(trx, {
        organiserId: req.org.organiserId,
        staffId: id.data,
        codeHash: auth.hashSetupCode(code),
        at: now(),
      }),
    );
    if (!expiresAt) throw new HttpError(404, 'not_found');
    res.json({ setupCode: formatSetupCode(code), setupCodeExpiresAt: expiresAt.toISOString() });
  });

  return router;
}
