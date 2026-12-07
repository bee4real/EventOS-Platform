// Stage 12 analytics: pure metric helpers and query validation (FR-12, AN-03, D4, D7, ST-04).
import { describe, expect, it } from 'vitest';
import {
  attendanceFigures,
  fillSeries,
  findPeak,
  mean,
  rate,
  toInt,
} from './analytics.metrics.js';
import { eventAnalyticsQuerySchema, overviewQuerySchema } from './analytics.schemas.js';

const at = (iso) => new Date(iso);

describe('rate', () => {
  it('returns a 4-decimal share, or null when there is nothing to divide by', () => {
    expect(rate(1, 3)).toBe(0.3333);
    expect(rate(3, 3)).toBe(1);
    expect(rate(0, 5)).toBe(0);
    expect(rate(0, 0)).toBeNull();
    expect(rate(2, 0)).toBeNull();
  });
});

describe('toInt', () => {
  it('converts PostgreSQL bigint strings and refuses unsafe values', () => {
    expect(toInt('42')).toBe(42);
    expect(toInt(null)).toBe(0);
    expect(() => toInt('9007199254740993')).toThrow();
    expect(() => toInt('1.5')).toThrow();
  });
});

describe('fillSeries', () => {
  it('fills empty intervals with zero between the first and last check-in', () => {
    const { series, sparse } = fillSeries(
      [
        { bucket: at('2026-03-14T15:00:00Z'), count: 2 },
        { bucket: at('2026-03-14T15:45:00Z'), count: 1 },
      ],
      15,
    );
    expect(sparse).toBe(false);
    expect(series.map((p) => [p.start, p.count])).toEqual([
      ['2026-03-14T15:00:00.000Z', 2],
      ['2026-03-14T15:15:00.000Z', 0],
      ['2026-03-14T15:30:00.000Z', 0],
      ['2026-03-14T15:45:00.000Z', 1],
    ]);
    expect(series[0].end).toBe('2026-03-14T15:15:00.000Z');
  });

  it('adds up rows for the same interval (one row per entrance)', () => {
    const t = at('2026-03-14T15:00:00Z');
    const { series } = fillSeries([{ bucket: t, count: 2 }, { bucket: t, count: 3 }], 5);
    expect(series).toEqual([expect.objectContaining({ count: 5 })]);
  });

  it('returns an empty series when nobody has checked in', () => {
    expect(fillSeries([], 15)).toEqual({ series: [], sparse: false });
  });

  it('falls back to non-empty intervals when the span is too long', () => {
    const { series, sparse } = fillSeries(
      [
        { bucket: at('2026-03-01T15:00:00Z'), count: 1 },
        { bucket: at('2026-03-14T15:00:00Z'), count: 4 },
      ],
      5,
    );
    expect(sparse).toBe(true);
    expect(series.map((p) => p.count)).toEqual([1, 4]);
  });
});

describe('findPeak', () => {
  const point = (start, count) => ({ start, end: `${start}+`, count });

  it('picks the busiest interval', () => {
    expect(findPeak([point('a', 1), point('b', 5), point('c', 2)])).toEqual({
      start: 'b',
      end: 'b+',
      count: 5,
      tie: false,
    });
  });

  it('reports the earliest interval of a tie, and that there is a tie', () => {
    expect(findPeak([point('a', 3), point('b', 1), point('c', 3)])).toMatchObject({
      start: 'a',
      tie: true,
    });
  });

  it('returns null when there are no check-ins', () => {
    expect(findPeak([])).toBeNull();
    expect(findPeak([point('a', 0)])).toBeNull();
  });
});

describe('attendanceFigures (D4)', () => {
  it('reports no-show only once the event is completed', () => {
    expect(attendanceFigures({ valid: 4, checkedIn: 3, completed: false })).toEqual({
      checkedIn: 3,
      notCheckedIn: 1,
      attendanceRate: 0.75,
      noShowRate: null,
      final: false,
    });
    expect(attendanceFigures({ valid: 4, checkedIn: 3, completed: true })).toMatchObject({
      noShowRate: 0.25,
      final: true,
    });
  });

  it('has no rates for an event without valid tickets', () => {
    expect(attendanceFigures({ valid: 0, checkedIn: 0, completed: true })).toMatchObject({
      attendanceRate: null,
      noShowRate: null,
    });
  });
});

describe('mean', () => {
  it('ignores events without a rate', () => {
    expect(mean([0.5, null, 1])).toBe(0.75);
    expect(mean([null])).toBeNull();
  });
});

describe('query validation (ST-04)', () => {
  it('accepts only the approved intervals and defaults to 15 minutes (D7)', () => {
    expect(eventAnalyticsQuerySchema.parse({})).toEqual({ intervalMinutes: 15 });
    for (const minutes of [5, 15, 30, 60]) {
      expect(eventAnalyticsQuerySchema.parse({ interval: String(minutes) })).toEqual({
        intervalMinutes: minutes,
      });
    }
    for (const interval of ['10', '0', '-5', 'abc', ['15', '30']]) {
      expect(eventAnalyticsQuerySchema.safeParse({ interval }).success).toBe(false);
    }
    expect(eventAnalyticsQuerySchema.safeParse({ eventIds: 'x' }).success).toBe(false);
  });

  it('accepts an optional, ordered date range and rejects anything else', () => {
    expect(overviewQuerySchema.parse({})).toEqual({});
    expect(overviewQuerySchema.parse({ from: '2026-01-01', to: '2026-01-01' })).toEqual({
      from: '2026-01-01',
      to: '2026-01-01',
    });
    expect(overviewQuerySchema.safeParse({ from: '2026-02-01', to: '2026-01-01' }).success).toBe(
      false,
    );
    expect(overviewQuerySchema.safeParse({ from: '2026-02-30' }).success).toBe(false);
    expect(overviewQuerySchema.safeParse({ from: '01/02/2026' }).success).toBe(false);
    expect(overviewQuerySchema.safeParse({ organiserId: 'x' }).success).toBe(false);
  });
});
