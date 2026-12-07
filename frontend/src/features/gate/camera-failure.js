// Why the camera could not start, as a key the scanner page turns into a message.
export function cameraFailure(error) {
  if (typeof window !== 'undefined' && window.isSecureContext === false) return 'insecure';
  const name = error?.name ?? '';
  const message = typeof error === 'string' ? error : (error?.message ?? '');
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || /not found/i.test(message)) {
    return 'no_camera';
  }
  if (name === 'NotReadableError' || name === 'AbortError') return 'busy';
  return 'failed';
}
