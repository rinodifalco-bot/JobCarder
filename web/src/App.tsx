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
import { Deliveries } from './pages/Deliveries';
import { DeliveryNote } from './pages/DeliveryNote';
import { Chase } from './pages/Chase';
import { Suppliers } from './pages/Suppliers';
import { Reports } from './pages/Reports';
import { Audit } from './pages/Audit';
import { Costing } from './pages/Costing';
import { Accounts } from './pages/Accounts';
import { Bible } from './pages/Bible';
import { seesInvoices } from './stock/Find';
import { Stock } from './stock/Stock';
import { Phone } from './phone/Phone';
import { cachedMe } from './phone/me';
import { Menu } from './components/Dropdown';

export type CompanyFilter = 'all' | 'lanlink' | 'goconnect';

const COMPANIES: [CompanyFilter, string][] = [['all', 'Both companies'], ['lanlink', 'LAN Link'], ['goconnect', 'Go Connect']];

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
      api<Me>('GET', '/api/me').then(
        (m) => { cachedMe.set(m); setMe(m); },
        // No connection: a technician carries on with what is on the phone. (A refused sign-in clears the token.)
        () => setMe(token.get() ? cachedMe.get() : null),
      ).finally(() => setChecked(true));
    };
    load();
    addEventListener('jobcarder:signed-out', load);
    return () => removeEventListener('jobcarder:signed-out', load);
  }, []);
  useEffect(() => { localStorage.setItem('jobcarder.co', co); }, [co]);

  if (hash.startsWith('/bench')) return <Bench key="bench" />;
  if (hash.startsWith('/storeroom')) return <Bench key="storeroom" kind="storeroom" />;
  setCurrentMe(me);
  if (!checked) return null;
  if (!me) return <Login onIn={setMe} />;
  if (me.role === 'tech' || me.role === 'driver') return <Phone key={me.id} me={me} hash={hash} onSignOut={() => { token.clear(); setMe(null); }} />;

  const [section, id] = hash.split('/').filter(Boolean);
  if (section === 'print' && id) return <Print id={id} />;
  if (section === 'label' && id) return <Label id={id} />;
  if (section === 'delivery' && id) return <DeliveryNote id={id} />;
  type Link = [string, string];
  const groups: [string, (false | Link)[]][] = [
    ['Jobs', [['jobs', 'Job cards'], ['workshop', 'Workshop'], ['deliveries', 'Deliveries'], ['chase', 'Chase today'], ['bible', 'Workshop bible'], ['dashboard', 'Dashboard']]],
    ['Stock', [['stock', 'Stock list'], ['stock/out', 'Take out'], ['stock/back', 'Bring back'], can('stock.manage') && ['stock/receive', 'Receive'], can('stock.manage') && ['stock/count', 'Count in'], ['stock/find', 'Find an item'], seesInvoices() && ['stock/invoices', 'Supplier invoices'], ['stock/sales', 'Sales not invoiced'], ['stock/pod', 'Sales without a POD']]],
    ['Contacts & parts', [['customers', 'Customers'], ['suppliers', 'Suppliers'], ['parts', 'Parts and job kits']]],
    ['Accounts & reports', [(can('costing.edit') || can('accounts.capture')) && ['accounts', 'Accounts'], can('reports.view') && ['reports', 'Reports']]],
    ['Admin', [['team', 'Team'], can('settings.manage') && ['settings', 'Settings'], can('audit.view') && ['audit', 'Audit log']]],
  ];
  const here = section === 'costing' ? 'accounts' : section === 'stock' && id ? `stock/${id}` : section ?? 'jobs';
  const link = ([k, l]: Link) => <a key={k} href={`#/${k}`} aria-current={here === k ? 'page' : undefined}>{l}</a>;
  return (
    <>
      <header className="top">
        <a href="#/jobs" className="brand">JobCarder</a>
        <Menu label={COMPANIES.find(([k]) => k === co)?.[1] ?? 'Both companies'} className="company">
          {COMPANIES.map(([k, l]) => <button key={k} type="button" aria-pressed={co === k} onClick={() => setCo(k)}>{l}</button>)}
        </Menu>
        <nav aria-label="Main">
          {groups.map(([title, items]) => {
            const links = items.filter((x): x is Link => !!x);
            // Someone with few permissions may have a single page here: a plain link is quicker than a menu of one.
            if (links.length < 2) return links.map(link);
            return <Menu key={title} label={title} current={links.some(([k]) => k === here)}>{links.map(link)}</Menu>;
          })}
          <Menu label={me.name} className="last"><button type="button" onClick={() => { token.clear(); setMe(null); }}>Sign out</button></Menu>
        </nav>
      </header>
      {section === 'dashboard' ? <Dashboard co={co} /> : section === 'team' ? <Team me={me} /> : section === 'customers' ? <Customers co={co} selected={id ?? null} /> : section === 'parts' ? <Parts /> : section === 'workshop' ? <Workshop co={co} /> : section === 'reports' && can('reports.view') ? <Reports co={co} /> : section === 'settings' && can('settings.manage') ? <Settings /> : section === 'audit' && can('audit.view') ? <Audit /> : section === 'costing' && id ? <Costing id={id} /> : section === 'accounts' ? <Accounts co={co} /> : section === 'bible' ? <Bible /> : section === 'deliveries' ? <Deliveries co={co} /> : section === 'chase' ? <Chase co={co} me={me} /> : section === 'stock' ? <Stock key={id} page={id ?? 'list'} co={co} />: section === 'suppliers' ? <Suppliers /> : <Jobs co={co} selected={id ?? null} me={me} />}
    </>
  );
}
