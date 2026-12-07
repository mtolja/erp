import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { AuditHistory } from '../../components/AuditHistory';
import { ErrorNote } from '../../components/ErrorNote';
import { Field, inputStyle } from '../../components/Field';
import { LAYOUTS } from '../settings/TemplateSettings';
import { useI18n } from '../../i18n/i18n';
import { readinessText, routeLabel, splitLabel, type CustomerDetail, type SellerBankAccount } from './types';
import { CustomerContracts } from '../contracts/CustomerContracts';

type Tab = 'overview' | 'contacts' | 'billing' | 'contracts' | 'history';

export function CustomerPage() {
  const { id = '' } = useParams();
  const { L } = useI18n();
  const [tab, setTab] = useState<Tab>('overview');
  const q = useQuery({ queryKey: ['customer', id], queryFn: () => api.get<CustomerDetail>(`/api/customers/${id}`) });
  if (q.error) return <ErrorNote error={q.error} />;
  const c = q.data;
  if (!c) return null;

  return (
    <>
      <p><Link to="/customers">← {L('Kupci', 'Customers')}</Link></p>
      <div className="head">
        <div>
          <h1>{c.legalName}</h1>
          <p>{c.number} · {c.country} · {c.oib ? `OIB ${c.oib}` : c.vatId ?? c.taxId}</p>
        </div>
      </div>
      {c.readiness.length > 0 ? (
        <div className="note warn">
          <strong>{L('Prije fakturiranja potrebno je:', 'Before invoicing, fix:')}</strong>
          <ul style={{ margin: '4px 0 0' }}>{c.readiness.map((r) => <li key={r.code}>{readinessText(r.code, L) ?? r.message}</li>)}</ul>
        </div>
      ) : (
        <div className="note ok">{L('Kupac je spreman za fakturiranje.', 'The customer is ready for invoicing.')}</div>
      )}
      {c.pendingApprovals.length > 0 && (
        <div className="note info">{L('Čeka odobrenje', 'Waiting for approval')}: {c.pendingApprovals.map((p) => p.kind).join(', ')} — <Link to="/approvals">{L('Odobrenja', 'Approvals')}</Link></div>
      )}
      <div className="tabs" role="tablist">
        {(['overview', 'contacts', 'billing', 'contracts', 'history'] as Tab[]).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {{ overview: L('Podaci', 'Details'), contacts: L('Kontakti', 'Contacts'), billing: L('Naplata', 'Billing'), contracts: L('Ugovori', 'Contracts'), history: L('Povijest', 'History') }[t]}
          </button>
        ))}
      </div>
      {tab === 'overview' && <DetailsForm c={c} />}
      {tab === 'contacts' && <Contacts c={c} />}
      {tab === 'billing' && <Billing c={c} />}
      {tab === 'contracts' && <CustomerContracts c={c} />}
      {tab === 'history' && <AuditHistory entityType="customer" entityId={c.id} />}
    </>
  );
}

function useCustomerMutation<V = void>(id: string, fn: (value: V) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => void qc.invalidateQueries({ queryKey: ['customer', id] }) });
}

