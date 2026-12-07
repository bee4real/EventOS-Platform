// Dates are shown and entered in Africa/Nairobi time (DB-09). Nairobi is UTC+3 all year
// (no daylight saving), so a local form value converts with a fixed +03:00 offset.

export const TIME_ZONE = 'Africa/Nairobi';
const OFFSET = '+03:00';

const formatter = (options) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, ...options });

const parts = (iso, options) =>
  Object.fromEntries(
    formatter(options)
      .formatToParts(new Date(iso))
      .map((p) => [p.type, p.value]),
  );

// Pieces for a calendar-style date block: { day: '14', month: 'Mar', weekday: 'Sat' }.
export function dateBlock(iso) {
  const p = parts(iso, { day: 'numeric', month: 'short', weekday: 'short' });
  return { day: p.day, month: p.month, weekday: p.weekday };
}

export const formatDate = (iso) =>
  formatter({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(
    new Date(iso),
  );

export const formatTime = (iso) =>
  formatter({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));

export const formatShortDate = (iso) =>
  formatter({ day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso));

// '2030-03-14T15:00:00.000Z' -> '2030-03-14T18:00' (for <input type="datetime-local">).
export function toNairobiInput(iso) {
  if (!iso) return '';
  const p = parts(iso, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

// '2030-03-14T18:00' (Nairobi) -> '2030-03-14T18:00:00+03:00'.
export const fromNairobiInput = (value) => `${value}:00${OFFSET}`;
