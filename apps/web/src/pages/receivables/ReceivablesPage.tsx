import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { ErrorNote } from '../../components/ErrorNote';
import { Field, inputStyle } from '../../components/Field';
import { formatDecimal } from '../../components/format';
import { useI18n } from '../../i18n/i18n';
import { bucketText, claimStatusText, merReportText, PAYMENT_ROLES, type AgingBucket, type CurrencySummary, type InvoiceBalance, type PaymentRow } from './types';

type Tab = 'open' | 'payments' | 'wht';
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zagreb' }).format(new Date());

/**
 * Receivables (spec §6, Phase 1): open and overdue invoices with aging, payments received (entered
 * by hand until bank import in Phase 3) and customer WHT gross-up claims. Collections reminders
 * come in Phase 2.
 */
export function ReceivablesPage() {
  const { L } = useI18n();
  const [tab, setTab] = useState<Tab>('open');
  return (
    <>
      <div className="head">
        <div>
          <h1>{L('Potraživanja', 'Receivables')}</h1>
          <p>{L('Otvoreni i dospjeli računi, uplate i porez po odbitku koji su kupci zadržali.', 'Open and overdue invoices, payments received, and WHT customers withheld.')}</p>
        </div>
      </div>
      <div className="tabs" role="tablist">
        {(['open', 'payments', 'wht'] as Tab[]).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {{ open: L('Otvoreno i dospjelo', 'Open and overdue'), payments: L('Uplate', 'Payments received'), wht: L('Zadržani porez kupaca', 'Customer withholding') }[t]}
          </button>
        ))}
      </div>
      {tab === 'open' && <OpenTab />}
      {tab === 'payments' && <PaymentsTab />}
      {tab === 'wht' && <WhtTab />}
    </>
  );
}

