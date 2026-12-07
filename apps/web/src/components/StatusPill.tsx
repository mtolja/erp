const TONE: Record<string, string> = {
  active: 'ok',
  approved: 'ok',
  draft: 'warn',
  pending: 'warn',
  retired: '',
  cancelled: '',
  rejected: 'bad',
};

export function StatusPill({ status, label }: { status: string; label?: string }) {
  return <span className={`pill ${TONE[status] ?? ''}`}>{label ?? status}</span>;
}
