import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { AuditHistory } from '../../components/AuditHistory';
import { ErrorNote } from '../../components/ErrorNote';
import { formatDecimal } from '../../components/format';
import { useI18n } from '../../i18n/i18n';
import { kindText, runStatusText, type Problem, type RunView } from './types';

const STEPS: [string, string][] = [['Priprema', 'Prepare'], ['Pregled', 'Preview'], ['Odobrenje', 'Approve'], ['Izdavanje', 'Finalize'], ['Dostava', 'Deliver'], ['Praćenje', 'Track']];

/** One run: the checks that block finalization, and the preview invoices. */
export function RunPage() {
  const { id = '' } = useParams();
  const { L, lang } = useI18n();
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['run', id], queryFn: () => api.get<RunView>(`/api/invoice-runs/${id}`) });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['run', id] }); void qc.invalidateQueries({ queryKey: ['runs'] }); };
  const recalc = useMutation({ mutationFn: () => api.post(`/api/invoice-runs/${id}/recalculate`, {}), onSuccess: refresh });
  const cancel = useMutation({ mutationFn: () => api.post(`/api/invoice-runs/${id}/cancel`, {}), onSuccess: refresh });
  const [reason, setReason] = useState('');
  const submit = useMutation({ mutationFn: () => api.post(`/api/invoice-runs/${id}/approval-requests`, { reason }), onSuccess: () => { refresh(); void qc.invalidateQueries({ queryKey: ['approvals'] }); } });
  if (q.error) return <ErrorNote error={q.error} />;
  const r = q.data;
  if (!r) return null;
  const invoices = r.invoices ?? [];
  const sum = (field: 'lineNetTotal' | 'taxTotal') => totalByCurrency(invoices.map((i) => [i.currency, i[field]]));
  const current = { calculated: 1, pending_approval: 2, finalized: 4, cancelled: -1 }[r.status];
  const problems = uniqueProblems(invoices);
  const canRun = hasRole('billing_admin', 'billing_operator', 'org_owner') && r.status === 'calculated';

  return (
    <>
      <p><Link to="/runs">← {L('Obračuni', 'Invoice runs')}</Link></p>
      <div className="head">
        <div>
          <h1>{L('Obračun', 'Run')} {r.billingMonth}</h1>
          <p>{L('Datum računa', 'Invoice date')} {r.invoiceDate} · {runStatusText(r.status, L)} · {L('izračunato', 'calculated')} {new Date(r.calculatedAt).toLocaleString(lang)}</p>
        </div>
        {canRun && (
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn" onClick={() => recalc.mutate()} disabled={recalc.isPending}>{L('Ponovno izračunaj', 'Recalculate')}</button>
            <button className="btn" onClick={() => cancel.mutate()}>{L('Otkaži obračun', 'Cancel run')}</button>
          </div>
        )}
      </div>
      <ErrorNote error={recalc.error ?? cancel.error ?? submit.error} />
      {r.status === 'pending_approval' && (
        <div className="note info">{L('Čeka odobrenje druge osobe. Odobrenjem se svi računi izdaju odjednom.', 'Waiting for a second person to approve. Approval issues every invoice at once.')} <Link to="/approvals">{L('Odobrenja', 'Approvals')}</Link></div>
      )}
      {r.status === 'finalized' && <div className="note ok">{L('Računi su izdani i zaključani.', 'The invoices are issued and locked.')} <Link to="/invoices">{L('Računi', 'Invoices')}</Link></div>}
      {canRun && r.blocking === 0 && invoices.length > 0 && (
        <form className="card soft sec" onSubmit={(e) => { e.preventDefault(); submit.mutate(); }}>
          <h3>{L('Pošalji na odobrenje', 'Submit for approval')}</h3>
          <p style={{ color: 'var(--mute)' }}>{L('Nakon odobrenja svaki račun dobiva sljedeći broj (bez praznina) i poziv na broj, a sadržaj se zaključava.', 'On approval each invoice gets the next number (no gaps) and payment reference, and its content is locked.')}</p>
          <div style={{ display: 'flex', gap: 8 }}>
            <input style={{ flex: 1, padding: '8px 10px', border: '1px solid var(--line)', borderRadius: 7, font: 'inherit' }} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} placeholder={L('Napomena za odobravatelja', 'Note for the approver')} />
            <button className="btn p" type="submit">{L('Pošalji na odobrenje', 'Submit for approval')}</button>
          </div>
        </form>
      )}
      <div className="steps">
        {STEPS.map(([hr, en], i) => <div key={en} className={i < current ? 'done' : i === current ? 'cur' : ''}><b>{i + 1}</b>{L(hr, en)}</div>)}
      </div>
      <div className="grid g4">
        <div className="card kpi"><div className="l">{L('Računa', 'Invoices')}</div><div className="v">{invoices.length}</div><div className="m">{new Set(invoices.map((i) => i.customerId)).size} {L('kupaca', 'customers')}</div></div>
        <div className="card kpi"><div className="l">{L('Neto', 'Net')}</div><div className="v">{sum('lineNetTotal').map(([c, v]) => `${formatDecimal(v, lang)} ${c}`).join(' · ') || '—'}</div><div className="m" /></div>
        <div className="card kpi"><div className="l">{L('PDV', 'VAT')}</div><div className="v">{sum('taxTotal').map(([c, v]) => `${formatDecimal(v, lang)} ${c}`).join(' · ') || '—'}</div><div className="m" /></div>
        <div className="card kpi"><div className="l">{L('Blokade', 'Blockers')}</div><div className="v">{r.blocking}</div><div className="m">+ {r.warnings} {L('upozorenja', 'warnings')}</div></div>
      </div>

      <div className="sec">
        <h2>{L('Provjere prije izdavanja', 'Checks before finalization')}</h2>
        {problems.length === 0 ? (
          <div className="note ok">{L('Nema blokada ni upozorenja.', 'No blockers or warnings.')}</div>
        ) : (
          <div className="scroll">
            <table>
              <thead><tr><th>{L('Razina', 'Severity')}</th><th>{L('Kupac', 'Customer')}</th><th>{L('Poruka', 'Message')}</th></tr></thead>
              <tbody>
                {problems.map((p, i) => (
                  <tr key={i}>
                    <td><span className={`pill ${p.severity === 'block' ? 'bad' : 'warn'}`}>{p.severity === 'block' ? L('blokada', 'blocker') : L('upozorenje', 'warning')}</span></td>
                    <td><Link to={`/customers/${p.customerId}`}>{p.customerName}</Link></td>
                    <td>{p.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p style={{ color: 'var(--mute)' }}>{L('Ispravite izvor (kupca, ugovor, katalog, porezna pravila) i ponovno izračunajte.', 'Fix the source (customer, contract, catalogue, tax rules) and recalculate.')}</p>
      </div>

      <div className="sec">
        <h2>{L('Računi u obračunu', 'Invoices in the run')}</h2>
        <div className="scroll">
          <table>
            <thead><tr><th>{L('Kupac', 'Customer')}</th><th>{L('Ugovor', 'Contract')}</th><th>{L('Račun grupe', 'Group invoice')}</th><th className="r">{L('Neto', 'Net')}</th><th className="r">{L('PDV', 'VAT')}</th><th className="r">{L('Ukupno', 'Total')}</th><th /></tr></thead>
            <tbody>
              {invoices.map((i) => (
                <tr key={i.id}>
                  <td><Link to={`/invoices/${i.id}`}>{i.customerName}</Link>{i.number && <> · <strong>{i.number}</strong></>}</td><td>{i.contractNumber}</td><td>{kindText(i.kind, L)}</td>
                  <td className="r">{formatDecimal(i.lineNetTotal, lang)}</td><td className="r">{formatDecimal(i.taxTotal, lang)}</td><td className="r">{formatDecimal(i.grandTotal, lang)} {i.currency}</td>
                  <td>{i.status === 'issued' ? <span className="pill ok">{L('izdano', 'issued')}</span> : i.problems.some((p) => p.severity === 'block') ? <span className="pill bad">{L('blokirano', 'blocked')}</span> : <span className="pill">{L('pregled', 'preview')}</span>}</td>
                </tr>
              ))}
              {invoices.length === 0 && <tr><td colSpan={7}>{L('Nema ničega za naplatu u ovom mjesecu.', 'Nothing to bill this month.')}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <h2>{L('Povijest', 'History')}</h2>
      <AuditHistory entityType="invoice_run" entityId={r.id} />
    </>
  );
}

/** A split group stores shared problems on both invoices; show each once. */
function uniqueProblems(invoices: NonNullable<RunView['invoices']>): (Problem & { customerId: string; customerName: string })[] {
  const seen = new Set<string>();
  const out = [];
  for (const i of invoices) {
    for (const p of i.problems) {
      const key = `${i.groupId}|${p.code}|${p.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ ...p, customerId: i.customerId, customerName: i.customerName });
    }
  }
  return out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'block' ? -1 : 1));
}

/** Adds decimal strings per currency using integer cents, so no float rounding creeps in. */
function totalByCurrency(values: [string, string][]): [string, string][] {
  const cents = new Map<string, bigint>();
  for (const [currency, amount] of values) {
    const negative = amount.startsWith('-');
    const [int = '0', frac = ''] = amount.replace('-', '').split('.');
    const c = BigInt(int) * 100n + BigInt((frac + '00').slice(0, 2));
    cents.set(currency, (cents.get(currency) ?? 0n) + (negative ? -c : c));
  }
  return [...cents.entries()].map(([c, v]) => {
    const abs = v < 0n ? -v : v;
    return [c, `${v < 0n ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`];
  });
}
