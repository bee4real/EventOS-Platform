// Uploaded images (FB-01 profile pictures and covers, FB-02 event photographs).
//
// Every upload is decoded and re-encoded by sharp (libvips): only JPEG, PNG, WebP and AVIF
// input is accepted (checked from the decoded file, never from the file name or the declared
// type), the pixel count is limited before decoding (decompression bombs), orientation is
// applied, and the output is a fresh WebP with NO metadata (EXIF, GPS, XMP and ICC are
// dropped). Stored in PostgreSQL (migration 014), never on disk or in Git.
import express from 'express';
import sharp from 'sharp';
import { HttpError } from '../http/errors.js';

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const MAX_INPUT_PIXELS = 40_000_000;
const ACCEPTED_FORMATS = new Set(['jpeg', 'png', 'webp', 'heif']); // sharp reports AVIF as heif
export const UPLOAD_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif'];

// Smallest accepted input per purpose (so a small photo is never stretched across a cover).
export const MIN_SIZE = { avatar: [200, 200], cover: [800, 300], event: [400, 300] };

// Output geometry per purpose: [main, thumbnail], each { width, height, fit }.
const VARIANTS = {
  avatar: [
    { width: 512, height: 512, fit: 'cover' },
    { width: 160, height: 160, fit: 'cover' },
  ],
  cover: [
    { width: 1920, height: 640, fit: 'cover' },
    { width: 960, height: 320, fit: 'cover' },
  ],
  // Event photographs keep their proportions; cards crop them with CSS (object-fit).
  event: [
    { width: 1600, height: 1200, fit: 'inside' },
    { width: 720, height: 540, fit: 'inside' },
  ],
};

export const mediaUrl = (id, variant) =>
  id ? `/api/media/${id}${variant === 'thumb' ? '?variant=thumb' : ''}` : null;

// Raw-body parser for upload routes (the JSON parser ignores image bodies).
export const imageBody = express.raw({ type: UPLOAD_CONTENT_TYPES, limit: MAX_UPLOAD_BYTES });

async function encode(input, { width, height, fit }, quality) {
  return sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
    .rotate()
    .resize({ width, height, fit, position: 'attention', withoutEnlargement: fit === 'inside' })
    .webp({ quality, effort: 4 })
    .toBuffer({ resolveWithObject: true });
}

// Returns the row to insert into `media`, or throws 400 invalid_image / 413 image_too_large.
export async function processImage(buffer, purpose) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new HttpError(400, 'invalid_image');
  if (buffer.length > MAX_UPLOAD_BYTES) throw new HttpError(413, 'image_too_large');
  let meta;
  try {
    meta = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  } catch {
    throw new HttpError(400, 'invalid_image');
  }
  if (!ACCEPTED_FORMATS.has(meta.format) || (meta.pages ?? 1) > 1) {
    throw new HttpError(400, 'invalid_image');
  }
  const [minWidth, minHeight] = MIN_SIZE[purpose];
  if (meta.width < minWidth || meta.height < minHeight) throw new HttpError(400, 'image_too_small');
  const [main, thumb] = VARIANTS[purpose];
  try {
    const full = await encode(buffer, main, 82);
    const small = await encode(buffer, thumb, 72);
    return {
      purpose,
      content_type: 'image/webp',
      width: full.info.width,
      height: full.info.height,
      data: full.data,
      thumb: small.data,
    };
  } catch {
    throw new HttpError(400, 'invalid_image');
  }
}

export async function storeImage(trx, ownerId, buffer, purpose) {
  const row = await processImage(buffer, purpose);
  const [stored] = await trx('media')
    .insert({ ...row, owner_id: ownerId })
    .returning(['id', 'width', 'height']);
  return stored;
}

// GET /api/media/:mediaId[?variant=thumb] — public: these images appear on public pages and
// are addressed by unguessable ids. Media rows never change, so they are cached for a year.
export function createMediaRouter({ db }) {
  const router = express.Router();
  router.get('/:mediaId', async (req, res) => {
    const id = req.params.mediaId;
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(404, 'not_found');
    const column = req.query.variant === 'thumb' ? 'thumb' : 'data';
    const row = await db()('media').where({ id }).first(`${column} as bytes`, 'content_type');
    if (!row) throw new HttpError(404, 'not_found');
    res.set({
      'Content-Type': row.content_type,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Content-Security-Policy': "default-src 'none'",
    });
    res.send(row.bytes);
  });
  return router;
}
