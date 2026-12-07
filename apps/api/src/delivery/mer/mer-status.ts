import type { MerState } from '../../infra/db/schema.js';
import type { MerFiscalizationStatus } from './mer.types.js';

export type FiscalizationStatus = 'waiting' | 'successful' | 'unsuccessful';

/** Our state for a MER document status (StatusId), see MER_STATUS. */
export function stateForMerStatus(statusId: number): MerState {
  if (statusId === 40) return 'delivered';
  if (statusId === 70) return 'ereporting';
  if (statusId === 50) return 'failed';
  return 'sent'; // 20 in validation, 30 sent
}

/** Sender-side fiscalization (message type 0) of the newest message, if MER has reported one. */
export function fiscalizationOf(statuses: MerFiscalizationStatus[]): { status: FiscalizationStatus; error: string | null } | null {
  const messages = statuses.flatMap((s) => s.messages ?? []).filter((m) => m.messageType === 0);
  const last = messages.at(-1);
  if (!last) return null;
  const status: FiscalizationStatus = last.status === 0 ? 'successful' : last.status === 1 ? 'unsuccessful' : 'waiting';
  const error = status === 'unsuccessful' ? [last.errorCode, last.errorCodeDescription ?? last.statusDescription].filter(Boolean).join(' ') : null;
  return { status, error };
}

/**
 * Done when MER has a final word: delivered or handed to eReporting, with fiscalization no longer
 * waiting; or failed. Otherwise we ask again later.
 */
export function isFinal(state: MerState, fiscalization: FiscalizationStatus | null): boolean {
  if (state === 'failed') return true;
  return (state === 'delivered' || state === 'ereporting') && fiscalization !== null && fiscalization !== 'waiting';
}

/** Status checks: soon at first, then every 3 hours; buyers can take days to download. */
const DELAYS_MINUTES = [2, 5, 15, 30, 60, 180];
/** After two weeks without a final answer a person looks at it (the document shows as stale). */
export const MAX_STATUS_CHECKS = DELAYS_MINUTES.length + 110;

export function nextCheckDelayMs(checksDone: number): number {
  return (DELAYS_MINUTES[Math.min(checksDone, DELAYS_MINUTES.length - 1)] ?? 180) * 60_000;
}
