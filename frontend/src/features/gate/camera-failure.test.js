// How camera start-up failures are explained to gate staff.
import { afterEach, describe, expect, it } from 'vitest';
import { cameraFailure } from './camera-failure.js';

const named = (name) => Object.assign(new Error(name), { name });

describe('cameraFailure', () => {
  afterEach(() => {
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  });

  it.each([
    [named('NotAllowedError'), 'denied'],
    [named('SecurityError'), 'denied'],
    [named('NotFoundError'), 'no_camera'],
    [named('OverconstrainedError'), 'no_camera'],
    ['Camera not found.', 'no_camera'],
    [named('NotReadableError'), 'busy'],
    [named('AbortError'), 'busy'],
    [new Error('something else'), 'failed'],
    [undefined, 'failed'],
  ])('maps %s to %s', (error, expected) => {
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    expect(cameraFailure(error)).toBe(expected);
  });

  it('reports an insecure page first', () => {
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
    expect(cameraFailure(named('NotAllowedError'))).toBe('insecure');
  });
});
