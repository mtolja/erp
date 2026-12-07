/**
 * Legally required invoice texts, keyed by the wording keys tax rules name. These are part of
 * the tax rule pack and need tax-adviser approval (spec §4.5.1, §4.6). A missing translation of
 * a legal text blocks finalization; it never falls back to English (spec §4.6, decided 7 Dec 2026).
 */
export const LEGAL_WORDING: Record<string, Record<string, string>> = {
  // Spec §4.5.1: the exact Croatian sentence, only where the tax decision qualifies.
  'vat.reverse_charge_art17': {
    hr: 'Ne podliježe oporezivanju prema članku 17. stavku 1. Zakona o PDV-u Republike Hrvatske – mehanizam obrnute porezne obveze',
    en: 'Not subject to Croatian VAT under Article 17(1) of the Croatian VAT Act – reverse charge mechanism',
  },
  // [Assumption] wording for B2B services to buyers outside the EU; to be approved by the tax adviser.
  'vat.outside_scope_art17': {
    hr: 'Mjesto obavljanja usluge izvan Republike Hrvatske – ne podliježe oporezivanju PDV-om u RH (članak 17. stavak 1. Zakona o PDV-u)',
    en: 'Place of supply outside Croatia – not subject to Croatian VAT (Article 17(1) of the Croatian VAT Act)',
  },
};

export function legalText(key: string, lang: string): string | undefined {
  return LEGAL_WORDING[key]?.[lang];
}
