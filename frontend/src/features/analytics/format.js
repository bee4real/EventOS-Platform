// Formatting and polling rules for organiser analytics (Stage 12). Times are Nairobi time.
import { TIME_ZONE, formatTime } from '@/lib/datetime.js';

export const INTERVAL_OPTIONS = [5, 15, 30, 60];
export const DEFAULT_INTERVAL = 15;

// Dashboard refresh while an event is live (DEF-01, D8).
export const LIVE_POLL_MS = 3000;

const percent = new Intl.NumberFormat('en-KE', { style: 'percent', maximumFractionDigits: 1 });

// 0.3333 -> "33.3%"; null (nothing to divide by) -> an em dash, read out as "not available".
export const formatPercent = (rate) => (rate === null || rate === undefined ? '—' : percent.format(rate));

// The calendar day in Nairobi, as YYYY-MM-DD.
const dayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
export const nairobiDay = (value) => dayFormatter.format(new Date(value));

// D8: poll only for Ongoing events, or Published events on their event day in Nairobi time.
// (TanStack Query also stops polling while the browser tab is hidden.)
export function shouldPoll(event, now = new Date()) {
  if (!event) return false;
  if (event.status === 'ongoing') return true;
  return event.status === 'published' && nairobiDay(event.startsAt) === nairobiDay(now);
}

// "18:00–18:15" for an interval.
export const formatInterval = ({ start, end }) => `${formatTime(start)}–${formatTime(end)}`;

export const intervalLabel = (minutes) => (minutes === 60 ? '1 hour' : `${minutes} minutes`);
