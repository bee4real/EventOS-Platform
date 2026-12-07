// FB-02: an event's photographs. /api/organiser/events/:eventId/images
//   POST   (raw image body)       add a photograph (at most 8; the first becomes the main one)
//   POST   /:imageId/main         make it the main image (shown on the event card)
//   DELETE /:imageId              remove it (the next one becomes main if it was)
// Requires the events.edit permission (FB-14). Every change is in the activity log.
import express from 'express';
import { z } from 'zod';
import { logActivity, orgActor } from '../activity/activity.service.js';
import { requireEventOrganiser } from '../authz/event-access.js';
import { HttpError } from '../http/errors.js';
import { parseBody } from '../http/validate.js';
import { imageBody, mediaUrl, storeImage } from '../media/media.service.js';

const CHECK_VIOLATION = '23514';
const uuid = z.uuid();

const toImage = (row) => ({
  id: row.id,
  isMain: row.is_main,
  url: mediaUrl(row.media_id),
  thumbUrl: mediaUrl(row.media_id, 'thumb'),
});

async function listImages(knex, eventId) {
  const rows = await knex('event_images')
    .where({ event_id: eventId })
    .orderBy([{ column: 'is_main', order: 'desc' }, { column: 'created_at' }])
    .select('id', 'media_id', 'is_main');
  return rows.map(toImage);
}

export function createEventImagesRouter({ db }) {
  const router = express.Router({ mergeParams: true });
  router.use(...requireEventOrganiser(db, 'events.edit'));

  const imageId = (req) => {
    const parsed = uuid.safeParse(req.params.imageId);
    if (!parsed.success) throw new HttpError(404, 'not_found');
    return parsed.data;
  };

  router.get('/', async (req, res) => {
    res.json({ images: await listImages(db(), req.event.id) });
  });

  router.post('/', imageBody, async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new HttpError(415, 'unsupported_image_type');
    const images = await db().transaction(async (trx) => {
      await trx('events').where({ id: req.event.id }).forUpdate().first('id');
      const count = await trx('event_images').where({ event_id: req.event.id }).count({ n: '*' });
      if (Number(count[0].n) >= 8) throw new HttpError(409, 'too_many_images');
      const media = await storeImage(trx, req.org.organiserId, req.body, 'event');
      try {
        await trx('event_images').insert({
          event_id: req.event.id,
          media_id: media.id,
          is_main: Number(count[0].n) === 0,
        });
      } catch (error) {
        if (error?.code === CHECK_VIOLATION) throw new HttpError(409, 'too_many_images');
        throw error;
      }
      await logActivity(trx, {
        ...orgActor(req.org),
        eventId: req.event.id,
        action: 'event.image_added',
      });
      return listImages(trx, req.event.id);
    });
    res.status(201).json({ images });
  });

  router.post('/:imageId/main', async (req, res) => {
    parseBody(z.strictObject({}), req.body);
    const id = imageId(req);
    const images = await db().transaction(async (trx) => {
      await trx('events').where({ id: req.event.id }).forUpdate().first('id');
      const image = await trx('event_images').where({ id, event_id: req.event.id }).first('id');
      if (!image) throw new HttpError(404, 'not_found');
      await trx('event_images')
        .where({ event_id: req.event.id, is_main: true })
        .update({ is_main: false });
      await trx('event_images').where({ id }).update({ is_main: true });
      await logActivity(trx, {
        ...orgActor(req.org),
        eventId: req.event.id,
        action: 'event.main_image_changed',
      });
      return listImages(trx, req.event.id);
    });
    res.json({ images });
  });

  router.delete('/:imageId', async (req, res) => {
    const id = imageId(req);
    const images = await db().transaction(async (trx) => {
      await trx('events').where({ id: req.event.id }).forUpdate().first('id');
      const image = await trx('event_images')
        .where({ id, event_id: req.event.id })
        .first('media_id', 'is_main');
      if (!image) throw new HttpError(404, 'not_found');
      await trx('media').where({ id: image.media_id }).del(); // cascades to event_images
      if (image.is_main) {
        const next = await trx('event_images')
          .where({ event_id: req.event.id })
          .orderBy('created_at')
          .first('id');
        if (next) await trx('event_images').where({ id: next.id }).update({ is_main: true });
      }
      await logActivity(trx, {
        ...orgActor(req.org),
        eventId: req.event.id,
        action: 'event.image_removed',
      });
      return listImages(trx, req.event.id);
    });
    res.json({ images });
  });

  return router;
}
