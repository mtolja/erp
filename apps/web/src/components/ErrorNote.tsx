import { ApiError } from '../api/client';
import { useI18n } from '../i18n/i18n';

/** Shows an API error with its reference, so a user can quote it when asking for help. */
export function ErrorNote({ error }: { error: unknown }) {
  const { L } = useI18n();
  if (!error) return null;
  const e = error instanceof ApiError ? error : null;
  const details = Array.isArray(e?.details) ? (e!.details as { path?: string; field?: string; message: string }[]) : [];
  return (
    <div className="note bad" role="alert">
      <strong>{e?.message ?? String(error)}</strong>
      {details.length > 0 && (
        <ul style={{ margin: '6px 0 0' }}>
          {details.map((d, i) => (
            <li key={i}>
              {d.path || d.field ? <code>{d.path || d.field}</code> : null} {d.message}
            </li>
          ))}
        </ul>
      )}
      {e?.correlationId && (
        <div style={{ fontSize: 12, marginTop: 4 }}>
          {L('Referenca', 'Reference')}: <code>{e.correlationId}</code>
        </div>
      )}
    </div>
  );
}
