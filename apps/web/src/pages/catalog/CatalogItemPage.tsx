import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { AuditHistory } from '../../components/AuditHistory';
import { ErrorNote } from '../../components/ErrorNote';
import { Field, inputStyle } from '../../components/Field';
import { StatusPill } from '../../components/StatusPill';
import { formatDecimal } from '../../components/format';
import { useI18n } from '../../i18n/i18n';
import { chargeTypeLabel, statusLabel, whtTypeLabel } from './labels';
import type { CatalogItemDetail, Vocabulary } from './types';

type Tab = 'overview' | 'prices' | 'kpd' | 'history';

export function CatalogItemPage() {
  const { id = '' } = useParams();
  const { L, lang } = useI18n();
  const [tab, setTab] = useState<Tab>('overview');
  const item = useQuery({ queryKey: ['catalog-item', id], queryFn: () => api.get<CatalogItemDetail>(`/api/catalog/items/${id}`) });
  const vocab = useQuery({ queryKey: ['catalog-vocab'], queryFn: () => api.get<Vocabulary>('/api/catalog/vocabulary') });

  if (item.error) return <ErrorNote error={item.error} />;
  const i = item.data;
  if (!i) return null;
  const serviceClass = vocab.data?.serviceClasses[i.serviceClass];

  return (
    <>
      <p><Link to="/catalog">← {L('Katalog', 'Catalog')}</Link></p>
      <div className="head">
        <div>
          <h1>{i.code} <StatusPill status={i.status} label={statusLabel(i.status, L)} /></h1>
          <p>{i.names[lang] ?? i.names.en ?? i.names.hr}</p>
        </div>
      </div>
      {i.pendingApprovals.length > 0 && (
        <div className="note warn">
          {L('Čeka odobrenje', 'Waiting for approval')}: {i.pendingApprovals.map((p) => p.kind).join(', ')} — <Link to="/approvals">{L('Odobrenja', 'Approvals')}</Link>
        </div>
      )}
      <div className="tabs" role="tablist">
        {(['overview', 'prices', 'kpd', 'history'] as Tab[]).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {{ overview: L('Pregled', 'Overview'), prices: L('Cijene', 'Prices'), kpd: 'KPD', history: L('Povijest', 'History') }[t]}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="grid g2">
          <div className="card">
            <dl className="kv">
              <dt>{L('Vrsta naplate', 'Charge type')}</dt><dd>{chargeTypeLabel(i.chargeType, L)}</dd>
              <dt>{L('Jedinica', 'Unit')}</dt><dd>{i.unitCode}</dd>
              <dt>{L('Klasa usluge', 'Service class')}</dt><dd>{serviceClass ? (lang === 'hr' ? serviceClass.hr : serviceClass.en) : i.serviceClass}</dd>
              <dt>{L('Vrsta isporuke', 'Supply type')}</dt><dd>{i.supplyType === 'resold_channel' ? L('Preprodaja', 'Resale') : L('Vlastita usluga', 'Own service')}</dd>
              <dt>{L('WHT vrsta', 'WHT type')}</dt><dd>{whtTypeLabel(i.whtType, L)}</dd>
              <dt>{L('Grupa', 'Group')}</dt><dd>{i.groupingCategory}</dd>
              <dt>{L('Kanal prodaje', 'Sales channel')}</dt><dd>{i.salesChannel ?? '—'}</dd>
              <dt>{L('Aktivna od', 'Active from')}</dt><dd>{i.activeFrom ?? '—'}{i.activeTo ? ` – ${i.activeTo}` : ''}</dd>
            </dl>
          </div>
          <div className="card">
            <h3>{L('Nazivi', 'Names')}</h3>
            <TranslationsForm item={i} />
          </div>
          <LifecycleActions item={i} />
        </div>
      )}
      {tab === 'prices' && <PricesTab item={i} />}
      {tab === 'kpd' && <KpdTab item={i} />}
      {tab === 'history' && <AuditHistory entityType="catalog_item" entityId={i.id} />}
    </>
  );
}

function useItemMutation<T>(id: string, fn: (body: T) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => void qc.invalidateQueries({ queryKey: ['catalog-item', id] }) });
}

