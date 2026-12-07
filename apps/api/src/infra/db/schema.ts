import type { ColumnType, Generated } from 'kysely';

/** Hand-maintained Kysely table types. Keep in step with migrations/*.sql. */

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
/** JSONB: read as an object, written as a JSON string (JSON.stringify). */
type Json = ColumnType<Record<string, unknown>, string, string>;
type JsonWithDefault = ColumnType<Record<string, unknown>, string | undefined, string>;
type JsonArray = ColumnType<unknown[], string, string>;
type JsonArrayWithDefault = ColumnType<unknown[], string | undefined, string>;
type NullableJson = ColumnType<Record<string, unknown> | null, string | null, string | null>;

export interface TenantTable {
  id: Generated<string>;
  name: string;
  created_at: Generated<Date>;
}

export interface LegalEntityTable {
  id: Generated<string>;
  tenant_id: string;
  name: string;
  oib: string;
  vat_id: string;
  street: string;
  postal_code: string;
  city: string;
  country: string;
  default_currency: Generated<string>;
  email: string | null;
  phone: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface RoleTable {
  code: string;
  name_hr: string;
  name_en: string;
  requires_mfa: boolean;
}

export interface AppUserTable {
  id: Generated<string>;
  tenant_id: string;
  entra_oid: string | null;
  email: string;
  display_name: string;
  status: Generated<'active' | 'disabled'>;
  is_break_glass: Generated<boolean>;
  last_login_at: Timestamp | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface EntraGroupRoleTable {
  tenant_id: string;
  group_id: string;
  role_code: string;
  group_name: string | null;
  created_at: Generated<Date>;
}

export interface UserRoleTable {
  tenant_id: string;
  user_id: string;
  role_code: string;
}

export interface AuditEventTable {
  id: Generated<string>;
  tenant_id: string;
  seq: Generated<string>;
  occurred_at: Generated<Date>;
  actor_type: 'user' | 'system' | 'api_client';
  actor_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  before: NullableJson;
  after: NullableJson;
  metadata: JsonWithDefault;
  correlation_id: string | null;
  prev_hash: Generated<Buffer>;
  hash: Generated<Buffer>;
}

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface ApprovalRequestTable {
  id: Generated<string>;
  tenant_id: string;
  kind: string;
  entity_type: string;
  entity_id: string | null;
  payload: Json;
  current_value: NullableJson;
  reason: string;
  status: Generated<ApprovalStatus>;
  requested_by: string;
  requested_at: Generated<Date>;
  decided_by: string | null;
  decided_at: Timestamp | null;
  decision_note: string | null;
}

export interface SessionTable {
  token_hash: Buffer;
  tenant_id: string;
  user_id: string;
  roles: string[];
  mfa: boolean;
  method: 'entra' | 'break_glass' | 'dev';
  csrf_token: string;
  created_at: Generated<Date>;
  last_seen_at: ColumnType<Date, Date | undefined, Date>;
  expires_at: Timestamp;
  revoked_at: Timestamp | null;
  ip: string | null;
  user_agent: string | null;
}

export interface OidcLoginTable {
  state: string;
  tenant_id: string;
  code_verifier: string;
  nonce: string;
  return_to: Generated<string>;
  created_at: Generated<Date>;
}

export interface BreakGlassCredentialTable {
  user_id: string;
  tenant_id: string;
  password_hash: string;
  totp_secret_enc: string;
  failed_attempts: Generated<number>;
  locked_until: Timestamp | null;
  last_totp_step: string | null;
  created_at: Generated<Date>;
}

export interface CatalogItemTable {
  id: Generated<string>;
  tenant_id: string;
  code: string;
  charge_type: 'recurring' | 'one_time' | 'usage';
  unit_code: string;
  service_class: string;
  supply_type: 'own_service' | 'resold_channel';
  wht_type: 'licence' | 'service';
  grouping_category: Generated<string>;
  sales_channel: 'in_app' | 'standalone_api' | null;
  status: Generated<'draft' | 'active' | 'retired'>;
  active_from: string | null;
  active_to: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface CatalogItemTranslationTable {
  item_id: string;
  tenant_id: string;
  lang: string;
  name: string;
  description: string | null;
}

export interface PriceVersionTable {
  id: Generated<string>;
  tenant_id: string;
  item_id: string;
  price_book: Generated<string>;
  currency: string;
  unit_price: string;
  billing_period: 'month' | 'quarter' | 'year' | null;
  valid_from: string;
  valid_to: string | null;
  approval_id: string | null;
  created_at: Generated<Date>;
  /** Usage items only: [{ upTo, unitPrice }]; NULL = flat unit_price. */
  tiers: ColumnType<unknown[] | null, string | null | undefined, string | null>;
  tier_mode: Generated<'graduated' | 'volume'>;
  quantity_rounding: Generated<'none' | 'up'>;
}

export interface KpdMappingTable {
  id: Generated<string>;
  tenant_id: string;
  item_id: string;
  kpd_code: string;
  kpd_version: Generated<string>;
  valid_from: string;
  valid_to: string | null;
  source: string;
  approval_id: string | null;
  created_at: Generated<Date>;
}

export interface SellerBankAccountTable {
  id: Generated<string>;
  tenant_id: string;
  legal_entity_id: string;
  bank: 'PBZ' | 'ERSTE';
  iban: string;
  bic: string;
  currency: Generated<string>;
  label: string;
  status: Generated<'active' | 'inactive'>;
  approval_id: string | null;
  created_at: Generated<Date>;
}

export interface CustomerTable {
  id: Generated<string>;
  tenant_id: string;
  number: string;
  legal_name: string;
  customer_type: Generated<'business' | 'consumer'>;
  country: string;
  oib: string | null;
  vat_id: string | null;
  tax_id: string | null;
  street: string;
  postal_code: string;
  city: string;
  language: string;
  currency: Generated<string>;
  payment_terms_days: Generated<number>;
  delivery_route: 'mer' | 'email' | 'post';
  receiving_bank_account_id: string | null;
  split_profile: Generated<'combined' | 'wht_split'>;
  split_profile_from: string | null;
  vies_status: Generated<'not_checked' | 'valid' | 'invalid' | 'unavailable'>;
  vies_checked_at: Timestamp | null;
  vies_reference: string | null;
  vies_name: string | null;
  document_layout: DocumentLayout | null;
  status: Generated<'active' | 'blocked'>;
  notes: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface BillingAccountTable {
  id: Generated<string>;
  tenant_id: string;
  customer_id: string;
  code: string;
  name: string;
  status: Generated<'active' | 'closed'>;
  created_at: Generated<Date>;
}

export interface CustomerContactTable {
  id: Generated<string>;
  tenant_id: string;
  customer_id: string;
  name: string;
  email: string | null;
  phone: string | null;
  receives_invoices: Generated<boolean>;
  created_at: Generated<Date>;
}

export interface CustomerNumberCounterTable {
  tenant_id: string;
  last_value: Generated<number>;
}

export interface TaxRuleSetTable {
  id: Generated<string>;
  tenant_id: string;
  version: number;
  valid_from: string;
  rules: ColumnType<unknown[], string, never>;
  note: string;
  approval_id: string | null;
  created_at: Generated<Date>;
}

export interface ContractTable {
  id: Generated<string>;
  tenant_id: string;
  customer_id: string;
  billing_account_id: string;
  number: string;
  title: Generated<string>;
  currency: Generated<string>;
  start_date: string;
  end_date: string | null;
  billing_frequency: Generated<'month' | 'quarter' | 'year'>;
  proration: Generated<'daily' | 'none'>;
  po_number: string | null;
  po_valid_to: string | null;
  status: Generated<'draft' | 'active' | 'ended'>;
  approval_id: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ContractLineTable {
  id: Generated<string>;
  tenant_id: string;
  contract_id: string;
  item_id: string;
  quantity: string;
  unit_price: string | null;
  discount_percent: string | null;
  start_date: string;
  end_date: string | null;
  note: Generated<string>;
  billed_through: string | null;
  replaces_line_id: string | null;
  created_at: Generated<Date>;
}

export interface OneTimeChargeTable {
  id: Generated<string>;
  tenant_id: string;
  contract_id: string;
  item_id: string;
  quantity: string;
  unit_price: string | null;
  discount_percent: string | null;
  charge_date: string;
  note: Generated<string>;
  invoiced_at: Date | null;
  created_at: Generated<Date>;
}

export interface ContractDiscountTable {
  id: Generated<string>;
  tenant_id: string;
  contract_id: string;
  kind: 'percent' | 'fixed';
  value: string;
  applies_to: Generated<'all' | 'licences' | 'services'>;
  valid_from: string;
  valid_to: string | null;
  label: string;
  created_at: Generated<Date>;
}

export interface InvoiceRunTable {
  id: Generated<string>;
  tenant_id: string;
  billing_month: string;
  invoice_date: string;
  status: Generated<'calculated' | 'pending_approval' | 'finalized' | 'cancelled'>;
  calculated_at: Generated<Date>;
  created_by: string | null;
  approval_id: string | null;
  finalized_at: Date | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface InvoiceTable {
  id: Generated<string>;
  tenant_id: string;
  run_id: string | null;
  group_id: string;
  kind: 'combined' | 'licences' | 'services';
  document_type: Generated<'invoice' | 'credit_note' | 'storno'>;
  status: Generated<'preview' | 'issued'>;
  customer_id: string;
  billing_account_id: string;
  contract_id: string | null;
  currency: string;
  language: string;
  invoice_date: string;
  due_date: string;
  service_period_start: string;
  service_period_end: string;
  contract_number: string | null;
  po_number: string | null;
  line_net_total: string;
  tax_total: string;
  grand_total: string;
  tax_breakdown: JsonArray;
  discounts: JsonArrayWithDefault;
  legal_texts: JsonArrayWithDefault;
  problems: JsonArrayWithDefault;
  created_at: Generated<Date>;
  seq: number | null;
  number_year: number | null;
  number: string | null;
  payment_reference_model: string | null;
  payment_reference: string | null;
  snapshot: NullableJson;
  snapshot_hash: string | null;
  issued_at: Date | null;
  issued_by: string | null;
  corrects_invoice_id: string | null;
  replaces_invoice_id: string | null;
  correction_reason: string | null;
  correction_scope: 'full' | 'partial' | null;
}

export interface InvoiceLineTable {
  id: Generated<string>;
  tenant_id: string;
  invoice_id: string;
  position: number;
  source_type: 'recurring' | 'one_time' | 'usage';
  contract_line_id: string | null;
  one_time_charge_id: string | null;
  contract_usage_line_id: ColumnType<string | null, string | null | undefined, string | null>;
  usage_record_count: ColumnType<number | null, number | null | undefined, number | null>;
  usage_quantity: ColumnType<string | null, string | null | undefined, string | null>;
  item_id: string;
  item_code: string;
  name: string;
  note: Generated<string>;
  unit_code: string;
  quantity: string;
  unit_price: string;
  fraction: Generated<string>;
  gross_amount: string;
  line_discount_percent: string | null;
  line_discount_amount: Generated<string>;
  net_amount: string;
  invoice_discount: Generated<string>;
  taxable_amount: string;
  service_period_start: string;
  service_period_end: string;
  explanation: string;
  wht_type: string;
  vat_category: 'S' | 'AE' | 'E' | 'Z' | 'O' | null;
  vat_rate: string | null;
  exemption_code: string | null;
  tax_decision: Json;
  kpd_code: string | null;
  corrects_line_id: string | null;
}

export interface NumberingConfigTable {
  id: Generated<string>;
  tenant_id: string;
  valid_from: string;
  number_format: string;
  premises: string;
  device: string;
  reference_model: string;
  reference_format: string;
  approval_id: string | null;
  created_at: Generated<Date>;
}

export interface DocumentSequenceTable {
  tenant_id: string;
  year: number;
  last_seq: Generated<number>;
}

export interface OutboxTable {
  id: Generated<string>;
  tenant_id: string;
  topic: string;
  aggregate_type: string;
  aggregate_id: string;
  payload: JsonWithDefault;
  created_at: Generated<Date>;
  available_at: Generated<Date>;
  processed_at: Date | null;
  attempts: Generated<number>;
  last_error: string | null;
  locked_until: Date | null;
  dead_at: Date | null;
}

export type MerState = 'queued' | 'blocked' | 'sending' | 'sent' | 'delivered' | 'ereporting' | 'failed';

export interface MerDocumentTable {
  id: Generated<string>;
  tenant_id: string;
  invoice_id: string;
  state: Generated<MerState>;
  electronic_id: string | null;
  mer_status_id: number | null;
  mer_status_name: string | null;
  fiscalization_status: 'waiting' | 'successful' | 'unsuccessful' | null;
  fiscalization_error: string | null;
  ubl_sha256: string | null;
  sending_started_at: Date | null;
  sent_at: Date | null;
  delivered_at: Date | null;
  last_checked_at: Date | null;
  status_checks: Generated<number>;
  problems: JsonArrayWithDefault;
  last_error: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ProviderCallTable {
  id: Generated<string>;
  tenant_id: string;
  provider: string;
  operation: string;
  invoice_id: string | null;
  supplier_invoice_id: ColumnType<string | null, string | null | undefined, string | null>;
  http_status: number | null;
  ok: boolean;
  duration_ms: number;
  request: JsonWithDefault;
  response: NullableJson;
  error: string | null;
  correlation_id: string | null;
  created_at: Generated<Date>;
}

export interface MerReconciliationTable {
  id: Generated<string>;
  tenant_id: string;
  window_from: Date;
  window_to: Date;
  mer_documents: number;
  matched: number;
  adopted: number;
  unknown: JsonArrayWithDefault;
  missing: JsonArrayWithDefault;
  created_at: Generated<Date>;
}

export interface DocumentAssetTable {
  tenant_id: string;
  sha256: string;
  media_type: 'image/png' | 'image/jpeg';
  bytes: Buffer;
  size_bytes: number;
  file_name: Generated<string>;
  uploaded_by: string | null;
  created_at: Generated<Date>;
}

export type DocumentLayout = 'classic' | 'modern' | 'compact';

export interface DocumentTemplateTable {
  id: Generated<string>;
  tenant_id: string;
  version: number;
  layout: DocumentLayout;
  accent_color: string;
  logo_sha256: string | null;
  footer_hr: Generated<string>;
  footer_en: Generated<string>;
  terms_prices_hr: Generated<string>;
  terms_prices_en: Generated<string>;
  terms_wht_hr: Generated<string>;
  terms_wht_en: Generated<string>;
  show_kpd: Generated<boolean>;
  show_contract_po: Generated<boolean>;
  show_terms: Generated<boolean>;
  approval_id: string | null;
  created_at: Generated<Date>;
}

export interface DocumentArtifactTable {
  id: Generated<string>;
  tenant_id: string;
  invoice_id: string;
  kind: 'pdf' | 'ubl';
  version: number;
  media_type: string;
  sha256: string;
  bytes: Buffer;
  reason: string;
  created_by: string | null;
  created_at: Generated<Date>;
}

export interface EmailSettingsTable {
  id: Generated<string>;
  tenant_id: string;
  from_address: string;
  from_name: string;
  reply_to: string | null;
  bcc: string | null;
  approval_id: string;
  created_by: string | null;
  created_at: Generated<Date>;
}

export interface EmailTemplateTable {
  id: Generated<string>;
  tenant_id: string;
  kind: 'invoice';
  language: string;
  version: number;
  subject: string;
  body: string;
  created_by: string | null;
  created_at: Generated<Date>;
}

export type DeliveryState = 'queued' | 'sent' | 'delayed' | 'bounced' | 'failed' | 'to_print' | 'printed';

export interface DeliveryAttemptTable {
  id: Generated<string>;
  tenant_id: string;
  invoice_id: string;
  channel: 'email' | 'post';
  state: DeliveryState;
  outbox_job_id: string | null;
  recipients: JsonArrayWithDefault;
  from_address: string | null;
  reply_to: string | null;
  subject: string | null;
  body: string | null;
  template_version: number | null;
  attachment_sha256: string | null;
  message_id: string | null;
  provider_response: string | null;
  error: string | null;
  bounce_status: string | null;
  bounce_reason: string | null;
  reason: string | null;
  requested_by: string | null;
  sent_at: Date | null;
  printed_at: Date | null;
  printed_by: string | null;
  resolved_at: Date | null;
  resolved_by: string | null;
  resolution: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface PaymentTable {
  id: Generated<string>;
  tenant_id: string;
  customer_id: string | null;
  received_on: string;
  amount: string;
  currency: string;
  seller_bank_account_id: string;
  payer_name: string | null;
  payer_iban: string | null;
  reference: string | null;
  note: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
  voided_at: Date | null;
  voided_by: string | null;
  void_reason: string | null;
}

export interface PaymentAllocationTable {
  id: Generated<string>;
  tenant_id: string;
  kind: 'payment' | 'write_off';
  payment_id: string | null;
  invoice_id: string;
  amount: string;
  reason: string | null;
  approval_id: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
  reversed_at: Date | null;
  reversed_by: string | null;
  reversal_reason: string | null;
}

export type WhtClaimStatus = 'claimed' | 'paid' | 'disputed' | 'written_off';

export interface WhtClaimTable {
  id: Generated<string>;
  tenant_id: string;
  invoice_id: string;
  amount: string;
  status: Generated<WhtClaimStatus>;
  note: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  resolved_at: Date | null;
}

export interface MerPaymentReportTable {
  id: Generated<string>;
  tenant_id: string;
  allocation_id: string;
  invoice_id: string;
  state: Generated<'queued' | 'reported' | 'failed' | 'not_needed'>;
  electronic_id: string | null;
  fiscalization_request_id: string | null;
  error: string | null;
  reported_at: Date | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface MeterTable {
  id: Generated<string>;
  tenant_id: string;
  code: string;
  name: string;
  unit_code: string;
  mode: 'event' | 'snapshot';
  aggregation: 'sum' | 'max' | 'last' | 'daily_average';
  dimensions: Generated<string[]>;
  price_dimension: string | null;
  max_quantity: Generated<string>;
  late_after_days: Generated<number>;
  status: Generated<'active' | 'retired'>;
  created_at: Generated<Date>;
}

export interface MeterItemTable {
  id: Generated<string>;
  tenant_id: string;
  meter_id: string;
  dimension_value: Generated<string>;
  item_id: string;
}

export interface ApiClientTable {
  id: Generated<string>;
  tenant_id: string;
  name: string;
  key_id: string;
  secret_sha256: Buffer;
  source: string;
  allowed_meters: Generated<string[]>;
  expires_at: Date | null;
  revoked_at: Date | null;
  revoked_by: string | null;
  revoke_reason: string | null;
  last_used_at: Date | null;
  created_by: string | null;
  created_at: Generated<Date>;
}

export interface ContractUsageLineTable {
  id: Generated<string>;
  tenant_id: string;
  contract_id: string;
  item_id: string;
  included_quantity: Generated<string>;
  unit_price: string | null;
  discount_percent: string | null;
  minimum_charge: string | null;
  start_date: string;
  end_date: string | null;
  note: Generated<string>;
  billed_through: string | null;
  created_at: Generated<Date>;
}

export interface UsageRecordTable {
  id: Generated<string>;
  tenant_id: string;
  api_client_id: string | null;
  source: string;
  event_id: string;
  payload_sha256: Buffer;
  kind: 'event' | 'snapshot';
  state: 'accepted' | 'quarantined' | 'rejected';
  error_code: string | null;
  error_message: string | null;
  account_code: string | null;
  meter_code: string | null;
  unit: string | null;
  reverses_event_id: string | null;
  billing_account_id: string | null;
  meter_id: string | null;
  item_id: string | null;
  occurred_at: Date | null;
  usage_day: string | null;
  quantity: string | null;
  dimensions: JsonWithDefault;
  external_reference: string | null;
  reverses_record_id: string | null;
  received_at: Generated<Date>;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  review_reason: string | null;
  invoice_line_id: string | null;
  billed_at: Date | null;
}

export interface SupplierTable {
  id: Generated<string>;
  tenant_id: string;
  name: string;
  country: string;
  oib: string | null;
  vat_id: string | null;
  tax_id: string | null;
  street: string | null;
  postal_code: string | null;
  city: string | null;
  email_domains: Generated<string[]>;
  payment_terms_days: Generated<number>;
  default_cost_center: string | null;
  status: Generated<'active' | 'blocked'>;
  created_by: string | null;
  created_at: Generated<Date>;
}

export interface SupplierBankAccountTable {
  id: Generated<string>;
  tenant_id: string;
  supplier_id: string;
  iban: string;
  verification: string;
  approval_id: string;
  valid_from: Generated<Date>;
  ended_at: Date | null;
  ended_reason: string | null;
}

export interface SupplierInvoiceTable {
  id: Generated<string>;
  tenant_id: string;
  source: 'mer' | 'upload' | 'email';
  supplier_id: string | null;
  mer_electronic_id: ColumnType<string | null, number | string | null | undefined, number | string | null>;
  mer_status_id: number | null;
  mer_status_name: string | null;
  sender_name: string | null;
  sender_tax_id: string | null;
  document_type: Generated<'invoice' | 'credit_note'>;
  number: string | null;
  issue_date: string | null;
  due_date: string | null;
  delivery_period: string | null;
  currency: string | null;
  net_total: string | null;
  vat_total: string | null;
  total: string | null;
  tax_breakdown: JsonArrayWithDefault;
  lines: JsonArrayWithDefault;
  iban: string | null;
  payment_reference: string | null;
  po_reference: string | null;
  tax_treatment: 'domestic_vat' | 'reverse_charge_eu' | 'import_non_eu' | 'no_vat' | null;
  cost_center: string | null;
  description: string | null;
  state: Generated<'draft' | 'received' | 'in_approval' | 'approved' | 'rejected' | 'paid'>;
  checks: JsonArrayWithDefault;
  hold_reason: string | null;
  hold_released_by: string | null;
  hold_released_at: Date | null;
  hold_release_note: string | null;
  entered_by: string | null;
  received_at: Generated<Date>;
  approval_id: string | null;
  approved_at: Date | null;
  rejected_at: Date | null;
  rejected_by: string | null;
  rejection_reason: string | null;
  rejection_reason_type: 'N' | 'U' | 'O' | null;
  rejection_report: 'queued' | 'reported' | 'failed' | 'not_needed' | null;
  rejection_report_due: string | null;
  rejection_reported_at: Date | null;
  rejection_report_error: string | null;
  paid_on: string | null;
  paid_reference: string | null;
  paid_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface SupplierDocumentTable {
  id: Generated<string>;
  tenant_id: string;
  supplier_invoice_id: string;
  file_name: string;
  media_type: string;
  sha256: string;
  bytes: Buffer;
  created_by: string | null;
  created_at: Generated<Date>;
}

export interface MerInboxCursorTable {
  tenant_id: string;
  polled_until: Date;
  updated_at: Generated<Date>;
}

export interface ComplianceEventTable {
  id: Generated<string>;
  tenant_id: string;
  key: string | null;
  title_hr: string;
  title_en: string;
  category: 'regulatory' | 'tax' | 'mer' | 'internal';
  due_on: string;
  note: string | null;
  done_at: Date | null;
  done_by: string | null;
  done_note: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
}

export interface PeriodCloseTable {
  id: Generated<string>;
  tenant_id: string;
  period: string;
  state: 'closed' | 'reopened';
  checks: unknown;
  note: string | null;
  closed_by: string;
  closed_at: Generated<Date>;
  reopened_by: string | null;
  reopened_at: Date | null;
  reopen_reason: string | null;
}

export interface BookkeeperSettingsTable {
  tenant_id: string;
  recipient_name: string;
  recipient_email: string;
  link_valid_days: Generated<number>;
  approval_id: string;
  updated_at: Generated<Date>;
}

export interface BookkeeperPackageTable {
  id: Generated<string>;
  tenant_id: string;
  period: string;
  version: number;
  state: Generated<'prepared' | 'sent' | 'superseded'>;
  file_name: string;
  sha256: string;
  bytes: Buffer;
  contents: unknown;
  prepared_by: string | null;
  prepared_at: Generated<Date>;
  sent_by: string | null;
  sent_at: Date | null;
  sent_to: string | null;
  token_sha256: Buffer | null;
  token_expires_at: Date | null;
}

export interface BookkeeperDownloadTable {
  id: Generated<string>;
  tenant_id: string;
  package_id: string;
  ip: string | null;
  user_agent: string | null;
  at: Generated<Date>;
}

export interface DB {
  compliance_event: ComplianceEventTable;
  period_close: PeriodCloseTable;
  bookkeeper_settings: BookkeeperSettingsTable;
  bookkeeper_package: BookkeeperPackageTable;
  bookkeeper_download: BookkeeperDownloadTable;
  supplier: SupplierTable;
  supplier_bank_account: SupplierBankAccountTable;
  supplier_invoice: SupplierInvoiceTable;
  supplier_document: SupplierDocumentTable;
  mer_inbox_cursor: MerInboxCursorTable;
  meter: MeterTable;
  meter_item: MeterItemTable;
  api_client: ApiClientTable;
  contract_usage_line: ContractUsageLineTable;
  usage_record: UsageRecordTable;
  payment: PaymentTable;
  payment_allocation: PaymentAllocationTable;
  wht_claim: WhtClaimTable;
  mer_payment_report: MerPaymentReportTable;
  email_settings: EmailSettingsTable;
  email_template: EmailTemplateTable;
  delivery_attempt: DeliveryAttemptTable;
  mer_document: MerDocumentTable;
  provider_call: ProviderCallTable;
  mer_reconciliation: MerReconciliationTable;
  document_asset: DocumentAssetTable;
  document_template: DocumentTemplateTable;
  document_artifact: DocumentArtifactTable;
  numbering_config: NumberingConfigTable;
  document_sequence: DocumentSequenceTable;
  outbox: OutboxTable;
  invoice_run: InvoiceRunTable;
  invoice: InvoiceTable;
  invoice_line: InvoiceLineTable;
  contract: ContractTable;
  contract_line: ContractLineTable;
  one_time_charge: OneTimeChargeTable;
  contract_discount: ContractDiscountTable;
  tax_rule_set: TaxRuleSetTable;
  seller_bank_account: SellerBankAccountTable;
  customer: CustomerTable;
  billing_account: BillingAccountTable;
  customer_contact: CustomerContactTable;
  customer_number_counter: CustomerNumberCounterTable;
  catalog_item: CatalogItemTable;
  catalog_item_translation: CatalogItemTranslationTable;
  price_version: PriceVersionTable;
  kpd_mapping: KpdMappingTable;
  user_session: SessionTable;
  oidc_login: OidcLoginTable;
  break_glass_credential: BreakGlassCredentialTable;
  tenant: TenantTable;
  legal_entity: LegalEntityTable;
  role: RoleTable;
  app_user: AppUserTable;
  entra_group_role: EntraGroupRoleTable;
  user_role: UserRoleTable;
  audit_event: AuditEventTable;
  approval_request: ApprovalRequestTable;
}
