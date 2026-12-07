import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { AuditHistory } from '../../components/AuditHistory';
import { ErrorNote } from '../../components/ErrorNote';
import { Field, inputStyle } from '../../components/Field';
import { formatDecimal } from '../../components/format';
import { useI18n } from '../../i18n/i18n';
import {
  ENTRY_ROLES,
  PAYER_ROLES,
  REVIEW_ROLES,
  STATE_TONE,
  reasonTypeText,
  rejectionReportText,
  stateText,
  treatmentText,
  type Supplier,
  type SupplierInvoice,
  type TaxTreatment,
} from './types';

const TREATMENTS: TaxTreatment[] = ['domestic_vat', 'reverse_charge_eu', 'import_non_eu', 'no_vat'];
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zagreb' }).format(new Date());

/** One supplier invoice: its data and coding, checks, the document, and the next step. */
export function SupplierInvoicePage() {
  const { id = '' } = useParams();
  const { L, lang } = useI18n();
  const q = useQuery({ queryKey: ['supplier-invoice', id], queryFn: () => api.get<SupplierInvoice>(`/api/supplier-invoices/${id}`) });
  const inv = q.data;
  if (!inv) return <><p className="small"><Link to="/ap">← {L('Ulazni računi', 'Supplier invoices')}</Link></p><ErrorNote error={q.error} /></>;
  const f = (v: string | null) => (v === null ? '—' : formatDecimal(v, lang));
  const title = `${inv.supplierName ?? inv.senderName ?? L('Novi ulazni račun', 'New supplier invoice')}${inv.number ? ' · ' + inv.number : ''}`;
  return (
    <>
      <p className="small"><Link to="/ap">← {L('Ulazni računi', 'Supplier invoices')}</Link></p>
      <div className="head">
        <div>
          <h1>{title} <span className={`pill ${STATE_TONE[inv.state]}`}>{stateText(inv.state, L)}</span></h1>
          <p>
            {inv.source === 'mer' ? `MER ElectronicId ${inv.merElectronicId} · ${inv.merStatus ?? ''}` : L('Uneseno ručno, izvorni dokument se čuva nepromijenjen', 'Entered by hand; the source document is kept unchanged')}
            {' · '}{L('zaprimljeno', 'received')} {inv.receivedAt.slice(0, 10)}
            {inv.total && <> · <strong>{f(inv.total)} {inv.currency}</strong></>}
          </p>
        </div>
      </div>
      <StatusNotes inv={inv} />
      <Checks inv={inv} />
      <div className="grid g2 sec">
        <InvoiceForm inv={inv} />
        <div>
          <Documents inv={inv} />
          {inv.lines.length > 0 && <Lines inv={inv} />}
        </div>
      </div>
      <Actions inv={inv} />
      <div className="sec"><AuditHistory entityType="supplier_invoice" entityId={inv.id} /></div>
    </>
  );
}

function StatusNotes({ inv }: { inv: SupplierInvoice }) {
  const { L } = useI18n();
  return (
    <>
      {inv.state === 'in_approval' && <div className="note info">{L('Čeka odobrenje druge osobe u ', 'Waiting for a second person to approve it in ')}<Link to="/approvals">{L('Odobrenjima', 'Approvals')}</Link>.</div>}
      {inv.state === 'rejected' && (
        <div className={`note ${inv.rejectionReport === 'failed' ? 'bad' : 'warn'}`}>
          <strong>{L('Odbijeno', 'Rejected')}</strong> {inv.rejectedAt?.slice(0, 10)}: {inv.rejectionReason} ({inv.rejectionReasonType && reasonTypeText(inv.rejectionReasonType, L)})
          {inv.rejectionReport && (
            <div style={{ marginTop: 4 }}>
              {rejectionReportText(inv.rejectionReport, L)}
              {inv.rejectionReport === 'queued' && inv.rejectionReportDue && <> · {L('rok', 'due by')} {inv.rejectionReportDue}</>}
              {inv.rejectionReportError && <> · <code>{inv.rejectionReportError}</code></>}
            </div>
          )}
        </div>
      )}
      {inv.state === 'paid' && <div className="note ok">{L('Plaćeno', 'Paid')} {inv.paidOn}{inv.paidReference && ` · ${inv.paidReference}`}</div>}
      {inv.holdReleaseNote && !inv.onHold && <div className="note info">{L('Zadržavanje otpušteno: ', 'Hold released: ')}{inv.holdReleaseNote}</div>}
    </>
  );
}

