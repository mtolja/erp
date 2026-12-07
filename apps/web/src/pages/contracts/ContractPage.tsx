import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { AuditHistory } from '../../components/AuditHistory';
import { ErrorNote } from '../../components/ErrorNote';
import { Field, inputStyle } from '../../components/Field';
import { formatDecimal } from '../../components/format';
import { StatusPill } from '../../components/StatusPill';
import { useI18n } from '../../i18n/i18n';
import { frequencyText } from './CustomerContracts';
import type { CatalogOption, ContractDetail, MonthCharges } from './types';

const EDITOR_ROLES = ['billing_admin', 'billing_operator', 'org_owner'];

/**
 * One contract. A draft is edited directly; an active contract changes only through amendments
 * that a second person approves (lines are never edited, a quantity change starts a new line).
 */
export function ContractPage() {
  const { id = '' } = useParams();
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const q = useQuery({ queryKey: ['contract', id], queryFn: () => api.get<ContractDetail>(`/api/contracts/${id}`) });
  if (q.error) return <ErrorNote error={q.error} />;
  const k = q.data;
  if (!k) return null;
  const canEdit = hasRole(...EDITOR_ROLES);

  return (
    <>
      <p><Link to={`/customers/${k.customerId}`}>← {k.customerName}</Link></p>
      <div className="head">
        <div>
          <h1>{k.number} <StatusPill status={k.status} /></h1>
          <p>{k.customerName} · {k.billingAccountCode} · {k.currency} · {frequencyText(k.billingFrequency, L)} · {L('od', 'from')} {k.startDate}{k.endDate ? ` ${L('do', 'to')} ${k.endDate}` : ''}</p>
        </div>
      </div>
      {k.status === 'draft' && <div className="note info">{L('Nacrt: uređuje se izravno. Naplata počinje tek kad druga osoba odobri aktivaciju.', 'Draft: edit freely. Billing starts only after a second person approves the activation.')}</div>}
      {k.pendingApprovals.length > 0 && (
        <div className="note info">{L('Čeka odobrenje', 'Waiting for approval')}: {k.pendingApprovals.map((p) => p.kind).join(', ')} — <Link to="/approvals">{L('Odobrenja', 'Approvals')}</Link></div>
      )}

      <PoReference k={k} canEdit={canEdit} />
      <Lines k={k} canEdit={canEdit} />
      <UsageLines k={k} canEdit={canEdit} />
      <Charges k={k} canEdit={canEdit} />
      <Discounts k={k} canEdit={canEdit} />
      {canEdit && k.status === 'draft' && <AddToDraft k={k} />}
      {canEdit && k.status === 'draft' && <Activate k={k} />}
      {canEdit && k.status === 'active' && <Amend k={k} />}
      <MonthPreview k={k} />
      <h2>{L('Povijest', 'History')}</h2>
      <AuditHistory entityType="contract" entityId={k.id} />
    </>
  );
}

function useContractMutation<T>(id: string, fn: (input: T) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['contract', id] });
      void qc.invalidateQueries({ queryKey: ['contract-charges', id] });
      void qc.invalidateQueries({ queryKey: ['approvals'] });
    },
  });
}

function useCatalog() {
  return useQuery({ queryKey: ['catalog', 'all'], queryFn: () => api.get<CatalogOption[]>('/api/catalog/items') });
}

function PoReference({ k, canEdit }: { k: ContractDetail; canEdit: boolean }) {
  const { L } = useI18n();
  const [f, setF] = useState({ poNumber: k.poNumber ?? '', poValidTo: k.poValidTo ?? '' });
  const save = useContractMutation(k.id, () => api.patch(`/api/contracts/${k.id}/po`, { poNumber: f.poNumber || null, poValidTo: f.poValidTo || null }));
  return (
    <form className="card soft sec" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined); }}>
      <h3>{L('Narudžbenica kupca (u zaglavlju računa)', 'Customer PO (in the invoice header)')}</h3>
      <ErrorNote error={save.error} />
      <div className="grid g3">
        <Field label={L('Broj narudžbenice', 'PO number')}><input style={inputStyle} value={f.poNumber} onChange={(e) => setF({ ...f, poNumber: e.target.value })} disabled={!canEdit} /></Field>
        <Field label={L('Vrijedi do', 'Valid until')}><input type="date" style={inputStyle} value={f.poValidTo} onChange={(e) => setF({ ...f, poValidTo: e.target.value })} disabled={!canEdit} /></Field>
      </div>
      {canEdit && <button className="btn" type="submit">{L('Spremi', 'Save')}</button>}
    </form>
  );
}

