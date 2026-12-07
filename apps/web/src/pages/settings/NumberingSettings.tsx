import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { ErrorNote } from '../../components/ErrorNote';
import { Field, inputStyle } from '../../components/Field';
import { useI18n } from '../../i18n/i18n';

interface NumberingConfig {
  numberFormat: string;
  premises: string;
  device: string;
  referenceModel: string;
  referenceFormat: string;
}
interface NumberingView {
  default: NumberingConfig;
  versions: (NumberingConfig & { validFrom: string; approvalId: string | null })[];
  lastIssued?: { number: string; invoice_date: string; payment_reference_model: string; payment_reference: string };
}

/** Invoice number and payment reference formats; a change takes effect from a date after approval. */
export function NumberingSettings() {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['numbering'], queryFn: () => api.get<NumberingView>('/api/settings/numbering') });
  const current = q.data?.versions[0] ?? q.data?.default;
  const [f, setF] = useState({ validFrom: '', numberFormat: '{seq}-{premises}-{device}', premises: '1', device: '1', referenceFormat: '{yy}-{mm}-{seq}', reason: '' });
  const request = useMutation({ mutationFn: () => api.post('/api/settings/numbering/requests', f), onSuccess: () => void qc.invalidateQueries({ queryKey: ['approvals'] }) });

  return (
    <>
      <h2>{L('Brojevi računa i poziv na broj', 'Invoice numbers and payment reference')}</h2>
      <ErrorNote error={q.error} />
      {current && (
        <p>
          {L('Sada', 'Now')}: <code>{current.numberFormat}</code> ({L('prostor', 'premises')} {current.premises}, {L('uređaj', 'device')} {current.device}) · <code>{current.referenceModel} {current.referenceFormat}</code>
          {q.data?.lastIssued && <> · {L('zadnji izdan', 'last issued')} <strong>{q.data.lastIssued.number}</strong> ({q.data.lastIssued.payment_reference_model} {q.data.lastIssued.payment_reference})</>}
        </p>
      )}
      <p style={{ color: 'var(--mute)' }}>{L('Redni broj kreće od 1 svake godine i dijele ga računi, storno i odobrenja. Promjena formata ne mijenja izdane brojeve.', 'The sequence starts at 1 each year and is shared by invoices, storno and credit notes. A format change never renumbers issued documents.')}</p>
      {hasRole('tax_manager', 'org_owner', 'billing_admin') && (
        <form className="card soft sec" onSubmit={(e) => { e.preventDefault(); request.mutate(); }}>
          <h3>{L('Promjena formata (odobrava porezni odgovorni)', 'Change the format (approved by the tax-compliance owner)')}</h3>
          <ErrorNote error={request.error} />
          {request.isSuccess && <div className="note ok">{L('Poslano na odobrenje.', 'Sent for approval.')}</div>}
          <div className="grid g3">
            <Field label={L('Vrijedi od', 'Valid from')}><input type="date" style={inputStyle} value={f.validFrom} onChange={(e) => setF({ ...f, validFrom: e.target.value })} required /></Field>
            <Field label={L('Format broja', 'Number format')} hint="{seq} {premises} {device} {yyyy}"><input style={inputStyle} value={f.numberFormat} onChange={(e) => setF({ ...f, numberFormat: e.target.value })} required /></Field>
            <Field label={L('Poslovni prostor', 'Business premises')}><input style={inputStyle} value={f.premises} onChange={(e) => setF({ ...f, premises: e.target.value })} required /></Field>
            <Field label={L('Naplatni uređaj', 'Issuing device')}><input style={inputStyle} value={f.device} onChange={(e) => setF({ ...f, device: e.target.value })} required /></Field>
            <Field label={L('Poziv na broj (HR00)', 'Payment reference (HR00)')} hint="{yy} {yyyy} {mm} {seq}"><input style={inputStyle} value={f.referenceFormat} onChange={(e) => setF({ ...f, referenceFormat: e.target.value })} required /></Field>
            <Field label={L('Razlog', 'Reason')}><input style={inputStyle} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} required minLength={3} /></Field>
          </div>
          <button className="btn p" type="submit">{L('Pošalji na odobrenje', 'Send for approval')}</button>
        </form>
      )}
    </>
  );
}