function DetailsForm({ c }: { c: CustomerDetail }) {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const editable = hasRole('billing_admin', 'billing_operator', 'org_owner');
  const [f, setF] = useState({
    legalName: c.legalName, oib: c.oib ?? '', vatId: c.vatId ?? '', taxId: c.taxId ?? '', street: c.street, postalCode: c.postalCode, city: c.city,
    language: c.language, paymentTermsDays: String(c.paymentTermsDays), deliveryRoute: c.deliveryRoute, notes: c.notes ?? '',
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = useCustomerMutation(c.id, () =>
    api.patch(`/api/customers/${c.id}`, {
      ...f, oib: f.oib || null, vatId: f.vatId || null, taxId: f.taxId || null, notes: f.notes || null, paymentTermsDays: Number(f.paymentTermsDays),
    }),
  );
  return (
    <form className="card" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <ErrorNote error={save.error} />
      {save.isSuccess && <div className="note ok">{L('Spremljeno.', 'Saved.')}</div>}
      <fieldset disabled={!editable} style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="grid g3">
          <Field label={L('Pravni naziv', 'Legal name')}><input style={inputStyle} value={f.legalName} onChange={set('legalName')} /></Field>
          {c.country === 'HR' && <Field label="OIB"><input style={inputStyle} value={f.oib} onChange={set('oib')} /></Field>}
          <Field label={L('PDV ID', 'VAT ID')}><input style={inputStyle} value={f.vatId} onChange={set('vatId')} /></Field>
          {c.country !== 'HR' && <Field label={L('Porezni broj', 'Tax number')}><input style={inputStyle} value={f.taxId} onChange={set('taxId')} /></Field>}
          <Field label={L('Ulica', 'Street')}><input style={inputStyle} value={f.street} onChange={set('street')} /></Field>
          <Field label={L('Poštanski broj', 'Postal code')}><input style={inputStyle} value={f.postalCode} onChange={set('postalCode')} /></Field>
          <Field label={L('Grad', 'City')}><input style={inputStyle} value={f.city} onChange={set('city')} /></Field>
          <Field label={L('Jezik računa', 'Invoice language')}>
            <select style={inputStyle} value={f.language} onChange={set('language')}><option value="hr">HR</option><option value="en">EN</option></select>
          </Field>
          <Field label={L('Rok plaćanja (dana)', 'Payment terms (days)')}><input style={inputStyle} inputMode="numeric" value={f.paymentTermsDays} onChange={set('paymentTermsDays')} /></Field>
          <Field label={L('Način dostave', 'Delivery')}>
            <select style={inputStyle} value={f.deliveryRoute} onChange={set('deliveryRoute')}>
              {['mer', 'email', 'post'].map((r) => <option key={r} value={r}>{routeLabel(r, L)}</option>)}
            </select>
          </Field>
        </div>
        <Field label={L('Napomena', 'Notes')}><textarea style={inputStyle} value={f.notes} onChange={set('notes')} rows={2} /></Field>
        {editable && <button className="btn p" type="submit">{L('Spremi', 'Save')}</button>}
      </fieldset>
    </form>
  );
}

function Contacts({ c }: { c: CustomerDetail }) {
  const { L } = useI18n();
  const [f, setF] = useState({ name: '', email: '', receivesInvoices: true });
  const add = useCustomerMutation(c.id, () => api.post(`/api/customers/${c.id}/contacts`, { ...f, email: f.email || null }));
  const qc = useQueryClient();
  const remove = useMutation({ mutationFn: (contactId: string) => api.delete(`/api/customers/${c.id}/contacts/${contactId}`), onSuccess: () => void qc.invalidateQueries({ queryKey: ['customer', c.id] }) });
  return (
    <>
      <ErrorNote error={add.error ?? remove.error} />
      <div className="scroll">
        <table>
          <thead><tr><th>{L('Ime', 'Name')}</th><th>Email</th><th>{L('Telefon', 'Phone')}</th><th>{L('Prima račune', 'Receives invoices')}</th><th /></tr></thead>
          <tbody>
            {c.contacts.map((ct) => (
              <tr key={ct.id}><td>{ct.name}</td><td>{ct.email ?? '—'}</td><td>{ct.phone ?? '—'}</td><td>{ct.receivesInvoices ? L('da', 'yes') : L('ne', 'no')}</td>
                <td><button className="btn d" onClick={() => remove.mutate(ct.id)}>{L('Ukloni', 'Remove')}</button></td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <form className="card soft sec" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
        <div className="grid g3">
          <Field label={L('Ime', 'Name')}><input style={inputStyle} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>
          <Field label="Email"><input type="email" style={inputStyle} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label={L('Prima račune', 'Receives invoices')}><input type="checkbox" checked={f.receivesInvoices} onChange={(e) => setF({ ...f, receivesInvoices: e.target.checked })} /></Field>
        </div>
        <button className="btn" type="submit">{L('Dodaj kontakt', 'Add contact')}</button>
      </form>
    </>
  );
}

function Billing({ c }: { c: CustomerDetail }) {
  const { L } = useI18n();
  const accounts = useQuery({ queryKey: ['bank-accounts'], queryFn: () => api.get<SellerBankAccount[]>('/api/bank-accounts') });
  const [bankAccountId, setBankAccountId] = useState('');
  const [bankReason, setBankReason] = useState('');
  const [split, setSplit] = useState({ splitProfile: c.splitProfile === 'combined' ? 'wht_split' : 'combined', effectiveFrom: '', reason: '' });
  const [account, setAccount] = useState({ code: '', name: '' });
  const bankReq = useCustomerMutation(c.id, () => api.post(`/api/customers/${c.id}/bank-account-requests`, { bankAccountId, reason: bankReason }));
  const splitReq = useCustomerMutation(c.id, () => api.post(`/api/customers/${c.id}/split-profile-requests`, split));
  const vies = useCustomerMutation(c.id, () => api.post(`/api/customers/${c.id}/vies-check`));
  const addAccount = useCustomerMutation(c.id, () => api.post(`/api/customers/${c.id}/billing-accounts`, account));
  const layout = useCustomerMutation(c.id, (value: string) => api.put(`/api/customers/${c.id}/document-layout`, { layout: value || null }));
  const isEuOutsideHr = c.vatId && c.country !== 'HR' && /^[A-Z]{2}/.test(c.vatId);

  return (
    <div className="grid g2">
      <div className="card">
        <h3>{L('Izgled računa', 'Invoice layout')}</h3>
        <ErrorNote error={layout.error} />
        <Field label={L('Izgled za ovog kupca', 'Layout for this customer')} hint={L('Ostali elementi dolaze iz Predložaka dokumenata.', 'Everything else comes from Document templates.')}>
          <select style={inputStyle} value={c.documentLayout ?? ''} onChange={(e) => layout.mutate(e.target.value)}>
            <option value="">{L('Zadani iz postavki', 'Default from settings')}</option>
            {LAYOUTS.map((l) => <option key={l.id} value={l.id}>{L(l.hr, l.en)}</option>)}
          </select>
        </Field>
      </div>
      <div className="card">
        <h3>{L('Račun za uplatu', 'Receiving bank account')}</h3>
        <p>{c.receivingBankAccount ? `${c.receivingBankAccount.bank} · ${c.receivingBankAccount.iban}` : L('Nije dodijeljen.', 'Not assigned.')}</p>
        <form onSubmit={(e) => { e.preventDefault(); bankReq.mutate(); }}>
          <ErrorNote error={bankReq.error} />
          {bankReq.isSuccess && <div className="note ok">{L('Poslano na odobrenje.', 'Sent for approval.')}</div>}
          <Field label={L('Novi račun', 'New account')}>
            <select style={inputStyle} value={bankAccountId} onChange={(e) => setBankAccountId(e.target.value)} required>
              <option value="">—</option>
              {accounts.data?.filter((a) => a.status === 'active').map((a) => <option key={a.id} value={a.id}>{a.bank} · {a.iban} · {a.label}</option>)}
            </select>
          </Field>
          <Field label={L('Razlog', 'Reason')}><input style={inputStyle} value={bankReason} onChange={(e) => setBankReason(e.target.value)} required minLength={3} /></Field>
          <button className="btn" type="submit">{L('Zatraži promjenu', 'Request change')}</button>
        </form>
      </div>
      <div className="card">
        <h3>{L('Podjela računa', 'Invoice split')}</h3>
        <p>{splitLabel(c.splitProfile, L)}{c.splitProfileFrom ? ` (${L('od', 'from')} ${c.splitProfileFrom})` : ''}</p>
        <form onSubmit={(e) => { e.preventDefault(); splitReq.mutate(); }}>
          <ErrorNote error={splitReq.error} />
          {splitReq.isSuccess && <div className="note ok">{L('Poslano na odobrenje.', 'Sent for approval.')}</div>}
          <Field label={L('Novo', 'New')}>
            <select style={inputStyle} value={split.splitProfile} onChange={(e) => setSplit({ ...split, splitProfile: e.target.value })}>
              <option value="combined">{splitLabel('combined', L)}</option>
              <option value="wht_split">{splitLabel('wht_split', L)}</option>
            </select>
          </Field>
          <Field label={L('Vrijedi od', 'Effective from')}><input type="date" style={inputStyle} value={split.effectiveFrom} onChange={(e) => setSplit({ ...split, effectiveFrom: e.target.value })} required /></Field>
          <Field label={L('Razlog', 'Reason')}><input style={inputStyle} value={split.reason} onChange={(e) => setSplit({ ...split, reason: e.target.value })} required minLength={3} /></Field>
          <button className="btn" type="submit">{L('Zatraži promjenu', 'Request change')}</button>
        </form>
      </div>
      {isEuOutsideHr && (
        <div className="card">
          <h3>VIES</h3>
          <p>{c.vies.status}{c.vies.checkedAt ? ` · ${new Date(c.vies.checkedAt).toLocaleString()}` : ''}{c.vies.reference ? ` · ${c.vies.reference}` : ''}</p>
          <ErrorNote error={vies.error} />
          <button className="btn" onClick={() => vies.mutate()}>{L('Provjeri u VIES-u', 'Check in VIES')}</button>
        </div>
      )}
      <div className="card">
        <h3>{L('Obračunski računi', 'Billing accounts')}</h3>
        <ul>{c.billingAccounts.map((a) => <li key={a.id}><code>{a.code}</code> {a.name}</li>)}</ul>
        <form onSubmit={(e) => { e.preventDefault(); addAccount.mutate(); }}>
          <ErrorNote error={addAccount.error} />
          <div className="grid g2">
            <Field label={L('Šifra (za API potrošnje)', 'Code (used by the usage API)')}><input style={inputStyle} value={account.code} onChange={(e) => setAccount({ ...account, code: e.target.value })} required /></Field>
            <Field label={L('Naziv', 'Name')}><input style={inputStyle} value={account.name} onChange={(e) => setAccount({ ...account, name: e.target.value })} required /></Field>
          </div>
          <button className="btn" type="submit">{L('Dodaj', 'Add')}</button>
        </form>
      </div>
    </div>
  );
}
