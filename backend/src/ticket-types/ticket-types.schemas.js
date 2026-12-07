// Strict request schemas for organiser ticket-type management (FR-05, TKT-01, TKT-03, ST-04).
// Prices are whole Kenyan shillings (DB-02); 0 means a free ticket type.
import { z } from 'zod';

const name = z
  .string()
  .trim()
  .min(1, { error: 'is required' })
  .max(80, { error: 'must be at most 80 characters' });

// Blank descriptions are stored as "no description" (NULL), matching the column's check.
const description = z
  .string()
  .trim()
  .max(500, { error: 'must be at most 500 characters' })
  .transform((v) => (v === '' ? null : v))
  .nullable();

const priceKes = z
  .number({ error: 'must be a whole number of shillings' })
  .int({ error: 'must be a whole number of shillings' })
  .min(0, { error: 'cannot be negative' })
  .max(1_000_000, { error: 'must be at most KES 1,000,000' });

const quantityTotal = z
  .number({ error: 'must be a whole number' })
  .int({ error: 'must be a whole number' })
  .min(1, { error: 'must be at least 1' })
  .max(100_000, { error: 'must be at most 100,000' });

// FB-03: a group ticket admits `groupSize` people (one QR code each); quantities are entered
// in tickets (groups) and stored in seats. FB-16: gate stock is private, sold only at the gate.
const groupSize = z
  .number({ error: 'must be a whole number' })
  .int({ error: 'must be a whole number' })
  .min(1, { error: 'must be at least 1' })
  .max(50, { error: 'must be at most 50' });
const gateSale = z.boolean({ error: 'must be true or false' });
const gateStockIsPrivate = (v) => !(v.gateSale && v.isPublic);
const gateIssue = { error: 'gate stock must be private', path: ['gateSale'] };

export const createTicketTypeSchema = z
  .strictObject({
    name,
    description: description.optional(),
    priceKes,
    isPublic: z.boolean({ error: 'must be true or false' }),
    quantityTotal,
    groupSize: groupSize.default(1),
    gateSale: gateSale.default(false),
  })
  .refine(gateStockIsPrivate, gateIssue);

export const updateTicketTypeSchema = z
  .strictObject({
    name: name.optional(),
    description: description.optional(),
    priceKes: priceKes.optional(),
    isPublic: z.boolean({ error: 'must be true or false' }).optional(),
    quantityTotal: quantityTotal.optional(),
    groupSize: groupSize.optional(),
    gateSale: gateSale.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { error: 'must change at least one field' })
  .refine(gateStockIsPrivate, gateIssue);

export const ticketTypeIdSchema = z.uuid();
