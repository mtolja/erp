import { Logger } from '@nestjs/common';
import nodemailer from 'nodemailer';
import type { AppConfig } from '../../infra/config/config.js';

export const MAIL_TRANSPORT = Symbol('MAIL_TRANSPORT');

export interface OutgoingMail {
  from: { name: string; address: string };
  replyTo: string | null;
  to: string[];
  bcc: string | null;
  subject: string;
  text: string;
  /** <attemptId@domain>: lets a bounce be matched to this send. */
  messageId: string;
  /** VERP envelope sender bounces+<attemptId>@domain, or null to bounce to From. */
  envelopeFrom: string | null;
  /** Invoice emails carry the PDF; notices (e.g. the bookkeeper's download link) carry none. */
  attachment?: { filename: string; content: Buffer; contentType: string };
}

export interface MailResult {
  /** The server's reply, e.g. "250 2.0.0 Ok: queued as 4ABC". */
  response: string;
  /** Addresses the server refused while accepting others. */
  rejected: string[];
}

/** The mail server refused the message for good (5xx): sending again will not help. */
export class MailRejectedError extends Error {
  constructor(
    message: string,
    readonly responseCode: number | null,
  ) {
    super(message);
  }
}

export interface MailTransport {
  readonly mode: 'log' | 'smtp';
  send(mail: OutgoingMail): Promise<MailResult>;
}

/**
 * Development and tests: nothing leaves the machine. Messages are logged and kept in memory
 * (`sent`), and `failNext` simulates a refusal or an outage.
 */
export class LogMailTransport implements MailTransport {
  readonly mode = 'log' as const;
  readonly sent: OutgoingMail[] = [];
  private failure: Error | null = null;
  private readonly log = new Logger('LogMailTransport');

  failNext(error: Error): void {
    this.failure = error;
  }

  async send(mail: OutgoingMail): Promise<MailResult> {
    if (this.failure) {
      const e = this.failure;
      this.failure = null;
      throw e;
    }
    this.sent.push(mail);
    this.log.log({ msg: 'email not sent (MAIL_MODE=log)', to: mail.to, subject: mail.subject, messageId: mail.messageId, attachment: mail.attachment?.filename ?? null });
    return { response: '250 logged (MAIL_MODE=log)', rejected: [] };
  }
}

/** The company's own mail server or an SMTP account; credentials only from the server environment. */
export class SmtpMailTransport implements MailTransport {
  readonly mode = 'smtp' as const;
  private readonly transporter: nodemailer.Transporter;

  constructor(c: AppConfig) {
    this.transporter = nodemailer.createTransport({
      host: c.SMTP_HOST,
      port: c.SMTP_PORT,
      secure: c.SMTP_SECURE,
      requireTLS: !c.SMTP_SECURE, // never send invoices in clear text
      auth: c.SMTP_USER ? { user: c.SMTP_USER, pass: c.SMTP_PASSWORD } : undefined,
      connectionTimeout: 20_000,
      greetingTimeout: 20_000,
      socketTimeout: 60_000,
    });
  }

  async send(mail: OutgoingMail): Promise<MailResult> {
    try {
      const info = await this.transporter.sendMail({
        from: mail.from,
        replyTo: mail.replyTo ?? undefined,
        to: mail.to,
        bcc: mail.bcc ?? undefined,
        subject: mail.subject,
        text: mail.text,
        messageId: mail.messageId,
        envelope: mail.envelopeFrom ? { from: mail.envelopeFrom, to: mail.to } : undefined,
        attachments: mail.attachment ? [mail.attachment] : [],
      });
      return { response: String(info.response ?? ''), rejected: (info.rejected ?? []).map(String) };
    } catch (e) {
      const err = e as Error & { responseCode?: number; response?: string };
      // 5xx = permanent refusal (bad address, policy). Everything else (timeouts, 4xx) is retried.
      if (err.responseCode && err.responseCode >= 500) throw new MailRejectedError(err.response ?? err.message, err.responseCode);
      throw e;
    }
  }
}

export function mailTransportFor(c: AppConfig): MailTransport {
  return c.MAIL_MODE === 'smtp' ? new SmtpMailTransport(c) : new LogMailTransport();
}
