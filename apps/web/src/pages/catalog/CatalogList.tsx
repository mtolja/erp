import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { ErrorNote } from '../../components/ErrorNote';
import { Field, inputStyle } from '../../components/Field';
import { StatusPill } from '../../components/StatusPill';
import { useI18n } from '../../i18n/i18n';
import { chargeTypeLabel, statusLabel, whtTypeLabel } from './labels';
import type { CatalogItem, CatalogItemDetail, Vocabulary } from './types';

export function CatalogList() {
  const { L, lang } = useI18n();
  const { hasRole } = useAuth();
  const [search, setSearch] = useState('');
  const [showNew, setShowNew] = useState(false);
  const items = useQuery({ queryKey: ['catalog', search], queryFn: () => api.get<CatalogItem[]>(`/api/catalog/items?search=${encodeURIComponent(search)}`) });
  const canEdit = hasRole('billing_admin', 'org_owner');

  return (
    <>
      <div className="head">
        <div>
          <h1>{L('Katalog i cjenik', 'Catalog and pricing')}</h1>
          <p>{L('Proizvodi i usluge s cijenama, KPD kodom i vrstom za porez po odbitku. Promjene cijena, KPD-a i klasifikacije odobrava druga osoba.', 'Products and services with prices, KPD code and withholding-tax type. Price, KPD and classification changes are approved by a second person.')}</p>
        </div>
        <div className="acts">
          <input style={inputStyle} placeholder={L('Traži šifru ili naziv', 'Search code or name')} value={search} onChange={(e) => setSearch(e.target.value)} />
          {canEdit && (
            <button className="btn p" onClick={() => setShowNew(!showNew)}>
              {L('Nova stavka', 'New item')}
            </button>
          )}
        </div>
      </div>
      {showNew && <NewItemForm onDone={() => setShowNew(false)} />}
      <ErrorNote error={items.error} />
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>{L('Šifra', 'Code')}</th>
              <th>{L('Naziv', 'Name')}</th>
              <th>{L('Vrsta naplate', 'Charge type')}</th>
              <th>{L('WHT vrsta', 'WHT type')}</th>
              <th>{L('Grupa', 'Group')}</th>
              <th>{L('Status', 'Status')}</th>
            </tr>
          </thead>
          <tbody>
            {items.data?.map((i) => (
              <tr key={i.id}>
                <td><Link to={`/catalog/${i.id}`}>{i.code}</Link></td>
                <td>{i.names[lang] ?? i.names.en ?? i.names.hr}</td>
                <td>{chargeTypeLabel(i.chargeType, L)}</td>
                <td>{whtTypeLabel(i.whtType, L)}</td>
                <td>{i.groupingCategory}</td>
                <td><StatusPill status={i.status} label={statusLabel(i.status, L)} /></td>
              </tr>
            ))}
            {items.data?.length === 0 && (
              <tr>
                <td colSpan={6}>{L('Nema stavki.', 'No items.')}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}

function NewItemForm({ onDone }: { onDone: () => void }) {
  const { L, lang } = useI18n();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const vocab = useQuery({ queryKey: ['catalog-vocab'], queryFn: () => api.get<Vocabulary>('/api/catalog/vocabulary') });
  const [f, setF] = useState({
    code: '',
    chargeType: 'recurring',
    unitCode: 'MON',
    serviceClass: 'saas_subscription',
    whtType: 'licence',
    groupingCategory: 'general',
    nameHr: '',
    nameEn: '',
  });
  const supplyType = vocab.data?.serviceClasses[f.serviceClass]?.supply ?? 'own_service';
  const create = useMutation({
    mutationFn: () =>
      api.post<CatalogItemDetail>('/api/catalog/items', {
        code: f.code,
        chargeType: f.chargeType,
        unitCode: f.unitCode,
        serviceClass: f.serviceClass,
        supplyType,
        whtType: f.chargeType === 'usage' ? 'service' : f.whtType,
        groupingCategory: f.groupingCategory,
        translations: [
          { lang: 'hr', name: f.nameHr },
          ...(f.nameEn ? [{ lang: 'en', name: f.nameEn }] : []),
        ],
      }),
    onSuccess: (item) => {
      void qc.invalidateQueries({ queryKey: ['catalog'] });
      onDone();
      void navigate(`/catalog/${item.id}`);
    },
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  return (
    <form className="card soft" style={{ marginBottom: 16 }} onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
      <h2>{L('Nova stavka (nacrt)', 'New item (draft)')}</h2>
      <ErrorNote error={create.error} />
      <div className="grid g3">
        <Field label={L('Šifra', 'Code')} hint="LIC-AGENT, USG-VOICE-MIN">
          <input style={inputStyle} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} required />
        </Field>
        <Field label={L('Vrsta naplate', 'Charge type')}>
          <select style={inputStyle} value={f.chargeType} onChange={set('chargeType')}>
            {['recurring', 'one_time', 'usage'].map((t) => <option key={t} value={t}>{chargeTypeLabel(t, L)}</option>)}
          </select>
        </Field>
        <Field label={L('Jedinica mjere', 'Unit')}>
          <select style={inputStyle} value={f.unitCode} onChange={set('unitCode')}>
            {Object.entries(vocab.data?.unitCodes ?? {}).map(([code, u]) => <option key={code} value={code}>{code} – {lang === 'hr' ? u.hr : u.en}</option>)}
          </select>
        </Field>
        <Field label={L('Klasa usluge (za porez)', 'Service class (for tax)')} hint={supplyType === 'resold_channel' ? L('Preprodaja', 'Resale') : L('Vlastita usluga', 'Own service')}>
          <select style={inputStyle} value={f.serviceClass} onChange={set('serviceClass')}>
            {Object.entries(vocab.data?.serviceClasses ?? {}).map(([code, c]) => <option key={code} value={code}>{lang === 'hr' ? c.hr : c.en}</option>)}
          </select>
        </Field>
        <Field label={L('WHT vrsta', 'WHT type')} hint={f.chargeType === 'usage' ? L('Potrošnja je uvijek usluga.', 'Usage is always a service.') : undefined}>
          <select style={inputStyle} value={f.chargeType === 'usage' ? 'service' : f.whtType} onChange={set('whtType')} disabled={f.chargeType === 'usage'}>
            <option value="licence">{whtTypeLabel('licence', L)}</option>
            <option value="service">{whtTypeLabel('service', L)}</option>
          </select>
        </Field>
        <Field label={L('Grupa na računu', 'Invoice group')}>
          <input style={inputStyle} value={f.groupingCategory} onChange={set('groupingCategory')} />
        </Field>
        <Field label={L('Naziv (HR)', 'Name (HR)')}>
          <input style={inputStyle} value={f.nameHr} onChange={set('nameHr')} required />
        </Field>
        <Field label={L('Naziv (EN)', 'Name (EN)')}>
          <input style={inputStyle} value={f.nameEn} onChange={set('nameEn')} />
        </Field>
      </div>
      <div className="acts">
        <button className="btn p" type="submit" disabled={create.isPending}>{L('Spremi nacrt', 'Save draft')}</button>
        <button className="btn" type="button" onClick={onDone}>{L('Odustani', 'Cancel')}</button>
      </div>
    </form>
  );
}
