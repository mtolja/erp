import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { ErrorNote } from '../../components/ErrorNote';
import { Field, inputStyle } from '../../components/Field';
import { useI18n } from '../../i18n/i18n';
import type { SellerBankAccount } from '../customers/types';
import { NumberingSettings } from './NumberingSettings';

/** Settings: our receiving bank accounts (more settings arrive with later modules). */
export function SettingsPage() {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['bank-accounts'], queryFn: () => api.get<SellerBankAccount[]>('/api/bank-accounts') });
  const [f, setF] = useState({ bank: 'PBZ', iban: '', label: '', reason: '' });
  const request = useMutation({ mutationFn: () => api.post('/api/bank-accounts/requests', f), onSuccess: () => void qc.invalidateQueries({ queryKey: ['approvals'] }) });

  return (
    <>
      <div className="head"><div><h1>{L('Postavke', 'Settings')}</h1></div></div>
      <h2>{L('Naši računi za uplate', 'Our receiving bank accounts')}</h2>
      <p style={{ color: 'var(--mute)' }}>{L('Samo PBZ i Erste. Svaku promjenu odobrava druga osoba.', 'PBZ and Erste only. Every change is approved by a second person.')}</p>
      <ErrorNote error={list.error} />
      <div className="scroll">
        <table>
          <thead><tr><th>{L('Banka', 'Bank')}</th><th>IBAN</th><th>BIC</th><th>{L('Valuta', 'Currency')}</th><th>{L('Oznaka', 'Label')}</th><th>{L('Kupaca', 'Customers')}</th><th>Status</th></tr></thead>
          <tbody>
            {list.data?.map((a) => <tr key={a.id}><td>{a.bankName}</td><td><code>{a.iban}</code></td><td>{a.bic}</td><td>{a.currency}</td><td>{a.label}</td><td className="r">{a.customersAssigned}</td><td>{a.status}</td></tr>)}
            {list.data?.length === 0 && <tr><td colSpan={7}>{L('Još nema računa.', 'No accounts yet.')}</td></tr>}
          </tbody>
        </table>
      </div>
      {hasRole('org_owner', 'finance_approver', 'treasury') && (
        <form className="card soft sec" onSubmit={(e) => { e.preventDefault(); request.mutate(); }}>
          <h3>{L('Dodaj račun (na odobrenje)', 'Add account (for approval)')}</h3>
          <ErrorNote error={request.error} />
          {request.isSuccess && <div className="note ok">{L('Poslano na odobrenje.', 'Sent for approval.')}</div>}
          <div className="grid g3">
            <Field label={L('Banka', 'Bank')}><select style={inputStyle} value={f.bank} onChange={(e) => setF({ ...f, bank: e.target.value })}><option value="PBZ">PBZ</option><option value="ERSTE">Erste</option></select></Field>
            <Field label="IBAN"><input style={inputStyle} value={f.iban} onChange={(e) => setF({ ...f, iban: e.target.value })} required /></Field>
            <Field label={L('Oznaka', 'Label')}><input style={inputStyle} value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} required /></Field>
            <Field label={L('Razlog', 'Reason')}><input style={inputStyle} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} required minLength={3} /></Field>
          </div>
          <button className="btn p" type="submit">{L('Pošalji na odobrenje', 'Send for approval')}</button>
        </form>
      )}
      <NumberingSettings />
    </>
  );
}
