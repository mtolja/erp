/**
 * Reads a bounce (delivery status notification, RFC 3464) and finds which invoice email it is
 * about. Every invoice email carries two tags so a bounce can be traced back:
 *  - the envelope sender bounces+<attemptId>@domain (VERP): the bounce is addressed to it;
 *  - the Message-ID <attemptId@domain>: most bounces quote the original headers.
 * Pure text parsing with no mail library, so it is easy to test with real bounce samples.
 */

export interface ParsedBounce {
  /** delivery_attempt id, when a tag was found. */
  attemptId: string | null;
  /** failed = undelivered for good; delayed = the remote server is still trying. */
  action: 'failed' | 'delayed';
  /** Enhanced status code, e.g. 5.1.1 (unknown mailbox). */
  status: string | null;
  recipient: string | null;
  /** The remote server's explanation, e.g. "550 5.1.1 User unknown". */
  diagnostic: string | null;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/** Header-style field from anywhere in the message ("Action: failed"); folded lines are joined. */
function field(raw: string, name: string): string | null {
  const m = raw.match(new RegExp(`^${name}:[ \\t]*(.*(?:\\r?\\n[ \\t]+.*)*)`, 'im'));
  return m?.[1] !== undefined ? m[1].replace(/\r?\n[ \t]+/g, ' ').trim() : null;
}

/** "rfc822; ap@example.com" → "ap@example.com" */
function withoutType(value: string | null): string | null {
  if (!value) return null;
  const i = value.indexOf(';');
  return (i >= 0 ? value.slice(i + 1) : value).trim() || null;
}

/**
 * @param ourDomains domains our Message-IDs use, so the bounce's own Message-ID is not mistaken for ours.
 * @returns null when the message is not a bounce (an auto-reply, spam, a person writing back).
 */
export function parseBounce(raw: string, ourDomains: string[]): ParsedBounce | null {
  const actionText = field(raw, 'Action')?.toLowerCase();
  const status = field(raw, 'Status')?.match(/[245]\.\d{1,3}\.\d{1,3}/)?.[0] ?? null;
  let action: ParsedBounce['action'] | null = actionText?.startsWith('failed') ? 'failed' : actionText?.startsWith('delayed') ? 'delayed' : null;
  // Some servers send no DSN fields, only a status code in the text: a 5.x.x code is permanent.
  if (!action && status?.startsWith('5.')) action = 'failed';
  if (!action && status?.startsWith('4.')) action = 'delayed';
  if (!action) return null;

  const verp = raw.match(new RegExp(`bounces\\+(${UUID})@`, 'i'));
  const domains = ourDomains.map((d) => d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const messageId = domains ? raw.match(new RegExp(`<(${UUID})@(?:${domains})>`, 'i')) : null;

  return {
    attemptId: (verp?.[1] ?? messageId?.[1])?.toLowerCase() ?? null,
    action,
    status,
    recipient: withoutType(field(raw, 'Final-Recipient') ?? field(raw, 'Original-Recipient')),
    diagnostic: withoutType(field(raw, 'Diagnostic-Code'))?.slice(0, 1000) ?? null,
  };
}
