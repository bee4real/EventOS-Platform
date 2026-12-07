import { describe, expect, it } from 'vitest';
import { createEventSchema, statusChangeSchema, updateEventSchema } from './events.schemas.js';

const valid = {
  title: ' Rooftop Sessions ',
  venue: 'Westlands',
  startsAt: '2030-03-14T18:00:00+03:00',
  capacity: 250,
};

describe('createEventSchema', () => {
  it('trims text and parses offset timestamps', () => {
    const parsed = createEventSchema.parse(valid);
    expect(parsed.title).toBe('Rooftop Sessions');
    expect(parsed.startsAt.toISOString()).toBe('2030-03-14T15:00:00.000Z');
  });

  it('accepts a null or missing end time, and requires the end after the start', () => {
    expect(createEventSchema.safeParse({ ...valid, endsAt: null }).success).toBe(true);
    const bad = createEventSchema.safeParse({ ...valid, endsAt: '2030-03-14T17:00:00+03:00' });
    expect(bad.success).toBe(false);
    expect(bad.error.issues[0].path).toEqual(['endsAt']);
  });

  it.each([
    { status: 'published' },
    { organiserId: 'x' },
    { capacity: 0 },
    { capacity: 100_001 },
    { startsAt: 'next friday' },
  ])('rejects %o', (change) => {
    expect(createEventSchema.safeParse({ ...valid, ...change }).success).toBe(false);
  });
});

describe('updateEventSchema', () => {
  it('needs at least one known field', () => {
    expect(updateEventSchema.safeParse({}).success).toBe(false);
    expect(updateEventSchema.safeParse({ title: 'New' }).success).toBe(true);
    expect(updateEventSchema.safeParse({ status: 'completed' }).success).toBe(false);
  });
});

describe('statusChangeSchema', () => {
  it('accepts only lifecycle targets', () => {
    for (const status of ['published', 'ongoing', 'completed', 'cancelled']) {
      expect(statusChangeSchema.safeParse({ status }).success).toBe(true);
    }
    for (const status of ['draft', 'deleted', '']) {
      expect(statusChangeSchema.safeParse({ status }).success).toBe(false);
    }
  });
});