function TranslationsForm({ item }: { item: CatalogItemDetail }) {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const byLang = Object.fromEntries(item.translations.map((t) => [t.lang, t]));
  const [hr, setHr] = useState(byLang.hr?.name ?? '');
  const [en, setEn] = useState(byLang.en?.name ?? '');
  const save = useItemMutation(item.id, () =>
    api.patch(`/api/catalog/items/${item.id}`, { translations: [{ lang: 'hr', name: hr }, ...(en ? [{ lang: 'en', name: en }] : [])] }),
  );
  const editable = hasRole('billing_admin', 'org_owner') && item.status !== 'retired';
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate(undefined); }}>
      <ErrorNote error={save.error} />
      <Field label="HR"><input style={inputStyle} value={hr} onChange={(e) => setHr(e.target.value)} disabled={!editable} /></Field>
      <Field label="EN"><input style={inputStyle} value={en} onChange={(e) => setEn(e.target.value)} disabled={!editable} /></Field>
      {editable && <button className="btn" type="submit">{L('Spremi nazive', 'Save names')}</button>}
    </form>
  );
}

function LifecycleActions({ item }: { item: CatalogItemDetail }) {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const [activeFrom, setActiveFrom] = useState(new Date().toISOString().slice(0, 10));
  const [reason, setReason] = useState('');
  const activate = useItemMutation(item.id, () => api.post(`/api/catalog/items/${item.id}/activation-requests`, { activeFrom, reason }));
  if (item.status !== 'draft' || !hasRole('billing_admin', 'org_owner')) return null;
  return (
    <form className="card soft" onSubmit={(e) => { e.preventDefault(); activate.mutate(undefined); }}>
      <h3>{L('Aktivacija', 'Activation')}</h3>
      <p style={{ fontSize: 13, color: 'var(--mute)' }}>{L('Stavka postaje dostupna za račune nakon što je odobri porezni ili financijski odobravatelj.', 'The item becomes available for invoices once a tax or finance approver approves it.')}</p>
      <ErrorNote error={activate.error} />
      {activate.isSuccess && <div className="note ok">{L('Zahtjev poslan na odobrenje.', 'Request sent for approval.')}</div>}
      <Field label={L('Aktivna od', 'Active from')}><input type="date" style={inputStyle} value={activeFrom} onChange={(e) => setActiveFrom(e.target.value)} /></Field>
      <Field label={L('Razlog', 'Reason')}><input style={inputStyle} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} /></Field>
      <button className="btn p" type="submit">{L('Zatraži aktivaciju', 'Request activation')}</button>
    </form>
  );
}

