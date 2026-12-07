import { createHash } from 'node:crypto';
import type { MerCallLog, MerCallRecord, MerClient, MerFiscalizationStatus, MerMarkPaid, MerMarkPaidResult, MerOutboxEntry, MerSendResult } from './mer.types.js';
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

  private async post<T>(operation: string, path: string, body: Record<string, unknown>, loggable: Record<string, unknown>, log?: MerCallLog): Promise<T> {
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
    record({ httpStatus: res.status, ok: true, response: data, error: null });
    return data as T;
  }
}

function summarize(data: unknown): string {
  if (typeof data === 'string') return data.slice(0, 500);
  return JSON.stringify(data)?.slice(0, 500) ?? '';
}
