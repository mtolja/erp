export interface ContractView {
  id: string;
  number: string;
  title: string;
  customerId: string;
  customerName: string;
  billingAccountId: string;
  billingAccountCode: string;
  currency: string;
  startDate: string;
  endDate: string | null;
  billingFrequency: 'month' | 'quarter' | 'year';
  proration: 'daily' | 'none';
  poNumber: string | null;
  poValidTo: string | null;
  status: 'draft' | 'active' | 'ended';
}

export interface ContractLine {
  id: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  quantity: string;
  unitPrice: string | null;
  discountPercent: string | null;
  startDate: string;
  endDate: string | null;
  note: string;
  billedThrough: string | null;
  replacesLineId: string | null;
}

export interface ContractCharge {
  id: string;
  itemCode: string;
  itemName: string;
  quantity: string;
  unitPrice: string | null;
  discountPercent: string | null;
  chargeDate: string;
  note: string;
  invoicedAt: string | null;
}

export interface ContractDiscount {
  id: string;
  kind: 'percent' | 'fixed';
  value: string;
  appliesTo: 'all' | 'licences' | 'services';
  validFrom: string;
  validTo: string | null;
  label: string;
}

export interface ContractUsageLine {
  id: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  includedQuantity: string;
  unitPrice: string | null;
  discountPercent: string | null;
  minimumCharge: string | null;
  startDate: string;
  endDate: string | null;
  note: string;
  billedThrough: string | null;
}

export interface ContractDetail extends ContractView {
  lines: ContractLine[];
  usageLines: ContractUsageLine[];
  charges: ContractCharge[];
  discounts: ContractDiscount[];
  pendingApprovals: { id: string; kind: string; requestedAt: string }[];
}

export interface MonthCharges {
  month: string;
  currency: string;
  period: { start: string; end: string } | null;
  recurring: { lineId: string; itemCode: string; itemName: string; whtType: string; servicePeriod: { start: string; end: string }; explanation: string; grossAmount: string; discountAmount: string; netAmount: string; priceSource: string }[];
  oneTime: { chargeId: string; itemCode: string; itemName: string; chargeDate: string; explanation: string; netAmount: string; priceSource: string }[];
  discounts: ContractDiscount[];
  problems: { code: string; message: string; itemCode: string }[];
}

/** A catalogue item as the pickers need it (from GET /api/catalog/items). */
export interface CatalogOption {
  id: string;
  code: string;
  chargeType: string;
  unitCode: string;
  status: string;
  names: Record<string, string>;
}
