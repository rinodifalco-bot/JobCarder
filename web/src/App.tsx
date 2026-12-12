import { useEffect, useState } from 'react';
import { api, can, setCurrentMe, token, type Me } from './api';
import { Login } from './pages/Login';
import { Bench } from './pages/Bench';
import { Jobs } from './pages/Jobs';
import { Dashboard } from './pages/Dashboard';
import { Team } from './pages/Team';
import { Customers } from './pages/Customers';
import { Parts } from './pages/Parts';
import { Settings } from './pages/Settings';
import { Print } from './pages/Print';
import { Workshop } from './pages/Workshop';
import { Label } from './pages/Label';
import { Reports } from './pages/Reports';
import { Audit } from './pages/Audit';
import { Costing } from './pages/Costing';
import { Accounts } from './pages/Accounts';
import { Bible } from './pages/Bible';

export type CompanyFilter = 'all' | 'lanlink' | 'goconnect';

function useHash() {
  const [hash, setHash] = useState(location.hash.slice(1) || '/jobs');
  useEffect(() => {
    const on = () => setHash(location.hash.slice(1) || '/jobs');
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return hash;
}

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [checked, setChecked] = useState(false);
  const [co, setCo] = useState<CompanyFilter>(() => (localStorage.getItem('jobcarder.co') as CompanyFilter) || 'all');
  const hash = useHash();

  useEffect(() => {
    const load = () => {
      if (!token.get()) { setMe(null); setChecked(true); return; }
      api<Me>('GET', '/api/me').then(setMe, () => setMe(null)).finally(() => setChecked(true));
    };
    load();
    addEventListener('jobcarder:signed-out', load);
    return () => removeEventListener('jobcarder:signed-out', load);
  }, []);
  useEffect(() => { localStorage.setItem('jobcarder.co', co); }, [co]);

  if (hash.startsWith('/bench')) return <Bench />;
  setCurrentMe(me);
  if (!checked) return null;
  if (!me) return <Login onIn={setMe} />;
  if (me.role === 'tech') {
    return <main className="pad"><h1>Hi {me.name}</h1><p>The technician app is coming in the next stage. For now, please use this on the office computer.</p>
      <button onClick={() => { token.clear(); setMe(null); }}>Sign out</button></main>;
  }

  const [section, id] = hash.split('/').filter(Boolean);
  if (section === 'print' && id) return <Print id={id} />;
  if (section === 'label' && id) return <Label id={id} />;
  const all: (false | [string, string])[] = [['jobs', 'Job cards'], ['workshop', 'Workshop'], ['bible', 'Workshop bible'], ['customers', 'Customers'], ['parts', 'Parts'], ['dashboard', 'Dashboard'],
    can('reports.view') && ['reports', 'Reports'], (can('costing.edit') || can('accounts.capture')) && ['accounts', 'Accounts'], ['team', 'Team'], can('settings.manage') && ['settings', 'Settings'], can('audit.view') && ['audit', 'Audit log']];
  const nav = all.filter((x): x is [string, string] => !!x);
  return (
    <>
      <header className="top">
        <a href="#/jobs" className="brand">JobCarder</a>
        <div className="seg" role="group" aria-label="Company">
          {(['all', 'lanlink', 'goconnect'] as const).map((k) => (
            <button key={k} aria-pressed={co === k} onClick={() => setCo(k)}>
              {k === 'all' ? 'Both companies' : k === 'lanlink' ? 'LAN Link' : 'Go Connect'}
            </button>
          ))}
        </div>
        <nav>
          {nav.map(([k, l]) => <a key={k} href={`#/${k}`} aria-current={section === k ? 'page' : undefined}>{l}</a>)}
          <button className="link" onClick={() => { token.clear(); setMe(null); }}>Sign out</button>
        </nav>
      </header>
      {section === 'dashboard' ? <Dashboard co={co} /> : section === 'team' ? <Team me={me} /> : section === 'customers' ? <Customers co={co} selected={id ?? null} /> : section === 'parts' ? <Parts /> : section === 'workshop' ? <Workshop co={co} /> : section === 'reports' && can('reports.view') ? <Reports co={co} /> : section === 'settings' && can('settings.manage') ? <Settings /> : section === 'audit' && can('audit.view') ? <Audit /> : section === 'costing' && id ? <Costing id={id} /> : section === 'accounts' ? <Accounts co={co} /> : section === 'bible' ? <Bible /> : <Jobs co={co} selected={id ?? null} me={me} />}
    </>
  );
}
