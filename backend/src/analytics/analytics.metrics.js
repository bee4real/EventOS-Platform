// Pure calculations for organiser analytics (Stage 12: descriptive, measured figures only).
// Definitions approved in Stage 12 D4 and D7; see docs/analysis/DECISIONS.md AN-08 to AN-11.

// Arrival intervals an organiser can choose (D7). The peak hour is always reported as well.
export const INTERVAL_MINUTES = Object.freeze([5, 15, 30, 60]);
export const DEFAULT_INTERVAL_MINUTES = 15;

// A zero-filled series longer than this is returned sparse (non-empty intervals only), so a
// stray test scan weeks before an event cannot produce thousands of empty points.
export const MAX_SERIES_POINTS = 1000;

const MINUTE_MS = 60_000;

// A share between 0 and 1, or null when there is nothing to divide by.
export function rate(part, whole) {
  if (!Number.isFinite(part) || !Number.isFinite(whole) || whole <= 0) return null;
  return Math.round((part / whole) * 10_000) / 10_000;
}

// PostgreSQL returns count() and sum() of bigint as strings; money and counts here are
// small integers (whole KES), so convert and refuse anything that is not a safe integer.
export function toInt(value) {
  if (value === null || value === undefined) return 0;
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error('Analytics value is not a safe integer');
  return n;
}

const toDate = (value) => (value instanceof Date ? value : new Date(value));

// Rows of { bucket, count } (bucket = interval start) -> a continuous series from the first
// to the last non-empty interval, empty intervals filled with 0. Each point carries its own
// end. Falls back to the non-empty intervals only (sparse) when the span is too long.
export function fillSeries(rows, minutes, { maxPoints = MAX_SERIES_POINTS } = {}) {
  const step = minutes * MINUTE_MS;
  const counts = new Map();
  for (const row of rows) {
    const time = toDate(row.bucket).getTime();
    counts.set(time, (counts.get(time) ?? 0) + row.count);
  }
  const times = [...counts.keys()].sort((a, b) => a - b);
  if (times.length === 0) return { series: [], sparse: false };

  const span = (times.at(-1) - times[0]) / step + 1;
  const sparse = span > maxPoints;
  const starts = sparse ? times : Array.from({ length: span }, (_, i) => times[0] + i * step);
  return {
    sparse,
    series: starts.map((time) => ({
      start: new Date(time).toISOString(),
      end: new Date(time + step).toISOString(),
      count: counts.get(time) ?? 0,
    })),
  };
}

// The busiest interval: the earliest one with the highest count, and whether others share
// that count. null when nothing was checked in.
export function findPeak(series) {
  let peak = null;
  let tiedWith = 0;
  for (const point of series) {
    if (point.count <= 0) continue;
    if (!peak || point.count > peak.count) {
      peak = point;
      tiedWith = 0;
    } else if (point.count === peak.count) {
      tiedWith += 1;
    }
  }
  return peak ? { start: peak.start, end: peak.end, count: peak.count, tie: tiedWith > 0 } : null;
}

// Order kinds as organisers see them: paid sales, free claims and complimentary tickets.
export const KIND = Object.freeze({
  purchase: 'paid',
  free_claim: 'free',
  complimentary: 'complimentary',
  // The analytics views already report these as 'purchase' (migration 017); kept for safety.
  upgrade: 'paid',
  gate_cash: 'paid',
});

export const emptyKinds = () => ({ paid: 0, free: 0, complimentary: 0 });
export const sumKinds = (kinds) => kinds.paid + kinds.free + kinds.complimentary;

// Attendance figures from valid tickets and actual check-ins (D4). Valid tickets exclude
// cancelled ones. "No-show" exists only once the event is Completed; before that the same
// gap is "not checked in yet".
export function attendanceFigures({ valid, checkedIn, completed }) {
  const notCheckedIn = Math.max(valid - checkedIn, 0);
  return {
    checkedIn,
    notCheckedIn,
    attendanceRate: rate(checkedIn, valid),
    noShowRate: completed ? rate(notCheckedIn, valid) : null,
    final: completed,
  };
}

// Mean of the defined values (rates of events with tickets), or null if there are none.
export function mean(values) {
  const defined = values.filter((v) => v !== null && v !== undefined);
  if (defined.length === 0) return null;
  return Math.round((defined.reduce((a, b) => a + b, 0) / defined.length) * 10_000) / 10_000;
}
