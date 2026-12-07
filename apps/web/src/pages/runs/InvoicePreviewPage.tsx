import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { useAuth } from '../../auth/auth';
import { inputStyle } from '../../components/Field';
import { AttemptActions, attemptStateClass, attemptStateText, type DeliveryAttempt } from '../delivery/DeliveryPage';
import { merStateClass, merStateText, type MerDocument } from '../delivery/MerPage';
import { Link, useParams } from 'react-router';
import { api } from '../../api/client';
import { ErrorNote } from '../../components/ErrorNote';
import { formatDecimal } from '../../components/format';
import { LAYOUTS } from '../settings/TemplateSettings';
import { useI18n } from '../../i18n/i18n';
import { CorrectionsPanel } from './CorrectionsPanel';
import { SettlementPanel } from '../receivables/SettlementPanel';
import { kindText, type InvoiceDetail } from './types';

/** One invoice: every line with its working, tax decision and KPD; lines are generated and locked. */
export function InvoicePreviewPage() {
  const { id = '' } = useParams();
  const { L, lang } = useI18n();
  const q = useQuery({ queryKey: ['invoice', id], queryFn: () => api.get<InvoiceDetail>(`/api/invoices/${id}`) });
  if (q.error) return <ErrorNote error={q.error} />;
  const inv = q.data;
  if (!inv) return null;
  const f = (v: string) => formatDecimal(v, lang);

  return (
    <>
      {inv.runId && <p><Link to={`/runs/${inv.runId}`}>← {L('Obračun', 'Run')}</Link></p>}
      <div className="head">
        <div>
          <h1>{inv.status === 'preview' ? L('Pregled računa', 'Invoice preview') : `${{ invoice: L('Račun', 'Invoice'), storno: L('Storno', 'Storno'), credit_note: L('Odobrenje', 'Credit note') }[inv.documentType] ?? L('Račun', 'Invoice')} ${inv.number}`}: <Link to={`/customers/${inv.customerId}`}>{inv.customerName}</Link></h1>
          <p>
            {inv.kind !== 'combined' && <>{kindText(inv.kind, L)} · </>}
            {L('jezik', 'language')} {inv.language.toUpperCase()} · {inv.currency} · {L('razdoblje', 'period')} {inv.servicePeriod.start} – {inv.servicePeriod.end} · {L('dospijeće', 'due')} {inv.dueDate}
            {inv.contractNumber && <> · {L('ugovor', 'contract')} {inv.contractNumber}</>}{inv.poNumber && <> · PO {inv.poNumber}</>}
          </p>
        </div>
        <PdfLinks id={inv.id} preview={inv.status === 'preview'} />
      </div>
      {inv.status === 'issued' && (
        <div className="note ok">
          {L('Izdano', 'Issued')} {inv.issuedAt && new Date(inv.issuedAt).toLocaleString(lang)} · {L('poziv na broj', 'payment reference')} <strong>{inv.paymentReference?.model} {inv.paymentReference?.reference}</strong> · {L('sadržaj zaključan', 'content locked')} (SHA-256 <code title={inv.snapshotHash ?? ''}>{inv.snapshotHash?.slice(0, 12)}…</code>)
        </div>
      )}
      {inv.status === 'issued' && inv.documentType === 'invoice' && <SettlementPanel id={inv.id} />}
      {inv.status === 'issued' && <CorrectionsPanel id={inv.id} />}
      {inv.status === 'issued' && <DeliveryPanel id={inv.id} />}
      {inv.status === 'preview' && <div className="note info">{L('Linije su generirane i zaključane. Za ispravak promijenite izvor i ponovno izračunajte obračun.', 'Lines are generated and locked. To fix, change the source and recalculate the run.')}</div>}
      {inv.problems.length > 0 && (
        <div className={`note ${inv.problems.some((p) => p.severity === 'block') ? 'bad' : 'warn'}`}>
          <ul style={{ margin: 0 }}>{inv.problems.map((p, i) => <li key={i}>{p.severity === 'block' ? L('Blokada: ', 'Blocker: ') : ''}{p.message}</li>)}</ul>
        </div>
      )}
      <div className="scroll">
        <table>
          <thead><tr><th>{L('Šifra', 'Code')}</th><th>{L('Opis', 'Description')}</th><th>{L('Izračun', 'Working')}</th><th className="r">{L('Neto', 'Net')}</th><th className="r">{L('Popust računa', 'Invoice discount')}</th><th>{L('Porez', 'Tax')}</th><th>KPD</th></tr></thead>
          <tbody>
            {inv.lines.map((l) => (
              <tr key={l.position}>
                <td><code>{l.itemCode}</code></td>
                <td>{l.name}{l.note && <div style={{ color: 'var(--mute)', fontSize: 13 }}>{l.note}</div>}<div style={{ color: 'var(--mute)', fontSize: 12 }}>{l.servicePeriod.start} – {l.servicePeriod.end}</div></td>
                <td>{l.explanation}</td>
                <td className="r">{f(l.netAmount)}</td>
                <td className="r">{l.invoiceDiscount !== '0.00' ? `−${f(l.invoiceDiscount)}` : '—'}</td>
                <td title={l.taxDecision.status === 'decided' ? `${l.taxDecision.ruleId} v${l.taxDecision.ruleSetVersion}` : l.taxDecision.message}>
                  {l.vatCategory ? `${l.vatCategory} ${f(l.vatRate ?? '0')} %` : <span className="pill bad">{L('porezni pregled', 'tax review')}</span>}
                </td>
                <td>{l.kpdCode ?? '—'}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            {inv.discounts.map((d) => <tr key={d.discountId}><td colSpan={3}>{d.label}</td><td /><td className="r">−{f(d.total)}</td><td colSpan={2} /></tr>)}
            {inv.taxBreakdown.map((b, i) => <tr key={i}><td colSpan={3}>{L('Osnovica', 'Taxable')} {b.category} {f(b.rate)} %: {f(b.taxableAmount)}</td><td className="r">{L('PDV', 'VAT')} {f(b.taxAmount)}</td><td colSpan={3} /></tr>)}
            <tr><td colSpan={3}><strong>{L('Ukupno', 'Total')}</strong></td><td className="r"><strong>{f(inv.grandTotal)} {inv.currency}</strong></td><td colSpan={3} /></tr>
          </tfoot>
        </table>
      </div>
      {inv.legalTexts.length > 0 && (
        <div className="card sec">
          <h3>{L('Tekst na računu', 'Invoice wording')}</h3>
          {inv.legalTexts.map((t) => <p key={t.key}>{t.text}</p>)}
        </div>
      )}
    </>
  );
}

/**
 * Opens the PDF. An issued invoice always opens the stored original; a preview can be tried in
 * each layout before it is issued (the customer's layout or the default is used at issue).
 */
function PdfLinks({ id, preview }: { id: string; preview: boolean }) {
  const { L } = useI18n();
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
      <a className="btn p" href={`/api/invoices/${id}/pdf`} target="_blank" rel="noreferrer">{preview ? L('PDF nacrt', 'PDF preview') : 'PDF'}</a>
      {preview && LAYOUTS.map((l) => <a key={l.id} className="btn" href={`/api/invoices/${id}/pdf?layout=${l.id}`} target="_blank" rel="noreferrer">{L(l.hr, l.en)}</a>)}
      {!preview && <a className="btn" href={`/api/invoices/${id}/pdf?download=1`}>{L('Preuzmi', 'Download')}</a>}
      {!preview && <EInvoiceLink id={id} />}
    </div>
  );
}

interface EInvoiceProblem {
  code: string;
  message: string;
  line?: number;
}

/**
 * The Croatian e-invoice (UBL XML) for buyers in Croatia. Foreign buyers get no e-invoice
 * (outside the duty), so nothing is shown for them; other problems are listed so they can be fixed.
 */
function EInvoiceLink({ id }: { id: string }) {
  const { L } = useI18n();
  const check = useQuery({ queryKey: ['e-invoice-check', id], queryFn: () => api.get<EInvoiceProblem[]>(`/api/invoices/${id}/e-invoice-check`) });
  if (!check.data || check.data.some((p) => p.code === 'buyer_not_hr')) return null;
  if (check.data.length === 0) return <a className="btn" href={`/api/invoices/${id}/ubl`}>{L('e-Račun (XML)', 'e-Invoice (XML)')}</a>;
  return (
    <div className="note warn" style={{ margin: 0 }}>
      {L('e-Račun se ne može izraditi:', 'The e-invoice cannot be created:')}
      <ul style={{ margin: 0 }}>{check.data.map((p, i) => <li key={i}>{p.message}</li>)}</ul>
    </div>
  );
}

interface DeliveryView {
  mer: MerDocument | null;
  attempts: DeliveryAttempt[];
  calls: { id: string; operation: string; httpStatus: number | null; ok: boolean; durationMs: number; error: string | null; createdAt: string }[];
}

/** Where the issued invoice is in delivery: MER state, fiscalization and every MER call. */
export function DeliveryPanel({ id }: { id: string }) {
  const { L, lang } = useI18n();
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['delivery', id], queryFn: () => api.get<DeliveryView>(`/api/invoices/${id}/delivery`) });
  const [reason, setReason] = useState('');
  const resend = useMutation({ mutationFn: () => api.post(`/api/delivery/mer/${id}/resend`, { reason }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['delivery', id] }) });
  const m = q.data?.mer;
  if (!m) return q.data?.attempts.length ? <EmailAttempts attempts={q.data.attempts} /> : null;
  return (
    <>
    {q.data && q.data.attempts.length > 0 && <EmailAttempts attempts={q.data.attempts} />}
    <div className="card sec">
      <h3>MER: <span className={`pill ${merStateClass(m.state)}`}>{merStateText(m.state, L)}</span></h3>
      <p>
        ElectronicId <code>{m.electronicId ?? '—'}</code> · {L('status', 'status')} {m.merStatus ?? '—'} · {L('fiskalizacija', 'fiscalization')} {m.fiscalization ?? '—'}
        {m.sentAt && <> · {L('poslano', 'sent')} {new Date(m.sentAt).toLocaleString(lang)}</>}
        {m.deliveredAt && <> · {L('preuzeto', 'delivered')} {new Date(m.deliveredAt).toLocaleString(lang)}</>}
      </p>
      {m.lastError && <div className="note bad">{m.lastError}</div>}
      {m.state === 'failed' && !m.electronicId && hasRole('billing_admin', 'billing_operator', 'org_owner') && (
        <form onSubmit={(e) => { e.preventDefault(); resend.mutate(); }} style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
          <ErrorNote error={resend.error} />
          <input style={{ ...inputStyle, maxWidth: 360 }} placeholder={L('Razlog ponovnog slanja', 'Reason for sending again')} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} />
          <button className="btn" type="submit">{L('Pošalji ponovno', 'Send again')}</button>
        </form>
      )}
      {q.data && q.data.calls.length > 0 && (
        <details>
          <summary>{L('Pozivi prema MER-u', 'Calls to MER')} ({q.data.calls.length})</summary>
          <table>
            <tbody>{q.data.calls.map((c) => <tr key={c.id}><td>{new Date(c.createdAt).toLocaleString(lang)}</td><td><code>{c.operation}</code></td><td>{c.httpStatus ?? '—'}</td><td>{c.ok ? 'OK' : c.error}</td><td className="r">{c.durationMs} ms</td></tr>)}</tbody>
          </table>
        </details>
      )}
    </div>
    </>
  );
}