function PricesTab({ item }: { item: CatalogItemDetail }) {
  const { L, lang } = useI18n();
  const periodLabel = (p: string | null) => (p ? ({ month: L('mjesečno', 'monthly'), quarter: L('tromjesečno', 'quarterly'), year: L('godišnje', 'yearly') } as Record<string, string>)[p] ?? p : '—');
  const { hasRole } = useAuth();
  const [f, setF] = useState({ currency: 'EUR', unitPrice: '', billingPeriod: item.chargeType === 'recurring' ? 'month' : '', validFrom: '', reason: '' });
  // Usage items only: optional tiers, one per row as "up to" and price, the last row "*" (no limit).
  const [usage, setUsage] = useState({ tiersText: '', tierMode: 'graduated', quantityRounding: 'none' });
  const isUsage = item.chargeType === 'usage';
  const request = useItemMutation(item.id, () =>
    api.post(`/api/catalog/items/${item.id}/price-requests`, {
      ...f,
      billingPeriod: f.billingPeriod || null,
      ...(isUsage ? { tiers: parseTiers(usage.tiersText), tierMode: usage.tierMode, quantityRounding: usage.quantityRounding } : {}),
    }),
  );
  const tierText = (p: CatalogItemDetail['prices'][number]) =>
    p.tiers
      ? `${p.tierMode === 'volume' ? L('količinski', 'volume') : L('stupnjevano', 'graduated')}: ${p.tiers.map((t) => `${t.upTo ? `≤ ${formatDecimal(t.upTo, lang)}` : L('dalje', 'above')} ${formatDecimal(t.unitPrice, lang)}`).join(' · ')}`
      : formatDecimal(p.unitPrice, lang);
  const submit = (e: FormEvent) => { e.preventDefault(); request.mutate(undefined); };
  return (
    <>
      <div className="scroll">
        <table>
          <thead><tr><th>{L('Cjenik', 'Price book')}</th><th>{L('Valuta', 'Currency')}</th><th className="r">{L('Jedinična cijena', 'Unit price')}</th><th>{L('Razdoblje', 'Period')}</th><th>{L('Vrijedi od', 'Valid from')}</th><th>{L('Vrijedi do', 'Valid to')}</th></tr></thead>
          <tbody>
            {item.prices.map((p) => (
              <tr key={p.id}><td>{p.priceBook}</td><td>{p.currency}</td><td className="r">{tierText(p)}{p.quantityRounding === 'up' && <div style={{ color: 'var(--mute)', fontSize: 12 }}>{L('započete jedinice zaokružene naviše', 'started units rounded up')}</div>}</td><td>{periodLabel(p.billingPeriod)}</td><td>{p.validFrom}</td><td>{p.validTo ?? '—'}</td></tr>
            ))}
            {item.prices.length === 0 && <tr><td colSpan={6}>{L('Još nema cijene.', 'No price yet.')}</td></tr>}
          </tbody>
        </table>
      </div>
      {hasRole('billing_admin', 'org_owner') && item.status !== 'retired' && (
        <form className="card soft sec" onSubmit={submit}>
          <h3>{L('Nova cijena (na odobrenje)', 'New price (for approval)')}</h3>
          <p style={{ fontSize: 13, color: 'var(--mute)' }}>{L('Nova cijena vrijedi za nova razdoblja; prethodna završava dan ranije.', 'A new price applies to new periods; the previous one ends the day before.')}</p>
          <ErrorNote error={request.error} />
          {request.isSuccess && <div className="note ok">{L('Zahtjev poslan na odobrenje.', 'Request sent for approval.')}</div>}
          <div className="grid g3">
            <Field label={L('Valuta', 'Currency')}><input style={inputStyle} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} /></Field>
            <Field label={L('Jedinična cijena (bez PDV-a)', 'Unit price (net of VAT)')} hint="12.50"><input style={inputStyle} inputMode="decimal" value={f.unitPrice} onChange={(e) => setF({ ...f, unitPrice: e.target.value.replace(',', '.') })} required /></Field>
            {item.chargeType === 'recurring' && (
              <Field label={L('Razdoblje', 'Period')}>
                <select style={inputStyle} value={f.billingPeriod} onChange={(e) => setF({ ...f, billingPeriod: e.target.value })}>
                  <option value="month">{L('mjesečno', 'monthly')}</option>
                  <option value="quarter">{L('tromjesečno', 'quarterly')}</option>
                  <option value="year">{L('godišnje', 'yearly')}</option>
                </select>
              </Field>
            )}
            {isUsage && (
              <>
                <Field label={L('Razredi (neobavezno)', 'Tiers (optional)')} hint={L('Red po razredu: "do cijena", zadnji red "* cijena". Npr. 1000 0.05 i * 0.03', 'One row per tier: "up-to price", last row "* price". E.g. 1000 0.05 and * 0.03')}>
                  <textarea style={{ ...inputStyle, minHeight: 70, fontFamily: 'monospace' }} value={usage.tiersText} onChange={(e) => setUsage({ ...usage, tiersText: e.target.value })} />
                </Field>
                <Field label={L('Način razreda', 'Tier mode')} hint={L('Stupnjevano: svaki razred svoje jedinice. Količinski: cijela količina po jednom razredu.', 'Graduated: each tier prices its own units. Volume: the whole quantity at one tier.')}>
                  <select style={inputStyle} value={usage.tierMode} onChange={(e) => setUsage({ ...usage, tierMode: e.target.value })}>
                    <option value="graduated">{L('stupnjevano', 'graduated')}</option>
                    <option value="volume">{L('količinski', 'volume')}</option>
                  </select>
                </Field>
                <Field label={L('Zaokruživanje količine', 'Quantity rounding')}>
                  <select style={inputStyle} value={usage.quantityRounding} onChange={(e) => setUsage({ ...usage, quantityRounding: e.target.value })}>
                    <option value="none">{L('točna količina', 'exact quantity')}</option>
                    <option value="up">{L('započete jedinice naviše', 'started units up')}</option>
                  </select>
                </Field>
              </>
            )}
            <Field label={L('Vrijedi od', 'Valid from')}><input type="date" style={inputStyle} value={f.validFrom} onChange={(e) => setF({ ...f, validFrom: e.target.value })} required /></Field>
            <Field label={L('Razlog', 'Reason')}><input style={inputStyle} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} required minLength={3} /></Field>
          </div>
          <button className="btn p" type="submit">{L('Pošalji na odobrenje', 'Send for approval')}</button>
        </form>
      )}
    </>
  );
}

