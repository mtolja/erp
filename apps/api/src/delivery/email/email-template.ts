/**
 * Invoice email text (spec §5.3 v2). Templates are plain text with {{variable}} placeholders from a
 * fixed list, so a typo is caught when the template is saved, not when 300 invoices go out.
 * Plain text on purpose: it renders the same in every mail client and spam filters like it.
 */

/** The placeholders a template may use, with what each one holds. */
export const TEMPLATE_VARIABLES = {
  documentName: 'Invoice, Cancellation invoice (storno) or Credit note, in the email language',
  invoiceNumber: 'Invoice number, e.g. 12-1-1',
  invoiceDate: 'Invoice date (dd.mm.yyyy)',
  dueDate: 'Due date (dd.mm.yyyy)',
  amount: 'Amount due with currency, e.g. 1.234,56 EUR',
  paymentReference: 'Payment reference, e.g. HR00 26-11-2',
  servicePeriod: 'Service period, e.g. 01.11.2026 – 30.11.2026',
  customerName: "Customer's legal name",
  sellerName: 'Our company name',
} as const;

export type TemplateVariable = keyof typeof TEMPLATE_VARIABLES;
export type TemplateValues = Record<TemplateVariable, string>;

export interface EmailText {
  subject: string;
  body: string;
}

/**
 * Used until someone saves their own version in Settings → Email. Dates stand on their own lines
 * because Croatian dates end with a dot ("30.11.2026."), which reads badly before a full stop.
 */
export const DEFAULT_EMAIL_TEMPLATES: Record<'hr' | 'en', EmailText> = {
  hr: {
    subject: '{{documentName}} {{invoiceNumber}} – {{sellerName}}',
    body: [
      'Poštovani,',
      '',
      'u privitku Vam šaljemo dokument {{documentName}} {{invoiceNumber}}.',
      '',
      'Datum računa: {{invoiceDate}}',
      'Razdoblje: {{servicePeriod}}',
      'Iznos za plaćanje: {{amount}}',
      'Rok plaćanja: {{dueDate}}',
      'Poziv na broj: {{paymentReference}}',
      '',
      'Lijep pozdrav,',
      '{{sellerName}}',
    ].join('\n'),
  },
  en: {
    subject: '{{documentName}} {{invoiceNumber}} – {{sellerName}}',
    body: [
      'Dear Sir or Madam,',
      '',
      'Please find attached: {{documentName}} {{invoiceNumber}}.',
      '',
      'Invoice date: {{invoiceDate}}',
      'Period: {{servicePeriod}}',
      'Amount due: {{amount}}',
      'Due date: {{dueDate}}',
      'Payment reference: {{paymentReference}}',
      '',
      'Kind regards,',
      '{{sellerName}}',
    ].join('\n'),
  },
};

const PLACEHOLDER = /\{\{\s*([a-zA-Z]+)\s*\}\}/g;

/** Placeholders in the text that are not on the list (empty when the template is fine). */
export function unknownVariables(text: string): string[] {
  const unknown = new Set<string>();
  for (const [, name = ""] of text.matchAll(PLACEHOLDER)) if (!(name in TEMPLATE_VARIABLES)) unknown.add(name);
  return [...unknown];
}

/** Fills in the placeholders. Unknown ones were refused on save; if one slips through it stays visible. */
export function renderTemplate(text: string, values: TemplateValues): string {
  return text.replace(PLACEHOLDER, (whole, name: string) => (name in values ? values[name as TemplateVariable] : whole));
}

/** A header must stay on one line: a newline in a subject would let text add headers. */
export function renderSubject(text: string, values: TemplateValues): string {
  return renderTemplate(text, values).replace(/[\r\n]+/g, ' ').trim();
}

/** What the attached document is, for {{documentName}}. */
export function documentName(documentType: string, language: 'hr' | 'en'): string {
  const names: Record<string, { hr: string; en: string }> = {
    invoice: { hr: 'Račun', en: 'Invoice' },
    storno: { hr: 'Storno računa', en: 'Cancellation invoice' },
    credit_note: { hr: 'Odobrenje', en: 'Credit note' },
  };
  return (names[documentType] ?? names.invoice!)[language];
}
