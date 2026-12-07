import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { ErrorNote } from '../../components/ErrorNote';
import { Field, inputStyle } from '../../components/Field';
import { useI18n } from '../../i18n/i18n';
import { SUPPLIER_EDITOR_ROLES, type Supplier } from './types';

const EMPTY = { name: '', country: 'HR', oib: '', vatId: '', taxId: '', street: '', postalCode: '', city: '', emailDomains: '', paymentTermsDays: '30', defaultCostCenter: '' };
type Form = typeof EMPTY;

/**
 * Suppliers (Dobavljači). Master data is edited directly; bank details are added only by a request
 * a finance approver approves, with a note on how the IBAN was verified (gap review C5).
 */
export function SuppliersPage() {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const [selected, setSelected] = useState<string | 'new' | null>(null);
  const q = useQuery({ queryKey: ['suppliers'], queryFn: () => api.get<Supplier[]>('/api/suppliers') });
  const current = q.data?.find((s) => s.id === selected);
  return (
    <>
      <div className="head">
        <div>
          <h1>{L('Dobavljači', 'Suppliers')}</h1>
          <p>{L('Matični podaci dobavljača. Novi ili promijenjeni IBAN vrijedi tek kad ga odobri financijski odobravatelj.', 'Supplier master data. A new or changed IBAN takes effect only after a finance approver approves it.')}</p>
        </div>
        {hasRole(...SUPPLIER_EDITOR_ROLES) && <button className="btn p" onClick={() => setSelected('new')}>+ {L('Novi dobavljač', 'New supplier')}</button>}
      </div>
      <ErrorNote error={q.error} />
      <div className="grid g2">
        <div className="scroll" style={{ alignSelf: 'start' }}>
          <table>
            <thead><tr><th>{L('Naziv', 'Name')}</th><th>{L('Država', 'Country')}</th><th>OIB / {L('PDV ID', 'VAT ID')}</th><th>IBAN</th></tr></thead>
            <tbody>
              {q.data?.map((s) => (
                <tr key={s.id} className="click" onClick={() => setSelected(s.id)} aria-selected={selected === s.id}>
                  <td>{s.name} {s.status === 'blocked' && <span className="pill bad">{L('blokiran', 'blocked')}</span>}</td>
                  <td>{s.country}</td>
                  <td>{s.oib ?? s.vatId ?? s.taxId ?? '—'}</td>
                  <td>{s.bankAccounts.filter((b) => !b.endedAt).length ? <span className="pill ok">{L('odobren', 'approved')}</span> : s.pendingBankChange ? <span className="pill warn">{L('na odobrenju', 'in approval')}</span> : <span className="pill">{L('nema', 'none')}</span>}</td>
                </tr>
              ))}
              {q.data?.length === 0 && <tr><td colSpan={4} style={{ color: 'var(--mute)' }}>{L('Još nema dobavljača.', 'No suppliers yet.')}</td></tr>}
            </tbody>
          </table>
        </div>
        <div>
          {selected === 'new' && <SupplierForm key="new" onSaved={(s) => setSelected(s.id)} />}
          {current && (
            <>
              <SupplierForm key={current.id} supplier={current} onSaved={() => undefined} />
              <BankAccounts supplier={current} />
            </>
          )}
        </div>
      </div>
    </>
  );
}

function toForm(s?: Supplier): Form {
  if (!s) return EMPTY;
  return { name: s.name, country: s.country, oib: s.oib ?? '', vatId: s.vatId ?? '', taxId: s.taxId ?? '', street: s.street ?? '', postalCode: s.postalCode ?? '', city: s.city ?? '', emailDomains: s.emailDomains.join(', '), paymentTermsDays: String(s.paymentTermsDays), defaultCostCenter: s.defaultCostCenter ?? '' };
}

