import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { ErrorNote } from '../../components/ErrorNote';
import { Field, inputStyle } from '../../components/Field';
import { StatusPill } from '../../components/StatusPill';
import { useI18n } from '../../i18n/i18n';
import { runStatusText, type RunView } from './types';

/** Invoice runs: one per billing month (spec §4.4: prepare → preview → approve → finalize). */
export function RunsPage() {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const navigate = useNavigate();
  const list = useQuery({ queryKey: ['runs'], queryFn: () => api.get<RunView[]>('/api/invoice-runs') });
  const thisMonth = new Date().toISOString().slice(0, 7);
  const [f, setF] = useState({ billingMonth: thisMonth, invoiceDate: new Date().toISOString().slice(0, 10) });
  const create = useMutation({ mutationFn: () => api.post<RunView>('/api/invoice-runs', f), onSuccess: (r) => void navigate(`/runs/${r.id}`) });

  return (
    <>
      <div className="head">
        <div>
          <h1>{L('Obračuni', 'Invoice runs')}</h1>
          <p>{L('Priprema → pregled → odobrenje → izdavanje → dostava. Generirane linije ne mogu se ručno mijenjati.', 'Prepare → preview → approve → finalize → deliver. Generated lines cannot be edited by hand.')}</p>
        </div>
      </div>
      <ErrorNote error={list.error} />
      <div className="scroll">
        <table>
          <thead><tr><th>{L('Razdoblje', 'Period')}</th><th>{L('Datum računa', 'Invoice date')}</th><th className="r">{L('Blokade', 'Blockers')}</th><th className="r">{L('Upozorenja', 'Warnings')}</th><th>Status</th></tr></thead>
          <tbody>
            {list.data?.map((r) => (
              <tr key={r.id}>
                <td><Link to={`/runs/${r.id}`}>{r.billingMonth}</Link></td><td>{r.invoiceDate}</td>
                <td className="r">{r.blocking ? <span className="pill bad">{r.blocking}</span> : '0'}</td><td className="r">{r.warnings}</td>
                <td><StatusPill status={r.status === 'calculated' ? 'pending' : r.status === 'finalized' ? 'approved' : r.status} label={runStatusText(r.status, L)} /></td>
              </tr>
            ))}
            {list.data?.length === 0 && <tr><td colSpan={5}>{L('Još nema obračuna.', 'No runs yet.')}</td></tr>}
          </tbody>
        </table>
      </div>
      {hasRole('billing_admin', 'billing_operator', 'org_owner') && (
        <form className="card soft sec" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <h3>{L('Novi obračun', 'New run')}</h3>
          <ErrorNote error={create.error} />
          <div className="grid g3">
            <Field label={L('Mjesec naplate', 'Billing month')}><input type="month" style={inputStyle} value={f.billingMonth} onChange={(e) => setF({ ...f, billingMonth: e.target.value })} required /></Field>
            <Field label={L('Datum računa', 'Invoice date')} hint={L('Ujedno datum porezne obveze (pretpostavka)', 'Also used as the tax point (assumption)')}>
              <input type="date" style={inputStyle} value={f.invoiceDate} onChange={(e) => setF({ ...f, invoiceDate: e.target.value })} required />
            </Field>
          </div>
          <button className="btn p" type="submit" disabled={create.isPending}>{create.isPending ? L('Računam…', 'Calculating…') : L('Izračunaj', 'Calculate')}</button>
        </form>
      )}
    </>
  );
}
