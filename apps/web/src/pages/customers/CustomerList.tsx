import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { ErrorNote } from '../../components/ErrorNote';
import { Field, inputStyle } from '../../components/Field';
import { useI18n } from '../../i18n/i18n';
import { routeLabel, splitLabel, type CustomerDetail, type CustomerSummary } from './types';

export function CustomerList() {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const [search, setSearch] = useState('');
  const [showNew, setShowNew] = useState(false);
  const list = useQuery({ queryKey: ['customers', search], queryFn: () => api.get<CustomerSummary[]>(`/api/customers?search=${encodeURIComponent(search)}`) });

  return (
    <>
      <div className="head">
        <div>
          <h1>{L('Kupci', 'Customers')}</h1>
          <p>{L('Matični podaci kupaca. Kupac je spreman za fakturiranje kad su porezni brojevi, račun za uplatu i kontakt za račune ispravni.', 'Customer master data. A customer is ready for invoicing once tax IDs, the receiving account and the invoice contact are right.')}</p>
        </div>
        <div className="acts">
          <input style={inputStyle} placeholder={L('Naziv, broj, OIB, PDV ID', 'Name, number, OIB, VAT ID')} value={search} onChange={(e) => setSearch(e.target.value)} />
          {hasRole('billing_admin', 'billing_operator', 'org_owner') && <button className="btn p" onClick={() => setShowNew(!showNew)}>{L('Novi kupac', 'New customer')}</button>}
        </div>
      </div>
      {showNew && <NewCustomerForm onDone={() => setShowNew(false)} />}
      <ErrorNote error={list.error} />
      <div className="scroll">
        <table>
          <thead>
            <tr><th>{L('Broj', 'Number')}</th><th>{L('Naziv', 'Name')}</th><th>{L('Država', 'Country')}</th><th>{L('Porezni broj', 'Tax ID')}</th><th>{L('Dostava', 'Delivery')}</th><th>{L('Računi', 'Invoices')}</th><th>{L('Spreman', 'Ready')}</th></tr>
          </thead>
          <tbody>
            {list.data?.map((c) => (
              <tr key={c.id}>
                <td><Link to={`/customers/${c.id}`}>{c.number}</Link></td>
                <td>{c.legalName}{c.status === 'blocked' && <span className="pill bad" style={{ marginLeft: 6 }}>{L('blokiran', 'blocked')}</span>}</td>
                <td>{c.country}</td>
                <td>{c.oib ?? c.vatId ?? '—'}</td>
                <td>{routeLabel(c.deliveryRoute, L)}</td>
                <td>{splitLabel(c.splitProfile, L)}</td>
                <td>{c.ready ? <span className="pill ok">{L('da', 'yes')}</span> : <span className="pill warn">{L('nedostaje', 'missing data')}</span>}</td>
              </tr>
            ))}
            {list.data?.length === 0 && <tr><td colSpan={7}>{L('Nema kupaca.', 'No customers.')}</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

function NewCustomerForm({ onDone }: { onDone: () => void }) {
  const { L } = useI18n();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [f, setF] = useState({ legalName: '', country: 'HR', oib: '', vatId: '', taxId: '', street: '', postalCode: '', city: '', contactName: '', contactEmail: '' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const create = useMutation({
    mutationFn: () =>
      api.post<CustomerDetail>('/api/customers', {
        legalName: f.legalName,
        country: f.country,
        oib: f.oib || null,
        vatId: f.vatId || null,
        taxId: f.taxId || null,
        street: f.street,
        postalCode: f.postalCode,
        city: f.city,
        contacts: f.contactEmail ? [{ name: f.contactName || f.contactEmail, email: f.contactEmail, receivesInvoices: true }] : [],
      }),
    onSuccess: (c) => {
      void qc.invalidateQueries({ queryKey: ['customers'] });
      onDone();
      void navigate(`/customers/${c.id}`);
    },
  });
  const isHr = f.country === 'HR';
  const isEu = ['AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK'].includes(f.country);
  return (
    <form className="card soft" style={{ marginBottom: 16 }} onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
      <h2>{L('Novi kupac', 'New customer')}</h2>
      <p style={{ fontSize: 13, color: 'var(--mute)' }}>{L('Jezik, način dostave i podjela računa postavljaju se prema državi; mogu se promijeniti kasnije.', 'Language, delivery and invoice split are set from the country; they can be changed later.')}</p>
      <ErrorNote error={create.error} />
      <div className="grid g3">
        <Field label={L('Pravni naziv', 'Legal name')}><input style={inputStyle} value={f.legalName} onChange={set('legalName')} required /></Field>
        <Field label={L('Država (ISO)', 'Country (ISO)')}><input style={inputStyle} value={f.country} maxLength={2} onChange={(e) => setF({ ...f, country: e.target.value.toUpperCase() })} required /></Field>
        {isHr && <Field label="OIB"><input style={inputStyle} value={f.oib} onChange={set('oib')} inputMode="numeric" required /></Field>}
        {!isHr && isEu && <Field label={L('PDV ID', 'VAT ID')} hint="SI12345678"><input style={inputStyle} value={f.vatId} onChange={set('vatId')} required /></Field>}
        {!isHr && !isEu && <Field label={L('Porezni broj', 'Tax number')}><input style={inputStyle} value={f.taxId} onChange={set('taxId')} required /></Field>}
        <Field label={L('Ulica i broj', 'Street')}><input style={inputStyle} value={f.street} onChange={set('street')} required /></Field>
        <Field label={L('Poštanski broj', 'Postal code')}><input style={inputStyle} value={f.postalCode} onChange={set('postalCode')} required /></Field>
        <Field label={L('Grad', 'City')}><input style={inputStyle} value={f.city} onChange={set('city')} required /></Field>
        <Field label={L('Kontakt za račune', 'Invoice contact')}><input style={inputStyle} value={f.contactName} onChange={set('contactName')} /></Field>
        <Field label={L('E-pošta za račune', 'Invoice email')}><input type="email" style={inputStyle} value={f.contactEmail} onChange={set('contactEmail')} /></Field>
      </div>
      <div className="acts">
        <button className="btn p" type="submit" disabled={create.isPending}>{L('Spremi', 'Save')}</button>
        <button className="btn" type="button" onClick={onDone}>{L('Odustani', 'Cancel')}</button>
      </div>
    </form>
  );
}
