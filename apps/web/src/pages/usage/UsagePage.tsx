import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { ErrorNote } from '../../components/ErrorNote';
import { Field, inputStyle } from '../../components/Field';
import { formatDecimal } from '../../components/format';
import { useI18n } from '../../i18n/i18n';
import type { CatalogOption } from '../contracts/types';

type Tab = 'records' | 'reconciliation' | 'meters' | 'keys';
type L = (hr: string, en: string) => string;

interface UsageRecord {
  id: string;
  source: string;
  eventId: string;
  kind: string;
  state: 'accepted' | 'quarantined' | 'rejected';
  errorCode: string | null;
  errorMessage: string | null;
  accountCode: string | null;
  customerName: string | null;
  meterCode: string | null;
  itemCode: string | null;
  usageDay: string | null;
  quantity: string | null;
  unit: string | null;
  dimensions: Record<string, string>;
  reversesEventId: string | null;
  receivedAt: string;
  reviewReason: string | null;
  invoiceNumber: string | null;
  invoiceId: string | null;
}

interface Meter {
  id: string;
  code: string;
  name: string;
  unitCode: string;
  mode: 'event' | 'snapshot';
  aggregation: string;
  dimensions: string[];
  priceDimension: string | null;
  lateAfterDays: number;
  status: string;
  items: { dimensionValue: string; itemId: string; itemCode: string }[];
}

interface ApiClient {
  id: string;
  name: string;
  keyId: string;
  source: string;
  allowedMeters: string[];
  expiresAt: string | null;
  revokedAt: string | null;
  revokeReason: string | null;
  lastUsedAt: string | null;
}

const SETUP_ROLES = ['billing_admin', 'org_owner'];
const REVIEW_ROLES = ['billing_admin', 'billing_operator', 'org_owner'];

/**
 * Usage (spec §4.3): what source applications sent, what waits in quarantine, the reconciliation
 * report, and the setup of meters and API keys.
 */
export function UsagePage() {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const [tab, setTab] = useState<Tab>('records');
  const tabs: Tab[] = hasRole(...SETUP_ROLES) ? ['records', 'reconciliation', 'meters', 'keys'] : ['records', 'reconciliation', 'meters'];
  return (
    <>
      <div className="head">
        <div>
          <h1>{L('Potrošnja', 'Usage')}</h1>
          <p>{L('Zapisi koje aplikacije šalju putem API-ja, karantena, usklađivanje i postavke mjerača.', 'Records the applications send through the API, quarantine, reconciliation and meter setup.')}</p>
        </div>
      </div>
      <div className="tabs" role="tablist">
        {tabs.map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {{ records: L('Zapisi', 'Records'), reconciliation: L('Usklađivanje', 'Reconciliation'), meters: L('Mjerači', 'Meters'), keys: L('API ključevi', 'API keys') }[t]}
          </button>
        ))}
      </div>
      {tab === 'records' && <RecordsTab />}
      {tab === 'reconciliation' && <ReconciliationTab />}
      {tab === 'meters' && <MetersTab />}
      {tab === 'keys' && <KeysTab />}
    </>
  );
}

function stateText(s: string, L: L): string {
  return ({ accepted: L('prihvaćeno', 'accepted'), quarantined: L('karantena', 'quarantined'), rejected: L('odbijeno', 'rejected') } as Record<string, string>)[s] ?? s;
}
const stateClass = (s: string) => ({ accepted: 'ok', quarantined: 'warn', rejected: 'bad' } as Record<string, string>)[s] ?? '';

