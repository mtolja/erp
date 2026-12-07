import type { MerCallLog, MerClient, MerFiscalizationStatus, MerInboxEntry, MerMarkPaid, MerMarkPaidResult, MerOutboxEntry, MerReject, MerRejectResult, MerSendResult } from './mer.types.js';
import { MerRejectedError, MerUnavailableError } from './mer.types.js';

interface MockDocument extends MerOutboxEntry {
  year: string;
}

/**
 * A stand-in for MER used until credentials exist (and in tests). It behaves like MER where it
 * matters to us: it refuses a document without the Croatian identifiers or with a number already
 * sent this year, answers "Sent" on send, and "Delivered" (with successful fiscalization) from the
 * first status check on. It never touches the network.
 */
export class MerMockClient implements MerClient {
  readonly mode = 'mock' as const;
  private readonly docs = new Map<number, MockDocument>();
  private nextId = 100_001;
  private failures: ('unavailable' | 'rejected')[] = [];
  /** Tests: payments reported with markPaid. */
  readonly payments: MerMarkPaid[] = [];
  /** Tests: rejections of received invoices. */
  readonly rejections: MerReject[] = [];
  private readonly inbox = new Map<number, MerInboxEntry & { xml: string }>();

  /** Tests: make the next call(s) fail the way MER can fail. */
  failNext(...kinds: ('unavailable' | 'rejected')[]): void {
    this.failures.push(...kinds);
  }

  /** Tests: everything MER "has". */
  documents(): MerOutboxEntry[] {
    return [...this.docs.values()];
  }

  /** Tests: pretend a document was sent outside the ERP (e.g. in the MER portal). */
  addForeignDocument(documentNr: string, created: Date): void {
    const id = this.nextId++;
    this.docs.set(id, { ElectronicId: id, DocumentNr: documentNr, StatusId: 40, StatusName: 'Delivered', Created: created.toISOString(), year: String(created.getUTCFullYear()) });
  }

  /** Tests and demo: a supplier sends us an e-invoice. Returns its ElectronicId. */
  addInboxDocument(xml: string, sender: { oib: string; name: string }, sent = new Date()): number {
    const id = this.nextId++;
    const number = /<cbc:ID>([^<]+)<\/cbc:ID>/.exec(xml.slice(xml.indexOf('</cbc:ProfileID>')))?.[1] ?? `DOC-${id}`;
    this.inbox.set(id, { ElectronicId: id, DocumentNr: number, DocumentTypeId: 1, DocumentTypeName: 'Račun', StatusId: 30, StatusName: 'Sent', SenderBusinessNumber: sender.oib, SenderBusinessName: sender.name, Sent: sent.toISOString(), Updated: sent.toISOString(), Delivered: null, xml });
    return id;
  }

  async queryInbox(filter: { ElectronicId?: number; StatusId?: number; From?: string; To?: string }, log?: MerCallLog): Promise<MerInboxEntry[]> {
    return this.call('queryInbox', filter, log, () =>
      [...this.inbox.values()]
        .filter((d) => (!filter.ElectronicId || d.ElectronicId === filter.ElectronicId) && (!filter.StatusId || d.StatusId === filter.StatusId) && (!filter.From || (d.Sent ?? '') >= filter.From) && (!filter.To || (d.Sent ?? '').slice(0, filter.To.length) <= filter.To))
        .map(({ xml: _x, ...entry }) => entry),
    );
  }

  async receive(electronicId: number, log?: MerCallLog): Promise<string> {
    return this.call('receive', { ElectronicId: electronicId }, log, () => {
      const d = this.inbox.get(electronicId);
      if (!d) throw new MerRejectedError(`MER mock: no received document ${electronicId}`, 404, { Message: 'Not found' });
      Object.assign(d, { StatusId: 40, StatusName: 'Delivered', Delivered: new Date().toISOString() });
      return d.xml;
    });
  }

  async reject(rejection: MerReject, log?: MerCallLog): Promise<MerRejectResult> {
    return this.call('reject', { ...rejection }, log, () => {
      if (!this.inbox.has(rejection.electronicId)) throw new MerRejectedError(`MER mock: unknown ElectronicId ${rejection.electronicId}`, 400, { message: 'Document not found' });
      this.rejections.push(rejection);
      return { fiscalizationTimestamp: new Date().toISOString(), fiscalizationRequestId: `mock-rej-${this.rejections.length}`, electronicId: rejection.electronicId };
    });
  }

