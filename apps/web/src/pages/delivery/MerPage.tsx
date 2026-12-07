import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { ErrorNote } from '../../components/ErrorNote';
import { inputStyle } from '../../components/Field';
import { formatDecimal } from '../../components/format';
import { useI18n } from '../../i18n/i18n';

export type MerState = 'queued' | 'blocked' | 'sending' | 'sent' | 'delivered' | 'ereporting' | 'failed';
export interface MerDocument {
  invoiceId: string;
  state: MerState;
  electronicId: string | null;
  merStatus: string | null;
  fiscalization: string | null;
  fiscalizationError: string | null;
  sentAt: string | null;
  deliveredAt: string | null;
  lastCheckedAt: string | null;
  problems: { code: string; message: string }[];
  lastError: string | null;
}
interface Row extends MerDocument {
  number: string;
  invoiceDate: string;
  grandTotal: string;
  currency: string;
  customerName: string;
}
interface Reconciliation {
  id: string;
  created_at: string;
  mer_documents: number;
  matched: number;
  adopted: number;
  unknown: { electronicId: number; documentNr: string }[];
  missing: { number: string; electronicId: string }[];
}
interface Job {
  id: string;
  topic: string;
  aggregateId: string;
  attempts: number;
  lastError: string | null;
  deadAt: string | null;
}

export function merStateText(s: MerState, L: (hr: string, en: string) => string): string {
  return {
    queued: L('u redu', 'queued'),
    blocked: L('blokirano', 'blocked'),
    sending: L('šalje se', 'sending'),
    sent: L('poslano', 'sent'),
    delivered: L('preuzeto', 'delivered'),
    ereporting: L('eIzvještavanje', 'eReporting'),
    failed: L('neuspjelo', 'failed'),
  }[s];
}

export function merStateClass(s: MerState): string {
  return s === 'delivered' ? 'ok' : s === 'failed' || s === 'blocked' ? 'bad' : s === 'ereporting' ? 'warn' : '';
}

/**
 * MER outbound (spec §5.2): every Croatian e-invoice with its state at MER, problems that need a
 * person, parked background jobs, and the hourly comparison with MER's own outbox.
 */