function RecordsTab() {
  const { L, lang } = useI18n();
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const [filter, setFilter] = useState({ state: 'quarantined', source: '', meterCode: '', accountCode: '' });
  const [reason, setReason] = useState('');
  const params = new URLSearchParams(Object.entries(filter).filter(([, v]) => v));
  const q = useQuery({ queryKey: ['usage-records', filter], queryFn: () => api.get<UsageRecord[]>(`/api/usage/records?${params}`) });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['usage-records'] });
  const act = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'release' | 'reject' | 'replay' }) => api.post(`/api/usage/records/${id}/${action}`, action === 'replay' ? {} : { reason }),
    onSuccess: refresh,
  });
  const canReview = hasRole(...REVIEW_ROLES);

  return (
    <>
      <div className="grid g4" style={{ alignItems: 'end' }}>
        <Field label={L('Stanje', 'State')}>
          <select style={inputStyle} value={filter.state} onChange={(e) => setFilter({ ...filter, state: e.target.value })}>
            <option value="">{L('sva', 'all')}</option>
            <option value="quarantined">{stateText('quarantined', L)}</option>
            <option value="rejected">{stateText('rejected', L)}</option>
            <option value="accepted">{stateText('accepted', L)}</option>
          </select>
        </Field>
        <Field label={L('Izvor', 'Source')}><input style={inputStyle} value={filter.source} onChange={(e) => setFilter({ ...filter, source: e.target.value })} /></Field>
        <Field label={L('Mjerač', 'Meter')}><input style={inputStyle} value={filter.meterCode} onChange={(e) => setFilter({ ...filter, meterCode: e.target.value })} /></Field>
        <Field label={L('Račun naplate (šifra)', 'Billing account (code)')}><input style={inputStyle} value={filter.accountCode} onChange={(e) => setFilter({ ...filter, accountCode: e.target.value })} /></Field>
      </div>
      {canReview && filter.state !== 'accepted' && (
        <div className="note info">
          {L('Karantena: zapisi za već fakturirani mjesec ili prekasno pristigli. Pustite ih u sljedeći obračun ili odbijte, uz razlog.', 'Quarantine: records for a month already invoiced, or that arrived too late. Release them into the next run or reject them, with a reason.')}
          <input style={{ ...inputStyle, marginTop: 8 }} placeholder={L('Razlog odluke (obavezno za pusti/odbij)', 'Reason for the decision (needed to release or reject)')} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
      )}
      <ErrorNote error={q.error ?? act.error} />
      <div className="scroll">
        <table>
          <thead><tr><th>{L('Primljeno', 'Received')}</th><th>{L('Izvor / ID', 'Source / ID')}</th><th>{L('Kupac', 'Customer')}</th><th>{L('Mjerač → stavka', 'Meter → item')}</th><th>{L('Dan', 'Day')}</th><th className="r">{L('Količina', 'Quantity')}</th><th>{L('Stanje', 'State')}</th><th /></tr></thead>
          <tbody>
            {(q.data ?? []).map((r) => (
              <tr key={r.id}>
                <td>{new Date(r.receivedAt).toLocaleString(lang)}</td>
                <td>{r.source}<div><code style={{ fontSize: 12 }}>{r.eventId}</code></div>{r.reversesEventId && <div style={{ fontSize: 12, color: 'var(--mute)' }}>{L('poništava', 'reverses')} {r.reversesEventId}</div>}</td>
                <td>{r.customerName ?? r.accountCode ?? '—'}</td>
                <td>{r.meterCode}{r.itemCode && <> → <code>{r.itemCode}</code></>}{Object.keys(r.dimensions).length > 0 && <div style={{ fontSize: 12, color: 'var(--mute)' }}>{Object.entries(r.dimensions).map(([k, v]) => `${k}=${v}`).join(', ')}</div>}</td>
                <td>{r.usageDay ?? '—'}</td>
                <td className="r">{r.quantity ? formatDecimal(r.quantity, lang) : '—'} {r.unit}</td>
                <td>
                  <span className={`pill ${stateClass(r.state)}`}>{stateText(r.state, L)}</span>
                  {r.errorMessage && <div style={{ fontSize: 12, color: 'var(--mute)', maxWidth: 320 }}>{r.errorMessage}</div>}
                  {r.reviewReason && r.state === 'accepted' && <div style={{ fontSize: 12, color: 'var(--mute)' }}>{L('pušteno', 'released')}: {r.reviewReason}</div>}
                  {r.invoiceId && <div style={{ fontSize: 12 }}><Link to={`/invoices/${r.invoiceId}`}>{L('račun', 'invoice')} {r.invoiceNumber}</Link></div>}
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  {canReview && r.state === 'quarantined' && (
                    <>
                      <button className="btn" disabled={reason.trim().length < 3 || act.isPending} onClick={() => act.mutate({ id: r.id, action: 'release' })}>{L('Pusti', 'Release')}</button>{' '}
                      <button className="btn" disabled={reason.trim().length < 3 || act.isPending} onClick={() => act.mutate({ id: r.id, action: 'reject' })}>{L('Odbij', 'Reject')}</button>
                    </>
                  )}
                  {canReview && r.state === 'rejected' && r.errorCode !== 'rejected_by_reviewer' && (
                    <button className="btn" disabled={act.isPending} title={L('Provjeri ponovno nakon ispravka postavki', 'Check again after fixing the setup')} onClick={() => act.mutate({ id: r.id, action: 'replay' })}>{L('Ponovi provjeru', 'Check again')}</button>
                  )}
                </td>
              </tr>
            ))}
            {q.data?.length === 0 && <tr><td colSpan={8}>{L('Nema zapisa za ovaj filtar.', 'No records for this filter.')}</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

interface ReconciliationRow {
  source: string;
  meterCode: string;
  month: string;
  accepted: number;
  quarantined: number;
  rejected: number;
  acceptedQuantity: string;
  billedQuantity: string;
  unbilledQuantity: string;
  lastReceivedAt: string;
}

function ReconciliationTab() {
  const { L, lang } = useI18n();
  const q = useQuery({ queryKey: ['usage-reconciliation'], queryFn: () => api.get<ReconciliationRow[]>('/api/usage/reconciliation?months=6') });
  return (
    <>
      <p style={{ color: 'var(--mute)' }}>{L('Po izvoru, mjeraču i mjesecu: koliko je zapisa stiglo, koliko čeka i koliko je količine fakturirano.', 'Per source, meter and month: how many records arrived, how many wait, and how much quantity was invoiced.')}</p>
      <ErrorNote error={q.error} />
      <div className="scroll">
        <table>
          <thead><tr><th>{L('Mjesec', 'Month')}</th><th>{L('Izvor', 'Source')}</th><th>{L('Mjerač', 'Meter')}</th><th className="r">{L('Prihvaćeno', 'Accepted')}</th><th className="r">{L('Karantena', 'Quarantined')}</th><th className="r">{L('Odbijeno', 'Rejected')}</th><th className="r">{L('Količina', 'Quantity')}</th><th className="r">{L('Fakturirano', 'Invoiced')}</th><th className="r">{L('Nefakturirano', 'Not invoiced')}</th><th>{L('Zadnji zapis', 'Last record')}</th></tr></thead>
          <tbody>
            {(q.data ?? []).map((r) => (
              <tr key={`${r.month}-${r.source}-${r.meterCode}`}>
                <td>{r.month}</td><td>{r.source}</td><td>{r.meterCode}</td>
                <td className="r">{r.accepted}</td>
                <td className="r">{r.quarantined > 0 ? <span className="pill warn">{r.quarantined}</span> : 0}</td>
                <td className="r">{r.rejected > 0 ? <span className="pill bad">{r.rejected}</span> : 0}</td>
                <td className="r">{formatDecimal(r.acceptedQuantity, lang)}</td>
                <td className="r">{formatDecimal(r.billedQuantity, lang)}</td>
                <td className="r">{formatDecimal(r.unbilledQuantity, lang)}</td>
                <td>{new Date(r.lastReceivedAt).toLocaleString(lang)}</td>
              </tr>
            ))}
            {q.data?.length === 0 && <tr><td colSpan={10}>{L('Još nema zapisa potrošnje.', 'No usage records yet.')}</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

function aggregationText(a: string, L: L): string {
  return ({ sum: L('zbroj', 'sum'), max: L('vršna vrijednost', 'peak'), last: L('zadnja vrijednost', 'last value'), daily_average: L('dnevni prosjek', 'daily average') } as Record<string, string>)[a] ?? a;
}

function MetersTab() {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const meters = useQuery({ queryKey: ['meters'], queryFn: () => api.get<Meter[]>('/api/usage/meters') });
  const catalog = useQuery({ queryKey: ['catalog', 'all'], queryFn: () => api.get<CatalogOption[]>('/api/catalog/items') });
  const canSetUp = hasRole(...SETUP_ROLES);
  const usageItems = (catalog.data ?? []).filter((i) => i.chargeType === 'usage' && i.status !== 'retired');
  const refresh = () => void qc.invalidateQueries({ queryKey: ['meters'] });
  const [map, setMap] = useState<Record<string, { value: string; itemId: string }>>({});
  const setItem = useMutation({
    mutationFn: ({ meterId, dimensionValue, itemId }: { meterId: string; dimensionValue: string; itemId: string | null }) => api.post(`/api/usage/meters/${meterId}/items`, { dimensionValue, itemId }),
    onSuccess: refresh,
  });

  return (
    <>
      <ErrorNote error={meters.error ?? setItem.error} />
      {(meters.data ?? []).map((m) => (
        <div className="card sec" key={m.id}>
          <h3><code>{m.code}</code> {m.name} {m.status !== 'active' && <span className="pill">{L('povučen', 'retired')}</span>}</h3>
          <p>
            {m.mode === 'event' ? L('događaji', 'events') : L('stanja (snapshot)', 'snapshots')} · {aggregationText(m.aggregation, L)} · {L('jedinica', 'unit')} {m.unitCode}
            {m.dimensions.length > 0 && <> · {L('dimenzije', 'dimensions')}: {m.dimensions.join(', ')}</>}
            {' · '}{L('karantena nakon', 'quarantine after')} {m.lateAfterDays} {L('dana', 'days')}
          </p>
          <table>
            <thead><tr><th>{m.priceDimension ?? L('Stavka', 'Item')}</th><th>{L('Stavka kataloga (cijena, KPD)', 'Catalogue item (price, KPD)')}</th><th /></tr></thead>
            <tbody>
              {m.items.map((i) => (
                <tr key={i.dimensionValue}>
                  <td>{i.dimensionValue || '—'}</td>
                  <td><Link to={`/catalog/${i.itemId}`}><code>{i.itemCode}</code></Link></td>
                  <td>{canSetUp && <button className="btn" onClick={() => setItem.mutate({ meterId: m.id, dimensionValue: i.dimensionValue, itemId: null })}>{L('Ukloni', 'Remove')}</button>}</td>
                </tr>
              ))}
              {m.items.length === 0 && <tr><td colSpan={3}><span className="pill warn">{L('nije povezan sa stavkom: zapisi se odbijaju', 'not linked to an item: records are rejected')}</span></td></tr>}
            </tbody>
          </table>
          {canSetUp && m.status === 'active' && (m.priceDimension || m.items.length === 0) && (
            <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
              {m.priceDimension && <input style={{ ...inputStyle, width: 180 }} placeholder={m.priceDimension} aria-label={m.priceDimension} value={map[m.id]?.value ?? ''} onChange={(e) => setMap({ ...map, [m.id]: { value: e.target.value, itemId: map[m.id]?.itemId ?? '' } })} />}
              <select style={{ ...inputStyle, width: 280 }} aria-label={L('Stavka kataloga', 'Catalogue item')} value={map[m.id]?.itemId ?? ''} onChange={(e) => setMap({ ...map, [m.id]: { value: map[m.id]?.value ?? '', itemId: e.target.value } })}>
                <option value="">{L('— stavka potrošnje —', '— usage item —')}</option>
                {usageItems.filter((i) => i.unitCode === m.unitCode).map((i) => <option key={i.id} value={i.id}>{i.code}</option>)}
              </select>
              <button className="btn" disabled={!map[m.id]?.itemId || (Boolean(m.priceDimension) && !map[m.id]?.value)} onClick={() => setItem.mutate({ meterId: m.id, dimensionValue: m.priceDimension ? map[m.id]!.value : '', itemId: map[m.id]!.itemId }, { onSuccess: () => setMap({ ...map, [m.id]: { value: '', itemId: '' } }) })}>
                {L('Poveži', 'Link')}
              </button>
            </div>
          )}
        </div>
      ))}
      {meters.data?.length === 0 && <p>{L('Još nema mjerača.', 'No meters yet.')}</p>}
      {canSetUp && <NewMeter onDone={refresh} />}
    </>
  );
}

function NewMeter({ onDone }: { onDone: () => void }) {
  const { L } = useI18n();
  const empty = { code: '', name: '', unitCode: 'C62', mode: 'event', aggregation: 'sum', dimensions: '', priceDimension: '', lateAfterDays: '35' };
  const [f, setF] = useState(empty);
  const save = useMutation({
    mutationFn: () =>
      api.post('/api/usage/meters', {
        ...f,
        dimensions: f.dimensions.split(',').map((d) => d.trim()).filter(Boolean),
        priceDimension: f.priceDimension || null,
        lateAfterDays: Number(f.lateAfterDays),
      }),
    onSuccess: () => { setF(empty); onDone(); },
  });
  return (
    <details className="card soft sec">
      <summary><strong>{L('Novi mjerač', 'New meter')}</strong></summary>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <ErrorNote error={save.error} />
        <div className="grid g4">
          <Field label={L('Šifra (šalje izvor)', 'Code (sent by the source)')} hint="vaas.requests"><input style={inputStyle} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} required /></Field>
          <Field label={L('Naziv', 'Name')}><input style={inputStyle} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>
          <Field label={L('Jedinica (UN/ECE)', 'Unit (UN/ECE)')} hint="C62, MIN, GB"><input style={inputStyle} value={f.unitCode} onChange={(e) => setF({ ...f, unitCode: e.target.value.toUpperCase() })} required /></Field>
          <Field label={L('Vrsta', 'Mode')}>
            <select style={inputStyle} value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value, aggregation: e.target.value === 'event' ? 'sum' : 'max' })}>
              <option value="event">{L('događaji (zbroj)', 'events (sum)')}</option>
              <option value="snapshot">{L('stanja (snapshot)', 'snapshots')}</option>
            </select>
          </Field>
          {f.mode === 'snapshot' && (
            <Field label={L('Obračun stanja', 'Snapshot measure')}>
              <select style={inputStyle} value={f.aggregation} onChange={(e) => setF({ ...f, aggregation: e.target.value })}>
                <option value="max">{aggregationText('max', L)}</option>
                <option value="last">{aggregationText('last', L)}</option>
                <option value="daily_average">{aggregationText('daily_average', L)}</option>
              </select>
            </Field>
          )}
          <Field label={L('Dimenzije (zarezom)', 'Dimensions (comma separated)')} hint="ai_service, channel"><input style={inputStyle} value={f.dimensions} onChange={(e) => setF({ ...f, dimensions: e.target.value })} /></Field>
          <Field label={L('Dimenzija cijene', 'Price dimension')} hint={L('npr. ai_service: cijena po AI usluzi', 'e.g. ai_service: a price per AI service')}><input style={inputStyle} value={f.priceDimension} onChange={(e) => setF({ ...f, priceDimension: e.target.value })} /></Field>
          <Field label={L('Karantena nakon (dana)', 'Quarantine after (days)')}><input style={inputStyle} inputMode="numeric" value={f.lateAfterDays} onChange={(e) => setF({ ...f, lateAfterDays: e.target.value })} /></Field>
        </div>
        <button className="btn p" type="submit" disabled={save.isPending}>{L('Spremi mjerač', 'Save meter')}</button>
      </form>
    </details>
  );
}

function KeysTab() {
  const { L, lang } = useI18n();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['api-clients'], queryFn: () => api.get<ApiClient[]>('/api/usage/api-clients') });
  const [f, setF] = useState({ name: '', source: '', allowedMeters: '' });
  const [newKey, setNewKey] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const refresh = () => void qc.invalidateQueries({ queryKey: ['api-clients'] });
  const create = useMutation({
    mutationFn: () => api.post<{ apiKey: string }>('/api/usage/api-clients', { name: f.name, source: f.source, allowedMeters: f.allowedMeters.split(',').map((m) => m.trim()).filter(Boolean) }),
    onSuccess: (r) => { setNewKey(r.apiKey); setF({ name: '', source: '', allowedMeters: '' }); refresh(); },
  });
  const revoke = useMutation({ mutationFn: (id: string) => api.post(`/api/usage/api-clients/${id}/revoke`, { reason }), onSuccess: refresh });

  return (
    <>
      {newKey && (
        <div className="note warn">
          <strong>{L('Novi ključ: kopirajte ga sada, kasnije se ne može prikazati.', 'New key: copy it now, it cannot be shown again.')}</strong>
          <div><code style={{ wordBreak: 'break-all' }}>{newKey}</code></div>
          <button className="btn" onClick={() => setNewKey(null)}>{L('Kopirao sam ga', 'I have copied it')}</button>
        </div>
      )}
      <ErrorNote error={q.error ?? create.error ?? revoke.error} />
      <div className="scroll">
        <table>
          <thead><tr><th>{L('Naziv', 'Name')}</th><th>{L('Izvor', 'Source')}</th><th>{L('Ključ', 'Key')}</th><th>{L('Mjerači', 'Meters')}</th><th>{L('Zadnja upotreba', 'Last used')}</th><th>{L('Stanje', 'State')}</th><th /></tr></thead>
          <tbody>
            {(q.data ?? []).map((c) => (
              <tr key={c.id}>
                <td>{c.name}</td><td>{c.source}</td><td><code>erp_{c.keyId}_…</code></td>
                <td>{c.allowedMeters.length ? c.allowedMeters.join(', ') : L('svi', 'all')}</td>
                <td>{c.lastUsedAt ? new Date(c.lastUsedAt).toLocaleString(lang) : '—'}</td>
                <td>{c.revokedAt ? <span className="pill bad" title={c.revokeReason ?? ''}>{L('opozvan', 'revoked')}</span> : <span className="pill ok">{L('aktivan', 'active')}</span>}</td>
                <td>{!c.revokedAt && <button className="btn" disabled={reason.trim().length < 3} onClick={() => revoke.mutate(c.id)}>{L('Opozovi', 'Revoke')}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <input style={{ ...inputStyle, marginTop: 8 }} placeholder={L('Razlog opoziva (obavezno)', 'Reason for revoking (required)')} value={reason} onChange={(e) => setReason(e.target.value)} />
      <form className="card soft sec" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
        <h3>{L('Novi API ključ', 'New API key')}</h3>
        <p style={{ color: 'var(--mute)', fontSize: 13 }}>{L('Za zamjenu ključa: izradite novi, prebacite izvor na njega, pa opozovite stari.', 'To rotate a key: create a new one, switch the source over, then revoke the old one.')}</p>
        <div className="grid g3">
          <Field label={L('Naziv', 'Name')}><input style={inputStyle} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>
          <Field label={L('Izvor', 'Source')} hint="ccaas-prod"><input style={inputStyle} value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} required /></Field>
          <Field label={L('Samo mjerači (zarezom, prazno = svi)', 'Only meters (comma separated, empty = all)')}><input style={inputStyle} value={f.allowedMeters} onChange={(e) => setF({ ...f, allowedMeters: e.target.value })} /></Field>
        </div>
        <button className="btn p" type="submit" disabled={create.isPending}>{L('Izradi ključ', 'Create key')}</button>
      </form>
    </>
  );
}
