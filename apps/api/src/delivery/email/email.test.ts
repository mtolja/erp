import { describe, expect, it } from 'vitest';
import { parseBounce } from './bounce-parser.js';
import { DEFAULT_EMAIL_TEMPLATES, renderSubject, renderTemplate, unknownVariables, type TemplateValues } from './email-template.js';

const ATTEMPT = '3f2b8c1e-5d4a-4b6f-9a7e-1c2d3e4f5a6b';

/** Shape of a Postfix bounce, shortened. */
const POSTFIX_BOUNCE = `Return-Path: <>
Delivered-To: bounces+${ATTEMPT}@example.hr
From: MAILER-DAEMON@mail.example.hr (Mail Delivery System)
Subject: Undelivered Mail Returned to Sender
Message-ID: <20261207101500.ABC123@mail.example.hr>
Content-Type: multipart/report; report-type=delivery-status; boundary="B1"

--B1
Content-Type: text/plain

I'm sorry to have to inform you that your message could not be delivered.

--B1
Content-Type: message/delivery-status

Reporting-MTA: dns; mail.example.hr

Final-Recipient: rfc822; ap@customer.rs
Original-Recipient: rfc822;ap@customer.rs
Action: failed
Status: 5.1.1
Diagnostic-Code: smtp; 550 5.1.1 <ap@customer.rs>: Recipient address rejected:
    User unknown in virtual mailbox table

--B1
Content-Type: text/rfc822-headers

From: Billing <billing@example.hr>
Message-ID: <${ATTEMPT}@example.hr>
Subject: Invoice 12-1-1
--B1--
`;

describe('bounce parser', () => {
  it('reads a standard delivery status notification and finds our attempt', () => {
    expect(parseBounce(POSTFIX_BOUNCE, ['example.hr'])).toEqual({
      attemptId: ATTEMPT,
      action: 'failed',
      status: '5.1.1',
      recipient: 'ap@customer.rs',
      diagnostic: '550 5.1.1 <ap@customer.rs>: Recipient address rejected: User unknown in virtual mailbox table',
    });
  });

  it('finds the attempt from the quoted Message-ID when the envelope tag is missing', () => {
    const raw = POSTFIX_BOUNCE.replace(`bounces+${ATTEMPT}@example.hr`, 'billing@example.hr');
    expect(parseBounce(raw, ['example.hr'])?.attemptId).toBe(ATTEMPT);
    // ...but not from a Message-ID on someone else's domain
    expect(parseBounce(raw, ['other.hr'])?.attemptId).toBeNull();
  });

  it('treats "delayed" as a warning, not a bounce', () => {
    const raw = POSTFIX_BOUNCE.replace('Action: failed', 'Action: delayed').replace('Status: 5.1.1', 'Status: 4.4.1');
    expect(parseBounce(raw, ['example.hr'])).toMatchObject({ action: 'delayed', status: '4.4.1' });
  });

  it('falls back to the status code when a server sends no Action field', () => {
    const raw = `Subject: failure notice\n\nStatus: 5.7.1\nmessage refused by policy\nMessage-ID: <${ATTEMPT}@example.hr>`;
    expect(parseBounce(raw, ['example.hr'])).toMatchObject({ action: 'failed', status: '5.7.1', attemptId: ATTEMPT });
  });

  it('returns null for messages that are not bounces (auto-replies, people writing back)', () => {
    expect(parseBounce('Subject: Out of office\n\nI am away until Monday.', ['example.hr'])).toBeNull();
  });
});

const values: TemplateValues = {
  documentName: 'Račun',
  invoiceNumber: '12-1-1',
  invoiceDate: '30.11.2026.',
  dueDate: '15.12.2026.',
  amount: '562,50 EUR',
  paymentReference: 'HR00 26-11-12',
  servicePeriod: '01.11.2026. – 30.11.2026.',
  customerName: 'Alfa d.o.o.',
  sellerName: 'Primjer d.o.o.',
};

describe('email templates', () => {
  it('fills in every placeholder of the default templates', () => {
    for (const t of Object.values(DEFAULT_EMAIL_TEMPLATES)) {
      expect(unknownVariables(t.subject + t.body)).toEqual([]);
      expect(renderTemplate(t.body, values)).not.toContain('{{');
    }
    expect(renderSubject(DEFAULT_EMAIL_TEMPLATES.hr.subject, values)).toBe('Račun 12-1-1 – Primjer d.o.o.');
  });

  it('lists placeholders that are not allowed', () => {
    expect(unknownVariables('Hello {{customerName}}, {{ invoiceNo }} {{iban}}')).toEqual(['invoiceNo', 'iban']);
  });

  it('keeps a subject on one line, so text cannot add mail headers', () => {
    expect(renderSubject('Invoice {{customerName}}', { ...values, customerName: 'Evil\r\nBcc: x@y.z' })).toBe('Invoice Evil Bcc: x@y.z');
  });
});
