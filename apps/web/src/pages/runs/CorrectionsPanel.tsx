import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { ErrorNote } from '../../components/ErrorNote';
import { Field, inputStyle } from '../../components/Field';
import { formatDecimal } from '../../components/format';
import { useI18n } from '../../i18n/i18n';

interface LinkedDocument {
  id: string;
  number: string;
  documentType: 'invoice' | 'storno' | 'credit_note';
  invoiceDate: string;
  grandTotal: string;
  currency: string;
  reason: string | null;
  scope: 'full' | 'partial' | null;
}
interface CorrectionsView {
  correctable: boolean;
  correctsInvoice: LinkedDocument | null;
  replacesInvoice: LinkedDocument | null;
  replacedBy: LinkedDocument | null;
  corrections: LinkedDocument[];
  reason: string | null;
  lines: { lineId: string; position: number; itemCode: string; name: string; quantity: string; taxableAmount: string; remainingQuantity: string; remainingTaxable: string }[];
}

type Action = 'storno_full' | 'storno_partial' | 'credit_note' | 'reissue';

export function documentTypeText(t: string, L: (hr: string, en: string) => string): string {
  return t === 'storno' ? L('storno', 'storno') : t === 'credit_note' ? L('odobrenje', 'credit note') : L('račun', 'invoice');
}

/**
 * Corrections of an issued invoice (spec §4.4.2): the documents linked to it, and a request for a
 * storno, credit note or cancel-and-reissue. A finance approver or owner approves it under
 * Approvals; only then is the correction issued, numbered and delivered.
 */