function OpenTab() {
  const { L, lang } = useI18n();
  const [asOf, setAsOf] = useState(today());
  const [onlyOverdue, setOnlyOverdue] = useState(true);
  const q = useQuery({ queryKey: ['receivables', asOf], queryFn: () => api.get<{ asOf: string; currencies: CurrencySummary[]; invoices: InvoiceBalance[] }>(`/api/receivables?asOf=${asOf}`) });
  const f = (v: string) => formatDecimal(v, lang);
  const rows = (q.data?.invoices ?? []).filter((i) => !onlyOverdue || (i.bucket !== 'not_due' && Number(i.open) > 0)).sort((a, b) => b.daysPastDue - a.daysPastDue);
  return (
    <>
      <div style={{ display: 'flex', gap: 12, alignItems: 'end', flexWrap: 'wrap', marginBottom: 12 }}>
        <Field label={L('Stanje na dan', 'As of')}><input type="date" style={inputStyle} value={asOf} onChange={(e) => setAsOf(e.target.value || today())} /></Field>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 10, whiteSpace: 'nowrap' }}><input type="checkbox" checked={onlyOverdue} onChange={(e) => setOnlyOverdue(e.target.checked)} style={{ width: 'auto', minHeight: 0 }} /> {L('Samo dospjeli', 'Overdue only')}</label>
      </div>
      <ErrorNote error={q.error} />
      {q.data?.currencies.map((s) => (
        <div key={s.currency} className="card sec">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
            <Stat label={L('Otvoreno', 'Open')} value={`${f(s.open)} ${s.currency}`} note={`${s.invoices} ${L('računa', 'invoices')}`} />
            <Stat label={L('Dospjelo', 'Overdue')} value={`${f(s.overdue)} ${s.currency}`} note={`${s.overdueInvoices} ${L('računa', 'invoices')} · ${s.overdueShare.replace('.', lang === 'hr' ? ',' : '.')} %`} bad={Number(s.overdue) > 0} />
            <Stat label={L('Dospijeva u 7 dana', 'Due in 7 days')} value={`${f(s.dueNext7)} ${s.currency}`} />
            <Stat label={L('Dospijeva u 30 dana', 'Due in 30 days')} value={`${f(s.dueNext30)} ${s.currency}`} />
            <Stat label={L('Zadržani porez (potraživanje)', 'WHT claims open')} value={`${f(s.whtClaims)} ${s.currency}`} />
          </div>
          <table style={{ marginTop: 12 }}>
            <thead><tr>{(Object.keys(s.buckets) as AgingBucket[]).map((b) => <th key={b} className="r">{bucketText(b, L)}</th>)}</tr></thead>
            <tbody><tr>{(Object.keys(s.buckets) as AgingBucket[]).map((b) => <td key={b} className="r">{f(s.buckets[b])}</td>)}</tr></tbody>
          </table>
        </div>
      ))}
      <div className="scroll">
        <table>
          <thead><tr><th>{L('Račun', 'Invoice')}</th><th>{L('Kupac', 'Customer')}</th><th>{L('Dospijeće', 'Due')}</th><th className="r">{L('Dana kašnjenja', 'Days overdue')}</th><th className="r">{L('Iznos', 'Amount')}</th><th className="r">{L('Otvoreno', 'Open')}</th><th>{L('Dostava', 'Delivery')}</th><th>{L('Napomena', 'Note')}</th></tr></thead>
          <tbody>
            {rows.map((i) => (
              <tr key={i.invoiceId}>
                <td><Link to={`/invoices/${i.invoiceId}`}>{i.number}</Link><div style={{ color: 'var(--mute)', fontSize: 12 }}>{i.invoiceDate}</div></td>
                <td><Link to={`/customers/${i.customerId}`}>{i.customerName}</Link></td>
                <td>{i.dueDate}</td>
                <td className="r">{i.daysPastDue > 0 ? <span className={`pill ${i.daysPastDue > 60 ? 'bad' : 'warn'}`}>{i.daysPastDue}</span> : '—'}</td>
                <td className="r">{f((Number(i.invoiced) + Number(i.corrected)).toFixed(2))} {i.currency}</td>
                <td className="r"><strong>{f(i.open)}</strong></td>
                <td>{i.delivery ?? '—'}</td>
                <td>{i.whtClaim && <span className="pill warn">{L('porez po odbitku', 'WHT')} {f(i.whtClaim.amount)} · {claimStatusText(i.whtClaim.status, L)}</span>}</td>
              </tr>
            ))}
            {q.data && rows.length === 0 && <tr><td colSpan={8}>{onlyOverdue ? L('Nema dospjelih računa.', 'No overdue invoices.') : L('Nema otvorenih računa.', 'No open invoices.')}</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Stat({ label, value, note, bad }: { label: string; value: string; note?: string; bad?: boolean }) {
  return (
    <div>
      <div style={{ color: 'var(--mute)', fontSize: 13 }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 600, color: bad ? 'var(--bad)' : undefined }}>{value}</div>
      {note && <div style={{ color: 'var(--mute)', fontSize: 12 }}>{note}</div>}
    </div>
  );
}

