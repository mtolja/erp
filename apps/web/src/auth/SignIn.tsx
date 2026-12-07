import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import { useI18n } from '../i18n/i18n';

interface Methods {
  entra: boolean;
  devLogin: boolean;
  breakGlass: boolean;
}

const ROLES = ['org_owner', 'billing_admin', 'billing_operator', 'finance_approver', 'tax_manager', 'ap_clerk', 'supplier_invoice_entry', 'payment_approver', 'treasury', 'auditor'];

/** Sign-in messages for the codes the API sends back after a refused Entra sign-in. */
function errorText(code: string, L: (hr: string, en: string) => string): string {
  switch (code) {
    case 'no_role':
      return L('Nemate ulogu u ovoj aplikaciji. Zamolite administratora da vas doda u ERP grupu u Entri.', 'You have no role in this application. Ask an administrator to add you to an ERP group in Entra.');
    case 'mfa_required':
      return L('Za vašu ulogu potrebna je višefaktorska prijava.', 'Multi-factor sign-in is required for your role.');
    case 'user_disabled':
      return L('Vaš račun je onemogućen.', 'Your account is disabled.');
    case 'login_expired':
      return L('Prijava je istekla, pokušajte ponovno.', 'The sign-in expired; please try again.');
    default:
      return L(`Prijava nije uspjela (${code}).`, `Sign-in failed (${code}).`);
  }
}

export function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const { L } = useI18n();
  const methods = useQuery({ queryKey: ['auth-methods'], queryFn: () => api.get<Methods>('/api/auth/methods') });
  const urlError = new URLSearchParams(window.location.search).get('error');
  const [error, setError] = useState<string | null>(urlError ? errorText(urlError, L) : null);
  const [devEmail, setDevEmail] = useState('dev@example.hr');
  const [devRoles, setDevRoles] = useState<string[]>(['org_owner', 'billing_admin']);
  const [showBreakGlass, setShowBreakGlass] = useState(false);
  const [bg, setBg] = useState({ email: '', password: '', totp: '' });

  async function submit(e: FormEvent, url: string, body: object) {
    e.preventDefault();
    setError(null);
    try {
      await api.post(url, body);
      window.history.replaceState(null, '', window.location.pathname === '/signin' ? '/' : window.location.pathname);
      onSignedIn();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    }
  }

  const returnTo = window.location.pathname === '/signin' ? '/' : window.location.pathname;

  return (
    <main style={{ maxWidth: 440, margin: '10vh auto' }}>
      <h1>ERP</h1>
      <p style={{ color: 'var(--mute)' }}>{L('Prijavite se svojim poslovnim računom.', 'Sign in with your work account.')}</p>
      {error && <div className="note bad" role="alert">{error}</div>}

      {methods.data?.entra && (
        <a className="btn p" href={`/api/auth/login?returnTo=${encodeURIComponent(returnTo)}`}>
          {L('Prijava putem Microsofta', 'Sign in with Microsoft')}
        </a>
      )}

      {methods.data?.devLogin && (
        <form className="card sec" onSubmit={(e) => submit(e, '/api/auth/dev-login', { email: devEmail, roles: devRoles })}>
          <h3>{L('Razvojna prijava', 'Development sign-in')}</h3>
          <p style={{ fontSize: 13, color: 'var(--mute)' }}>{L('Samo za lokalni razvoj; isključeno u produkciji.', 'Local development only; disabled in production.')}</p>
          <label>
            Email <input value={devEmail} onChange={(e) => setDevEmail(e.target.value)} />
          </label>
          <fieldset style={{ border: 0, padding: 0, margin: '8px 0' }}>
            {ROLES.map((r) => (
              <label key={r} style={{ display: 'block', fontSize: 13 }}>
                <input type="checkbox" checked={devRoles.includes(r)} onChange={(e) => setDevRoles(e.target.checked ? [...devRoles, r] : devRoles.filter((x) => x !== r))} /> {r}
              </label>
            ))}
          </fieldset>
          <button className="btn p" type="submit">{L('Prijava', 'Sign in')}</button>
        </form>
      )}

      <p className="sec">
        <button className="btn" onClick={() => setShowBreakGlass(!showBreakGlass)}>
          {L('Hitni pristup (kad Entra nije dostupna)', 'Emergency access (when Entra is down)')}
        </button>
      </p>
      {showBreakGlass && (
        <form className="card" onSubmit={(e) => submit(e, '/api/auth/break-glass', bg)}>
          <p style={{ fontSize: 13, color: 'var(--mute)' }}>{L('Svaka prijava se bilježi i javlja.', 'Every use is recorded and alerted.')}</p>
          <label style={{ display: 'block' }}>Email <input value={bg.email} onChange={(e) => setBg({ ...bg, email: e.target.value })} /></label>
          <label style={{ display: 'block' }}>{L('Lozinka', 'Password')} <input type="password" value={bg.password} onChange={(e) => setBg({ ...bg, password: e.target.value })} /></label>
          <label style={{ display: 'block' }}>{L('Kôd iz aplikacije', 'Authenticator code')} <input inputMode="numeric" value={bg.totp} onChange={(e) => setBg({ ...bg, totp: e.target.value })} /></label>
          <button className="btn p" type="submit">{L('Prijava', 'Sign in')}</button>
        </form>
      )}
    </main>
  );
}
