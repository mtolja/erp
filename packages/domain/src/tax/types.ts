import type { ServiceClass } from '../catalog/catalog.js';
import type { IsoDate } from '../common/dates.js';

/**
 * VAT category codes (UNTDID 5305) as used on EN 16931 / Croatian UBL invoices:
 *  S  standard rate          AE reverse charge
 *  E  exempt                 Z  zero rated
 *  O  outside the scope of VAT (e.g. B2B services to a buyer outside the EU)
 *  K  intra-EU supply of goods (not used for our services)
 */
export type VatCategory = 'S' | 'AE' | 'E' | 'Z' | 'O';

export type CustomerType = 'business' | 'consumer';

/** Where a rule applies: one country, or a group. HR is the seller's own country. */
export type RuleRegion = string | 'EU_OTHER' | 'NON_EU';

/** One rule, stored as data in an approved rule set (spec §4.5.1, gap review C7). */
export interface TaxRule {
  id: string;
  /** Buyer location the rule covers: a country code, 'EU_OTHER' (EU except HR) or 'NON_EU'. */
  region: RuleRegion;
  customerType: CustomerType;
  /** Service classes covered; '*' for all. */
  serviceClasses: readonly ServiceClass[] | '*';
  category: VatCategory;
  /** Rate as a decimal string, e.g. "25" for 25 %. "0" for AE/E/Z/O. */
  rate: string;
  /** Extra condition: the buyer's EU VAT ID must be confirmed in VIES. */
  requiresValidVatId?: boolean;
  /** Keys of legally required invoice texts (see wording.ts), e.g. reverse-charge sentence. */
  wordingKeys: readonly string[];
  /** VAT exemption reason code (VATEX) for AE/E/O lines, where the format needs one. */
  exemptionCode?: string;
  /** Plain-language reason and the legal basis, shown on the preview and kept on the invoice. */
  rationale: string;
  legalBasis: string;
}

export interface TaxRuleSet {
  version: number;
  validFrom: IsoDate;
  rules: readonly TaxRule[];
}

export interface TaxInput {
  sellerCountry: string;
  buyer: {
    country: string;
    customerType: CustomerType;
    /** Result of the latest VIES check for EU buyers outside HR. */
    vatIdValid: boolean;
  };
  serviceClass: string;
  taxPointDate: IsoDate;
}

export type ReviewReason =
  | 'no_rule_set'
  | 'unsupported_seller'
  | 'no_matching_rule'
  | 'conflicting_rules'
  | 'vat_id_not_valid'
  | 'unknown_service_class';

export interface TaxDecided {
  status: 'decided';
  ruleSetVersion: number;
  ruleId: string;
  category: VatCategory;
  rate: string;
  wordingKeys: readonly string[];
  exemptionCode: string | null;
  rationale: string;
  legalBasis: string;
  /** The facts the decision relied on, kept on the finalized invoice as evidence. */
  evidence: TaxInput;
}

export interface TaxReviewRequired {
  status: 'review_required';
  ruleSetVersion: number | null;
  reasons: ReviewReason[];
  message: string;
  evidence: TaxInput;
}

export type TaxDecision = TaxDecided | TaxReviewRequired;
