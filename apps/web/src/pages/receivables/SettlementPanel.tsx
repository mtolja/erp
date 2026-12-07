import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { ErrorNote } from '../../components/ErrorNote';
import { inputStyle } from '../../components/Field';
import { formatDecimal } from '../../components/format';
import { useI18n } from '../../i18n/i18n';
import { bucketText, claimStatusText, merReportText, PAYMENT_ROLES, type Allocation, type InvoiceBalance } from './types';

interface Settlement {
  balance: InvoiceBalance;
  allocations: Allocation[];
}

/**
 * Settlement card on an issued invoice: what is still open, which payments and write-offs settled
 * it, whether MER was told about each payment, and the two follow-ups that need a person: recording
 * a withholding-tax claim (the customer paid net of WHT) and asking finance for a write-off.
 */
export function SettlementPanel({ id }: { id: string }) {
  const { L, lang } = useI18n();
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['settlement', id], queryFn: () => api.get<Settlement>(`/api/invoices/${id}/settlement`) });
  const [amount, setAmount] = useState('');
  const [text, setText] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const refresh = () => {
    setAmount('');
    setText('');
    void qc.invalidateQueries({ queryKey: ['settlement', id] });
  };
  const claim = useMutation({
    mutationFn: () => api.post(`/api/invoices/${id}/wht-claims`, { amount: amount.replace(',', '.'), note: text || null }),
    onSuccess: () => { setDone(L('Potraživanje za porez po odbitku evidentirano.', 'Withholding claim recorded.')); refresh(); },
  });
  const writeOff = useMutation({
    mutationFn: () => api.post(`/api/invoices/${id}/write-off-requests`, { amount: amount.replace(',', '.'), whtClaimId: openClaimId(q.data?.balance.whtClaim), reason: text }),
    onSuccess: () => { setDone(L('Zahtjev za otpis poslan na odobrenje.', 'Write-off request sent for approval.')); refresh(); },
  });

  if (q.error) return <ErrorNote error={q.error} />;
  if (!q.data) return null;
  const { balance: b, allocations } = q.data;
  const f = (v: string) => formatDecimal(v, lang);
  const isOpen = Number(b.open) > 0;
  const canAct = hasRole(...PAYMENT_ROLES, 'billing_operator') && isOpen;

  return (
    <div className="card sec">
      <h3>{L('Naplata', 'Settlement')}</h3>
      <p>
        {L('Fakturirano', 'Invoiced')} {f(b.invoiced)} · {L('ispravci', 'corrections')} {f(b.corrected)} · {L('podmireno', 'settled')} {f(b.settled)} · <strong>{L('otvoreno', 'open')} {f(b.open)} {b.currency}</strong>
        {isOpen && <> · <span className={`pill ${b.daysPastDue > 0 ? 'bad' : ''}`}>{b.daysPastDue > 0 ? `${b.daysPastDue} ${L('dana kašnjenja', 'days overdue')} (${bucketText(b.bucket, L)})` : bucketText(b.bucket, L)}</span></>}
      </p>
      {b.whtClaim && <p>{L('Porez po odbitku', 'Withholding tax')}: {f(b.whtClaim.amount)} {b.currency} · {claimStatusText(b.whtClaim.status, L)}</p>}
      {allocations.length > 0 && (
        <table>
          <thead><tr><th>{L('Vrsta', 'Kind')}</th><th>{L('Primljeno', 'Received')}</th><th>{L('Poziv na broj', 'Reference')}</th><th className="r">{L('Iznos', 'Amount')}</th><th>MER</th><th>{L('Stanje', 'State')}</th></tr></thead>
          <tbody>
            {allocations.map((a) => (
              <tr key={a.id}>
                <td>{a.kind === 'payment' ? L('uplata', 'payment') : L('otpis', 'write-off')}{a.reason && <div style={{ color: 'var(--mute)', fontSize: 12 }}>{a.reason}</div>}</td>
                <td>{a.receivedOn ?? new Date(a.createdAt).toLocaleDateString(lang)}</td>
                <td>{a.reference ?? '—'}</td>
                <td className="r">{f(a.amount)}</td>
                <td title={a.merError ?? ''}>{merReportText(a.merReport, L)}</td>
                <td>{a.reversedAt ? <span className="pill warn" title={a.reversalReason ?? ''}>{L('stornirano', 'reversed')}</span> : <span className="pill ok">{L('aktivno', 'active')}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {done && <div className="note ok">{done}</div>}
      {canAct && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 8 }}>
          <input style={{ ...inputStyle, width: 120 }} placeholder={L('Iznos', 'Amount')} value={amount} onChange={(e) => setAmount(e.target.value)} aria-label={L('Iznos', 'Amount')} />
          <input style={{ ...inputStyle, flex: 1, minWidth: 200 }} placeholder={L('Napomena ili razlog', 'Note or reason')} value={text} onChange={(e) => setText(e.target.value)} aria-label={L('Napomena ili razlog', 'Note or reason')} />
          {!b.whtClaim && hasRole(...PAYMENT_ROLES) && <button className="btn" disabled={!amount || claim.isPending} onClick={() => claim.mutate()}>{L('Evidentiraj porez po odbitku', 'Record withholding claim')}</button>}
          <button className="btn" disabled={!amount || text.trim().length < 3 || writeOff.isPending} onClick={() => writeOff.mutate()}>{L('Zatraži otpis', 'Request write-off')}</button>
        </div>
      )}
      <ErrorNote error={claim.error ?? writeOff.error} />
    </div>
  );
}

/** A write-off settles the WHT claim only while the claim is still being followed up. */
function openClaimId(claim: InvoiceBalance['whtClaim'] | undefined): string | null {
  return claim && (claim.status === 'claimed' || claim.status === 'disputed') ? claim.id : null;
}
