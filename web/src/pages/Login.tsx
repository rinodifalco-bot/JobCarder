import { useEffect, useState } from 'react';
import { api, token, type Me } from '../api';
import { cachedMe } from '../phone/me';
import { waitingFor } from '../phone/engine';

export function Login({ onIn }: { onIn: (m: Me) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState('');
  useEffect(() => {
    const last = cachedMe.get();
    if (!last) return;
    setEmail(last.email);
    waitingFor(last.id).then((n) => { if (n) setWaiting(`${n} update${n > 1 ? 's' : ''} from ${last.name} ${n > 1 ? 'are' : 'is'} saved on this phone. Sign in as ${last.name} to send ${n > 1 ? 'them' : 'it'} to the office.`); }, () => {});
  }, []);
  return (
    <main className="login">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErr('');
          try {
            const r = await api<{ token: string }>('POST', '/api/auth/login', { email, password });
            token.set(r.token);
            const me = await api<Me>('GET', '/api/me');
            cachedMe.set(me);
            onIn(me);
          } catch (x) {
            setErr((x as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <h1>JobCarder</h1>
        <p className="mute">LAN Link Networking and Go Connect Communications</p>
        {waiting && <p className="alert amber">{waiting}</p>}
        <label htmlFor="email">Email</label>
        <input id="email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <label htmlFor="pw">Password</label>
        <input id="pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        {err && <p className="err" role="alert">{err}</p>}
        <button className="pri wide" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </main>
  );
}
