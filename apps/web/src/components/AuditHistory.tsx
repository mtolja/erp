import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { useI18n } from '../i18n/i18n';

interface AuditEvent {
  seq: string;
  occurredAt: string;
  actorType: string;
  actorId: string | null;
  action: string;
  before: unknown;
  after: unknown;
  metadata: Record<string, unknown>;
}

/** Change history of one record from the audit trail. */
export function AuditHistory({ entityType, entityId }: { entityType: string; entityId: string }) {
  const { L } = useI18n();
  const q = useQuery({
    queryKey: ['audit', entityType, entityId],
    queryFn: () => api.get<AuditEvent[]>(`/api/audit?entityType=${entityType}&entityId=${entityId}`),
  });
  if (!q.data) return null;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th>{L('Vrijeme', 'Time')}</th>
            <th>{L('Radnja', 'Action')}</th>
            <th>{L('Promjena', 'Change')}</th>
          </tr>
        </thead>
        <tbody>
          {q.data.map((e) => (
            <tr key={e.seq}>
              <td style={{ whiteSpace: 'nowrap' }}>{new Date(e.occurredAt).toLocaleString()}</td>
              <td><code>{e.action}</code></td>
              <td style={{ fontSize: 12 }}>
                {e.before ? <div>{L('prije', 'before')}: <code>{JSON.stringify(e.before)}</code></div> : null}
                {e.after ? <div>{L('poslije', 'after')}: <code>{JSON.stringify(e.after)}</code></div> : null}
                {typeof e.metadata?.reason === 'string' ? <div>{L('razlog', 'reason')}: {e.metadata.reason}</div> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