function PaymentsTab() {
  const { L, lang } = useI18n();
  const { hasRole } = useAuth();
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['payments'], queryFn: () => api.get<PaymentRow[]>('/api/payments') });
  return (
    <>
      {hasRole(...PAYMENT_ROLES) && <NewPayment />}
      <ErrorNote error={q.error} />
      <div className="scroll">
        <table>
          <thead><tr><th>{L('Datum', 'Date')}</th><th>{L('Kupac', 'Customer')}</th><th>{L('Poziv na broj', 'Reference')}</th><th>{L('Banka', 'Bank')}</th><th className="r">{L('Iznos', 'Amount')}</th><th className="r">{L('Neraspoređeno', 'Unapplied')}</th><th /></tr></thead>
          <tbody>
            {q.data?.map((p) => (
              <PaymentRowView key={p.id} p={p} open={open === p.id} onToggle={() => setOpen(open === p.id ? null : p.id)} lang={lang} />
            ))}
            {q.data?.length === 0 && <tr><td colSpan={7}>{L('Još nema uplata.', 'No payments yet.')}</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

function PaymentRowView({ p, open, onToggle, lang }: { p: PaymentRow; open: boolean; onToggle: () => void; lang: 'hr' | 'en' }) {
  const { L } = useI18n();
  return (
    <>
      <tr style={p.voidedAt ? { opacity: 0.5 } : undefined}>
        <td>{p.receivedOn}</td>
        <td>{p.customerId ? <Link to={`/customers/${p.customerId}`}>{p.customerName}</Link> : <span className="pill warn">{L('nepoznat uplatitelj', 'unidentified')}</span>}{p.payerName && <div style={{ color: 'var(--mute)', fontSize: 12 }}>{p.payerName}</div>}</td>
        <td><code>{p.reference ?? '—'}</code></td>
        <td>{p.bank}</td>
        <td className="r">{formatDecimal(p.amount, lang)} {p.currency}</td>
        <td className="r">{p.voidedAt ? L('poništeno', 'voided') : Number(p.unapplied) > 0 ? <span className="pill warn">{formatDecimal(p.unapplied, lang)}</span> : '0'}</td>
        <td><button className="btn" type="button" onClick={onToggle}>{open ? L('Zatvori', 'Close') : L('Rasporedi', 'Allocate')}</button></td>
      </tr>
      {open && <tr><td colSpan={7}><PaymentDetail id={p.id} /></td></tr>}
    </>
  );
}

function NewPayment() {
  const { L } = useI18n();
  const qc = useQueryClient();
  const banks = useQuery({ queryKey: ['bank-accounts'], queryFn: () => api.get<{ id: string; bank: string; iban: string }[]>('/api/bank-accounts') });
  const customers = useQuery({ queryKey: ['customers-all'], queryFn: () => api.get<{ id: string; legalName: string }[]>('/api/customers') });
  const [v, setV] = useState({ customerId: '', receivedOn: today(), amount: '', currency: 'EUR', sellerBankAccountId: '', payerName: '', reference: '', note: '' });
  const save = useMutation({
    mutationFn: () => api.post('/api/payments', { ...v, customerId: v.customerId || null, sellerBankAccountId: v.sellerBankAccountId || banks.data?.[0]?.id, payerName: v.payerName || null, reference: v.reference || null, note: v.note || null, amount: v.amount.replace(',', '.') }),
    onSuccess: () => {
      setV({ ...v, amount: '', payerName: '', reference: '', note: '', customerId: '' });
      void qc.invalidateQueries({ queryKey: ['payments'] });
    },
  });
  return (
    <details className="card sec">
      <summary><strong>{L('Unesi uplatu', 'Record a payment')}</strong></summary>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0 16px', marginTop: 10 }}>
        <Field label={L('Datum uplate', 'Received on')}><input type="date" required style={inputStyle} value={v.receivedOn} max={today()} onChange={(e) => setV({ ...v, receivedOn: e.target.value })} /></Field>
        <Field label={L('Iznos', 'Amount')}><input required inputMode="decimal" style={inputStyle} value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} /></Field>
        <Field label={L('Valuta', 'Currency')}><input required style={inputStyle} value={v.currency} maxLength={3} onChange={(e) => setV({ ...v, currency: e.target.value.toUpperCase() })} /></Field>
        <Field label={L('Na račun', 'Into account')}>
          <select style={inputStyle} value={v.sellerBankAccountId} onChange={(e) => setV({ ...v, sellerBankAccountId: e.target.value })}>
            {banks.data?.map((b) => <option key={b.id} value={b.id}>{b.bank} {b.iban}</option>)}
          </select>
        </Field>
        <Field label={L('Kupac', 'Customer')} hint={L('Prazno ako se ne zna tko je platio', 'Leave empty if you do not know who paid')}>
          <select style={inputStyle} value={v.customerId} onChange={(e) => setV({ ...v, customerId: e.target.value })}>
            <option value="">—</option>
            {customers.data?.map((c) => <option key={c.id} value={c.id}>{c.legalName}</option>)}
          </select>
        </Field>
        <Field label={L('Poziv na broj', 'Payment reference')}><input style={inputStyle} value={v.reference} placeholder="HR00 26-11-2" onChange={(e) => setV({ ...v, reference: e.target.value })} /></Field>
        <Field label={L('Uplatitelj', 'Payer')}><input style={inputStyle} value={v.payerName} onChange={(e) => setV({ ...v, payerName: e.target.value })} /></Field>
        <Field label={L('Napomena', 'Note')}><input style={inputStyle} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} /></Field>
        <div style={{ gridColumn: '1 / -1' }}>
          <ErrorNote error={save.error} />
          <button className="btn p" type="submit" disabled={save.isPending}>{L('Spremi uplatu', 'Save payment')}</button>
        </div>
      </form>
    </details>
  );
}

