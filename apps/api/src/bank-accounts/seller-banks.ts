import { normalizeIban } from '@erp/domain';

/**
 * The closed list of banks our receiving accounts may be at (gap review C5). Adding a bank is a
 * code change, reviewed like any other, so nobody can add an account at an unknown bank from the UI.
 * The bank code is digits 5–11 of a Croatian IBAN (the VBDI).
 */
export const SELLER_BANKS = {
  PBZ: { name: 'Privredna banka Zagreb d.d.', bic: 'PBZGHR2X', ibanBankCode: '2340009' },
  ERSTE: { name: 'Erste & Steiermärkische Bank d.d.', bic: 'ESBCHR22', ibanBankCode: '2402006' },
} as const;

export type SellerBank = keyof typeof SELLER_BANKS;

export function ibanMatchesBank(iban: string, bank: SellerBank): boolean {
  const n = normalizeIban(iban);
  return n.startsWith('HR') && n.slice(4, 11) === SELLER_BANKS[bank].ibanBankCode;
}
