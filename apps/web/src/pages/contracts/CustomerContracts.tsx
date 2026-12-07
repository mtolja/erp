import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { ErrorNote } from '../../components/ErrorNote';
import { Field, inputStyle } from '../../components/Field';
import { StatusPill } from '../../components/StatusPill';
import { useI18n } from '../../i18n/i18n';
import type { CustomerDetail } from '../customers/types';
import type { ContractView } from './types';

/** The Contracts tab of a customer: the list, and a form that creates a draft and opens it. */
export function CustomerContracts({ c }: { c: CustomerDetail }) {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const navigate = useNavigate();
  const list = useQuery({ queryKey: ['contracts', c.id], queryFn: () => api.get<ContractView[]>(`/api/contracts?customerId=${c.id}`) });
  const [f, setF] = useState({ number: '', billingAccountId: c.billingAccounts[0]?.id ?? '', startDate: '', billingFrequency: 'month', poNumber: '' });
  const create = useMutation({
    mutationFn: () => api.post<ContractView>('/api/contracts', { ...f, customerId: c.id, currency: c.currency, poNumber: f.poNumber || null }),
    onSuccess: (r) => void navigate(`/contracts/${r.id}`),
  });

  return (
    <>
      <ErrorNote error={list.error} />
      <div className="scroll">
        <table>
          <thead><tr><th>{L('Ugovor', 'Contract')}</th><th>{L('Račun za naplatu', 'Billing account')}</th><th>{L('Od', 'From')}</th><th>{L('Do', 'To')}</th><th>{L('Naplata', 'Billing')}</th><th>{L('Narudžbenica', 'PO')}</th><th>Status</th></tr></thead>
          <tbody>
            {list.data?.map((k) => (
              <tr key={k.id}>
                <td><Link to={`/contracts/${k.id}`}>{k.number}</Link></td><td>{k.billingAccountCode}</td><td>{k.startDate}</td><td>{k.endDate ?? '—'}</td>
                <td>{frequencyText(k.billingFrequency, L)}</td><td>{k.poNumber ?? '—'}</td><td><StatusPill status={k.status} /></td>
              </tr>
            ))}
            {list.data?.length === 0 && <tr><td colSpan={7}>{L('Još nema ugovora.', 'No contracts yet.')}</td></tr>}
          </tbody>
        </table>
      </div>
      {hasRole('billing_admin', 'billing_operator', 'org_owner') && (
        <form className="card soft sec" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <h3>{L('Novi ugovor (nacrt)', 'New contract (draft)')}</h3>
          <ErrorNote error={create.error} />
          <div className="grid g3">
            <Field label={L('Broj ugovora', 'Contract number')} hint={L('Kako je dogovoreno s kupcem; ispisuje se na računu', 'As agreed with the customer; printed on the invoice')}>
              <input style={inputStyle} value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} required />
            </Field>
            <Field label={L('Račun za naplatu', 'Billing account')}>
              <select style={inputStyle} value={f.billingAccountId} onChange={(e) => setF({ ...f, billingAccountId: e.target.value })}>
                {c.billingAccounts.filter((b) => b.status === 'active').map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}
              </select>
            </Field>
            <Field label={L('Početak', 'Start date')}><input type="date" style={inputStyle} value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} required /></Field>
            <Field label={L('Učestalost naplate', 'Billing frequency')}>
              <select style={inputStyle} value={f.billingFrequency} onChange={(e) => setF({ ...f, billingFrequency: e.target.value })}>
                {(['month', 'quarter', 'year'] as const).map((v) => <option key={v} value={v}>{frequencyText(v, L)}</option>)}
              </select>
            </Field>
            <Field label={L('Narudžbenica kupca (neobavezno)', 'Customer PO (optional)')}><input style={inputStyle} value={f.poNumber} onChange={(e) => setF({ ...f, poNumber: e.target.value })} /></Field>
          </div>
          <button className="btn p" type="submit">{L('Izradi nacrt', 'Create draft')}</button>
        </form>
      )}
    </>
  );
}

export function frequencyText(v: string, L: (hr: string, en: string) => string): string {
  return { month: L('mjesečno', 'monthly'), quarter: L('tromjesečno', 'quarterly'), year: L('godišnje', 'yearly') }[v] ?? v;
}
