import { useState } from 'react';
import { useAuth } from '../auth';
import { post, ApiError } from '../api';
import { PageHead, Field, useToast } from '../ui';

const RULES = [
  [(p: string) => p.length >= 12, 'At least 12 characters'],
  [(p: string) => /[a-z]/.test(p) && /[A-Z]/.test(p), 'Upper- and lower-case letters'],
  [(p: string) => /\d/.test(p), 'A digit'],
  [(p: string) => /[^A-Za-z0-9]/.test(p), 'A symbol'],
] as const;

function Form({ onDone }: { onDone: () => void }) {
  const { user } = useAuth();
  const [f, setF] = useState({ current: '', next: '', confirm: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ok = RULES.every(([t]) => t(f.next)) && f.next === f.confirm && !f.next.toLowerCase().includes(user!.username.toLowerCase());
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      await post('/api/auth/change-password', { current: f.current, next: f.next });
      onDone();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Cannot reach the server');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (ok) submit(); }}>
      <Field label="Current password"><input type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} autoFocus /></Field>
      <Field label="New password"><input type="password" autoComplete="new-password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></Field>
      <Field label="Confirm new password"><input type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></Field>
      <ul className="check-list">
        {RULES.map(([t, l]) => <li key={l}><span className={t(f.next) ? 'ok' : 'no'}>{t(f.next) ? '✓' : '○'}</span><div className="small">{l}</div></li>)}
        <li><span className={f.next && f.next === f.confirm ? 'ok' : 'no'}>{f.next && f.next === f.confirm ? '✓' : '○'}</span><div className="small">Both entries match</div></li>
      </ul>
      {err && <div className="err">{err}</div>}
      <button className="btn primary lg block" disabled={!ok || !f.current || busy}>{busy ? 'Saving…' : 'Change password'}</button>
    </form>
  );
}

/** Shown instead of the app when an administrator set or reset the password (21 CFR 11.300(b)). */
export function ForcedChangePassword() {
  const { user, refresh, logout } = useAuth();
  return (
    <main className="login-wrap single">
      <div className="login-form">
        <div className="card stack">
          <div>
            <h1>Choose a new password</h1>
            <p className="muted small" style={{ margin: '4px 0 0' }}>Hello {user!.full_name}. Your password was set by an administrator. Choose a private password before you continue: only you should know it, because it signs records in your name.</p>
          </div>
          <Form onDone={() => void refresh()} />
          <button className="btn ghost sm" onClick={() => logout()}>Sign out</button>
        </div>
      </div>
    </main>
  );
}

export default function Account() {
  const { user } = useAuth();
  const toast = useToast();
  const [key, setKey] = useState(0);
  return (
    <>
      <PageHead title="My account" sub={`${user!.full_name} · ${user!.username}`} />
      <div className="card" style={{ maxWidth: 460 }}>
        <div className="card-head"><h2>Change password</h2></div>
        <div className="card-body"><Form key={key} onDone={() => { setKey(key + 1); toast('Password changed', 'success'); }} /></div>
      </div>
    </>
  );
}