/** Email and post attempts of this invoice, newest first, with the follow-up actions. */
function EmailAttempts({ attempts }: { attempts: DeliveryAttempt[] }) {
  const { L, lang } = useI18n();
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="card sec">
      <h3>{L('E-pošta i pošta', 'Email and post')}</h3>
      <table>
        <tbody>
          {attempts.map((a) => (
            <Fragment key={a.id}>
              <tr>
                <td>{new Date(a.createdAt).toLocaleString(lang)}</td>
                <td>{a.channel === 'email' ? L('e-pošta', 'email') : L('pošta', 'post')}</td>
                <td><span className={`pill ${attemptStateClass(a.state)}`}>{attemptStateText(a.state, L)}</span></td>
                <td>{a.recipients.join(', ')}{(a.bounceReason ?? a.error) && <div style={{ color: 'var(--bad)', fontSize: 13 }}>{a.bounceReason ?? a.error}</div>}{a.resolution && <div style={{ color: 'var(--mute)', fontSize: 13 }}>{a.resolution}</div>}</td>
                <td><button className="btn" type="button" onClick={() => setOpen(open === a.id ? null : a.id)}>{open === a.id ? L('Zatvori', 'Close') : L('Detalji', 'Details')}</button></td>
              </tr>
              {open === a.id && <tr><td colSpan={5}><AttemptActions a={a} /></td></tr>}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