function SupplierForm({ supplier, onSaved }: { supplier?: Supplier; onSaved: (s: Supplier) => void }) {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const [form, setForm] = useState<Form>(toForm(supplier));
  const [status, setStatus] = useState<'active' | 'blocked'>(supplier?.status ?? 'active');
  const editable = hasRole(...SUPPLIER_EDITOR_ROLES);
  const save = useMutation({
    mutationFn: () => {
      const n = (v: string) => (v.trim() === '' ? null : v.trim());
      const body = { name: form.name.trim(), country: form.country.trim().toUpperCase(), oib: n(form.oib), vatId: n(form.vatId), taxId: n(form.taxId), street: n(form.street), postalCode: n(form.postalCode), city: n(form.city), emailDomains: form.emailDomains.split(/[,\s]+/).filter(Boolean), paymentTermsDays: Number(form.paymentTermsDays), defaultCostCenter: n(form.defaultCostCenter) };
      return supplier ? api.put<Supplier>(`/api/suppliers/${supplier.id}`, { ...body, status }) : api.post<Supplier>('/api/suppliers', body);
    },
    onSuccess: (s) => {
      void qc.invalidateQueries({ queryKey: ['suppliers'] });
      onSaved(s);
    },
  });
  const input = (k: keyof Form, label: string, hint?: string) => (
    <Field label={label} hint={hint}><input style={inputStyle} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} disabled={!editable} /></Field>
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <form className="card" onSubmit={submit}>
      <h2 style={{ marginTop: 0 }}>{supplier ? supplier.name : L('Novi dobavljač', 'New supplier')}</h2>
      {input('name', L('Naziv *', 'Name *'))}
      <div className="grid g2" style={{ gap: '0 14px', alignItems: 'start' }}>
        {input('country', L('Država (2 slova) *', 'Country (2 letters) *'))}
        {input('oib', 'OIB', L('Za hrvatske dobavljače; e-računi se po njemu povezuju', 'For Croatian suppliers; e-invoices are matched by it'))}
        {input('vatId', L('PDV ID', 'VAT ID'))}
        {input('taxId', L('Porezni broj (izvan EU)', 'Tax number (non-EU)'))}
        {input('street', L('Ulica', 'Street'))}
        {input('city', L('Grad', 'City'))}
        {input('postalCode', L('Poštanski broj', 'Postal code'))}
        {input('paymentTermsDays', L('Rok plaćanja (dana)', 'Payment terms (days)'))}
        {input('defaultCostCenter', L('Zadano mjesto troška', 'Default cost centre'))}
        {input('emailDomains', L('Domene e-pošte', 'Email domains'), L('Odakle smiju stizati računi e-poštom, npr. dobavljac.hr', 'Where emailed invoices may come from, e.g. supplier.hr'))}
      </div>
      {supplier && (
        <Field label={L('Status', 'Status')}>
          <select style={inputStyle} value={status} onChange={(e) => setStatus(e.target.value as 'active' | 'blocked')} disabled={!editable}>
            <option value="active">{L('Aktivan', 'Active')}</option>
            <option value="blocked">{L('Blokiran (računi se ne mogu odobriti)', 'Blocked (invoices cannot be approved)')}</option>
          </select>
        </Field>
      )}
      <ErrorNote error={save.error} />
      {editable && <button className="btn p" type="submit" disabled={save.isPending}>{L('Spremi', 'Save')}</button>}
    </form>
  );
}

function BankAccounts({ supplier }: { supplier: Supplier }) {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const [iban, setIban] = useState('');
  const [verification, setVerification] = useState('');
  const [replace, setReplace] = useState(true);
  const request = useMutation({
    mutationFn: () => api.post(`/api/suppliers/${supplier.id}/bank-accounts`, { iban, verification, replaceExisting: replace, reason: `IBAN ${supplier.name}` }),
    onSuccess: () => {
      setIban('');
      setVerification('');
      void qc.invalidateQueries({ queryKey: ['suppliers'] });
    },
  });
  return (
    <div className="card sec">
      <h2 style={{ marginTop: 0 }}>{L('Bankovni računi', 'Bank accounts')}</h2>
      <ul style={{ paddingLeft: 18 }}>
        {supplier.bankAccounts.map((b) => (
          <li key={b.id} style={{ marginBottom: 4 }}>
            <code>{b.iban}</code> {b.endedAt ? <span className="pill">{L('završen', 'ended')} {b.endedAt.slice(0, 10)}</span> : <span className="pill ok">{L('odobren', 'approved')}</span>}
            <div className="small" style={{ color: 'var(--mute)' }}>{b.verification}</div>
          </li>
        ))}
        {supplier.bankAccounts.length === 0 && <li style={{ color: 'var(--mute)' }}>{L('Nema odobrenog računa', 'No approved account')}</li>}
      </ul>
      {supplier.pendingBankChange && <div className="note warn">{L('Na odobrenju: ', 'In approval: ')}<code>{supplier.pendingBankChange.iban}</code></div>}
      {hasRole(...SUPPLIER_EDITOR_ROLES) && !supplier.pendingBankChange && (
        <form onSubmit={(e) => { e.preventDefault(); request.mutate(); }}>
          <Field label="IBAN"><input style={inputStyle} value={iban} onChange={(e) => setIban(e.target.value)} required /></Field>
          <Field label={L('Kako je IBAN provjeren? *', 'How was the IBAN verified? *')} hint={L('Poziv poznatoj osobi na broj iz ugovora, ne na broj s računa ili iz e-pošte.', 'A call to a known contact on the number from the contract, not one from the invoice or email.')}>
            <input style={inputStyle} value={verification} onChange={(e) => setVerification(e.target.value)} required minLength={10} />
          </Field>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 10 }}><input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} style={{ width: 'auto', minHeight: 0 }} /> {L('Zamjenjuje postojeći račun', 'Replaces the existing account')}</label>
          <button className="btn" type="submit" disabled={request.isPending}>{L('Pošalji na odobrenje', 'Send for approval')}</button>
        </form>
      )}
      <ErrorNote error={request.error} />
    </div>
  );
}
