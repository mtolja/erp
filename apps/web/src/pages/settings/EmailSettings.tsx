import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { ErrorNote } from '../../components/ErrorNote';
import { Field, inputStyle } from '../../components/Field';
import { useI18n } from '../../i18n/i18n';

interface Sender {
  fromAddress: string;
  fromName: string;
  replyTo: string | null;
  bcc: string | null;
}
interface Template {
  language: 'hr' | 'en';
  version: number | null;
  subject: string;
  body: string;
}
interface EmailSettingsData {
  mode: string;
  sender: Sender | null;
  templates: Template[];
  variables: Record<string, string>;
}

/**
 * Settings → Email: who invoice emails come from and what they say. The mail server and its
 * password are set on the server (Ansible), not here.
 */
export function EmailSettingsPage() {
  const { L } = useI18n();
  const q = useQuery({ queryKey: ['email-settings'], queryFn: () => api.get<EmailSettingsData>('/api/settings/email') });
  return (
    <>
      <div className="head">
        <div>
          <h1>{L('Postavke e-pošte', 'Email settings')}</h1>
          <p>{L('Pošiljatelj i tekst e-pošte s računom. Svaka promjena je nova verzija; poslane poruke se ne mijenjaju.', 'Sender and text of the invoice email. Each change is a new version; sent messages never change.')}</p>
        </div>
      </div>
      <ErrorNote error={q.error} />
      {q.data && (
        <>
          {q.data.mode === 'log' && <div className="note warn">{L('Probni način: poruke se bilježe, ali ne šalju.', 'Test mode: messages are logged, not sent.')}</div>}
          <SenderForm sender={q.data.sender} />
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 16 }}>
            {q.data.templates.map((t) => <TemplateForm key={t.language} t={t} />)}
          </div>
          <div className="card sec">
            <h3>{L('Dopuštena polja', 'Allowed placeholders')}</h3>
            <table><tbody>{Object.entries(q.data.variables).map(([k, v]) => <tr key={k}><td><code>{`{{${k}}}`}</code></td><td>{v}</td></tr>)}</tbody></table>
          </div>
        </>
      )}
    </>
  );
}

function SenderForm({ sender }: { sender: Sender | null }) {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const [s, setS] = useState<Sender>({ fromAddress: '', fromName: '', replyTo: null, bcc: null });
  const [reason, setReason] = useState('');
  useEffect(() => { if (sender) setS(sender); }, [sender]);
  const save = useMutation({ mutationFn: () => api.post('/api/settings/email/requests', { ...s, reason }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['approvals'] }) });
  const canEdit = hasRole('billing_admin', 'org_owner');
  return (
    <form className="card sec" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <h3>{L('Pošiljatelj', 'Sender')}</h3>
      <p style={{ color: 'var(--mute)', fontSize: 13 }}>{L('Promjenu pošiljatelja odobrava druga osoba (administrator naplate ili vlasnik).', 'A change of sender is approved by a second person (billing admin or owner).')}</p>
      {!sender && <div className="note bad">{L('Pošiljatelj nije podešen: računi se ne šalju e-poštom dok se ne upiše.', 'No sender set up: invoices are not emailed until one is entered.')}</div>}
      <fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '0 16px' }}>
        <Field label={L('Adresa pošiljatelja (From)', 'From address')} hint={L('Samo na domeni sa SPF/DKIM/DMARC postavkama', 'Only on a domain with SPF/DKIM/DMARC set up')}><input style={inputStyle} type="email" required value={s.fromAddress} onChange={(e) => setS({ ...s, fromAddress: e.target.value })} /></Field>
        <Field label={L('Ime pošiljatelja', 'From name')} hint={L('Npr. naziv tvrtke', 'E.g. the company name')}><input style={inputStyle} required value={s.fromName} onChange={(e) => setS({ ...s, fromName: e.target.value })} /></Field>
        <Field label={L('Odgovor na (Reply-To)', 'Reply-To')} hint={L('Kamo stižu odgovori kupaca', 'Where customer replies go')}><input style={inputStyle} type="email" value={s.replyTo ?? ''} onChange={(e) => setS({ ...s, replyTo: e.target.value || null })} /></Field>
        <Field label={L('Skrivena kopija (BCC)', 'BCC')} hint={L('Npr. arhivski sandučić', 'E.g. an archive mailbox')}><input style={inputStyle} type="email" value={s.bcc ?? ''} onChange={(e) => setS({ ...s, bcc: e.target.value || null })} /></Field>
      </fieldset>
      {canEdit && <Field label={L('Razlog promjene', 'Reason for the change')}><input style={inputStyle} required minLength={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>}
      <ErrorNote error={save.error} />
      {save.isSuccess && <div className="note ok">{L('Poslano na odobrenje.', 'Sent for approval.')} <Link to="/approvals">{L('Odobrenja', 'Approvals')}</Link></div>}
      {canEdit && <button className="btn p" type="submit" disabled={save.isPending}>{L('Pošalji na odobrenje', 'Request approval')}</button>}
    </form>
  );
}

function TemplateForm({ t }: { t: Template }) {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const [subject, setSubject] = useState(t.subject);
  const [body, setBody] = useState(t.body);
  const save = useMutation({ mutationFn: () => api.put('/api/settings/email/templates', { language: t.language, subject, body }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['email-settings'] }) });
  const canEdit = hasRole('billing_admin', 'org_owner');
  return (
    <form className="card sec" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <h3>{t.language === 'hr' ? L('Hrvatski predložak', 'Croatian template') : L('Engleski predložak', 'English template')} <span className="pill">{t.version ? `v${t.version}` : L('zadano', 'default')}</span></h3>
      {t.language === 'en' && <p style={{ color: 'var(--mute)', fontSize: 13 }}>{L('Koristi se i za kupce na jezicima bez vlastitog predloška.', 'Also used for customers whose language has no template.')}</p>}
      <fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0 }}>
        <Field label={L('Predmet', 'Subject')}><input style={inputStyle} required maxLength={200} value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
        <Field label={L('Tekst', 'Body')}><textarea style={{ ...inputStyle, minHeight: 220 }} required value={body} onChange={(e) => setBody(e.target.value)} /></Field>
      </fieldset>
      <ErrorNote error={save.error} />
      {save.isSuccess && <div className="note ok">{L('Spremljeno kao nova verzija.', 'Saved as a new version.')}</div>}
      {canEdit && <button className="btn p" type="submit" disabled={save.isPending}>{L('Spremi', 'Save')}</button>}
    </form>
  );
}