function Checks({ inv }: { inv: SupplierInvoice }) {
  const { L } = useI18n();
  if (!['draft', 'received'].includes(inv.state)) return null;
  if (inv.checks.length === 0) return <div className="note ok">{L('Sve provjere su prošle. Račun može na odobrenje.', 'All checks pass. The invoice can go to approval.')}</div>;
  const tone = { block: 'bad', hold: 'warn', warn: 'info' } as const;
  const label = { block: L('ispraviti', 'fix'), hold: L('zadržano', 'hold'), warn: L('upozorenje', 'warning') };
  return (
    <div className="card">
      <h2 style={{ marginTop: 0 }}>{L('Provjere', 'Checks')}</h2>
      <ul style={{ margin: 0, paddingLeft: 18 }}>
        {inv.checks.map((c, i) => (
          <li key={i} style={{ marginBottom: 4 }}><span className={`pill ${tone[c.severity]}`}>{label[c.severity]}</span> {c.message}</li>
        ))}
      </ul>
      {inv.onHold && <p className="small" style={{ color: 'var(--mute)', marginBottom: 0 }}>{L('Zadržavanje otpušta netko drugi tko nije unio račun, nakon provjere (npr. poziv dobavljaču na poznati broj).', 'Someone other than the person who entered the invoice releases a hold after checking it (e.g. calling the supplier on a known number).')}</p>}
    </div>
  );
}

type FormState = Record<'supplierId' | 'number' | 'issueDate' | 'dueDate' | 'deliveryPeriod' | 'currency' | 'netTotal' | 'vatTotal' | 'total' | 'iban' | 'paymentReference' | 'poReference' | 'taxTreatment' | 'costCenter' | 'description', string>;

function toForm(i: SupplierInvoice): FormState {
  return {
    supplierId: i.supplierId ?? '',
    number: i.number ?? '',
    issueDate: i.issueDate ?? '',
    dueDate: i.dueDate ?? '',
    deliveryPeriod: i.deliveryPeriod ?? '',
    currency: i.currency ?? 'EUR',
    netTotal: i.netTotal ?? '',
    vatTotal: i.vatTotal ?? '',
    total: i.total ?? '',
    iban: i.iban ?? '',
    paymentReference: i.paymentReference ?? '',
    poReference: i.poReference ?? '',
    taxTreatment: i.taxTreatment ?? '',
    costCenter: i.costCenter ?? '',
    description: i.description ?? '',
  };
}

/** For an e-invoice only our coding is editable; everything else comes from MER. */
const CODING: (keyof FormState)[] = ['supplierId', 'taxTreatment', 'costCenter', 'description', 'poReference'];

function InvoiceForm({ inv }: { inv: SupplierInvoice }) {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const [form, setForm] = useState<FormState>(toForm(inv));
  useEffect(() => setForm(toForm(inv)), [inv]);
  const suppliers = useQuery({ queryKey: ['suppliers'], queryFn: () => api.get<Supplier[]>('/api/suppliers') });
  const editable = hasRole(...ENTRY_ROLES) && ['draft', 'received'].includes(inv.state);
  const canEdit = (k: keyof FormState) => editable && (inv.source !== 'mer' || CODING.includes(k));
  const save = useMutation({
    mutationFn: () => {
      const body: Record<string, string | null> = {};
      for (const k of Object.keys(form) as (keyof FormState)[]) if (canEdit(k)) body[k] = form[k].trim() === '' ? null : form[k].trim();
      return api.put<SupplierInvoice>(`/api/supplier-invoices/${inv.id}`, body);
    },
    onSuccess: (data) => {
      qc.setQueryData(['supplier-invoice', inv.id], data);
      void qc.invalidateQueries({ queryKey: ['supplier-invoices'] });
    },
  });
  const set = (k: keyof FormState) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const input = (k: keyof FormState, label: string, type = 'text', hint?: string) => (
    <Field label={label} hint={hint}>
      <input type={type} style={inputStyle} value={form[k]} onChange={set(k)} disabled={!canEdit(k)} />
    </Field>
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <form className="card" onSubmit={submit}>
      <h2 style={{ marginTop: 0 }}>{L('Podaci i kodiranje', 'Data and coding')}</h2>
      <Field label={L('Dobavljač *', 'Supplier *')} hint={L('Novog dobavljača dodajte u Dobavljači (IBAN odobrava financije).', 'Add a new supplier under Suppliers (finance approves the IBAN).')}>
        <select style={inputStyle} value={form.supplierId} onChange={set('supplierId')} disabled={!canEdit('supplierId')}>
          <option value="">{L('— odaberite —', '— choose —')}</option>
          {suppliers.data?.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.country}{s.oib ? ' · ' + s.oib : ''})</option>)}
        </select>
      </Field>
      {inv.source === 'mer' && !inv.supplierId && inv.senderName && <p className="small" style={{ color: 'var(--mute)' }}>{L('Pošiljatelj na e-računu: ', 'Sender on the e-invoice: ')}{inv.senderName} · {inv.senderTaxId}</p>}
      <div className="grid g2" style={{ gap: '0 14px', alignItems: 'start' }}>
        {input('number', L('Broj računa dobavljača *', 'Supplier invoice no. *'))}
        {input('deliveryPeriod', L('Datum isporuke / razdoblje', 'Supply date / period'))}
        {input('issueDate', L('Datum računa *', 'Invoice date *'), 'date')}
        {input('dueDate', L('Dospijeće *', 'Due date *'), 'date')}
        {input('currency', L('Valuta *', 'Currency *'))}
        {input('netTotal', L('Osnovica *', 'Net amount *'), 'text', L('npr. 1250.00', 'e.g. 1250.00'))}
        {input('vatTotal', L('PDV na računu *', 'VAT on invoice *'))}
        {input('total', L('Ukupno *', 'Total *'))}
        {input('iban', L('IBAN dobavljača', 'Supplier IBAN'))}
        {input('paymentReference', L('Poziv na broj', 'Payment reference'))}
      </div>
      <Field label={L('Porezni tretman *', 'Tax treatment *')}>
        <select style={inputStyle} value={form.taxTreatment} onChange={set('taxTreatment')} disabled={!canEdit('taxTreatment')}>
          <option value="">{L('— odaberite —', '— choose —')}</option>
          {TREATMENTS.map((t) => <option key={t} value={t}>{treatmentText(t, L)}</option>)}
        </select>
      </Field>
      <div className="grid g2" style={{ gap: '0 14px', alignItems: 'start' }}>
        {input('costCenter', L('Mjesto troška *', 'Cost centre *'))}
        {input('poReference', L('Narudžbenica', 'Purchase order'), 'text', L('Obavezna samo iznad 10.000 €', 'Required only above €10,000'))}
      </div>
      {input('description', L('Opis', 'Description'))}
      <ErrorNote error={save.error} />
      {editable && <button className="btn p" type="submit" disabled={save.isPending}>{L('Spremi', 'Save')}</button>}
    </form>
  );
}