/** "1000 0.05" / "* 0.03" rows → tiers; empty text → no tiers (flat price). Bad rows are left for the server to explain. */
function parseTiers(text: string): { upTo: string | null; unitPrice: string }[] | null {
  const rows = text.split('\n').map((r) => r.trim().replace(/,/g, '.')).filter(Boolean);
  if (rows.length === 0) return null;
  return rows.map((r) => {
    const [upTo = '', unitPrice = ''] = r.split(/\s+/);
    return { upTo: upTo === '*' ? null : upTo, unitPrice };
  });
}

function KpdTab({ item }: { item: CatalogItemDetail }) {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const [f, setF] = useState({ kpdCode: '', validFrom: '', source: '', reason: '' });
  const request = useItemMutation(item.id, () => api.post(`/api/catalog/items/${item.id}/kpd-requests`, f));
  return (
    <>
      <p style={{ color: 'var(--mute)' }}>{L('KPD 2025 kod (najmanje šest znamenki) obavezan je na svakoj stavci hrvatskog e-računa.', 'A KPD 2025 code (at least six digits) is required on every line of a Croatian e-invoice.')}</p>
      <div className="scroll">
        <table>
          <thead><tr><th>KPD</th><th>{L('Verzija', 'Version')}</th><th>{L('Vrijedi od', 'Valid from')}</th><th>{L('Vrijedi do', 'Valid to')}</th><th>{L('Izvor', 'Source')}</th></tr></thead>
          <tbody>
            {item.kpd.map((k) => <tr key={k.id}><td><code>{k.kpdCode}</code></td><td>{k.kpdVersion}</td><td>{k.validFrom}</td><td>{k.validTo ?? '—'}</td><td>{k.source}</td></tr>)}
            {item.kpd.length === 0 && <tr><td colSpan={5}>{L('Nema KPD koda: stavka se ne može poslati u e-računu.', 'No KPD code: the item cannot go on an e-invoice.')}</td></tr>}
          </tbody>
        </table>
      </div>
      {hasRole('billing_admin', 'org_owner', 'tax_manager') && item.status !== 'retired' && (
        <form className="card soft sec" onSubmit={(e) => { e.preventDefault(); request.mutate(undefined); }}>
          <h3>{L('Novi KPD kod (na odobrenje)', 'New KPD code (for approval)')}</h3>
          <ErrorNote error={request.error} />
          {request.isSuccess && <div className="note ok">{L('Zahtjev poslan na odobrenje.', 'Request sent for approval.')}</div>}
          <div className="grid g2">
            <Field label="KPD" hint="58.29.36"><input style={inputStyle} value={f.kpdCode} onChange={(e) => setF({ ...f, kpdCode: e.target.value })} required /></Field>
            <Field label={L('Vrijedi od', 'Valid from')}><input type="date" style={inputStyle} value={f.validFrom} onChange={(e) => setF({ ...f, validFrom: e.target.value })} required /></Field>
            <Field label={L('Izvor koda', 'Source of the code')} hint={L('npr. dopis poreznog savjetnika', 'e.g. tax adviser letter')}><input style={inputStyle} value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} required /></Field>
            <Field label={L('Razlog', 'Reason')}><input style={inputStyle} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} required minLength={3} /></Field>
          </div>
          <button className="btn p" type="submit">{L('Pošalji na odobrenje', 'Send for approval')}</button>
        </form>
      )}
    </>
  );
}
