import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { ErrorNote } from '../../components/ErrorNote';
import { Field, inputStyle } from '../../components/Field';
import { useI18n } from '../../i18n/i18n';

type Layout = 'classic' | 'modern' | 'compact';
interface Bilingual {
  hr: string;
  en: string;
}
export interface TemplateSettingsData {
  version: number | null;
  layout: Layout;
  accentColor: string;
  logoSha256: string | null;
  footer: Bilingual;
  terms: { prices: Bilingual; wht: Bilingual };
  show: { kpd: boolean; contractPo: boolean; terms: boolean };
}
interface TemplateView {
  current: TemplateSettingsData;
  versions: (TemplateSettingsData & { createdAt: string })[];
}

export const LAYOUTS: { id: Layout; hr: string; en: string; hintHr: string; hintEn: string }[] = [
  { id: 'classic', hr: 'Klasični', en: 'Classic', hintHr: 'Logo lijevo, podaci desno, tablica preko cijele širine.', hintEn: 'Logo left, details right, full-width table.' },
  { id: 'modern', hr: 'Moderni', en: 'Modern', hintHr: 'Zaglavlje u boji brenda, više zraka.', hintEn: 'Header band in the brand colour, more white space.' },
  { id: 'compact', hr: 'Kompaktni', en: 'Compact', hintHr: 'Gusti redovi za račune s puno stavki.', hintEn: 'Dense rows for invoices with many lines.' },
];

export function layoutName(id: Layout, L: (hr: string, en: string) => string): string {
  const l = LAYOUTS.find((x) => x.id === id);
  return l ? L(l.hr, l.en) : id;
}

/**
 * Phase 1 document templates (spec §4.6): pick a fixed layout, logo, colour, footer and terms
 * wording. A new version takes effect when the tax-compliance owner approves it; issued invoices
 * keep the version they were issued with. Legally required content cannot be switched off here.
 */