function Documents({ inv }: { inv: SupplierInvoice }) {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const upload = useMutation({
    mutationFn: (file: File) => api.upload<SupplierInvoice>(`/api/supplier-invoices/${inv.id}/documents`, file),
    onSuccess: (data) => qc.setQueryData(['supplier-invoice', inv.id], data),
  });
  const canUpload = inv.source !== 'mer' && hasRole(...ENTRY_ROLES) && ['draft', 'received'].includes(inv.state);
  return (
    <div className="card">
      <h2 style={{ marginTop: 0 }}>{L('Dokument', 'Document')}</h2>
      {inv.documents.length === 0 && <p style={{ color: 'var(--mute)' }}>{L('Još nema dokumenta.', 'No document yet.')}</p>}
      <ul style={{ paddingLeft: 18 }}>
        {inv.documents.map((d) => (
          <li key={d.id}>
            <a href={`/api/supplier-invoices/${inv.id}/documents/${d.id}`} target="_blank" rel="noreferrer">{d.fileName}</a>{' '}
            <span className="small" style={{ color: 'var(--mute)' }}>{Math.ceil(d.sizeBytes / 1024)} KB · {d.createdAt.slice(0, 10)}</span>
          </li>
        ))}
      </ul>
      {canUpload && (
        <Field label={L('Datoteka (PDF, slika ili UBL XML, do 10 MB)', 'File (PDF, image or UBL XML, up to 10 MB)')} hint={L('Iz UBL XML-a popunjavaju se prazna polja.', 'A UBL XML fills in the empty fields.')}>
          <input type="file" accept=".pdf,.png,.jpg,.jpeg,.xml,application/pdf,image/png,image/jpeg,application/xml,text/xml" onChange={(e) => { const file = e.target.files?.[0]; if (file) upload.mutate(file); e.target.value = ''; }} />
        </Field>
      )}
      <ErrorNote error={upload.error} />
    </div>
  );
}

