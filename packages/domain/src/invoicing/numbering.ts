/**
 * Invoice numbers and payment references (spec §4.4 "Numbering and payment reference", v2).
 *
 * Starting configuration, as used today:
 *   invoice number    {seq}-{premises}-{device}   → 1-1-1, 2-1-1, …   (restarts at 1 each calendar year)
 *   payment reference HR00 {yy}-{mm}-{seq}        → HR00 26-11-2
 *
 * Both formats can change with an effective date. The Croatian number structure (sequential
 * number, business premises, issuing device) is a legal requirement, so a number format must keep
 * all three parts; the sequence itself never restarts within a year when the format changes.
 */
export interface NumberingConfig {
  numberFormat: string;
  premises: string;
  device: string;
  referenceModel: string;
  referenceFormat: string;
}

export const DEFAULT_NUMBERING: NumberingConfig = {
  numberFormat: '{seq}-{premises}-{device}',
  premises: '1',
  device: '1',
  referenceModel: 'HR00',
  referenceFormat: '{yy}-{mm}-{seq}',
};

const NUMBER_TOKENS = ['seq', 'premises', 'device', 'yyyy'] as const;
const REFERENCE_TOKENS = ['seq', 'yy', 'yyyy', 'mm'] as const;

export interface NumberParts {
  seq: number;
  /** The invoice date, 'YYYY-MM-DD'. */
  invoiceDate: string;
}

function fill(format: string, values: Record<string, string>): string {
  return format.replace(/\{([a-z]+)\}/g, (_, token: string) => {
    const v = values[token];
    if (v === undefined) throw new RangeError(`Unknown token {${token}} in "${format}"`);
    return v;
  });
}

export function formatInvoiceNumber(config: NumberingConfig, parts: NumberParts): string {
  return fill(config.numberFormat, { seq: String(parts.seq), premises: config.premises, device: config.device, yyyy: parts.invoiceDate.slice(0, 4) });
}

/** The reference part only (e.g. "26-11-2"); the model ("HR00") is stored and printed beside it. */
export function formatPaymentReference(config: NumberingConfig, parts: NumberParts): string {
  return fill(config.referenceFormat, { seq: String(parts.seq), yy: parts.invoiceDate.slice(2, 4), yyyy: parts.invoiceDate.slice(0, 4), mm: parts.invoiceDate.slice(5, 7) });
}

/**
 * HR00 references: up to 22 characters, digits in at most three parts separated by hyphens, no
 * control digit (HUB3 standard, model HR00). Other models have control digits and are not
 * supported until someone needs one.
 */
export function isValidHr00Reference(reference: string): boolean {
  return reference.length <= 22 && /^\d{1,12}(-\d{1,12}){0,2}$/.test(reference);
}

/** Problems with a proposed configuration; empty when it can be used. */
export function checkNumberingConfig(c: NumberingConfig): string[] {
  const problems: string[] = [];
  const tokens = (format: string) => [...format.matchAll(/\{([a-z]+)\}/g)].map((m) => m[1]!);
  for (const t of tokens(c.numberFormat)) if (!(NUMBER_TOKENS as readonly string[]).includes(t)) problems.push(`Unknown token {${t}} in the number format`);
  for (const t of ['seq', 'premises', 'device']) if (!tokens(c.numberFormat).includes(t)) problems.push(`The number format must contain {${t}} (Croatian number structure: number-premises-device)`);
  if (!/^[A-Za-z0-9]{1,20}$/.test(c.premises)) problems.push('Business premises: letters and digits only, up to 20');
  if (!/^\d{1,20}$/.test(c.device)) problems.push('Issuing device: digits only, up to 20');
  for (const t of tokens(c.referenceFormat)) if (!(REFERENCE_TOKENS as readonly string[]).includes(t)) problems.push(`Unknown token {${t}} in the reference format`);
  if (!tokens(c.referenceFormat).includes('seq')) problems.push('The reference format must contain {seq} so each invoice gets its own reference');
  if (c.referenceModel !== 'HR00') problems.push('Only reference model HR00 is supported');
  if (problems.length === 0) {
    // Try the largest realistic values: sequence 999999 in December.
    const sample = formatPaymentReference(c, { seq: 999_999, invoiceDate: '2099-12-31' });
    if (!isValidHr00Reference(sample)) problems.push(`The reference "${sample}" would not be a valid HR00 reference (digits, at most 3 parts, 22 characters)`);
  }
  return problems;
}