  async send(xml: string, log?: MerCallLog): Promise<MerSendResult> {
    return this.call('send', { fileBytes: Buffer.byteLength(xml) }, log, () => {
      const number = /<cbc:ID>([^<]+)<\/cbc:ID>/.exec(xml.slice(xml.indexOf('</cbc:ProfileID>')))?.[1];
      const issueDate = /<cbc:IssueDate>(\d{4})-\d\d-\d\d<\/cbc:IssueDate>/.exec(xml);
      if (!xml.includes('urn:mfin.gov.hr:cius-2025') || !number || !issueDate) throw new MerRejectedError('MER mock: not a Croatian CIUS 2025 document', 400, { Message: 'Invalid document' });
      if (!/<cac:AccountingCustomerParty>\s*<cac:Party>\s*<cbc:EndpointID schemeID="9934">\d{11}</.test(xml)) throw new MerRejectedError('MER mock: the buyer has no OIB endpoint', 400, { Message: 'Recipient not found' });
      const year = issueDate[1]!;
      if ([...this.docs.values()].some((d) => d.DocumentNr === number && d.year === year)) throw new MerRejectedError(`MER mock: document ${number} was already sent in ${year}`, 400, { Message: 'Duplicate document number' });
      const id = this.nextId++;
      const now = new Date().toISOString();
      const doc: MockDocument = { ElectronicId: id, DocumentNr: number, DocumentTypeId: 1, DocumentTypeName: 'Račun', StatusId: 30, StatusName: 'Sent', Created: now, Sent: now, Delivered: null, year };
      this.docs.set(id, doc);
      return strip(doc);
    });
  }

  async queryOutbox(filter: { ElectronicId?: number; From?: string; To?: string }, log?: MerCallLog): Promise<MerOutboxEntry[]> {
    return this.call('queryOutbox', filter, log, () => {
      let docs = [...this.docs.values()];
      if (filter.ElectronicId) docs = docs.filter((d) => d.ElectronicId === filter.ElectronicId);
      if (filter.From) docs = docs.filter((d) => (d.Created ?? '') >= filter.From!);
      if (filter.To) docs = docs.filter((d) => (d.Created ?? '') <= filter.To!);
      for (const d of docs) {
        // The buyer "downloads" the invoice before our first status check.
        if (filter.ElectronicId && d.StatusId === 30) Object.assign(d, { StatusId: 40, StatusName: 'Delivered', Delivered: new Date().toISOString() });
      }
      return docs.map(strip);
    });
  }

  async fiscalizationStatusOutbox(electronicId: number, log?: MerCallLog): Promise<MerFiscalizationStatus[]> {
    return this.call('fiscalizationStatusOutbox', { ElectronicId: electronicId }, log, () => {
      if (!this.docs.has(electronicId)) return [];
      return [{ electronicID: electronicId, messages: [{ status: 0, statusDescription: 'Successful', messageType: 0, dateOfFiscalization: new Date().toISOString(), errorCode: 'None' }] }];
    });
  }

  async markPaid(payment: MerMarkPaid, log?: MerCallLog): Promise<MerMarkPaidResult> {
    return this.call('markPaid', { ...payment }, log, () => {
      if (!this.docs.has(payment.electronicId)) throw new MerRejectedError(`MER mock: unknown ElectronicId ${payment.electronicId}`, 400, { message: 'Document not found' });
      if (!(payment.paymentAmount > 0)) throw new MerRejectedError('MER mock: payment amount must be positive', 400, { message: 'Invalid amount' });
      this.payments.push(payment);
      return { fiscalizationTimestamp: new Date().toISOString(), fiscalizationRequestId: `mock-${this.payments.length}`, electronicId: payment.electronicId };
    });
  }

  private async call<T>(operation: string, request: Record<string, unknown>, log: MerCallLog | undefined, fn: () => T): Promise<T> {
    const started = Date.now();
    const failure = this.failures.shift();
    try {
      if (failure === 'unavailable') throw new MerUnavailableError('MER mock: simulated outage');
      if (failure === 'rejected') throw new MerRejectedError('MER mock: simulated refusal', 400, { Message: 'Simulated refusal' });
      const result = fn();
      log?.({ operation, httpStatus: 200, ok: true, durationMs: Date.now() - started, request: { mock: true, ...request }, response: result, error: null });
      return result;
    } catch (e) {
      const status = e instanceof MerRejectedError ? e.httpStatus : null;
      log?.({ operation, httpStatus: status, ok: false, durationMs: Date.now() - started, request: { mock: true, ...request }, response: e instanceof MerRejectedError ? e.body : null, error: (e as Error).message });
      throw e;
    }
  }
}

function strip(d: MockDocument): MerOutboxEntry {
  const { year: _y, ...rest } = d;
  return { ...rest };
}
