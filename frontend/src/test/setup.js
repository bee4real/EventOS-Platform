// Shared setup for component tests.
import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { resetApiState } from '@/lib/api.js';

// Screens are loaded lazily (FB-26 code splitting), so a test's first render can wait on a
// dynamic import; on a busy machine that can exceed Testing Library's 1-second default.
// Only how long find*/waitFor wait changes — never what is asserted.
configure({ asyncUtilTimeout: 3000 });

// jsdom lacks these browser APIs.
window.matchMedia ??= () => ({
  matches: false,
  addEventListener: () => {},
  removeEventListener: () => {},
});
window.scrollTo = () => {};
// Recharts' ResponsiveContainer measures its box with ResizeObserver.
window.ResizeObserver ??= class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
};
HTMLDialogElement.prototype.showModal ??= function showModal() {
  this.open = true;
};
HTMLDialogElement.prototype.close ??= function close() {
  this.open = false;
  this.dispatchEvent(new Event('close'));
};

afterEach(() => {
  cleanup();
  resetApiState();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});
