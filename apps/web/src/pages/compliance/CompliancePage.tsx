import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { ErrorNote } from '../../components/ErrorNote';
import { Field, inputStyle } from '../../components/Field';
import { useI18n } from '../../i18n/i18n';
import { addMonths, CALENDAR_EDITOR_ROLES, CLOSER_ROLES, lastMonth, PACKAGE_ROLES, type BookkeeperPackage, type BookkeeperSettings, type CalendarItem, type PeriodStatus } from './types';

type Tab = 'calendar' | 'close' | 'bookkeeper';

/**
 * Usklađenost (gap review C2, C3; phase 1E): the deadlines that matter, the month-end check that
 * everything went to MER on time, the monthly close, and the package for the bookkeeper.
 */
export function CompliancePage() {
  const { L } = useI18n();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || 'calendar';
  const period = params.get('period') || lastMonth();
  const go = (t: Tab, p = period) => setParams({ tab: t, period: p });
  return (
    <>
      <div className="head">
        <div>
          <h1>{L('Usklađenost i zaključak mjeseca', 'Compliance and month-end')}</h1>
          <p>{L('Rokovi, provjera da je sve prijavljeno preko MER-a, zaključak mjeseca i paket za knjigovođu.', 'Deadlines, the check that everything was reported through MER, the monthly close and the bookkeeper package.')}</p>
        </div>
      </div>
      <div className="tabs" role="tablist">
        {(['calendar', 'close', 'bookkeeper'] as Tab[]).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => go(t)}>
            {{ calendar: L('Kalendar', 'Calendar'), close: L('Zaključak mjeseca', 'Month-end close'), bookkeeper: L('Knjigovođa', 'Bookkeeper') }[t]}
          </button>
        ))}
      </div>
      {tab === 'calendar' && <CalendarTab />}
      {tab !== 'calendar' && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12 }}>
          <button className="btn" onClick={() => go(tab, addMonths(period, -1))} aria-label={L('Prethodni mjesec', 'Previous month')}>←</button>
          <strong style={{ minWidth: 90, textAlign: 'center' }}>{period.slice(5)}/{period.slice(0, 4)}</strong>
          <button className="btn" onClick={() => go(tab, addMonths(period, 1))} aria-label={L('Sljedeći mjesec', 'Next month')}>→</button>
        </div>
      )}
      {tab === 'close' && <CloseTab period={period} />}
      {tab === 'bookkeeper' && <BookkeeperTab period={period} />}
    </>
  );
}

// -------------------------------------------------------------------- calendar

