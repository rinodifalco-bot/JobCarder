import { useState } from 'react';
import { BringBack } from './BringBack';
import { CountIn, Receive } from './ComeIn';
import type { Api } from './common';
import { TakeOut } from './TakeOut';

type Page = 'out' | 'back' | 'receive' | 'count';
const PAGES: [Page, string][] = [['out', 'Take out'], ['back', 'Bring back'], ['receive', 'Receive'], ['count', 'Count in']];

/** The storeroom computer, after someone signed in with their PIN. */
export function Storeroom({ user, name, api, token, onSignOut }: { user: { name: string; manage?: boolean }; name: string; api: Api; token: string; onSignOut: () => void }) {
  const [page, setPage] = useState<Page>('out');
  return (
    <main className="bench">
      <header className="benchTop noprint">
        <b>JobCarder</b> <span>{name || 'Storeroom'}</span><span className="grow" /><span>{user.name}</span>
        <button className="sm" onClick={onSignOut}>Sign out</button>
      </header>
      <nav className="picks stockNav noprint" aria-label="Storeroom">
        {PAGES.filter(([k]) => user.manage || k === 'out' || k === 'back').map(([k, l]) => <button key={k} aria-pressed={page === k} onClick={() => setPage(k)}>{l}</button>)}
      </nav>
      {page === 'out' ? <TakeOut api={api} onDone={onSignOut} /> : page === 'back' ? <BringBack api={api} /> : page === 'receive' ? <Receive api={api} /> : <CountIn api={api} token={token} />}
    </main>
  );
}