interface Suggestions {
  unapplied: string;
  invoices: (InvoiceBalance & { matchedByReference: boolean })[];
}

/** Allocate a payment: suggestions first (matching reference, then oldest due), amounts editable. */
function PaymentDetail({ id }: { id: string }) {
  const { L, lang } = useI18n();
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const s = useQuery({ queryKey: ['payment-suggestions', id], queryFn: () => api.get<Suggestions>(`/api/payments/${id}/suggestions`) });
  const detail = useQuery({ queryKey: ['payment', id], queryFn: () => api.get<PaymentRow & { allocations: { id: string; invoiceId: string; number: string; amount: string; reversedAt: string | null; merReport: string | null; merError: string | null }[] }>(`/api/payments/${id}`) });
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const refresh = () => {
    setAmounts({});
    setReason('');
    for (const k of [['payments'], ['payment', id], ['payment-suggestions', id], ['receivables']]) void qc.invalidateQueries({ queryKey: k });
  };
  const allocate = useMutation({ mutationFn: () => api.post(`/api/payments/${id}/allocations`, { allocations: Object.entries(amounts).filter(([, a]) => Number(a.replace(',', '.')) > 0).map(([invoiceId, a]) => ({ invoiceId, amount: a.replace(',', '.') })) }), onSuccess: refresh });
  const reverse = useMutation({ mutationFn: (allocationId: string) => api.post(`/api/allocations/${allocationId}/reverse`, { reason }), onSuccess: refresh });
  const voidIt = useMutation({ mutationFn: () => api.post(`/api/payments/${id}/void`, { reason }), onSuccess: refresh });
  const canEdit = hasRole(...PAYMENT_ROLES) && !detail.data?.voidedAt;
  const fill = () => {
    let left = Number(s.data?.unapplied ?? 0);
    const next: Record<string, string> = {};
    for (const i of s.data?.invoices ?? []) {
      if (left <= 0) break;
      const take = Math.min(left, Number(i.open));
      next[i.invoiceId] = take.toFixed(2);
      left = Math.round((left - take) * 100) / 100;
    }
    setAmounts(next);
  };
  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <ErrorNote error={s.error ?? allocate.error ?? reverse.error ?? voidIt.error} />
      {detail.data && detail.data.allocations.length > 0 && (
        <table>
          <thead><tr><th>{L('Raspoređeno na', 'Allocated to')}</th><th className="r">{L('Iznos', 'Amount')}</th><th>{L('Prijava plaćanja (MER)', 'Payment report (MER)')}</th><th /></tr></thead>
          <tbody>
            {detail.data.allocations.map((a) => (
              <tr key={a.id} style={a.reversedAt ? { opacity: 0.5 } : undefined}>
                <td><Link to={`/invoices/${a.invoiceId}`}>{a.number}</Link>{a.reversedAt && <> · {L('stornirano', 'reversed')}</>}</td>
                <td className="r">{formatDecimal(a.amount, lang)}</td>
                <td>{merReportText(a.merReport, L)}{a.merError && <div style={{ color: 'var(--bad)', fontSize: 12 }}>{a.merError}</div>}</td>
                <td>{canEdit && !a.reversedAt && <button className="btn" type="button" disabled={reason.trim().length < 3} onClick={() => reverse.mutate(a.id)}>{L('Poništi raspored', 'Reverse')}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canEdit && s.data && Number(s.data.unapplied) > 0 && (
        <>
          <div>{L('Za rasporediti', 'Left to allocate')}: <strong>{formatDecimal(s.data.unapplied, lang)}</strong> <button className="btn" type="button" onClick={fill}>{L('Predloži raspored', 'Suggest allocation')}</button></div>
          {s.data.invoices.length === 0 && <p style={{ color: 'var(--mute)' }}>{L('Nema otvorenih računa za ovog kupca. Odredite kupca ili ostavite iznos neraspoređen.', 'No open invoices for this customer. Set the customer, or leave the amount unapplied.')}</p>}
          {s.data.invoices.length > 0 && (
            <table>
              <thead><tr><th>{L('Račun', 'Invoice')}</th><th>{L('Dospijeće', 'Due')}</th><th className="r">{L('Otvoreno', 'Open')}</th><th>{L('Raspodijeli', 'Allocate')}</th></tr></thead>
              <tbody>
                {s.data.invoices.map((i) => (
                  <tr key={i.invoiceId}>
                    <td><Link to={`/invoices/${i.invoiceId}`}>{i.number}</Link> {i.matchedByReference && <span className="pill ok">{L('poziv na broj odgovara', 'reference matches')}</span>}</td>
                    <td>{i.dueDate}</td>
                    <td className="r">{formatDecimal(i.open, lang)} {i.currency}</td>
                    <td><input style={{ ...inputStyle, width: 120 }} inputMode="decimal" value={amounts[i.invoiceId] ?? ''} onChange={(e) => setAmounts({ ...amounts, [i.invoiceId]: e.target.value })} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div><button className="btn p" type="button" disabled={allocate.isPending || !Object.values(amounts).some((a) => Number(a.replace(',', '.')) > 0)} onClick={() => allocate.mutate()}>{L('Rasporedi', 'Allocate')}</button></div>
        </>
      )}
      {canEdit && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <input style={{ ...inputStyle, minWidth: 280 }} placeholder={L('Razlog za poništenje (obavezno)', 'Reason to reverse or void (required)')} value={reason} onChange={(e) => setReason(e.target.value)} />
          <button className="btn" type="button" disabled={reason.trim().length < 3} onClick={() => voidIt.mutate()}>{L('Poništi uplatu', 'Void payment')}</button>
        </div>
      )}
    </div>
  );
}

interface Claim {
  id: string;
  invoiceId: string;
  number: string;
  customerId: string;
  customerName: string;
  country: string;
  amount: string;
  currency: string;
  status: string;
  note: string | null;
  createdAt: string;
}

function WhtTab() {
  const { L, lang } = useI18n();
  const q = useQuery({ queryKey: ['wht-claims'], queryFn: () => api.get<Claim[]>('/api/wht-claims') });
  return (
    <>
      <p style={{ color: 'var(--mute)' }}>{L('Kupci plaćaju puni iznos računa i porez po odbitku povrh njega. Zadržani iznos ostaje otvoren kao potraživanje prema kupcu (ugovorna klauzula o bruto iznosu), dok se ne plati, ospori ili uz odobrenje otpiše.', 'Customers pay the full invoice and any WHT on top. A withheld amount stays open as a gross-up claim against the customer until it is paid, disputed, or written off with approval.')}</p>
      <ErrorNote error={q.error} />
      <table>
        <thead><tr><th>{L('Račun', 'Invoice')}</th><th>{L('Kupac', 'Customer')}</th><th className="r">{L('Iznos', 'Amount')}</th><th>{L('Stanje', 'Status')}</th><th>{L('Napomena', 'Note')}</th></tr></thead>
        <tbody>
          {q.data?.map((c) => (
            <tr key={c.id}>
              <td><Link to={`/invoices/${c.invoiceId}`}>{c.number}</Link></td>
              <td><Link to={`/customers/${c.customerId}`}>{c.customerName}</Link> ({c.country})</td>
              <td className="r">{formatDecimal(c.amount, lang)} {c.currency}</td>
              <td><span className={`pill ${c.status === 'paid' ? 'ok' : c.status === 'disputed' ? 'bad' : 'warn'}`}>{claimStatusText(c.status, L)}</span></td>
              <td>{c.note}</td>
            </tr>
          ))}
          {q.data?.length === 0 && <tr><td colSpan={5}>{L('Nema zadržanog poreza.', 'No withheld tax.')}</td></tr>}
        </tbody>
      </table>
    </>
  );
}
