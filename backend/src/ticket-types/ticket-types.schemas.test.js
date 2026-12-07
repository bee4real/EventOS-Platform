import { describe, expect, it } from 'vitest';
import { createTicketTypeSchema, updateTicketTypeSchema } from './ticket-types.schemas.js';

const valid = { name: ' VIP ', priceKes: 5000, isPublic: true, quantityTotal: 20 };

describe('createTicketTypeSchema', () => {
  it('trims the name and normalises blank descriptions to null', () => {
    expect(createTicketTypeSchema.parse({ ...valid, description: '  ' })).toEqual({
      name: 'VIP',
      description: null,
      priceKes: 5000,
      isPublic: true,
      quantityTotal: 20,
      // FB-03 / FB-16 defaults: single tickets, not gate stock.
      groupSize: 1,
      gateSale: false,
    });
    expect(createTicketTypeSchema.parse({ ...valid, description: ' Front row ' }).description).toBe(
      'Front row',
    );
  });

  it('accepts free (0) prices and rejects non-integer or negative prices', () => {
    expect(createTicketTypeSchema.safeParse({ ...valid, priceKes: 0 }).success).toBe(true);
    for (const priceKes of [-1, 0.5, '100', 1_000_001]) {
      expect(createTicketTypeSchema.safeParse({ ...valid, priceKes }).success).toBe(false);
    }
  });

  it('rejects inventory fields and unknown keys', () => {
    for (const extra of [{ quantityIssued: 1 }, { quantityReserved: 1 }, { eventId: 'x' }]) {
      expect(createTicketTypeSchema.safeParse({ ...valid, ...extra }).success).toBe(false);
    }
  });
});

describe('updateTicketTypeSchema', () => {
  it('requires at least one known field', () => {
    expect(updateTicketTypeSchema.safeParse({}).success).toBe(false);
    expect(updateTicketTypeSchema.safeParse({ isPublic: false }).success).toBe(true);
    expect(updateTicketTypeSchema.safeParse({ description: null }).success).toBe(true);
  });
});

describe('group tickets and gate stock (FB-03, FB-16)', () => {
  const base = { name: 'Group of 4', priceKes: 4000, isPublic: true, quantityTotal: 10 };
  it('accepts group sizes from 1 to 50', () => {
    expect(createTicketTypeSchema.parse({ ...base, groupSize: 4 }).groupSize).toBe(4);
    for (const groupSize of [0, 51, 2.5]) {
      expect(createTicketTypeSchema.safeParse({ ...base, groupSize }).success).toBe(false);
    }
  });
  it('requires gate stock to be private', () => {
    expect(createTicketTypeSchema.safeParse({ ...base, gateSale: true }).success).toBe(false);
    expect(
      createTicketTypeSchema.safeParse({ ...base, isPublic: false, gateSale: true }).success,
    ).toBe(true);
  });
});
