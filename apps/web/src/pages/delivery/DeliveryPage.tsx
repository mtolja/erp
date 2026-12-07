import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { ErrorNote } from '../../components/ErrorNote';
import { inputStyle } from '../../components/Field';
import { formatDecimal } from '../../components/format';
import { useI18n } from '../../i18n/i18n';

export type AttemptState = 'queued' | 'sent' | 'delayed' | 'bounced' | 'failed' | 'to_print' | 'printed';
export interface DeliveryAttempt {
  id: string;
  invoiceId: string;
  number: string;
  grandTotal: string;
  currency: string;
  customerId: string;
  customerName: string;
  channel: 'email' | 'post';
  state: AttemptState;
  recipients: string[];
  fromAddress: string | null;
  replyTo: string | null;
  subject: string | null;
  body: string | null;
  templateVersion: number | null;
  messageId: string | null;
  providerResponse: string | null;
  error: string | null;
  bounceStatus: string | null;
  bounceReason: string | null;
  reason: string | null;
  sentAt: string | null;
  printedAt: string | null;
  resolvedAt: string | null;
  resolution: string | null;
  createdAt: string;
}

export function attemptStateText(s: AttemptState, L: (hr: string, en: string) => string): string {
  return {
    queued: L('u redu', 'queued'),
    sent: L('poslano', 'sent'),
    delayed: L('kasni', 'delayed'),
    bounced: L('vraćeno', 'bounced'),
    failed: L('neuspjelo', 'failed'),
    to_print: L('za ispis', 'to print'),
    printed: L('ispisano i poslano', 'printed and posted'),
  }[s];
}

export function attemptStateClass(s: AttemptState): string {
  return s === 'sent' || s === 'printed' ? 'ok' : s === 'failed' || s === 'bounced' ? 'bad' : s === 'delayed' || s === 'to_print' ? 'warn' : '';
}

type Tab = 'followUp' | 'print' | 'all';

/**
 * Invoice delivery by email and post (spec §5.3): what did not arrive and needs a person, the print
 * queue (printed = posted), and every attempt with exactly what was sent.
 */
export function DeliveryPage() {
  const { L } = useI18n();
  const [tab, setTab] = useState<Tab>('followUp');
  const query = { followUp: '?followUp=true', print: '?state=to_print', all: '' }[tab];
  const list = useQuery({ queryKey: ['attempts', tab], queryFn: () => api.get<{ mode: string; attempts: DeliveryAttempt[] }>(`/api/delivery/attempts${query}`) });

  return (
    <>
      <div className="head">
        <div>
          <h1>{L('Dostava e-poštom i poštom', 'Email and post delivery')}</h1>
          <p>{L('Hrvatski e-računi idu kroz MER; ostali kupci primaju PDF e-poštom ili poštom.', 'Croatian e-invoices go through MER; other customers receive the PDF by email or post.')} <Link to="/mer">MER</Link> · <Link to="/email-settings">{L('Postavke e-pošte', 'Email settings')}</Link></p>
        </div>
      </div>
      {list.data?.mode === 'log' && <div className="note warn">{L('E-pošta je u probnom načinu: poruke se bilježe, ali ne šalju. Na poslužitelju treba podesiti SMTP.', 'Email is in test mode: messages are logged, not sent. SMTP must be configured on the server.')}</div>}
      <div className="tabs" role="tablist">
        {(['followUp', 'print', 'all'] as Tab[]).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {{ followUp: L('Nedostavljeno', 'Undelivered'), print: L('Za ispis', 'Print queue'), all: L('Svi pokušaji', 'All attempts') }[t]}
          </button>
        ))}
      </div>
      <ErrorNote error={list.error} />
      {tab === 'followUp' && <p style={{ color: 'var(--mute)' }}>{L('Računi koji nisu stigli do kupca. Pošaljite ponovno (po potrebi na drugu adresu), pošaljite poštom ili zatvorite uz napomenu.', 'Invoices that did not reach the customer. Send again (to another address if needed), send by post, or close with a note.')}</p>}
      {tab === 'print' && <p style={{ color: 'var(--mute)' }}>{L('Ispišite PDF i pošaljite poštom, zatim označite kao ispisano; to se računa kao poslano.', 'Print the PDF and post it, then mark it printed; that counts as posted.')}</p>}
      <div className="scroll">
        <table>
          <thead><tr><th>{L('Račun', 'Invoice')}</th><th>{L('Kupac', 'Customer')}</th><th className="r">{L('Iznos', 'Amount')}</th><th>{L('Kanal', 'Channel')}</th><th>{L('Stanje', 'State')}</th><th>{L('Primatelji / napomena', 'Recipients / note')}</th><th /></tr></thead>
          <tbody>
            {list.data?.attempts.map((a) => <AttemptRow key={a.id} a={a} />)}
            {list.data?.attempts.length === 0 && <tr><td colSpan={7}>{tab === 'followUp' ? L('Sve je dostavljeno.', 'Everything was delivered.') : L('Nema stavki.', 'Nothing here.')}</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

function AttemptRow({ a }: { a: DeliveryAttempt }) {
  const { L, lang } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <tr>
        <td><Link to={`/invoices/${a.invoiceId}`}>{a.number}</Link><div style={{ color: 'var(--mute)', fontSize: 12 }}>{new Date(a.createdAt).toLocaleString(lang)}</div></td>
        <td><Link to={`/customers/${a.customerId}`}>{a.customerName}</Link></td>
        <td className="r">{formatDecimal(a.grandTotal, lang)} {a.currency}</td>
        <td>{a.channel === 'email' ? L('e-pošta', 'email') : L('pošta', 'post')}</td>
        <td><span className={`pill ${attemptStateClass(a.state)}`}>{attemptStateText(a.state, L)}</span>{a.resolvedAt && <div style={{ color: 'var(--mute)', fontSize: 12 }}>{L('zatvoreno', 'closed')}</div>}</td>
        <td style={{ maxWidth: 380 }}>
          {a.recipients.join(', ')}
          {(a.error ?? a.bounceReason) && <div style={{ color: 'var(--bad)', fontSize: 13 }}>{a.bounceStatus && <code>{a.bounceStatus}</code>} {a.bounceReason ?? a.error}</div>}
          {a.resolution && <div style={{ color: 'var(--mute)', fontSize: 13 }}>{a.resolution}</div>}
        </td>
        <td><button className="btn" type="button" onClick={() => setOpen(!open)}>{open ? L('Zatvori', 'Close') : L('Detalji', 'Details')}</button></td>
      </tr>
      {open && <tr><td colSpan={7}><AttemptActions a={a} /></td></tr>}
    </>
  );
}

