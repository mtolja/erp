import { Logger } from '@nestjs/common';
import { ImapFlow } from 'imapflow';
import type { AppConfig } from '../../infra/config/config.js';

export const BOUNCE_MAILBOX = Symbol('BOUNCE_MAILBOX');

export interface BounceMessage {
  uid: number;
  source: string;
}

/** Where bounces arrive. Reading and marking are separate so a crash in between only re-reads. */
export interface BounceMailbox {
  readonly configured: boolean;
  /** Messages not yet handled (unseen), oldest first, at most `limit`. */
  unread(limit: number): Promise<BounceMessage[]>;
  /** Mark messages handled so the next poll skips them. */
  markHandled(uids: number[]): Promise<void>;
}

/** No bounce mailbox configured: bounces are then entered by hand on the follow-up screen. */
export class NoBounceMailbox implements BounceMailbox {
  readonly configured = false;
  async unread(): Promise<BounceMessage[]> {
    return [];
  }
  async markHandled(): Promise<void> {}
}

/** The bounce mailbox over IMAP (TLS only). One short connection per poll; nothing is deleted. */
export class ImapBounceMailbox implements BounceMailbox {
  readonly configured = true;
  private readonly log = new Logger(ImapBounceMailbox.name);

  constructor(private readonly c: AppConfig) {}

  private async withInbox<T>(fn: (client: ImapFlow) => Promise<T>): Promise<T> {
    const client = new ImapFlow({ host: this.c.IMAP_HOST!, port: this.c.IMAP_PORT, secure: true, auth: { user: this.c.IMAP_USER!, pass: this.c.IMAP_PASSWORD! }, logger: false });
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      return await fn(client);
    } finally {
      lock.release();
      await client.logout().catch((e: Error) => this.log.warn({ msg: 'IMAP logout failed', error: e.message }));
    }
  }

  async unread(limit: number): Promise<BounceMessage[]> {
    return this.withInbox(async (client) => {
      const out: BounceMessage[] = [];
      for await (const msg of client.fetch({ seen: false }, { uid: true, source: true }, { uid: true })) {
        if (msg.source) out.push({ uid: msg.uid, source: msg.source.toString('utf8') });
        if (out.length >= limit) break;
      }
      return out;
    });
  }

  async markHandled(uids: number[]): Promise<void> {
    if (!uids.length) return;
    await this.withInbox(async (client) => {
      await client.messageFlagsAdd(uids.join(','), ['\\Seen'], { uid: true });
    });
  }
}

export function bounceMailboxFor(c: AppConfig): BounceMailbox {
  return c.IMAP_HOST ? new ImapBounceMailbox(c) : new NoBounceMailbox();
}
