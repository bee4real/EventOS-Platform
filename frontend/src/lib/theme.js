// Theme preference: 'dark' (default), 'light' or 'system' (DS-01).
// The initial theme is applied by the inline script in index.html before first paint;
// these helpers keep it in sync when the user changes their preference.

const STORAGE_KEY = 'eventos-theme';
export const THEME_PREFERENCES = ['dark', 'light', 'system'];

const systemQuery = () => window.matchMedia('(prefers-color-scheme: light)');

export function getThemePreference() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return THEME_PREFERENCES.includes(stored) ? stored : 'dark';
  } catch {
    return 'dark';
  }
}

export function resolveTheme(preference) {
  if (preference === 'system') return systemQuery().matches ? 'light' : 'dark';
  return preference === 'light' ? 'light' : 'dark';
}

export function applyTheme(preference) {
  document.documentElement.dataset.theme = resolveTheme(preference);
}

export function setThemePreference(preference) {
  try {
    localStorage.setItem(STORAGE_KEY, preference);
  } catch {
    // Storage unavailable (e.g. private mode): the theme still applies for this visit.
  }
  applyTheme(preference);
}

// Re-applies the theme when the OS setting changes while 'system' is selected.
export function watchSystemTheme(getPreference) {
  const query = systemQuery();
  const onChange = () => {
    if (getPreference() === 'system') applyTheme('system');
  };
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}
