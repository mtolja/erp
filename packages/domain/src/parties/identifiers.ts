/**
 * Checks for tax and bank identifiers. Pure functions: they say whether a value is well-formed,
 * not whether it exists (VIES does that for EU VAT numbers).
 */

/** Croatian OIB: 11 digits, last one a check digit (ISO 7064, MOD 11,10). */
export function isValidOib(oib: string): boolean {
  if (!/^\d{11}$/.test(oib)) return false;
  let remainder = 10;
  for (let i = 0; i < 10; i++) {
    let sum = (Number(oib[i]) + remainder) % 10;
    if (sum === 0) sum = 10;
    remainder = (sum * 2) % 11;
  }
  const check = (11 - remainder) % 10;
  return check === Number(oib[10]);
}

/** Normalize an IBAN for storage: no spaces, upper case. */
export function normalizeIban(iban: string): string {
  return iban.replace(/\s+/g, '').toUpperCase();
}

const IBAN_LENGTHS: Record<string, number> = {
  HR: 21, SI: 19, RS: 22, BA: 20, MK: 19, ME: 22, AL: 28, TR: 26, XK: 20,
  AT: 20, DE: 22, IT: 27, HU: 28, NL: 18, BE: 16, FR: 27, ES: 24, GB: 22, CH: 21, IE: 22, LU: 20, PL: 28, CZ: 24, SK: 24,
};

/** IBAN check: country length where known, and the ISO 13616 mod-97 checksum. */
export function isValidIban(input: string): boolean {
  const iban = normalizeIban(input);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return false;
  const expectedLength = IBAN_LENGTHS[iban.slice(0, 2)];
  if (expectedLength !== undefined && iban.length !== expectedLength) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  // Letters become two-digit numbers (A=10 ... Z=35); compute mod 97 piece by piece to stay exact.
  let remainder = 0;
  for (const ch of rearranged) {
    const digits = /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of digits) remainder = (remainder * 10 + Number(d)) % 97;
  }
  return remainder === 1;
}

/** Format an IBAN in groups of four for printing on invoices. */
export function formatIban(iban: string): string {
  return normalizeIban(iban).replace(/(.{4})/g, '$1 ').trim();
}

export function isValidBic(bic: string): boolean {
  return /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(bic);
}

/**
 * EU VAT number shapes for the countries we deal with (prefix + national number). The full check
 * is VIES; this only catches typing errors early.
 */
const EU_VAT_PATTERNS: Record<string, RegExp> = {
  HR: /^HR\d{11}$/,
  SI: /^SI\d{8}$/,
  AT: /^ATU\d{8}$/,
  DE: /^DE\d{9}$/,
  IT: /^IT\d{11}$/,
  HU: /^HU\d{8}$/,
  NL: /^NL\d{9}B\d{2}$/,
  BE: /^BE[01]\d{9}$/,
  FR: /^FR[0-9A-Z]{2}\d{9}$/,
  ES: /^ES[0-9A-Z]\d{7}[0-9A-Z]$/,
  PL: /^PL\d{10}$/,
  CZ: /^CZ\d{8,10}$/,
  SK: /^SK\d{10}$/,
  IE: /^IE\d{7}[A-W][A-I]?$|^IE\d[A-Z+*]\d{5}[A-W]$/,
  LU: /^LU\d{8}$/,
};

export function normalizeVatId(vatId: string): string {
  return vatId.replace(/[\s.-]+/g, '').toUpperCase();
}

/** Returns true for a well-formed EU VAT ID; for countries without a pattern, only the prefix is checked. */
export function isPlausibleEuVatId(vatId: string, country: string): boolean {
  const v = normalizeVatId(vatId);
  if (!v.startsWith(country === 'GR' ? 'EL' : country)) return false;
  const pattern = EU_VAT_PATTERNS[country];
  return pattern ? pattern.test(v) : v.length >= 6;
}
