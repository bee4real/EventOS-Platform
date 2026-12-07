// FB-23: the signed-in account's email preferences (GET/PUT /api/me/notifications).
// Account security emails are always sent and are not listed.
import express from 'express';
import { CATEGORIES, preferencesSchema } from './notifications.js';
import { requireAuth } from '../authz/require-auth.js';
import { parseBody } from '../http/validate.js';

export function createNotificationPreferencesRouter({ db }) {
  const router = express.Router();
  router.use(requireAuth);

  const current = async (userId) => {
    const rows = await db()('notification_preferences')
      .where({ user_id: userId })
      .select('kind', 'enabled');
    const saved = Object.fromEntries(rows.map((r) => [r.kind, r.enabled]));
    return Object.entries(CATEGORIES).map(([key, label]) => ({
      key,
      label,
      enabled: saved[key] ?? true,
    }));
  };

  router.get('/', async (req, res) => {
    res.json({ preferences: await current(req.auth.userId) });
  });

  router.put('/', async (req, res) => {
    const input = parseBody(preferencesSchema, req.body);
    const rows = Object.entries(input)
      .filter(([, v]) => v !== undefined)
      .map(([kind, enabled]) => ({ user_id: req.auth.userId, kind, enabled }));
    if (rows.length) {
      await db()('notification_preferences')
        .insert(rows)
        .onConflict(['user_id', 'kind'])
        .merge(['enabled']);
    }
    res.json({ preferences: await current(req.auth.userId) });
  });
  return router;
}
