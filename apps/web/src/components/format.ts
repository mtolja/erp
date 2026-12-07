/**
 * Show a decimal string with at least 2 decimals and no needless trailing zeros:
 * "25.000000" -> "25.00", "0.012000" -> "0.012". Works on strings only, so no float rounding.
 */
export function formatDecimal(value: string, lang: 'hr' | 'en' = 'en'): string {
  const [int = '0', frac = ''] = value.split('.');
  let f = frac.replace(/0+$/, '');
  if (f.length < 2) f = f.padEnd(2, '0');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, lang === 'hr' ? '.' : ',');
  return `${grouped}${lang === 'hr' ? ',' : '.'}${f}`;
}
