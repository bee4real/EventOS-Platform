// Client-side image checks before upload (FB-01, FB-02). The server re-checks and
// re-encodes every image; this only saves a pointless upload.
export const ACCEPTED_IMAGES = 'image/jpeg,image/png,image/webp,image/avif';
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

// Returns null if the file looks acceptable, otherwise a message.
export function checkImageFile(file) {
  if (!ACCEPTED_IMAGES.split(',').includes(file.type)) return 'Use a JPG, PNG, WebP or AVIF image.';
  if (file.size > MAX_IMAGE_BYTES) return 'That image is over 8 MB. Use a smaller file.';
  return null;
}
