import { BILLING_FREQUENCIES, DISCOUNT_KINDS, DISCOUNT_TARGETS, isBillingMonth, isCurrencyCode, isIsoDate, PRORATION_POLICIES } from '@erp/domain';
import { z } from 'zod';

const date = z.string().refine(isIsoDate, 'Use a date like 2027-01-01');
/** Decimal amounts travel as strings so no precision is lost (e.g. "25.00"). */
const decimal = (label: string) => z.string().trim().regex(/^\d{1,13}(\.\d{1,6})?$/, `${label} must be a decimal number like 25.00`);
const percent = z.string().trim().regex(/^(100(\.0{1,4})?|\d{1,2}(\.\d{1,4})?)$/, 'Percent between 0 and 100, e.g. 30 or 12.5');
const reason = z.string().trim().min(3).max(1000);

export const createContractSchema = z.object({
  customerId: z.string().uuid(),
  billingAccountId: z.string().uuid(),
  number: z.string().trim().min(1).max(60),
  title: z.string().trim().max(200).default(''),
  currency: z.string().refine(isCurrencyCode, 'Unsupported currency').default('EUR'),
  startDate: date,
  endDate: date.nullable().default(null),
  billingFrequency: z.enum(BILLING_FREQUENCIES).default('month'),
  proration: z.enum(PRORATION_POLICIES).default('daily'),
  poNumber: z.string().trim().min(1).max(60).nullable().default(null),
  poValidTo: date.nullable().default(null),
});

/** Header fields a draft can change. Customer and currency are fixed once created. */
export const updateDraftSchema = createContractSchema.omit({ customerId: true, currency: true }).partial();

/** The PO reference can change at any time: it only prints in the invoice header. */
export const poSchema = z.object({ poNumber: z.string().trim().min(1).max(60).nullable(), poValidTo: date.nullable() });

export const lineSchema = z.object({
  itemId: z.string().uuid(),
  quantity: decimal('Quantity'),
  unitPrice: decimal('Unit price').nullable().default(null),
  discountPercent: percent.nullable().default(null),
  startDate: date,
  endDate: date.nullable().default(null),
  note: z.string().trim().max(200).default(''),
});

export const chargeSchema = z.object({
  itemId: z.string().uuid(),
  quantity: decimal('Quantity'),
  unitPrice: decimal('Unit price').nullable().default(null),
  discountPercent: percent.nullable().default(null),
  chargeDate: date,
  note: z.string().trim().max(200).default(''),
});

/** Usage billed on the contract: the item, the monthly allowance and an optional contract price. */
export const usageLineSchema = z.object({
  itemId: z.string().uuid(),
  includedQuantity: decimal('Included quantity').default('0'),
  unitPrice: decimal('Unit price').nullable().default(null),
  discountPercent: percent.nullable().default(null),
  minimumCharge: decimal('Minimum charge').nullable().default(null),
  startDate: date,
  endDate: date.nullable().default(null),
  note: z.string().trim().max(200).default(''),
});

export const discountSchema = z.object({
  kind: z.enum(DISCOUNT_KINDS),
  value: decimal('Value'),
  appliesTo: z.enum(DISCOUNT_TARGETS).default('all'),
  validFrom: date,
  validTo: date.nullable().default(null),
  label: z.string().trim().min(1).max(200),
});

/** One change to an active contract; a request may carry several, applied together. */
export const amendmentSchema = z.discriminatedUnion('op', [
  lineSchema.extend({ op: z.literal('add_line') }),
  z.object({ op: z.literal('end_line'), lineId: z.string().uuid(), endDate: date }),
  z.object({ op: z.literal('change_quantity'), lineId: z.string().uuid(), quantity: decimal('Quantity'), from: date }),
  chargeSchema.extend({ op: z.literal('add_charge') }),
  z.object({ op: z.literal('cancel_charge'), chargeId: z.string().uuid() }),
  discountSchema.extend({ op: z.literal('add_discount') }),
  z.object({ op: z.literal('end_discount'), discountId: z.string().uuid(), validTo: date }),
  z.object({ op: z.literal('end_contract'), endDate: date }),
  usageLineSchema.extend({ op: z.literal('add_usage') }),
  z.object({ op: z.literal('end_usage'), usageLineId: z.string().uuid(), endDate: date }),
]);

export const amendmentRequestSchema = z.object({ changes: z.array(amendmentSchema).min(1).max(50), reason });
export const activationSchema = z.object({ reason });
export const monthSchema = z.string().refine(isBillingMonth, 'Use a month like 2026-11');

export type CreateContractInput = z.infer<typeof createContractSchema>;
export type UpdateDraftInput = z.infer<typeof updateDraftSchema>;
export type LineInput = z.infer<typeof lineSchema>;
export type ChargeInput = z.infer<typeof chargeSchema>;
export type UsageLineInput = z.infer<typeof usageLineSchema>;
export type DiscountInput = z.infer<typeof discountSchema>;
export type Amendment = z.infer<typeof amendmentSchema>;