function Lines({ inv }: { inv: SupplierInvoice }) {
  const { L, lang } = useI18n();
  return (
    <div className="card sec">
      <h2 style={{ marginTop: 0 }}>{L('Stavke s e-računa', 'Lines on the e-invoice')}</h2>
      <div className="scroll">
        <table>
          <thead><tr><th>{L('Naziv', 'Name')}</th><th className="r">{L('Količina', 'Qty')}</th><th className="r">{L('Osnovica', 'Net')}</th><th>{L('PDV', 'VAT')}</th><th>KPD</th></tr></thead>
          <tbody>
            {inv.lines.map((l, i) => (
              <tr key={i}><td>{l.name}</td><td className="r">{l.quantity} {l.unitCode}</td><td className="r">{formatDecimal(l.netAmount, lang)}</td><td>{l.vatCategory} {l.vatRate && `${l.vatRate} %`}</td><td>{l.kpd}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Actions({ inv }: { inv: SupplierInvoice }) {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const [mode, setMode] = useState<'none' | 'reject' | 'release' | 'paid'>('none');
  const [text, setText] = useState('');
  const [reasonType, setReasonType] = useState<'N' | 'U' | 'O'>('N');
  const [paidOn, setPaidOn] = useState(today());
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['supplier-invoice', inv.id] });
    void qc.invalidateQueries({ queryKey: ['supplier-invoices'] });
    setMode('none');
    setText('');
  };
  const act = useMutation({
    mutationFn: (a: { path: string; body?: object }) => api.post(`/api/supplier-invoices/${inv.id}/${a.path}`, a.body),
    onSuccess: refresh,
  });
  const open = ['draft', 'received'].includes(inv.state);
  const blocked = inv.checks.some((c) => c.severity === 'block');
  return (
    <div className="card sec">
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {open && hasRole(...ENTRY_ROLES) && <button className="btn p" disabled={blocked || inv.onHold || act.isPending} onClick={() => act.mutate({ path: 'submit', body: {} })}>{L('Pošalji na odobrenje', 'Send for approval')}</button>}
        {open && inv.onHold && hasRole(...REVIEW_ROLES) && <button className="btn" onClick={() => setMode('release')}>{L('Otpusti zadržavanje', 'Release hold')}</button>}
        {open && hasRole(...REVIEW_ROLES) && <button className="btn d" onClick={() => setMode('reject')}>{inv.source === 'mer' ? L('Odbij (razlog ide na MER)', 'Reject (reason sent to MER)') : L('Odbij', 'Reject')}</button>}
        {inv.state === 'approved' && hasRole(...PAYER_ROLES) && <button className="btn p" onClick={() => setMode('paid')}>{L('Označi plaćeno', 'Mark paid')}</button>}
        {inv.rejectionReport === 'failed' && hasRole(...REVIEW_ROLES) && <button className="btn" onClick={() => act.mutate({ path: 'rejection-report/retry' })}>{L('Ponovno pošalji odbijanje na MER', 'Send rejection to MER again')}</button>}
      </div>
      {mode === 'reject' && (
        <form className="sec" onSubmit={(e) => { e.preventDefault(); act.mutate({ path: 'reject', body: { reasonType, reason: text } }); }}>
          <Field label={L('Vrsta razloga', 'Reason type')}>
            <select style={inputStyle} value={reasonType} onChange={(e) => setReasonType(e.target.value as 'N' | 'U' | 'O')}>
              {(['N', 'U', 'O'] as const).map((t) => <option key={t} value={t}>{reasonTypeText(t, L)}</option>)}
            </select>
          </Field>
          <Field label={L('Razlog (vidi ga dobavljač i Porezna uprava)', 'Reason (the supplier and the Tax Administration see it)')}><input style={inputStyle} value={text} onChange={(e) => setText(e.target.value)} required minLength={3} /></Field>
          <button className="btn d" type="submit" disabled={act.isPending}>{L('Odbij račun', 'Reject invoice')}</button>
        </form>
      )}
      {mode === 'release' && (
        <form className="sec" onSubmit={(e) => { e.preventDefault(); act.mutate({ path: 'release-hold', body: { note: text } }); }}>
          <Field label={L('Kako ste provjerili?', 'How did you check?')} hint={L('npr. „Nazvao Anu Horvat na broj iz ugovora, IBAN potvrđen”', 'e.g. "Called Ana Horvat on the number in the contract, IBAN confirmed"')}><input style={inputStyle} value={text} onChange={(e) => setText(e.target.value)} required minLength={10} /></Field>
          <button className="btn p" type="submit" disabled={act.isPending}>{L('Otpusti', 'Release')}</button>
        </form>
      )}
      {mode === 'paid' && (
        <form className="sec" onSubmit={(e) => { e.preventDefault(); act.mutate({ path: 'paid', body: { paidOn, reference: text || null } }); }}>
          <div className="grid g2" style={{ gap: '0 14px', alignItems: 'start' }}>
            <Field label={L('Datum plaćanja', 'Paid on')}><input type="date" style={inputStyle} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} required /></Field>
            <Field label={L('Referenca plaćanja', 'Payment reference')}><input style={inputStyle} value={text} onChange={(e) => setText(e.target.value)} /></Field>
          </div>
          <button className="btn p" type="submit" disabled={act.isPending}>{L('Označi plaćeno', 'Mark paid')}</button>
        </form>
      )}
      <ErrorNote error={act.error} />
    </div>
  );
}