/** What was sent, and what a person can do next. Each action is audited with the reason given. */
export function AttemptActions({ a }: { a: DeliveryAttempt }) {
  const { L, lang } = useI18n();
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [to, setTo] = useState('');
  const done = () => {
    setText('');
    void qc.invalidateQueries({ queryKey: ['attempts'] });
    void qc.invalidateQueries({ queryKey: ['delivery', a.invoiceId] });
  };
  const resend = useMutation({ mutationFn: () => api.post(`/api/invoices/${a.invoiceId}/email`, { reason: text, recipients: to.trim() ? to.split(/[,;\s]+/).filter(Boolean) : undefined }), onSuccess: done });
  const post = useMutation({ mutationFn: () => api.post(`/api/invoices/${a.invoiceId}/post`, { reason: text }), onSuccess: done });
  const resolve = useMutation({ mutationFn: () => api.post(`/api/delivery/attempts/${a.id}/resolve`, { resolution: text }), onSuccess: done });
  const bounced = useMutation({ mutationFn: () => api.post(`/api/delivery/attempts/${a.id}/bounced`, { reason: text }), onSuccess: done });
  const printed = useMutation({ mutationFn: () => api.post(`/api/delivery/attempts/${a.id}/printed`), onSuccess: done });
  const canOperate = hasRole('billing_admin', 'billing_operator', 'org_owner');
  const needsFollowUp = !a.resolvedAt && ['failed', 'bounced', 'delayed', 'queued'].includes(a.state);
  const hasText = text.trim().length >= 3;

  return (
    <div style={{ display: 'grid', gap: 10 }}>
      {a.channel === 'email' && a.subject && (
        <div className="card" style={{ margin: 0 }}>
          <div style={{ fontSize: 13, color: 'var(--mute)' }}>
            {L('Od', 'From')} {a.fromAddress}{a.replyTo && <> · Reply-To {a.replyTo}</>} · {L('Za', 'To')} {a.recipients.join(', ')}
            {a.sentAt && <> · {L('poslano', 'sent')} {new Date(a.sentAt).toLocaleString(lang)}</>}
            {a.templateVersion && <> · {L('predložak', 'template')} v{a.templateVersion}</>}
          </div>
          <strong>{a.subject}</strong>
          <pre style={{ whiteSpace: 'pre-wrap', font: 'inherit', margin: '6px 0 0' }}>{a.body}</pre>
          {a.providerResponse && <div style={{ fontSize: 12, color: 'var(--mute)' }}>{L('Odgovor poslužitelja', 'Server reply')}: <code>{a.providerResponse}</code></div>}
        </div>
      )}
      {a.reason && <div style={{ fontSize: 13 }}>{L('Razlog', 'Reason')}: {a.reason}</div>}
      <ErrorNote error={resend.error ?? post.error ?? resolve.error ?? bounced.error ?? printed.error} />
      {canOperate && a.state === 'to_print' && (
        <div style={{ display: 'flex', gap: 8 }}>
          <a className="btn" href={`/api/invoices/${a.invoiceId}/pdf`} target="_blank" rel="noreferrer">PDF</a>
          <button className="btn p" type="button" onClick={() => printed.mutate()} disabled={printed.isPending}>{L('Ispisano i poslano', 'Printed and posted')}</button>
        </div>
      )}
      {canOperate && (needsFollowUp || a.state === 'sent') && (
        <form onSubmit={(e) => e.preventDefault()} style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
          <input style={{ ...inputStyle, minWidth: 280 }} placeholder={L('Razlog ili napomena (obavezno)', 'Reason or note (required)')} value={text} onChange={(e) => setText(e.target.value)} />
          {a.channel === 'email' && <input style={{ ...inputStyle, minWidth: 240 }} placeholder={L('Druga adresa (neobavezno)', 'Other address (optional)')} value={to} onChange={(e) => setTo(e.target.value)} />}
          <button className="btn" type="button" disabled={!hasText} onClick={() => resend.mutate()}>{L('Pošalji e-poštom', 'Send by email')}</button>
          <button className="btn" type="button" disabled={!hasText} onClick={() => post.mutate()}>{L('Pošalji poštom', 'Send by post')}</button>
          {needsFollowUp && <button className="btn" type="button" disabled={!hasText} onClick={() => resolve.mutate()}>{L('Zatvori bez slanja', 'Close without sending')}</button>}
          {a.state === 'sent' && a.channel === 'email' && <button className="btn" type="button" disabled={!hasText} onClick={() => bounced.mutate()}>{L('Označi kao vraćeno', 'Mark bounced')}</button>}
        </form>
      )}
      {(resend.isSuccess || post.isSuccess) && <div className="note ok">{L('Zatraženo; novi pokušaj pojavit će se za nekoliko sekundi.', 'Requested; the new attempt appears in a few seconds.')}</div>}
    </div>
  );
}
