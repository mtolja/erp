/**
 * Catalogue vocabulary shared by the API, the tax engine and the web app (spec §4.2).
 */

export const CHARGE_TYPES = ['recurring', 'one_time', 'usage'] as const;
export type ChargeType = (typeof CHARGE_TYPES)[number];

export const SUPPLY_TYPES = ['own_service', 'resold_channel'] as const;
export type SupplyType = (typeof SUPPLY_TYPES)[number];

/** Licence lines may suffer customer WHT; services (and all usage) do not (spec §4.3, §4.4). */
export const WHT_TYPES = ['licence', 'service'] as const;
export type WhtType = (typeof WHT_TYPES)[number];

export const SALES_CHANNELS = ['in_app', 'standalone_api'] as const;
export type SalesChannel = (typeof SALES_CHANNELS)[number];

/**
 * Service classes are the tax engine's view of an item (spec §4.5.1: SaaS access, telecom,
 * messaging, hosting/storage, bots, consulting may be taxed differently). Each tax rule names
 * the classes it applies to. Resold telecom is separate from own services.
 */
export const SERVICE_CLASSES = {
  saas_subscription: { hr: 'SaaS pretplata i licence', en: 'SaaS subscription and licences', supply: 'own_service' },
  ai_service: { hr: 'AI usluge (VaaS)', en: 'AI services (VaaS)', supply: 'own_service' },
  bot_service: { hr: 'Glasovni i chat botovi', en: 'Voicebot and chatbot', supply: 'own_service' },
  storage_hosting: { hr: 'Pohrana i hosting', en: 'Storage and hosting', supply: 'own_service' },
  support_maintenance: { hr: 'Podrška i održavanje', en: 'Support and maintenance', supply: 'own_service' },
  consulting: { hr: 'Savjetovanje i implementacija', en: 'Consulting and implementation', supply: 'own_service' },
  messaging_service: { hr: 'Vlastite usluge nad kanalima poruka', en: 'Own services on messaging channels', supply: 'own_service' },
  telecom_resale: { hr: 'Preprodaja govora, brojeva i SMS-a', en: 'Resold voice, numbers and SMS', supply: 'resold_channel' },
  messaging_resale: { hr: 'Preprodaja chat poruka', en: 'Resold chat-app messages', supply: 'resold_channel' },
} as const satisfies Record<string, { hr: string; en: string; supply: SupplyType }>;
export type ServiceClass = keyof typeof SERVICE_CLASSES;

export function isServiceClass(value: string): value is ServiceClass {
  return Object.prototype.hasOwnProperty.call(SERVICE_CLASSES, value);
}

/** Common UN/ECE Rec. 20 units for our services (the codes UBL invoices carry). */
export const UNIT_CODES = {
  C62: { hr: 'kom', en: 'unit' },
  MON: { hr: 'mj', en: 'month' },
  ANN: { hr: 'god', en: 'year' },
  MIN: { hr: 'min', en: 'minute' },
  SEC: { hr: 's', en: 'second' },
  HUR: { hr: 'h', en: 'hour' },
  DAY: { hr: 'dan', en: 'day' },
  GB: { hr: 'GB', en: 'GB' },
  E48: { hr: 'usluga', en: 'service unit' },
} as const;
export type UnitCode = keyof typeof UNIT_CODES;

/** KPD 2025 code: at least six digits, written NN.NN.NN with an optional further level (spec §5.1). */
const KPD_PATTERN = /^\d{2}\.\d{2}\.\d{2}(\.\d{1,2})?$/;

export function isValidKpdCode(code: string): boolean {
  return KPD_PATTERN.test(code);
}

export interface ClassificationProblem {
  field: string;
  message: string;
}

/** Consistency rules for an item's classification; the database repeats the critical ones. */
export function checkClassification(item: { chargeType: ChargeType; serviceClass: string; supplyType: SupplyType; whtType: WhtType }): ClassificationProblem[] {
  const problems: ClassificationProblem[] = [];
  if (!isServiceClass(item.serviceClass)) {
    problems.push({ field: 'serviceClass', message: `Unknown service class "${item.serviceClass}"` });
  } else if (SERVICE_CLASSES[item.serviceClass].supply !== item.supplyType) {
    problems.push({ field: 'supplyType', message: `Service class ${item.serviceClass} is ${SERVICE_CLASSES[item.serviceClass].supply}, not ${item.supplyType}` });
  }
  if (item.chargeType === 'usage' && item.whtType !== 'service') {
    problems.push({ field: 'whtType', message: 'Usage is always a service for WHT (spec §4.3)' });
  }
  return problems;
}