export function TemplateSettings() {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['document-template'], queryFn: () => api.get<TemplateView>('/api/settings/document-template') });
  const [f, setF] = useState<TemplateSettingsData | null>(null);
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (q.data && !f) setF(q.data.current);
  }, [q.data, f]);

  const upload = useMutation({
    mutationFn: (file: File) => api.upload<{ sha256: string }>('/api/settings/document-assets', file),
    onSuccess: (r) => f && setF({ ...f, logoSha256: r.sha256 }),
  });
  const request = useMutation({
    mutationFn: () => {
      const { version: _v, ...settings } = f!;
      return api.post('/api/settings/document-template/requests', { ...settings, reason });
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['approvals'] }),
  });
  const canEdit = hasRole('billing_admin', 'org_owner');
  const cur = q.data?.current;

  return (
    <>
      <ErrorNote error={q.error} />
      {cur && (
        <p>
          {L('Sada', 'Now')}: <strong>{layoutName(cur.layout, L)}</strong> · {cur.version ? `v${cur.version}` : L('zadane postavke', 'built-in defaults')}
          {cur.logoSha256 && <> · <img src={`/api/settings/document-assets/${cur.logoSha256}`} alt={L('logo', 'logo')} style={{ height: 24, verticalAlign: 'middle' }} /></>}
        </p>
      )}
      <p style={{ color: 'var(--mute)' }}>
        {L('Podaci o stranama, OIB/PDV ID, broj, datumi, rekapitulacija PDV-a, porezne napomene i podaci za plaćanje s kodom uvijek se ispisuju. Izdani računi zadržavaju predložak s kojim su izdani. Kupcu se može dodijeliti drugi izgled na njegovoj stranici.', 'Parties, OIB/VAT IDs, number, dates, VAT summary, tax notes and payment data with the code always print. Issued invoices keep the template they were issued with. A customer can get a different layout on its page.')}
      </p>
      {canEdit && f && (
        <form className="card soft sec" onSubmit={(e) => { e.preventDefault(); request.mutate(); }}>
          <h3>{L('Nova verzija (odobrava porezni odgovorni)', 'New version (approved by the tax-compliance owner)')}</h3>
          <ErrorNote error={request.error ?? upload.error} />
          {request.isSuccess && <div className="note ok">{L('Poslano na odobrenje.', 'Sent for approval.')}</div>}
          <div className="grid g3">
            {LAYOUTS.map((l) => (
              <label key={l.id} className="card" style={{ cursor: 'pointer', outline: f.layout === l.id ? '2px solid var(--acc, #0b5d63)' : undefined }}>
                <input type="radio" name="layout" checked={f.layout === l.id} onChange={() => setF({ ...f, layout: l.id })} style={{ width: 'auto', minHeight: 0 }} /> <strong>{L(l.hr, l.en)}</strong>
                <div style={{ color: 'var(--mute)', fontSize: 13 }}>{L(l.hintHr, l.hintEn)}</div>
              </label>
            ))}
          </div>
          <div className="grid g3 sec">
            <Field label={L('Logo (PNG ili JPEG, do 512 KB)', 'Logo (PNG or JPEG, up to 512 KB)')}>
              <input type="file" accept="image/png,image/jpeg" onChange={(e) => { const file = e.target.files?.[0]; if (file) upload.mutate(file); }} />
            </Field>
            <div>
              {f.logoSha256 ? <img src={`/api/settings/document-assets/${f.logoSha256}`} alt="" style={{ maxHeight: 48, maxWidth: 160 }} /> : <span style={{ color: 'var(--mute)' }}>{L('Bez loga', 'No logo')}</span>}
              {f.logoSha256 && <button className="btn" type="button" onClick={() => setF({ ...f, logoSha256: null })} style={{ marginLeft: 8 }}>{L('Ukloni', 'Remove')}</button>}
            </div>
            <Field label={L('Boja brenda', 'Brand colour')}><input type="color" value={f.accentColor} onChange={(e) => setF({ ...f, accentColor: e.target.value })} style={{ ...inputStyle, padding: 2 }} /></Field>
            <Field label={L('Podnožje (HR)', 'Footer (HR)')}><input style={inputStyle} value={f.footer.hr} maxLength={300} onChange={(e) => setF({ ...f, footer: { ...f.footer, hr: e.target.value } })} /></Field>
            <Field label={L('Podnožje (EN)', 'Footer (EN)')}><input style={inputStyle} value={f.footer.en} maxLength={300} onChange={(e) => setF({ ...f, footer: { ...f.footer, en: e.target.value } })} /></Field>
          </div>
          <h3 className="sec">{L('Elementi na dokumentu', 'Elements on the document')}</h3>
          {([['kpd', L('KPD kod po stavci', 'KPD code per line')], ['contractPo', L('Ugovor i narudžbenica kupca u zaglavlju', 'Contract and customer PO in the header')], ['terms', L('Komercijalni uvjeti (cijene/porezi, WHT) na računima inozemnim kupcima', 'Commercial terms (prices/taxes, WHT) on invoices to foreign customers')]] as const).map(([k, text]) => (
            <label key={k} style={{ display: 'flex', gap: 8, alignItems: 'center', minHeight: 32 }}>
              <input type="checkbox" checked={f.show[k]} onChange={(e) => setF({ ...f, show: { ...f.show, [k]: e.target.checked } })} style={{ width: 'auto', minHeight: 0 }} /> {text}
            </label>
          ))}
          <div className="grid g2 sec">
            <Field label={L('Uvjet: cijene i porezi (HR)', 'Terms: prices and taxes (HR)')}><textarea style={{ ...inputStyle, minHeight: 110 }} value={f.terms.prices.hr} onChange={(e) => setF({ ...f, terms: { ...f.terms, prices: { ...f.terms.prices, hr: e.target.value } } })} /></Field>
            <Field label={L('Uvjet: cijene i porezi (EN)', 'Terms: prices and taxes (EN)')}><textarea style={{ ...inputStyle, minHeight: 110 }} value={f.terms.prices.en} onChange={(e) => setF({ ...f, terms: { ...f.terms, prices: { ...f.terms.prices, en: e.target.value } } })} /></Field>
            <Field label={L('Uvjet: porez po odbitku (HR)', 'Terms: withholding tax (HR)')}><textarea style={{ ...inputStyle, minHeight: 90 }} value={f.terms.wht.hr} onChange={(e) => setF({ ...f, terms: { ...f.terms, wht: { ...f.terms.wht, hr: e.target.value } } })} /></Field>
            <Field label={L('Uvjet: porez po odbitku (EN)', 'Terms: withholding tax (EN)')}><textarea style={{ ...inputStyle, minHeight: 90 }} value={f.terms.wht.en} onChange={(e) => setF({ ...f, terms: { ...f.terms, wht: { ...f.terms.wht, en: e.target.value } } })} /></Field>
            <Field label={L('Razlog', 'Reason')}><input style={inputStyle} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} /></Field>
          </div>
          <button className="btn p" type="submit" disabled={upload.isPending}>{L('Pošalji na odobrenje', 'Send for approval')}</button>
        </form>
      )}
      {q.data && q.data.versions.length > 0 && (
        <div className="scroll sec">
          <table>
            <thead><tr><th>{L('Verzija', 'Version')}</th><th>{L('Izgled', 'Layout')}</th><th>{L('Boja', 'Colour')}</th><th>Logo</th><th>{L('Odobreno', 'Approved')}</th></tr></thead>
            <tbody>
              {q.data.versions.map((v) => (
                <tr key={v.version}><td>v{v.version}</td><td>{v.layout}</td><td><span style={{ display: 'inline-block', width: 14, height: 14, background: v.accentColor, verticalAlign: 'middle' }} /> {v.accentColor}</td><td>{v.logoSha256 ? <code>{v.logoSha256.slice(0, 10)}…</code> : '—'}</td><td>{new Date(v.createdAt).toLocaleString()}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** The "Document templates" screen in the System menu. */
export function TemplatesPage() {
  const { L } = useI18n();
  return (
    <>
      <div className="head"><div><h1>{L('Predlošci dokumenata', 'Document templates')}</h1></div></div>
      <TemplateSettings />
    </>
  );
}
