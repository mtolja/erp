import { isCountryCode, isCurrencyCode, isIsoDate } from '@erp/domain';
import { z } from 'zod';

const optionalText = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));

export const contactSchema = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().email().optional().nullable().transform((v) => v || null),
  phone: optionalText(50),
  receivesInvoices: z.boolean().default(false),
});

export const createCustomerSchema = z.object({
  legalName: z.string().trim().min(1).max(300),
  customerType: z.enum(['business', 'consumer']).default('business'),
  country: z.string().refine(isCountryCode, 'Two-letter country code, e.g. HR'),
  oib: optionalText(11),
  vatId: optionalText(30),
  taxId: optionalText(50),
  street: z.string().trim().min(1).max(300),
  postalCode: z.string().trim().min(1).max(20),
  city: z.string().trim().min(1).max(100),
  language: z.enum(['hr', 'en']).optional(),
  currency: z.string().refine(isCurrencyCode).default('EUR'),
  paymentTermsDays: z.number().int().min(0).max(365).default(15),
  deliveryRoute: z.enum(['mer', 'email', 'post']).optional(),
  notes: optionalText(2000),
  contacts: z.array(contactSchema).default([]),
  /** Code of the first billing account; defaults to the customer number. */
  billingAccountCode: z.string().regex(/^[A-Za-z0-9_.:-]{2,64}$/).optional(),
});

export const updateCustomerSchema = createCustomerSchema
  .omit({ contacts: true, billingAccountCode: true, customerType: true })
  .partial()
  .extend({ status: z.enum(['active', 'blocked']).optional() });

export const billingAccountSchema = z.object({
  code: z.string().regex(/^[A-Za-z0-9_.:-]{2,64}$/, 'Letters, digits and _ . : - (2 to 64 characters)'),
  name: z.string().trim().min(1).max(200),
});

export const bankAssignmentSchema = z.object({ bankAccountId: z.string().uuid(), reason: z.string().trim().min(3).max(1000) });

export const splitProfileSchema = z.object({
  splitProfile: z.enum(['combined', 'wht_split']),
  effectiveFrom: z.string().refine(isIsoDate, 'Use a date like 2027-01-01'),
  reason: z.string().trim().min(3).max(1000),
});

export type CreateCustomerInput = z.infer<typeof createCustomerSchema>;
export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>;
export type ContactInput = z.infer<typeof contactSchema>;
