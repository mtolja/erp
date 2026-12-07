import type { ReactNode } from 'react';

/** Label + control + optional hint, laid out the same way on every form. */
export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label style={{ display: 'grid', gap: 4, marginBottom: 10, fontSize: 14 }}>
      <span style={{ color: 'var(--mute)', fontSize: 13 }}>{label}</span>
      {children}
      {hint && <span style={{ color: 'var(--mute)', fontSize: 12 }}>{hint}</span>}
    </label>
  );
}

export const inputStyle = { padding: '8px 10px', border: '1px solid var(--line)', borderRadius: 7, font: 'inherit', background: 'var(--bg)', color: 'var(--ink)' } as const;
