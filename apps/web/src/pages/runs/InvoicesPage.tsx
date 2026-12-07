import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../api/client';
import { ErrorNote } from '../../components/ErrorNote';
import { inputStyle } from '../../components/Field';
import { formatDecimal } from '../../components/format';
import { useI18n } from '../../i18n/i18n';
import { documentTypeText } from './CorrectionsPanel';
import { kindText, type IssuedInvoice } from './types';

/** Issued invoices, newest first. Delivery, MER and payment states are added by their modules. */
export function InvoicesPage() {
  const { L, lang } = useI18n();
  const [search, setSearch] = useState('');
  const q = useQuery({ queryKey: ['invoices', search], queryFn: () => api.get<IssuedInvoice[]>(`/api/invoices${search ? `?search=${encodeURIComponent(search)}` : ''}`) });
  return (
    <>
      <div className="head"><div><h1>{L('Računi', 'Invoices')}</h1><p>{L('Izdani računi su zaključani; ispravak ide novim dokumentom.', 'Issued invoices are locked; a correction is a new document.')}</p></div></div>
      <input style={{ ...inputStyle, maxWidth: 320, marginBottom: 12 }} placeholder={L('Broj ili kupac', 'Number or customer')} value={search} onChange={(e) => setSearch(e.target.value)} />
      <ErrorNote error={q.error} />
      <div className="scroll">
        <table>
          <thead><tr><th>{L('Broj', 'Number')}</th><th>{L('Datum', 'Date')}</th><th>{L('Kupac', 'Customer')}</th><th>{L('Račun grupe', 'Group invoice')}</th><th>{L('Poziv na broj', 'Payment reference')}</th><th>{L('Dospijeće', 'Due')}</th><th className="r">{L('Ukupno', 'Total')}</th></tr></thead>
          <tbody>
            {q.data?.map((i) => (
              <tr key={i.id}>
                <td><Link to={`/invoices/${i.id}`}>{i.number}</Link>{i.documentType !== 'invoice' && <> <span className="pill warn">{documentTypeText(i.documentType, L)}</span></>}</td><td>{i.invoiceDate}</td><td><Link to={`/customers/${i.customerId}`}>{i.customerName}</Link></td>
                <td>{kindText(i.kind, L)}</td><td><code>{i.paymentReference}</code></td><td>{i.dueDate}</td><td className="r">{formatDecimal(i.grandTotal, lang)} {i.currency}</td>
              </tr>
            ))}
            {q.data?.length === 0 && <tr><td colSpan={7}>{L('Još nema izdanih računa.', 'No issued invoices yet.')}</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