function CalendarTab() {
  const { L, lang } = useI18n();
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const [months, setMonths] = useState(3);
  const from = addMonths(lastMonth(), 1);
  const to = addMonths(from, months - 1);
  const q = useQuery({ queryKey: ['compliance-calendar', from, to], queryFn: () => api.get<CalendarItem[]>(`/api/compliance/calendar?from=${from}&to=${to}`) });
  const done = useMutation({
    mutationFn: (id: string) => api.post(`/api/compliance/events/${id}/done`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['compliance-calendar'] }),
  });
  const tone = { done: 'ok', open: 'warn', external: '' } as const;
  const statusText = (i: CalendarItem) => (i.status === 'done' ? L('gotovo', 'done') : i.status === 'external' ? L('knjigovođa', 'bookkeeper') : i.overdue ? L('kasni', 'overdue') : L('otvoreno', 'open'));
  return (
    <>
      <ErrorNote error={q.error ?? done.error} />
      <div className="scroll">
        <table>
          <thead><tr><th>{L('Rok', 'Due')}</th><th>{L('Što', 'What')}</th><th>{L('Vrsta', 'Kind')}</th><th>{L('Status', 'Status')}</th><th /></tr></thead>
          <tbody>
            {q.data?.map((i) => (
              <tr key={i.id}>
                <td style={{ whiteSpace: 'nowrap' }}>{i.due}</td>
                <td>
                  {i.link ? <Link to={i.link}>{lang === 'hr' ? i.titleHr : i.titleEn}</Link> : lang === 'hr' ? i.titleHr : i.titleEn}
                  {i.note && <div className="small" style={{ color: 'var(--mute)', whiteSpace: 'pre-line' }}>{i.note}</div>}
                </td>
                <td>{{ regulatory: L('propis', 'regulation'), tax: L('porez', 'tax'), mer: 'MER', internal: L('interno', 'internal') }[i.category]}</td>
                <td><span className={`pill ${i.overdue ? 'bad' : tone[i.status]}`}>{statusText(i)}</span></td>
                <td>{i.kind === 'event' && i.status === 'open' && hasRole(...CALENDAR_EDITOR_ROLES) && <button className="btn" onClick={() => done.mutate(i.id.slice(6))}>{L('Označi gotovo', 'Mark done')}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {months < 15 && <button className="btn sec" onClick={() => setMonths(15)}>{L('Prikaži sljedećih 15 mjeseci', 'Show the next 15 months')}</button>}
      {hasRole(...CALENDAR_EDITOR_ROLES) && <NewEvent />}
    </>
  );
}

function NewEvent() {
  const { L } = useI18n();
  const qc = useQueryClient();
  const [f, setF] = useState({ titleHr: '', titleEn: '', category: 'tax', dueOn: '', note: '' });
  const add = useMutation({
    mutationFn: () => api.post('/api/compliance/events', { ...f, note: f.note || null }),
    onSuccess: () => {
      setF({ titleHr: '', titleEn: '', category: 'tax', dueOn: '', note: '' });
      void qc.invalidateQueries({ queryKey: ['compliance-calendar'] });
    },
  });
  return (
    <form className="card sec" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
      <h2 style={{ marginTop: 0 }}>{L('Dodaj datum', 'Add a date')}</h2>
      <div className="grid g2" style={{ gap: '0 14px', alignItems: 'start' }}>
        <Field label={L('Naziv (HR)', 'Title (HR)')}><input style={inputStyle} value={f.titleHr} onChange={(e) => setF({ ...f, titleHr: e.target.value })} required minLength={3} /></Field>
        <Field label={L('Naziv (EN)', 'Title (EN)')}><input style={inputStyle} value={f.titleEn} onChange={(e) => setF({ ...f, titleEn: e.target.value })} required minLength={3} /></Field>
        <Field label={L('Rok', 'Due')}><input type="date" style={inputStyle} value={f.dueOn} onChange={(e) => setF({ ...f, dueOn: e.target.value })} required /></Field>
        <Field label={L('Vrsta', 'Kind')}>
          <select style={inputStyle} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
            <option value="regulatory">{L('Propis', 'Regulation')}</option>
            <option value="tax">{L('Porez', 'Tax')}</option>
            <option value="mer">MER</option>
            <option value="internal">{L('Interno', 'Internal')}</option>
          </select>
        </Field>
      </div>
      <Field label={L('Napomena', 'Note')}><input style={inputStyle} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      <ErrorNote error={add.error} />
      <button className="btn p" type="submit" disabled={add.isPending}>{L('Dodaj', 'Add')}</button>
    </form>
  );
}

// -------------------------------------------------------------------- month-end close

function CloseTab({ period }: { period: string }) {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const q = useQuery({ queryKey: ['period', period], queryFn: () => api.get<PeriodStatus>(`/api/compliance/periods/${period}`) });
  const act = useMutation({
    mutationFn: (a: 'close' | 'reopen') => api.post<PeriodStatus>(`/api/compliance/periods/${period}/${a}`, a === 'close' ? { note: note || null } : { reason }),
    onSuccess: (s) => {
      qc.setQueryData(['period', period], s);
      void qc.invalidateQueries({ queryKey: ['compliance-calendar'] });
      setNote('');
      setReason('');
    },
  });
  const s = q.data;
  if (!s) return <ErrorNote error={q.error} />;
  const closed = s.close?.state === 'closed';
  const blocks = s.checks.filter((c) => c.severity === 'block');
  return (
    <>
      {closed && (
        <div className="note ok">
          <strong>{L('Mjesec je zaključen', 'The month is closed')}</strong> · {s.close!.closedBy} · {s.close!.closedAt.slice(0, 10)}
          {s.close!.note && <div>{s.close!.note}</div>}
        </div>
      )}
      {s.close?.state === 'reopened' && <div className="note warn">{L('Ponovno otvoren', 'Reopened')} {s.close.reopenedAt?.slice(0, 10)}: {s.close.reopenReason}</div>}
      {!s.ended && <div className="note info">{L('Mjesec još nije završio. Provjera pokazuje trenutno stanje.', 'The month has not ended yet. The check shows the current state.')}</div>}
      {s.checks.length === 0 && <div className="note ok">{L('Sve provjere su prošle: sve je prijavljeno preko MER-a i paket za knjigovođu je poslan.', 'All checks pass: everything was reported through MER and the bookkeeper package was sent.')}</div>}
      {s.checks.map((c) => (
        <div key={c.code} className="card" style={{ marginBottom: 12 }}>
          <h3 style={{ marginTop: 0 }}><span className={`pill ${c.severity === 'block' ? 'bad' : 'warn'}`}>{c.severity === 'block' ? L('blokira zaključak', 'blocks the close') : L('upozorenje', 'warning')}</span> {c.title}</h3>
          <p className="small" style={{ color: 'var(--mute)' }}>{c.action}</p>
          {c.items.length > 0 && (
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {c.items.map((i, k) => <li key={k}>{i.link ? <Link to={i.link}>{i.label}</Link> : i.label}{i.detail && <span className="small" style={{ color: 'var(--mute)' }}> · {i.detail}</span>}</li>)}
            </ul>
          )}
        </div>
      ))}
      {!closed && hasRole(...CLOSER_ROLES) && s.ended && (
        <form className="card sec" onSubmit={(e) => { e.preventDefault(); act.mutate('close'); }}>
          <h2 style={{ marginTop: 0 }}>{L('Zaključi mjesec', 'Close the month')}</h2>
          {blocks.length > 0 ? (
            <p>{L('Riješite stavke koje blokiraju zaključak.', 'Resolve the items that block the close.')}</p>
          ) : (
            <Field label={s.checks.length ? L('Napomena (obavezna zbog upozorenja)', 'Note (required because of the warnings)') : L('Napomena', 'Note')}>
              <input style={inputStyle} value={note} onChange={(e) => setNote(e.target.value)} required={s.checks.length > 0} />
            </Field>
          )}
          <button className="btn p" type="submit" disabled={!s.canClose || act.isPending}>{L('Zaključi', 'Close')} {period}</button>
        </form>
      )}
      {closed && hasRole('org_owner') && (
        <form className="card sec" onSubmit={(e) => { e.preventDefault(); act.mutate('reopen'); }}>
          <Field label={L('Razlog ponovnog otvaranja', 'Reason to reopen')}><input style={inputStyle} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} /></Field>
          <button className="btn d" type="submit" disabled={act.isPending}>{L('Ponovno otvori', 'Reopen')}</button>
        </form>
      )}
      <ErrorNote error={act.error} />
    </>
  );
}

// -------------------------------------------------------------------- bookkeeper

function BookkeeperTab({ period }: { period: string }) {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['bookkeeper-packages', period], queryFn: () => api.get<BookkeeperPackage[]>(`/api/bookkeeper/packages?period=${period}`) });
  const settings = useQuery({ queryKey: ['bookkeeper-settings'], queryFn: () => api.get<BookkeeperSettings | null>('/api/bookkeeper/settings') });
  const refresh = () => qc.invalidateQueries({ queryKey: ['bookkeeper-packages', period] });
  const prepare = useMutation({ mutationFn: () => api.post('/api/bookkeeper/packages', { period }), onSuccess: refresh });
  const send = useMutation({ mutationFn: (id: string) => api.post(`/api/bookkeeper/packages/${id}/send`), onSuccess: refresh });
  const can = hasRole(...PACKAGE_ROLES);
  return (
    <>
      <p style={{ color: 'var(--mute)', maxWidth: '75ch' }}>
        {L('Hrvatske e-račune knjigovođa preuzima u MER-u. Paket sadrži ostalo: PDF računa inozemnim kupcima, dokumente ulaznih računa izvan MER-a, popise svih dokumenata i PDV po državama (za PDV prijavu i ZP). Knjigovođa dobiva poveznicu koja istječe; preuzimanja se bilježe.', 'The bookkeeper takes Croatian e-invoices from MER. The package holds the rest: PDFs of invoices to foreign customers, documents of non-MER supplier invoices, lists of all documents and VAT by country (for the VAT return and ZP). The bookkeeper gets a link that expires; downloads are logged.')}
      </p>
      <ErrorNote error={q.error ?? prepare.error ?? send.error} />
      {can && <button className="btn p" onClick={() => prepare.mutate()} disabled={prepare.isPending}>{q.data?.length ? L('Pripremi novu verziju', 'Prepare a new version') : L('Pripremi paket', 'Prepare package')}</button>}
      <div className="sec">
        {q.data?.length === 0 && <p style={{ color: 'var(--mute)' }}>{L('Za ovaj mjesec još nema paketa.', 'No package for this month yet.')}</p>}
        {q.data?.map((p) => (
          <div key={p.id} className="card" style={{ marginBottom: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <div>
                <strong>{p.fileName}</strong> <span className={`pill ${p.state === 'sent' ? 'ok' : p.state === 'prepared' ? 'warn' : ''}`}>{{ prepared: L('pripremljen', 'prepared'), sent: L('poslan', 'sent'), superseded: L('zamijenjen', 'superseded') }[p.state]}</span>
                <div className="small" style={{ color: 'var(--mute)' }}>{Math.ceil(p.sizeBytes / 1024)} KB · {L('pripremljen', 'prepared')} {p.preparedAt.slice(0, 16).replace('T', ' ')}</div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <a className="btn" href={`/api/bookkeeper/packages/${p.id}/file`}>{L('Preuzmi', 'Download')}</a>
                {can && p.state !== 'superseded' && <button className="btn p" disabled={send.isPending || !settings.data} onClick={() => send.mutate(p.id)}>{p.state === 'sent' ? L('Pošalji novu poveznicu', 'Send a new link') : L('Pošalji knjigovođi', 'Send to bookkeeper')}</button>}
              </div>
            </div>
            <dl className="kv" style={{ marginTop: 10 }}>
              <dt>{L('Izlazni', 'Outbound')}</dt><dd>{p.contents.outbound.total} {L('dokumenata', 'documents')} · {p.contents.outbound.pdfs} PDF · {p.contents.outbound.viaMer} {L('preko MER-a', 'via MER')}</dd>
              <dt>{L('Ulazni', 'Inbound')}</dt><dd>{p.contents.inbound.files} {L('izvan MER-a s datotekama', 'non-MER with files')} · {p.contents.inbound.viaMer} {L('preko MER-a', 'via MER')}{p.contents.inbound.pending > 0 && ` · ${p.contents.inbound.pending} ${L('još na provjeri', 'still in review')}`}</dd>
              {p.sentAt && <><dt>{L('Poslano', 'Sent')}</dt><dd>{p.sentTo} · {p.sentAt.slice(0, 10)} · {L('poveznica vrijedi do', 'link valid until')} {p.linkExpiresAt?.slice(0, 10)}</dd></>}
              {p.sentAt && <><dt>{L('Preuzimanja', 'Downloads')}</dt><dd>{p.downloads.length ? p.downloads.map((d) => `${d.at.slice(0, 16).replace('T', ' ')}${d.ip ? ' (' + d.ip + ')' : ''}`).join(', ') : L('još nije preuzeto', 'not downloaded yet')}</dd></>}
              <dt>SHA-256</dt><dd><code className="small">{p.sha256}</code></dd>
            </dl>
          </div>
        ))}
      </div>
      <RecipientCard settings={settings.data ?? null} />
    </>
  );
}

function RecipientCard({ settings }: { settings: BookkeeperSettings | null }) {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const [f, setF] = useState({ recipientName: settings?.recipientName ?? '', recipientEmail: settings?.recipientEmail ?? '', linkValidDays: String(settings?.linkValidDays ?? 14) });
  const req = useMutation({ mutationFn: () => api.put('/api/bookkeeper/settings', { ...f, linkValidDays: Number(f.linkValidDays), reason: L('Primatelj paketa za knjigovođu', 'Bookkeeper package recipient') }) });
  return (
    <div className="card sec">
      <h2 style={{ marginTop: 0 }}>{L('Primatelj', 'Recipient')}</h2>
      {settings ? <p>{settings.recipientName} · <code>{settings.recipientEmail}</code> · {L('poveznica vrijedi', 'link valid for')} {settings.linkValidDays} {L('dana', 'days')}</p> : <p style={{ color: 'var(--mute)' }}>{L('Primatelj još nije postavljen.', 'No recipient set yet.')}</p>}
      {hasRole(...PACKAGE_ROLES) && (
        <form onSubmit={(e) => { e.preventDefault(); req.mutate(); }}>
          <div className="grid g3" style={{ gap: '0 14px', alignItems: 'start' }}>
            <Field label={L('Ime', 'Name')}><input style={inputStyle} value={f.recipientName} onChange={(e) => setF({ ...f, recipientName: e.target.value })} required /></Field>
            <Field label={L('E-pošta', 'Email')}><input type="email" style={inputStyle} value={f.recipientEmail} onChange={(e) => setF({ ...f, recipientEmail: e.target.value })} required /></Field>
            <Field label={L('Poveznica vrijedi (dana)', 'Link valid (days)')}><input style={inputStyle} value={f.linkValidDays} onChange={(e) => setF({ ...f, linkValidDays: e.target.value })} /></Field>
          </div>
          {req.isSuccess ? <div className="note info">{L('Promjena čeka odobrenje financija u ', 'The change waits for finance approval in ')}<Link to="/approvals">{L('Odobrenjima', 'Approvals')}</Link>.</div> : <button className="btn" type="submit" disabled={req.isPending}>{L('Pošalji na odobrenje', 'Send for approval')}</button>}
          <ErrorNote error={req.error} />
        </form>
      )}
    </div>
  );
}
