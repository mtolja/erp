import { NavLink, Outlet } from 'react-router';
import { useAuth } from '../auth/auth';
import { useI18n } from '../i18n/i18n';
import { NAV } from './nav';

export function Shell() {
  const { L, lang, setLang } = useI18n();
  const { me, logout } = useAuth();
  return (
    <div className="app">
      <nav className="side" aria-label={L('Glavna navigacija', 'Main navigation')}>
        <div className="brand">
          ERP<small>{L('Fakturiranje i financije', 'Billing and finance')}</small>
        </div>
        {NAV.map((g) => (
          <div key={g.en}>
            <div className="grp">{L(g.hr, g.en)}</div>
            {g.items.map((i) => (
              <NavLink key={i.path} to={i.path} end={i.path === '/'} className={({ isActive }) => (isActive ? 'on' : '')}>
                {L(i.hr, i.en)}
              </NavLink>
            ))}
          </div>
        ))}
      </nav>
      <div>
        <header className="top">
          <span className="crumb" />
          <div className="seg" role="group" aria-label={L('Jezik', 'Language')}>
            <button className={lang === 'hr' ? 'on' : ''} onClick={() => setLang('hr')}>HR</button>
            <button className={lang === 'en' ? 'on' : ''} onClick={() => setLang('en')}>EN</button>
          </div>
          <span className="ent" title={me.roles.join(', ')}>{me.displayName}</span>
          <button className="btn" onClick={() => void logout()}>{L('Odjava', 'Sign out')}</button>
        </header>
        <main>
          <Outlet />
        </main>
      </div>
    </div>
  );
}
