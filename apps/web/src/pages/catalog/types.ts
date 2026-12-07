export interface CatalogItem {
  id: string;
  code: string;
  chargeType: 'recurring' | 'one_time' | 'usage';
  unitCode: string;
  serviceClass: string;
  supplyType: 'own_service' | 'resold_channel';
  whtType: 'licence' | 'service';
  groupingCategory: string;
  salesChannel: string | null;
  status: 'draft' | 'active' | 'retired';
  activeFrom: string | null;
  activeTo: string | null;
  names: Record<string, string>;
}

export interface CatalogItemDetail extends CatalogItem {
  translations: { lang: string; name: string; description: string | null }[];
  prices: { id: string; priceBook: string; currency: string; unitPrice: string; billingPeriod: string | null; validFrom: string; validTo: string | null; tiers: { upTo: string | null; unitPrice: string }[] | null; tierMode: 'graduated' | 'volume'; quantityRounding: 'none' | 'up' }[];
  kpd: { id: string; kpdCode: string; kpdVersion: string; validFrom: string; validTo: string | null; source: string }[];
  pendingApprovals: { id: string; kind: string; payload: Record<string, unknown>; requestedAt: string }[];
}

export interface Vocabulary {
  serviceClasses: Record<string, { hr: string; en: string; supply: string }>;
  unitCodes: Record<string, { hr: string; en: string }>;
}
