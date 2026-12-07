import { CHARGE_TYPES, SALES_CHANNELS, SUPPLY_TYPES, UNIT_CODES, WHT_TYPES, isCurrencyCode, isIsoDate, isServiceClass, isValidKpdCode } from '@erp/domain';
import { z } from 'zod';

/** Request bodies for the catalogue API. Amounts are decimal strings, never numbers. */

const isoDate = z.string().refine(isIsoDate, 'Use a date like 2026-12-31');
const decimalString = z.string().regex(/^\d{1,13}(\.\d{1,6})?$/, 'Use a decimal like 12.50 (up to 6 decimals)');

export const translationSchema = z.object({
  lang: z.string().regex(/^[a-z]{2}$/),
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional(),
});

export const classificationSchema = z.object({
  serviceClass: z.string().refine(isServiceClass, 'Unknown service class'),
  supplyType: z.enum(SUPPLY_TYPES),
  whtType: z.enum(WHT_TYPES),
});

export const createItemSchema = classificationSchema.extend({
  code: z.string().regex(/^[A-Z0-9][A-Z0-9_.-]{1,39}$/, 'Upper-case letters, digits, dot, dash or underscore'),
  chargeType: z.enum(CHARGE_TYPES),
  unitCode: z.string().refine((u) => u in UNIT_CODES, 'Unknown unit code'),
  groupingCategory: z.string().trim().min(1).max(50).default('general'),
  salesChannel: z.enum(SALES_CHANNELS).nullable().default(null),
  translations: z.array(translationSchema).min(1),
});

export const updateItemSchema = z.object({
  unitCode: z.string().refine((u) => u in UNIT_CODES, 'Unknown unit code').optional(),
  groupingCategory: z.string().trim().min(1).max(50).optional(),
  salesChannel: z.enum(SALES_CHANNELS).nullable().optional(),
  translations: z.array(translationSchema).optional(),
  /** Only while the item is a draft; afterwards use the classification change request. */
  classification: classificationSchema.optional(),
});

export const activateSchema = z.object({ activeFrom: isoDate, reason: z.string().trim().min(3).max(1000) });

export const classificationChangeSchema = classificationSchema.extend({ reason: z.string().trim().min(3).max(1000) });

export const priceSchema = z.object({
  currency: z.string().refine(isCurrencyCode, 'Unsupported currency'),
  unitPrice: decimalString,
  billingPeriod: z.enum(['month', 'quarter', 'year']).nullable().default(null),
  priceBook: z.string().trim().min(1).max(50).default('standard'),
  validFrom: isoDate,
  reason: z.string().trim().min(3).max(1000),
  // Usage items only: tiers replace the flat price (spec §4.2 tiered rates).
  tiers: z.array(z.object({ upTo: decimalString.nullable(), unitPrice: decimalString })).min(1).max(20).nullable().default(null),
  tierMode: z.enum(['graduated', 'volume']).default('graduated'),
  quantityRounding: z.enum(['none', 'up']).default('none'),
});

export const kpdSchema = z.object({
  kpdCode: z.string().refine(isValidKpdCode, 'KPD code must look like 58.29.36 (at least six digits)'),
  kpdVersion: z.string().trim().min(1).max(20).default('KPD2025'),
  validFrom: isoDate,
  source: z.string().trim().min(3).max(500),
  reason: z.string().trim().min(3).max(1000),
});

export const retireSchema = z.object({ activeTo: isoDate, reason: z.string().trim().min(3).max(1000) });

export type CreateItemInput = z.infer<typeof createItemSchema>;
export type UpdateItemInput = z.infer<typeof updateItemSchema>;
export type PriceInput = z.infer<typeof priceSchema>;
export type KpdInput = z.infer<typeof kpdSchema>;