export function CorrectionsPanel({ id }: { id: string }) {
  const { L, lang } = useI18n();
  const { hasRole } = useAuth();
  const q = useQuery({ queryKey: ['corrections', id], queryFn: () => api.get<CorrectionsView>(`/api/invoices/${id}/corrections`) });
  const v = q.data;
  if (!v) return <ErrorNote error={q.error} />;
  const linkTo = (d: LinkedDocument) => <Link to={`/invoices/${d.id}`}>{documentTypeText(d.documentType, L)} {d.number}</Link>;
  const canRequest = hasRole('billing_admin', 'billing_operator', 'finance_approver', 'org_owner');

  return (
    <div className="card sec">
      <h3>{L('Ispravci', 'Corrections')}</h3>
      {v.correctsInvoice && <p>{L('Ispravlja', 'Corrects')} {linkTo(v.correctsInvoice)}. {v.reason && <>{L('Razlog', 'Reason')}: {v.reason}</>}</p>}
      {v.replacesInvoice && <p>{L('Zamjenjuje', 'Replaces')} {linkTo(v.replacesInvoice)}. {v.reason && <>{L('Razlog', 'Reason')}: {v.reason}</>}</p>}
      {v.replacedBy && <div className="note warn">{L('Ovaj račun je storniran i zamijenjen računom', 'This invoice was reversed and replaced by')} {linkTo(v.replacedBy)}.</div>}
      {v.corrections.length > 0 && (
        <table>
          <tbody>
            {v.corrections.map((c) => (
              <tr key={c.id}><td>{linkTo(c)}</td><td>{c.invoiceDate}</td><td className="r">{formatDecimal(c.grandTotal, lang)} {c.currency}</td><td>{c.scope === 'full' ? L('cijeli', 'full') : L('djelomični', 'partial')}</td><td>{c.reason}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      {v.correctable && !v.replacedBy && canRequest && <RequestForm id={id} v={v} />}
      {!v.correctable && !v.correctsInvoice && !v.replacesInvoice && <p style={{ color: 'var(--mute)' }}>{L('Ovaj dokument se ne ispravlja.', 'This document is not corrected.')}</p>}
    </div>
  );
}

function RequestForm({ id, v }: { id: string; v: CorrectionsView }) {
  const { L, lang } = useI18n();
  const qc = useQueryClient();
  const [action, setAction] = useState<Action>('storno_full');
  const [reason, setReason] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const open = v.lines.filter((l) => Number(l.remainingTaxable) !== 0 || Number(l.remainingQuantity) !== 0);
  const untouched = v.corrections.length === 0;

  const send = useMutation({
    mutationFn: () => {
      const picked = Object.entries(values).filter(([, x]) => x.trim() && Number(x) > 0);
      const body =
        action === 'storno_full' ? { action: 'storno', scope: 'full', reason }
        : action === 'storno_partial' ? { action: 'storno', scope: 'partial', reason, lines: picked.map(([lineId, quantity]) => ({ lineId, quantity })) }
        : action === 'credit_note' ? { action: 'credit_note', reason, lines: picked.map(([lineId, amount]) => ({ lineId, amount })) }
        : { action: 'reissue', reason };
      return api.post(`/api/invoices/${id}/corrections`, body);
    },
    onSuccess: () => {
      setReason('');
      setValues({});
      void qc.invalidateQueries({ queryKey: ['approvals'] });
    },
  });

  if (!open.length) return <p style={{ color: 'var(--mute)' }}>{L('Sve je već ispravljeno.', 'Everything has been corrected already.')}</p>;
  const perLine = action === 'storno_partial' || action === 'credit_note';

  return (
    <details style={{ marginTop: 8 }}>
      <summary>{L('Zatraži ispravak', 'Request a correction')}</summary>
      <form onSubmit={(e) => { e.preventDefault(); send.mutate(); }} style={{ marginTop: 10 }}>
        <Field label={L('Vrsta', 'Type')}>
          <select style={{ ...inputStyle, maxWidth: 420 }} value={action} onChange={(e) => { setAction(e.target.value as Action); setValues({}); }}>
            <option value="storno_full">{L('Storno cijelog računa (384/P10)', 'Full storno (384/P10)')}</option>
            <option value="storno_partial">{L('Djelomični storno — dio količine (384/P10)', 'Partial storno — part of the quantity (384/P10)')}</option>
            <option value="credit_note">{L('Odobrenje — iznos (381/P9)', 'Credit note — an amount (381/P9)')}</option>
            {untouched && <option value="reissue">{L('Storno i ponovno izdavanje (npr. nakon odbijanja)', 'Cancel and reissue (e.g. after rejection)')}</option>}
          </select>
        </Field>
        {action === 'reissue' && <p style={{ color: 'var(--mute)', fontSize: 13 }}>{L('Izdaje se storno ovog računa i novi račun s istim stavkama i porezom, s današnjim podacima kupca. Ispravite podatke kupca prije slanja zahtjeva.', 'Issues a storno of this invoice and a new invoice with the same lines and tax, using today\'s customer data. Fix the customer data before you send the request.')}</p>}
        {perLine && (
          <table>
            <thead><tr><th>#</th><th>{L('Stavka', 'Line')}</th><th className="r">{L('Preostala količina', 'Quantity left')}</th><th className="r">{L('Preostala osnovica', 'Taxable left')}</th><th>{action === 'credit_note' ? L('Iznos odobrenja (bez PDV-a)', 'Credit amount (net of VAT)') : L('Količina za storno', 'Quantity to reverse')}</th></tr></thead>
            <tbody>
              {open.map((l) => (
                <tr key={l.lineId}>
                  <td>{l.position}</td>
                  <td><code>{l.itemCode}</code> {l.name}</td>
                  <td className="r">{formatDecimal(l.remainingQuantity, lang)}</td>
                  <td className="r">{formatDecimal(l.remainingTaxable, lang)}</td>
                  <td><input style={{ ...inputStyle, width: 120 }} inputMode="decimal" placeholder="0" value={values[l.lineId] ?? ''} onChange={(e) => setValues({ ...values, [l.lineId]: e.target.value.replace(',', '.') })} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <Field label={L('Razlog (ispisuje se na dokumentu)', 'Reason (printed on the document)')}><input style={inputStyle} required minLength={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <ErrorNote error={send.error} />
        {send.isSuccess && <div className="note ok">{L('Poslano na odobrenje.', 'Sent for approval.')} <Link to="/approvals">{L('Odobrenja', 'Approvals')}</Link></div>}
        <button className="btn p" type="submit" disabled={send.isPending}>{L('Pošalji na odobrenje', 'Request approval')}</button>
      </form>
    </details>
  );
}