function Lines({ k, canEdit }: { k: ContractDetail; canEdit: boolean }) {
  const { L, lang } = useI18n();
  const remove = useContractMutation(k.id, (lineId: string) => api.delete(`/api/contracts/${k.id}/lines/${lineId}`));
  return (
    <>
      <h2>{L('Pretplate (ponavljajuće stavke)', 'Subscriptions (recurring lines)')}</h2>
      <ErrorNote error={remove.error} />
      <div className="scroll">
        <table>
          <thead><tr><th>{L('Stavka', 'Item')}</th><th className="r">{L('Količina', 'Quantity')}</th><th className="r">{L('Cijena', 'Price')}</th><th className="r">{L('Popust', 'Discount')}</th><th>{L('Od', 'From')}</th><th>{L('Do', 'To')}</th><th>{L('Fakturirano do', 'Invoiced to')}</th><th /></tr></thead>
          <tbody>
            {k.lines.map((l) => (
              <tr key={l.id}>
                <td><code>{l.itemCode}</code> {l.itemName}{l.note && <div style={{ color: 'var(--mute)', fontSize: 13 }}>{l.note}</div>}</td>
                <td className="r">{formatDecimal(l.quantity, lang)}</td>
                <td className="r">{l.unitPrice ? formatDecimal(l.unitPrice, lang) : L('cjenik', 'catalogue')}</td>
                <td className="r">{l.discountPercent ? `${formatDecimal(l.discountPercent, lang)} %` : '—'}</td>
                <td>{l.startDate}</td><td>{l.endDate ?? '—'}</td><td>{l.billedThrough ?? '—'}</td>
                <td>{canEdit && k.status === 'draft' && <button className="btn" onClick={() => remove.mutate(l.id)}>{L('Ukloni', 'Remove')}</button>}</td>
              </tr>
            ))}
            {k.lines.length === 0 && <tr><td colSpan={8}>{L('Nema pretplata.', 'No subscriptions.')}</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** Usage the contract bills: which usage item, the monthly allowance and any contract price (spec §4.2 hybrid plans). */
function UsageLines({ k, canEdit }: { k: ContractDetail; canEdit: boolean }) {
  const { L, lang } = useI18n();
  const remove = useContractMutation(k.id, (usageLineId: string) => api.delete(`/api/contracts/${k.id}/usage-lines/${usageLineId}`));
  if (k.usageLines.length === 0) return null;
  return (
    <>
      <h2>{L('Potrošnja (mjereno)', 'Usage (metered)')}</h2>
      <ErrorNote error={remove.error} />
      <div className="scroll">
        <table>
          <thead><tr><th>{L('Stavka', 'Item')}</th><th className="r">{L('Uključeno mjesečno', 'Included per month')}</th><th className="r">{L('Cijena', 'Price')}</th><th className="r">{L('Popust', 'Discount')}</th><th className="r">{L('Minimalni iznos', 'Minimum charge')}</th><th>{L('Od', 'From')}</th><th>{L('Do', 'To')}</th><th>{L('Fakturirano do', 'Invoiced to')}</th><th /></tr></thead>
          <tbody>
            {k.usageLines.map((u) => (
              <tr key={u.id}>
                <td><code>{u.itemCode}</code> {u.itemName}{u.note && <div style={{ color: 'var(--mute)', fontSize: 13 }}>{u.note}</div>}</td>
                <td className="r">{formatDecimal(u.includedQuantity, lang)}</td>
                <td className="r">{u.unitPrice ? formatDecimal(u.unitPrice, lang) : L('cjenik', 'catalogue')}</td>
                <td className="r">{u.discountPercent ? `${formatDecimal(u.discountPercent, lang)} %` : '—'}</td>
                <td className="r">{u.minimumCharge ? `${formatDecimal(u.minimumCharge, lang)} ${k.currency}` : '—'}</td>
                <td>{u.startDate}</td><td>{u.endDate ?? '—'}</td><td>{u.billedThrough ?? '—'}</td>
                <td>{canEdit && k.status === 'draft' && <button className="btn" onClick={() => remove.mutate(u.id)}>{L('Ukloni', 'Remove')}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Charges({ k, canEdit }: { k: ContractDetail; canEdit: boolean }) {
  const { L, lang } = useI18n();
  const remove = useContractMutation(k.id, (chargeId: string) => api.delete(`/api/contracts/${k.id}/charges/${chargeId}`));
  if (k.charges.length === 0) return null;
  return (
    <>
      <h2>{L('Jednokratne naknade', 'One-time charges')}</h2>
      <ErrorNote error={remove.error} />
      <div className="scroll">
        <table>
          <thead><tr><th>{L('Stavka', 'Item')}</th><th className="r">{L('Količina', 'Quantity')}</th><th className="r">{L('Cijena', 'Price')}</th><th>{L('Datum', 'Date')}</th><th>{L('Fakturirano', 'Invoiced')}</th><th /></tr></thead>
          <tbody>
            {k.charges.map((c) => (
              <tr key={c.id}>
                <td><code>{c.itemCode}</code> {c.itemName}{c.note && <div style={{ color: 'var(--mute)', fontSize: 13 }}>{c.note}</div>}</td>
                <td className="r">{formatDecimal(c.quantity, lang)}</td><td className="r">{c.unitPrice ? formatDecimal(c.unitPrice, lang) : L('cjenik', 'catalogue')}</td>
                <td>{c.chargeDate}</td><td>{c.invoicedAt ? L('da', 'yes') : L('ne', 'no')}</td>
                <td>{canEdit && k.status === 'draft' && <button className="btn" onClick={() => remove.mutate(c.id)}>{L('Ukloni', 'Remove')}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Discounts({ k, canEdit }: { k: ContractDetail; canEdit: boolean }) {
  const { L, lang } = useI18n();
  const remove = useContractMutation(k.id, (discountId: string) => api.delete(`/api/contracts/${k.id}/discounts/${discountId}`));
  if (k.discounts.length === 0) return null;
  const target = { all: L('svi računi', 'every invoice'), licences: L('račun za licence', 'licence invoice'), services: L('račun za održavanje i usluge', 'maintenance and services invoice') };
  return (
    <>
      <h2>{L('Popusti na razini računa', 'Invoice-level discounts')}</h2>
      <ErrorNote error={remove.error} />
      <div className="scroll">
        <table>
          <thead><tr><th>{L('Naziv', 'Label')}</th><th className="r">{L('Iznos', 'Amount')}</th><th>{L('Primjenjuje se na', 'Applies to')}</th><th>{L('Od', 'From')}</th><th>{L('Do', 'To')}</th><th /></tr></thead>
          <tbody>
            {k.discounts.map((d) => (
              <tr key={d.id}>
                <td>{d.label}</td><td className="r">{d.kind === 'percent' ? `${formatDecimal(d.value, lang)} %` : `${formatDecimal(d.value, lang)} ${k.currency}`}</td>
                <td>{target[d.appliesTo]}</td><td>{d.validFrom}</td><td>{d.validTo ?? '—'}</td>
                <td>{canEdit && k.status === 'draft' && <button className="btn" onClick={() => remove.mutate(d.id)}>{L('Ukloni', 'Remove')}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

type AddKind = 'line' | 'usage' | 'charge' | 'discount';
const emptyEntry = { itemId: '', quantity: '1', unitPrice: '', discountPercent: '', startDate: '', endDate: '', note: '', kind: 'fixed', value: '', appliesTo: 'all', label: '', includedQuantity: '0', minimumCharge: '' };

/** The fields for a line, charge or discount, shared by the draft form and the amendment form. */
function EntryFields({ kind, f, setF, catalog }: { kind: AddKind; f: typeof emptyEntry; setF: (v: typeof emptyEntry) => void; catalog: CatalogOption[] }) {
  const { L, lang } = useI18n();
  const wanted = { line: 'recurring', usage: 'usage', charge: 'one_time', discount: '' }[kind];
  if (kind === 'discount') {
    return (
      <div className="grid g3">
        <Field label={L('Naziv na računu', 'Label on the invoice')}><input style={inputStyle} value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} required /></Field>
        <Field label={L('Vrsta', 'Kind')}><select style={inputStyle} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="fixed">{L('iznos', 'amount')}</option><option value="percent">%</option></select></Field>
        <Field label={L('Vrijednost', 'Value')}><input style={inputStyle} value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} required inputMode="decimal" /></Field>
        <Field label={L('Primjenjuje se na', 'Applies to')}>
          <select style={inputStyle} value={f.appliesTo} onChange={(e) => setF({ ...f, appliesTo: e.target.value })}>
            <option value="all">{L('svi računi', 'every invoice')}</option><option value="licences">{L('račun za licence', 'licence invoice')}</option><option value="services">{L('račun za održavanje i usluge', 'maintenance and services invoice')}</option>
          </select>
        </Field>
        <Field label={L('Od', 'From')}><input type="date" style={inputStyle} value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} required /></Field>
        <Field label={L('Do (neobavezno)', 'To (optional)')}><input type="date" style={inputStyle} value={f.endDate} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></Field>
      </div>
    );
  }
  return (
    <div className="grid g3">
      <Field label={L('Stavka kataloga', 'Catalogue item')}>
        <select style={inputStyle} value={f.itemId} onChange={(e) => setF({ ...f, itemId: e.target.value })} required>
          <option value="">—</option>
          {catalog.filter((i) => i.chargeType === wanted && i.status !== 'retired').map((i) => <option key={i.id} value={i.id}>{i.code} · {i.names[lang] ?? i.names.hr ?? i.code}</option>)}
        </select>
      </Field>
      {kind === 'usage' ? (
        <Field label={L('Uključeno mjesečno', 'Included per month')} hint={L('Jedinice bez naplate u planu', 'Units free of charge in the plan')}><input style={inputStyle} value={f.includedQuantity} onChange={(e) => setF({ ...f, includedQuantity: e.target.value })} required inputMode="decimal" /></Field>
      ) : (
        <Field label={L('Količina', 'Quantity')}><input style={inputStyle} value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} required inputMode="decimal" /></Field>
      )}
      <Field label={L('Ugovorena cijena (prazno = cjenik)', 'Contract price (empty = catalogue)')} hint={kind === 'line' ? L('Po jedinici za cijelo razdoblje naplate', 'Per unit for the whole billing period') : kind === 'usage' ? L('Po jedinici; prazno = cjenik, i s razredima', 'Per unit; empty = catalogue, tiers included') : undefined}>
        <input style={inputStyle} value={f.unitPrice} onChange={(e) => setF({ ...f, unitPrice: e.target.value })} inputMode="decimal" />
      </Field>
      <Field label={L('Popust %', 'Discount %')}><input style={inputStyle} value={f.discountPercent} onChange={(e) => setF({ ...f, discountPercent: e.target.value })} inputMode="decimal" /></Field>
      {kind === 'usage' && <Field label={L('Minimalni mjesečni iznos', 'Minimum per month')}><input style={inputStyle} value={f.minimumCharge} onChange={(e) => setF({ ...f, minimumCharge: e.target.value })} inputMode="decimal" /></Field>}
      <Field label={kind === 'charge' ? L('Datum naknade', 'Charge date') : L('Od', 'From')}><input type="date" style={inputStyle} value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} required /></Field>
      {kind !== 'charge' && <Field label={L('Do (neobavezno)', 'To (optional)')}><input type="date" style={inputStyle} value={f.endDate} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></Field>}
      <Field label={L('Dodatni tekst', 'Extra text')}><input style={inputStyle} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
    </div>
  );
}

/** Turns the form into the API body for a line, a charge or a discount. */
function entryBody(kind: AddKind, f: typeof emptyEntry): Record<string, unknown> {
  if (kind === 'discount') return { kind: f.kind, value: f.value, appliesTo: f.appliesTo, validFrom: f.startDate, validTo: f.endDate || null, label: f.label };
  if (kind === 'usage') return { itemId: f.itemId, includedQuantity: f.includedQuantity || '0', unitPrice: f.unitPrice || null, discountPercent: f.discountPercent || null, minimumCharge: f.minimumCharge || null, startDate: f.startDate, endDate: f.endDate || null, note: f.note };
  const common = { itemId: f.itemId, quantity: f.quantity, unitPrice: f.unitPrice || null, discountPercent: f.discountPercent || null, note: f.note };
  return kind === 'line' ? { ...common, startDate: f.startDate, endDate: f.endDate || null } : { ...common, chargeDate: f.startDate };
}

function KindPicker({ kind, setKind }: { kind: AddKind; setKind: (k: AddKind) => void }) {
  const { L } = useI18n();
  return (
    <div className="tabs" role="tablist">
      {(['line', 'usage', 'charge', 'discount'] as AddKind[]).map((k) => (
        <button type="button" key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>
          {{ line: L('Pretplata', 'Subscription'), usage: L('Potrošnja', 'Usage'), charge: L('Jednokratna naknada', 'One-time charge'), discount: L('Popust', 'Discount') }[k]}
        </button>
      ))}
    </div>
  );
}

function AddToDraft({ k }: { k: ContractDetail }) {
  const { L } = useI18n();
  const catalog = useCatalog();
  const [kind, setKind] = useState<AddKind>('line');
  const [f, setF] = useState({ ...emptyEntry, startDate: k.startDate });
  const add = useContractMutation(k.id, () => api.post(`/api/contracts/${k.id}/${{ line: 'lines', usage: 'usage-lines', charge: 'charges', discount: 'discounts' }[kind]}`, entryBody(kind, f)));
  return (
    <form className="card soft sec" onSubmit={(e) => { e.preventDefault(); add.mutate(undefined, { onSuccess: () => setF({ ...emptyEntry, startDate: k.startDate }) }); }}>
      <h3>{L('Dodaj u nacrt', 'Add to the draft')}</h3>
      <KindPicker kind={kind} setKind={setKind} />
      <ErrorNote error={add.error ?? catalog.error} />
      <EntryFields kind={kind} f={f} setF={setF} catalog={catalog.data ?? []} />
      <button className="btn p" type="submit">{L('Dodaj', 'Add')}</button>
    </form>
  );
}

function Activate({ k }: { k: ContractDetail }) {
  const { L } = useI18n();
  const [reason, setReason] = useState('');
  const request = useContractMutation(k.id, () => api.post(`/api/contracts/${k.id}/activation-requests`, { reason }));
  return (
    <form className="card soft sec" onSubmit={(e) => { e.preventDefault(); request.mutate(undefined); }}>
      <h3>{L('Aktivacija (na odobrenje)', 'Activation (for approval)')}</h3>
      <ErrorNote error={request.error} />
      {request.isSuccess && <div className="note ok">{L('Poslano na odobrenje.', 'Sent for approval.')}</div>}
      <Field label={L('Razlog', 'Reason')}><input style={inputStyle} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} placeholder={L('npr. ugovor potpisan 1.11.', 'e.g. contract signed on 1 Nov')} /></Field>
      <button className="btn p" type="submit">{L('Pošalji na odobrenje', 'Send for approval')}</button>
    </form>
  );
}

type AmendKind = AddKind | 'change_quantity' | 'end_line' | 'end_usage' | 'end_contract';

function Amend({ k }: { k: ContractDetail }) {
  const { L } = useI18n();
  const catalog = useCatalog();
  const [kind, setKind] = useState<AmendKind>('change_quantity');
  const [f, setF] = useState(emptyEntry);
  const [target, setTarget] = useState({ lineId: '', date: '', quantity: '' });
  const [reason, setReason] = useState('');
  const openLines = k.lines.filter((l) => l.endDate === null || l.endDate >= new Date().toISOString().slice(0, 10));

  function change(): Record<string, unknown> {
    switch (kind) {
      case 'line': return { op: 'add_line', ...entryBody('line', f) };
      case 'usage': return { op: 'add_usage', ...entryBody('usage', f) };
      case 'end_usage': return { op: 'end_usage', usageLineId: target.lineId, endDate: target.date };
      case 'charge': return { op: 'add_charge', ...entryBody('charge', f) };
      case 'discount': return { op: 'add_discount', ...entryBody('discount', f) };
      case 'change_quantity': return { op: 'change_quantity', lineId: target.lineId, quantity: target.quantity, from: target.date };
      case 'end_line': return { op: 'end_line', lineId: target.lineId, endDate: target.date };
      case 'end_contract': return { op: 'end_contract', endDate: target.date };
    }
  }
  const request = useContractMutation(k.id, () => api.post(`/api/contracts/${k.id}/amendment-requests`, { changes: [change()], reason }));
  const labels: Record<AmendKind, string> = {
    change_quantity: L('Promjena količine', 'Change quantity'), end_line: L('Završi pretplatu', 'End a subscription'), line: L('Nova pretplata', 'New subscription'),
    usage: L('Nova potrošnja', 'New usage'), end_usage: L('Završi potrošnju', 'End usage'),
    charge: L('Jednokratna naknada', 'One-time charge'), discount: L('Popust', 'Discount'), end_contract: L('Raskid ugovora', 'End the contract'),
  };

  return (
    <form className="card soft sec" onSubmit={(e) => { e.preventDefault(); request.mutate(undefined); }}>
      <h3>{L('Izmjena ugovora (na odobrenje)', 'Contract amendment (for approval)')}</h3>
      <p style={{ color: 'var(--mute)' }}>{L('Izmjena vrijedi tek nakon zadnjeg fakturiranog dana. Za ranije datume izdaje se odobrenje (credit note).', 'A change takes effect only after the last invoiced day. Earlier dates need a credit note.')}</p>
      <div className="tabs" role="tablist">
        {(Object.keys(labels) as AmendKind[]).map((a) => <button type="button" key={a} className={kind === a ? 'on' : ''} onClick={() => setKind(a)}>{labels[a]}</button>)}
      </div>
      <ErrorNote error={request.error ?? catalog.error} />
      {request.isSuccess && <div className="note ok">{L('Poslano na odobrenje.', 'Sent for approval.')}</div>}
      {(kind === 'line' || kind === 'usage' || kind === 'charge' || kind === 'discount') && <EntryFields kind={kind} f={f} setF={setF} catalog={catalog.data ?? []} />}
      {(kind === 'change_quantity' || kind === 'end_line' || kind === 'end_usage' || kind === 'end_contract') && (
        <div className="grid g3">
          {kind === 'end_usage' && (
            <Field label={L('Potrošnja', 'Usage')}>
              <select style={inputStyle} value={target.lineId} onChange={(e) => setTarget({ ...target, lineId: e.target.value })} required>
                <option value="">—</option>
                {k.usageLines.filter((u) => u.endDate === null).map((u) => <option key={u.id} value={u.id}>{u.itemCode} ({L('od', 'from')} {u.startDate})</option>)}
              </select>
            </Field>
          )}
          {(kind === 'change_quantity' || kind === 'end_line') && (
            <Field label={L('Pretplata', 'Subscription')}>
              <select style={inputStyle} value={target.lineId} onChange={(e) => setTarget({ ...target, lineId: e.target.value })} required>
                <option value="">—</option>
                {openLines.map((l) => <option key={l.id} value={l.id}>{l.itemCode} × {l.quantity} ({L('od', 'from')} {l.startDate})</option>)}
              </select>
            </Field>
          )}
          {kind === 'change_quantity' && <Field label={L('Nova količina', 'New quantity')}><input style={inputStyle} value={target.quantity} onChange={(e) => setTarget({ ...target, quantity: e.target.value })} required inputMode="decimal" /></Field>}
          <Field label={kind === 'change_quantity' ? L('Vrijedi od', 'Effective from') : L('Zadnji dan', 'Last day')}>
            <input type="date" style={inputStyle} value={target.date} onChange={(e) => setTarget({ ...target, date: e.target.value })} required />
          </Field>
        </div>
      )}
      <Field label={L('Razlog', 'Reason')}><input style={inputStyle} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} /></Field>
      <button className="btn p" type="submit">{L('Pošalji na odobrenje', 'Send for approval')}</button>
    </form>
  );
}

/** "What would this contract bill for month X?" The invoice run uses the same calculation. */
function MonthPreview({ k }: { k: ContractDetail }) {
  const { L, lang } = useI18n();
  const [month, setMonth] = useState(() => (k.startDate > new Date().toISOString().slice(0, 7) ? k.startDate.slice(0, 7) : new Date().toISOString().slice(0, 7)));
  const q = useQuery({ queryKey: ['contract-charges', k.id, month], queryFn: () => api.get<MonthCharges>(`/api/contracts/${k.id}/charges?month=${month}`), enabled: /^\d{4}-\d{2}$/.test(month) });
  const d = q.data;
  return (
    <div className="card sec">
      <h2>{L('Obračun za mjesec', 'Charges for a month')}</h2>
      <Field label={L('Mjesec', 'Month')}><input type="month" style={{ ...inputStyle, maxWidth: 200 }} value={month} onChange={(e) => setMonth(e.target.value)} /></Field>
      <ErrorNote error={q.error} />
      {d && d.problems.length > 0 && <div className="note bad"><ul style={{ margin: 0 }}>{d.problems.map((p, i) => <li key={i}>{p.message}</li>)}</ul></div>}
      {d && (
        <div className="scroll">
          <table>
            <thead><tr><th>{L('Stavka', 'Item')}</th><th>{L('Razdoblje usluge', 'Service period')}</th><th>{L('Izračun', 'Working')}</th><th className="r">{L('Neto', 'Net')}</th></tr></thead>
            <tbody>
              {d.recurring.map((r) => <tr key={r.lineId}><td><code>{r.itemCode}</code> {r.itemName}</td><td>{r.servicePeriod.start} – {r.servicePeriod.end}</td><td>{r.explanation}</td><td className="r">{formatDecimal(r.netAmount, lang)}</td></tr>)}
              {d.oneTime.map((c) => <tr key={c.chargeId}><td><code>{c.itemCode}</code> {c.itemName}</td><td>{c.chargeDate}</td><td>{c.explanation}</td><td className="r">{formatDecimal(c.netAmount, lang)}</td></tr>)}
              {d.recurring.length + d.oneTime.length === 0 && <tr><td colSpan={4}>{d.period ? L('Ništa za naplatu.', 'Nothing to bill.') : L('U ovom mjesecu ne počinje razdoblje naplate.', 'No billing period starts in this month.')}</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {d && d.discounts.length > 0 && <p style={{ color: 'var(--mute)' }}>{L('Popusti na razini računa raspodjeljuju se na stavke pri obračunu:', 'Invoice-level discounts are spread over the lines in the invoice run:')} {d.discounts.map((x) => x.label).join(', ')}</p>}
    </div>
  );
}
