import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { ErrorNote } from '../../components/ErrorNote';
import { inputStyle } from '../../components/Field';
import { StatusPill } from '../../components/StatusPill';
import { useI18n } from '../../i18n/i18n';

interface Approval {
  id: string;
  kind: string;
  entityType: string;
  entityId: string | null;
  payload: Record<string, unknown>;
  currentValue: Record<string, unknown> | null;
  reason: string;
  status: string;
  requestedBy: string;
  requestedAt: string;
  decisionNote: string | null;
}

/** Inbox of changes waiting for a second person (maker-checker). */
export function ApprovalsPage() {
  const { L } = useI18n();
  const { me } = useAuth();
  const [status, setStatus] = useState('pending');
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['approvals', status], queryFn: () => api.get<Approval[]>(`/api/approvals?status=${status}`) });
  const decide = useMutation({
    mutationFn: ({ id, action, note }: { id: string; action: 'approve' | 'reject' | 'cancel'; note?: string }) => api.post(`/api/approvals/${id}/${action}`, note ? { note } : {}),
    onSuccess: () => void qc.invalidateQueries(),
  });

  return (
    <>
      <div className="head">
        <div>
          <h1>{L('Odobrenja', 'Approvals')}</h1>
          <p>{L('Promjene koje mora odobriti druga osoba. Ne možete odobriti vlastiti zahtjev.', 'Changes that a second person must approve. You cannot approve your own request.')}</p>
        </div>
        <div className="seg">
          {['pending', 'approved', 'rejected', 'cancelled'].map((s) => (
            <button key={s} className={status === s ? 'on' : ''} onClick={() => setStatus(s)}>{s}</button>
          ))}
        </div>
      </div>
      <ErrorNote error={list.error ?? decide.error} />
      <div className="grid">
        {list.data?.map((a) => (
          <div className="card" key={a.id}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <h3><code>{a.kind}</code></h3>
              <StatusPill status={a.status} />
            </div>
            <p style={{ margin: '4px 0' }}>{L('Razlog', 'Reason')}: {a.reason}</p>
            <div className="grid g2">
              <div><div style={{ fontSize: 12, color: 'var(--mute)' }}>{L('Sada', 'Now')}</div><pre style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{a.currentValue ? JSON.stringify(a.currentValue, null, 2) : '—'}</pre></div>
              <div><div style={{ fontSize: 12, color: 'var(--mute)' }}>{L('Predloženo', 'Proposed')}</div><pre style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{JSON.stringify(a.payload, null, 2)}</pre></div>
            </div>
            <p style={{ fontSize: 12, color: 'var(--mute)' }}>{new Date(a.requestedAt).toLocaleString()}{a.decisionNote ? ` · ${a.decisionNote}` : ''}</p>
            {a.status === 'pending' && <DecisionButtons approval={a} mine={a.requestedBy === me.userId} onDecide={(action, note) => decide.mutate({ id: a.id, action, note })} />}
          </div>
        ))}
        {list.data?.length === 0 && <p>{L('Ništa za prikaz.', 'Nothing to show.')}</p>}
      </div>
    </>
  );
}

function DecisionButtons({ approval, mine, onDecide }: { approval: Approval; mine: boolean; onDecide: (action: 'approve' | 'reject' | 'cancel', note?: string) => void }) {
  const { L } = useI18n();
  const [note, setNote] = useState('');
  if (mine) return <button className="btn" onClick={() => onDecide('cancel')}>{L('Povuci zahtjev', 'Withdraw request')}</button>;
  return (
    <div className="acts" key={approval.id}>
      <input style={inputStyle} placeholder={L('Napomena (obavezna za odbijanje)', 'Note (required to reject)')} value={note} onChange={(e) => setNote(e.target.value)} />
      <button className="btn p" onClick={() => onDecide('approve', note || undefined)}>{L('Odobri', 'Approve')}</button>
      <button className="btn d" disabled={!note} onClick={() => onDecide('reject', note)}>{L('Odbij', 'Reject')}</button>
    </div>
  );
}
