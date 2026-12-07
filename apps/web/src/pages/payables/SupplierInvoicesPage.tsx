import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { ErrorNote } from '../../components/ErrorNote';
import { formatDecimal } from '../../components/format';
import { useI18n } from '../../i18n/i18n';
import { ENTRY_ROLES, STATE_TONE, stateText, type SupplierInvoice, type SupplierInvoiceState } from './types';

type Filter = 'todo' | SupplierInvoiceState | 'all';

/**
 * Ulazni računi (spec §4.5.2, phase 1C): e-invoices arrive from the MER inbox every 15 minutes;
 * invoices from elsewhere are entered by designated staff. Each goes through checks, a hold if
 * something needs verifying, and approval by a second person.
 */
export function SupplierInvoicesPage() {
  const { L, lang } = useI18n();
  const { hasRole } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<Filter>('todo');
  const q = useQuery({ queryKey: ['supplier-invoices'], queryFn: () => api.get<SupplierInvoice[]>('/api/supplier-invoices') });
  const create = useMutation({
    mutationFn: () => api.post<SupplierInvoice>('/api/supplier-invoices', {}),
    onSuccess: (inv) => navigate(`/ap/${inv.id}`),
  });
  const poll = useMutation({
    mutationFn: () => api.post('/api/supplier-invoices/mer-inbox/poll'),
    // The worker reads the inbox within a few seconds; refresh after that.
    onSuccess: () => setTimeout(() => qc.invalidateQueries({ queryKey: ['supplier-invoices'] }), 4000),
  });
  const all = q.data ?? [];
  const rows = all.filter((i) => (filter === 'all' ? true : filter === 'todo' ? ['draft', 'received'].includes(i.state) : i.state === filter));
  const count = (pred: (i: SupplierInvoice) => boolean) => all.filter(pred).length;
  const f = (v: string | null) => (v === null ? '—' : formatDecimal(v, lang));

  return (
    <>
      <div className="head">
        <div>
          <h1>{L('Ulazni računi', 'Supplier invoices')}</h1>
          <p>{L('e-Računi stižu iz MER-a svakih 15 minuta; ostale račune unose ovlašteni djelatnici. Svaki račun odobrava druga osoba.', 'e-Invoices arrive from MER every 15 minutes; others are entered by designated staff. A second person approves every invoice.')}</p>
        </div>
        {hasRole(...ENTRY_ROLES) && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn" onClick={() => poll.mutate()} disabled={poll.isPending}>{poll.isSuccess ? L('MER se čita…', 'Reading MER…') : L('Pročitaj MER sada', 'Read MER now')}</button>
            <button className="btn p" onClick={() => create.mutate()} disabled={create.isPending}>+ {L('Unesi račun izvan MER-a', 'Add invoice not from MER')}</button>
          </div>
        )}
      </div>
      <ErrorNote error={q.error ?? create.error ?? poll.error} />
      <div className="grid g4">
        <Kpi label={L('Za obradu', 'To review')} value={count((i) => ['draft', 'received'].includes(i.state))} />
        <Kpi label={L('Zadržano', 'On hold')} value={count((i) => i.onHold)} bad />
        <Kpi label={L('Na odobrenju', 'In approval')} value={count((i) => i.state === 'in_approval')} />
        <Kpi label={L('Za plaćanje', 'To pay')} value={count((i) => i.state === 'approved')} />
      </div>
      <div className="tabs" role="tablist">
        {(['todo', 'in_approval', 'approved', 'paid', 'rejected', 'all'] as Filter[]).map((t) => (
          <button key={t} role="tab" aria-selected={filter === t} className={filter === t ? 'on' : ''} onClick={() => setFilter(t)}>
            {t === 'todo' ? L('Za obradu', 'To review') : t === 'all' ? L('Svi', 'All') : stateText(t, L)}
          </button>
        ))}
      </div>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>{L('Dobavljač', 'Supplier')}</th>
              <th>{L('Broj', 'Number')}</th>
              <th>{L('Izvor', 'Source')}</th>
              <th>{L('Zaprimljeno', 'Received')}</th>
              <th>{L('Dospijeće', 'Due')}</th>
              <th className="r">{L('Ukupno', 'Total')}</th>
              <th>{L('Provjere', 'Checks')}</th>
              <th>{L('Status', 'Status')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((i) => (
              <tr key={i.id} className="click" onClick={() => navigate(`/ap/${i.id}`)}>
                <td><Link to={`/ap/${i.id}`} onClick={(e) => e.stopPropagation()}>{i.supplierName ?? i.senderName ?? L('(dobavljač nije odabran)', '(no supplier yet)')}</Link></td>
                <td>{i.number ?? '—'}{i.documentType === 'credit_note' && <span className="pill" style={{ marginLeft: 6 }}>{L('odobrenje', 'credit note')}</span>}</td>
                <td>{i.source === 'mer' ? 'MER' : i.source === 'email' ? L('E-pošta', 'Email') : L('Učitano', 'Upload')}</td>
                <td>{i.receivedAt.slice(0, 10)}</td>
                <td>{i.dueDate ?? '—'}</td>
                <td className="r">{f(i.total)} {i.currency ?? ''}</td>
                <td><ChecksSummary inv={i} /></td>
                <td><span className={`pill ${STATE_TONE[i.state]}`}>{stateText(i.state, L)}</span></td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={8} style={{ color: 'var(--mute)' }}>{q.isLoading ? L('Učitavanje…', 'Loading…') : L('Nema računa u ovom prikazu.', 'No invoices in this view.')}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}

function ChecksSummary({ inv }: { inv: SupplierInvoice }) {
  const { L } = useI18n();
  if (!['draft', 'received'].includes(inv.state)) return null;
  const blocks = inv.checks.filter((c) => c.severity === 'block').length;
  if (blocks) return <span className="pill bad">{blocks} {L('za ispraviti', 'to fix')}</span>;
  if (inv.onHold) return <span className="pill bad">{L('zadržano', 'on hold')}</span>;
  return <span className="pill ok">{L('spremno', 'ready')}</span>;
}

function Kpi({ label, value, bad }: { label: string; value: number; bad?: boolean }) {
  return (
    <div className="card kpi">
      <div className="l">{label}</div>
      <div className="v" style={bad && value ? { color: 'var(--bad)' } : undefined}>{value}</div>
    </div>
  );
}
