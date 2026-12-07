import { z } from 'zod';
import type { DocumentLayout } from '../infra/db/schema.js';

export const DOCUMENT_LAYOUTS: readonly DocumentLayout[] = ['classic', 'modern', 'compact'];

/**
 * The template settings frozen into every issued invoice's snapshot. The PDF is drawn only from
 * this and the snapshot, so a later settings change never alters an issued document.
 */
export interface TemplateSnapshot {
  /** Approved version in force at issue; null while no version has been approved (built-in defaults). */
  version: number | null;
  layout: DocumentLayout;
  accentColor: string;
  logoSha256: string | null;
  footer: { hr: string; en: string };
  terms: { prices: { hr: string; en: string }; wht: { hr: string; en: string } };
  show: { kpd: boolean; contractPo: boolean; terms: boolean };
}

/**
 * Dalibor's standard quote terms (7 Dec 2026), printed on invoices to foreign customers.
 * The wording still needs the tax adviser's approval (spec §4.5 v2); it is editable in Settings.
 */
export const DEFAULT_TERMS = {
  prices: {
    hr: 'Osim ako nije drugačije naznačeno, sve cijene su neto cijene bez poreza na dodanu vrijednost i izražene u eurima (EUR). Ukoliko postoje porezi na promet, korištenje i/ili trošarine, porez na dodanu vrijednost (PDV) i/ili drugi porezi na promet, carinske pristojbe, pristojbe i/ili dodaci i/ili porezi koje naplaćuje bilo koje državno tijelo izvan Hrvatske (zajednički „porezi") kupac je dužan prijaviti i platiti nadležnom tijelu. Ovi „porezi" neće biti odbijeni od dogovorene cijene.',
    en: 'Unless otherwise stated, all prices are net of value added tax and denominated in euros (EUR). Any sales, use and/or excise taxes, value added tax (VAT) and/or other turnover taxes, customs duties, fees and/or surcharges and/or taxes levied by any government authority outside Croatia (together "taxes") shall be declared and paid by the customer to the competent authority. These "taxes" shall not be deducted from the agreed price.',
  },
  wht: {
    hr: 'Sva plaćanja bit će oslobođena bilo kakvog poreza po odbitku (WithHolding Tax – WHT). Ukoliko je kupac u skladu sa svojim poreznim zakonodavstvom dužan platiti porez po odbitku, taj porez će platiti kupac, a neto iznos koji se plaća ponuđaču ostat će nepromijenjen bez obzira na postojanje porezne obveze.',
    en: 'All payments shall be free of any withholding tax (WHT). If the customer is required by its tax law to pay withholding tax, that tax shall be paid by the customer, and the net amount payable to the supplier shall remain unchanged regardless of the tax obligation.',
  },
};

export const DEFAULT_TEMPLATE: TemplateSnapshot = {
  version: null,
  layout: 'classic',
  accentColor: '#0b5d63',
  logoSha256: null,
  footer: { hr: '', en: '' },
  terms: DEFAULT_TERMS,
  show: { kpd: true, contractPo: true, terms: true },
};

const text = (max: number) => z.string().trim().max(max);

/** What a person may change. Anything legally required is deliberately absent. */
export const templateChangeSchema = z.object({
  layout: z.enum(['classic', 'modern', 'compact']),
  accentColor: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^#[0-9a-f]{6}$/, 'Use a colour like #0b5d63'),
  logoSha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  footer: z.object({ hr: text(300), en: text(300) }),
  terms: z.object({ prices: z.object({ hr: text(2000), en: text(2000) }), wht: z.object({ hr: text(2000), en: text(2000) }) }),
  show: z.object({ kpd: z.boolean(), contractPo: z.boolean(), terms: z.boolean() }),
});
export type TemplateChange = z.infer<typeof templateChangeSchema>;
