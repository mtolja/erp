/**
 * MER (moj-eRačun) API v2, as documented in MER's manual ("API Specification", 2025).
 * Field names keep MER's spelling so a request in our logs can be compared with their docs.
 */

/** Document status (StatusId) on send and outbox queries. */
export const MER_STATUS = {
  20: 'In validation',
  30: 'Sent',
  40: 'Delivered',
  50: 'Unsuccessful',
  70: 'eReporting',
} as const;

export interface MerSendResult {
  ElectronicId: number;
  DocumentNr: string;
  DocumentTypeId?: number;
  DocumentTypeName?: string;
  StatusId: number;
  StatusName: string;
  RecipientBusinessNumber?: string;
  RecipientBusinessName?: string;
  Created?: string;
  Sent?: string | null;
  Modified?: string | null;
  Delivered?: string | null;
}

export interface MerOutboxEntry extends MerSendResult {
  Updated?: string | null;
  Issued?: string | null;
  Imported?: boolean;
  Amount?: number;
}

/** Fiscalization message for one document (POST /api/fiscalization/statusOutbox). */
export interface MerFiscalizationMessage {
  status: number; // 0 successful, 1 unsuccessful, 2 waiting
  statusDescription?: string;
  fiscalizationRequestId?: string;
  dateOfFiscalization?: string | null;
  errorCode?: string | null;
  errorCodeDescription?: string | null;
  messageType: number; // 0 sender fiscalization, 4 eReporting, ...
}

export interface MerFiscalizationStatus {
  electronicID: number;
  messages: MerFiscalizationMessage[];
}

/** Payment report for an e-invoice MER accepted (POST /api/fiscalization/markPaid, API spec v2.6). */
export interface MerMarkPaid {
  electronicId: number;
  /** yyyy-mm-dd */
  paymentDate: string;
  paymentAmount: number;
  /** T = bank account transfer, O = offsetting, Z = other (spec v2.6 §6.1). */
  paymentMethod: 'T' | 'O' | 'Z';
}

export interface MerMarkPaidResult {
  fiscalizationTimestamp?: string;
  fiscalizationRequestId?: string;
  electronicId?: number;
}

/** A received document in the inbox (POST /apis/v2/queryInbox). */
export interface MerInboxEntry {
  ElectronicId: number;
  DocumentNr: string;
  DocumentTypeId?: number;
  DocumentTypeName?: string;
  StatusId: number;
  StatusName: string;
  SenderBusinessNumber?: string;
  SenderBusinessUnit?: string | null;
  SenderBusinessName?: string;
  Updated?: string | null;
  Sent?: string | null;
  Delivered?: string | null;
  Imported?: boolean;
  Amount?: number;
}

/**
 * Rejection of a received e-invoice (POST /api/fiscalization/reject, API spec v2.6 §2.3.3).
 * Reason types: N = data discrepancy not affecting tax, U = discrepancy affecting tax, O = other.
 */
export interface MerReject {
  electronicId: number;
  /** yyyy-mm-dd */
  rejectionDate: string;
  rejectionReasonType: 'N' | 'U' | 'O';
  rejectionReasonDescription: string;
}

export interface MerRejectResult {
  fiscalizationTimestamp?: string;
  fiscalizationRequestId?: string;
  electronicId?: number;
}

/** One call's outcome, as written to provider_call. */
export interface MerCallRecord {
  operation: string;
  httpStatus: number | null;
  ok: boolean;
  durationMs: number;
  request: Record<string, unknown>;
  response: unknown;
  error: string | null;
}

/**
 * A refused request: MER answered, but said no (bad document, bad credentials). Retrying the same
 * request will not help, so the caller records it and stops.
 */
export class MerRejectedError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number,
    readonly body: unknown,
  ) {
    super(message);
  }
}

/** MER could not be reached or failed on its side (network, timeout, 5xx). Safe to retry later. */
export class MerUnavailableError extends Error {}

/** Receives what each call sent and got back (without credentials), so the caller can keep it. */
export type MerCallLog = (record: MerCallRecord) => void;

export interface MerClient {
  readonly mode: 'mock' | 'demo' | 'live';
  send(xml: string, log?: MerCallLog): Promise<MerSendResult>;
  queryOutbox(filter: { ElectronicId?: number; From?: string; To?: string }, log?: MerCallLog): Promise<MerOutboxEntry[]>;
  fiscalizationStatusOutbox(electronicId: number, log?: MerCallLog): Promise<MerFiscalizationStatus[]>;
  markPaid(payment: MerMarkPaid, log?: MerCallLog): Promise<MerMarkPaidResult>;
  /** Received documents; From/To filter by date (yyyy-mm-dd or ISO datetime). */
  queryInbox(filter: { ElectronicId?: number; StatusId?: number; From?: string; To?: string }, log?: MerCallLog): Promise<MerInboxEntry[]>;
  /** The received UBL XML of one document. Downloading marks it delivered (status 40) at MER. */
  receive(electronicId: number, log?: MerCallLog): Promise<string>;
  reject(rejection: MerReject, log?: MerCallLog): Promise<MerRejectResult>;
}
