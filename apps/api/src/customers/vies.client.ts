import { Logger } from '@nestjs/common';

export interface ViesResult {
  status: 'valid' | 'invalid' | 'unavailable';
  /** VIES consultation number: evidence that we checked (gap review H7). */
  reference: string | null;
  name: string | null;
  checkedAt: Date;
  error?: string;
}

/** EU VAT number check. Behind an interface so tests and offline development can use a fake. */
export interface ViesClient {
  check(countryCode: string, vatNumber: string, requester: { countryCode: string; vatNumber: string }): Promise<ViesResult>;
}

export const VIES_CLIENT = Symbol('VIES_CLIENT');

const VIES_URL = 'https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number';

/** The European Commission's VIES REST service. A failure is "unavailable", never "invalid". */
export class EuViesClient implements ViesClient {
  private readonly logger = new Logger('VIES');

  async check(countryCode: string, vatNumber: string, requester: { countryCode: string; vatNumber: string }): Promise<ViesResult> {
    const checkedAt = new Date();
    try {
      const res = await fetch(VIES_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ countryCode, vatNumber, requesterMemberStateCode: requester.countryCode, requesterNumber: requester.vatNumber }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { valid?: boolean; requestIdentifier?: string; name?: string; userError?: string };
      if (typeof body.valid !== 'boolean') throw new Error(body.userError ?? 'Unexpected VIES response');
      return { status: body.valid ? 'valid' : 'invalid', reference: body.requestIdentifier || null, name: body.name && body.name !== '---' ? body.name : null, checkedAt };
    } catch (err) {
      this.logger.warn({ countryCode, err: (err as Error).message }, 'VIES check failed');
      return { status: 'unavailable', reference: null, name: null, checkedAt, error: (err as Error).message };
    }
  }
}

/** For development without network access: always "unavailable". */
export class OfflineViesClient implements ViesClient {
  async check(): Promise<ViesResult> {
    return { status: 'unavailable', reference: null, name: null, checkedAt: new Date(), error: 'VIES checks are switched off (VIES_ENABLED=false)' };
  }
}