export function MerPage() {
  const { L, lang } = useI18n();
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const [state, setState] = useState('');
  const list = useQuery({ queryKey: ['mer', state], queryFn: () => api.get<{ mode: string; documents: Row[] }>(`/api/delivery/mer${state ? `?state=${state}` : ''}`) });
  const recs = useQuery({ queryKey: ['mer-reconciliations'], queryFn: () => api.get<Reconciliation[]>('/api/delivery/mer/reconciliations') });
  const dead = useQuery({ queryKey: ['outbox-dead'], queryFn: () => api.get<Job[]>('/api/delivery/outbox?state=dead') });
  const reconcile = useMutation({ mutationFn: () => api.post('/api/delivery/mer/reconcile'), onSuccess: () => setTimeout(() => void qc.invalidateQueries({ queryKey: ['mer-reconciliations'] }), 5000) });
  const retry = useMutation({ mutationFn: (id: string) => api.post(`/api/delivery/outbox/${id}/retry`), onSuccess: () => void qc.invalidateQueries({ queryKey: ['outbox-dead'] }) });
  const canOperate = hasRole('billing_admin', 'billing_operator', 'org_owner');
  const lastRec = recs.data?.[0];

  return (
    <>
      <div className="head">
        <div>
          <h1>{L('MER izlaz', 'MER outbound')}</h1>
          <p>{L('Hrvatski e-računi poslani kroz MER. MER fiskalizira i šalje eIzvještavanje.', 'Croatian e-invoices sent through MER. MER fiscalizes and handles eReporting.')}</p>
        </div>
        {canOperate && <button className="btn" type="button" onClick={() => reconcile.mutate()} disabled={reconcile.isPending}>{L('Usporedi s MER-om', 'Compare with MER')}</button>}
      </div>
      {list.data?.mode === 'mock' && <div className="note warn">{L('MER je u probnom načinu (simulacija). Ništa se ne šalje stvarnom MER-u dok se ne upišu pristupni podaci na poslužitelju.', 'MER runs in mock mode (simulation). Nothing reaches the real MER until credentials are configured on the server.')}</div>}
      {list.data?.mode === 'demo' && <div className="note info">{L('MER demo okruženje.', 'MER demo environment.')}</div>}
      <ErrorNote error={list.error ?? reconcile.error ?? retry.error} />
      {reconcile.isSuccess && <div className="note ok">{L('Usporedba je pokrenuta; rezultat stiže za nekoliko sekundi.', 'The comparison has started; the result arrives in a few seconds.')}</div>}
      {lastRec && (lastRec.unknown.length > 0 || lastRec.missing.length > 0) && (
        <div className="note warn">
          {L('Zadnja usporedba s MER-om', 'Last comparison with MER')} ({new Date(lastRec.created_at).toLocaleString(lang)}):
          {lastRec.unknown.length > 0 && <> {L('MER ima dokumente koje ERP nije poslao', 'MER has documents the ERP did not send')}: {lastRec.unknown.map((u) => u.documentNr).join(', ')}.</>}
          {lastRec.missing.length > 0 && <> {L('MER ne prikazuje', 'MER does not show')}: {lastRec.missing.map((m) => m.number).join(', ')}.</>}
        </div>
      )}
      <select style={{ ...inputStyle, maxWidth: 220, marginBottom: 12 }} value={state} onChange={(e) => setState(e.target.value)}>
        <option value="">{L('Sva stanja', 'All states')}</option>
        {(['queued', 'blocked', 'sending', 'sent', 'delivered', 'ereporting', 'failed'] as MerState[]).map((s) => <option key={s} value={s}>{merStateText(s, L)}</option>)}
      </select>
      <div className="scroll">
        <table>
          <thead><tr><th>{L('Račun', 'Invoice')}</th><th>{L('Kupac', 'Customer')}</th><th className="r">{L('Iznos', 'Amount')}</th><th>{L('Stanje', 'State')}</th><th>ElectronicId</th><th>{L('Fiskalizacija', 'Fiscalization')}</th><th>{L('Napomena', 'Note')}</th></tr></thead>
          <tbody>
            {list.data?.documents.map((d) => (
              <tr key={d.invoiceId}>
                <td><Link to={`/invoices/${d.invoiceId}`}>{d.number}</Link><div style={{ color: 'var(--mute)', fontSize: 12 }}>{d.invoiceDate}</div></td>
                <td>{d.customerName}</td>
                <td className="r">{formatDecimal(d.grandTotal, lang)} {d.currency}</td>
                <td><span className={`pill ${merStateClass(d.state)}`}>{merStateText(d.state, L)}</span></td>
                <td><code>{d.electronicId ?? '—'}</code></td>
                <td>{d.fiscalization ?? '—'}</td>
                <td style={{ maxWidth: 380 }}>{d.lastError ?? (d.deliveredAt ? `${L('preuzeto', 'delivered')} ${new Date(d.deliveredAt).toLocaleString(lang)}` : '')}</td>
              </tr>
            ))}
            {list.data?.documents.length === 0 && <tr><td colSpan={7}>{L('Nema dokumenata.', 'No documents.')}</td></tr>}
          </tbody>
        </table>
      </div>
      {dead.data && dead.data.length > 0 && (
        <>
          <h2 className="sec">{L('Zaustavljeni poslovi', 'Parked jobs')}</h2>
          <p style={{ color: 'var(--mute)' }}>{L('Ovi poslovi više se ne ponavljaju sami. Uklonite uzrok pa ih pokrenite ponovno.', 'These jobs no longer retry by themselves. Remove the cause, then run them again.')}</p>
          <div className="scroll">
            <table>
              <thead><tr><th>#</th><th>{L('Vrsta', 'Topic')}</th><th>{L('Pokušaja', 'Attempts')}</th><th>{L('Greška', 'Error')}</th><th /></tr></thead>
              <tbody>
                {dead.data.map((j) => (
                  <tr key={j.id}><td>{j.id}</td><td><code>{j.topic}</code></td><td className="r">{j.attempts}</td><td>{j.lastError}</td><td>{hasRole('billing_admin', 'org_owner') && <button className="btn" type="button" onClick={() => retry.mutate(j.id)}>{L('Pokreni ponovno', 'Run again')}</button>}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {lastRec && <p style={{ color: 'var(--mute)', marginTop: 16 }}>{L('Zadnja usporedba', 'Last comparison')}: {new Date(lastRec.created_at).toLocaleString(lang)} · MER {lastRec.mer_documents} · {L('upareno', 'matched')} {lastRec.matched}</p>}
    </>
  );
}
