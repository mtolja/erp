import { createHash } from 'node:crypto';
import type { MerCallLog, MerCallRecord, MerClient, MerFiscalizationStatus, MerInboxEntry, MerMarkPaid, MerMarkPaidResult, MerOutboxEntry, MerReject, MerRejectResult, MerSendResult } from './mer.types.js';
import { MerRejectedError, MerUnavailableError } from './mer.types.js';

export interface MerCredentials {
  Username: string;
  Password: string;
  CompanyId: string;
  CompanyBu?: string;
  SoftwareId: string;
}

const BASE_URLS = { demo: 'https://demo.moj-eracun.hr', live: 'https://www.moj-eracun.hr' };

/**
 * MER over HTTPS. Every request carries the credentials in its JSON body (MER's design); the
 * record passed to the call log never does. Network errors, timeouts and 5xx become
 * MerUnavailableError (retry later); 4xx become MerRejectedError (do not retry).
 */
export class MerHttpClient implements MerClient {
  constructor(
    readonly mode: 'demo' | 'live',
    private readonly credentials: MerCredentials,
    private readonly timeoutMs: number,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async send(xml: string, log?: MerCallLog): Promise<MerSendResult> {
    // The XML itself is kept as a document artifact; the log keeps its hash and size.
    return this.post<MerSendResult>('send', '/apis/v2/send', { File: xml }, { fileSha256: createHash('sha256').update(xml).digest('hex'), fileBytes: Buffer.byteLength(xml) }, log);
  }

  async queryOutbox(filter: { ElectronicId?: number; From?: string; To?: string }, log?: MerCallLog): Promise<MerOutboxEntry[]> {
    return this.post<MerOutboxEntry[]>('queryOutbox', '/apis/v2/queryOutbox', filter, filter, log);
  }

  async fiscalizationStatusOutbox(electronicId: number, log?: MerCallLog): Promise<MerFiscalizationStatus[]> {
    const body = { ElectronicId: electronicId, MessageType: 0 };
    return this.post<MerFiscalizationStatus[]>('fiscalizationStatusOutbox', '/api/fiscalization/statusOutbox', body, body, log);
  }

  /** Reports a payment of an outgoing e-invoice to the Tax Administration through MER. */
  async markPaid(payment: MerMarkPaid, log?: MerCallLog): Promise<MerMarkPaidResult> {
    // Field names as in MER's example (camelCase); MER reads the credential fields case-insensitively
    // in its other fiscalization methods too. Confirm in the demo environment.
    const body = { ...payment };
    return this.post<MerMarkPaidResult>('markPaid', '/api/fiscalization/markPaid', body, body, log);
  }

  async queryInbox(filter: { ElectronicId?: number; StatusId?: number; From?: string; To?: string }, log?: MerCallLog): Promise<MerInboxEntry[]> {
    return this.post<MerInboxEntry[]>('queryInbox', '/apis/v2/queryInbox', filter, filter, log);
  }

  /**
   * MER documents that receive "returns document in the XML format" but shows no example. We
   * accept a raw XML body or a JSON string/object carrying it; confirm in the demo environment.
   */
  async receive(electronicId: number, log?: MerCallLog): Promise<string> {
    const data = await this.post<unknown>('receive', '/apis/v2/receive', { ElectronicId: electronicId }, { ElectronicId: electronicId }, log, true);
    if (typeof data === 'string' && data.trimStart().startsWith('<')) return data;
    const wrapped = data && typeof data === 'object' ? (data as Record<string, unknown>).Document ?? (data as Record<string, unknown>).File : undefined;
    if (typeof wrapped === 'string') return wrapped.trimStart().startsWith('<') ? wrapped : Buffer.from(wrapped, 'base64').toString('utf8');
    throw new MerRejectedError(`MER receive returned no XML for ElectronicId ${electronicId}`, 200, data);
  }

  async reject(rejection: MerReject, log?: MerCallLog): Promise<MerRejectResult> {
    const body = { ...rejection };
    return this.post<MerRejectResult>('reject', '/api/fiscalization/reject', body, body, log);
  }

  private async post<T>(operation: string, path: string, body: Record<string, unknown>, loggable: Record<string, unknown>, log?: MerCallLog, rawResponse = false): Promise<T> {
    const started = Date.now();
    const record = (r: Omit<MerCallRecord, 'operation' | 'durationMs' | 'request'>) => log?.({ operation, durationMs: Date.now() - started, request: { path, ...loggable }, ...r });
    let res: Response;
    try {
      res = await this.fetchFn(`${BASE_URLS[this.mode]}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ ...this.credentials, ...body }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      const message = e instanceof Error && e.name === 'TimeoutError' ? `MER did not answer within ${this.timeoutMs} ms` : `MER could not be reached: ${(e as Error).message}`;
      record({ httpStatus: null, ok: false, response: null, error: message });
      throw new MerUnavailableError(message);
    }
    const text = await res.text();
    let data: unknown = text;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      // MER sometimes answers errors as plain text; keep it as is.
    }
    if (!res.ok) {
      const message = `MER ${operation} answered ${res.status}: ${summarize(data)}`;
      record({ httpStatus: res.status, ok: false, response: data, error: message });
      if (res.status >= 500 || res.status === 429) throw new MerUnavailableError(message);
      throw new MerRejectedError(message, res.status, data);
    }
    // A received document is kept as its own artifact; the call log keeps only its size.
    record({ httpStatus: res.status, ok: true, response: rawResponse ? { bytes: text.length } : data, error: null });
    return data as T;
  }
}

function summarize(data: unknown): string {
  if (typeof data === 'string') return data.slice(0, 500);
  return JSON.stringify(data)?.slice(0, 500) ?? '';
}
