import { useEffect, useState } from 'react';
import { useAuth } from '../auth';
import { ApiError } from '../api';

const DEMO = [
  ['tech.garcia', 'Technician · fills kits'],
  ['rph.miller', 'Pharmacist · verifies remotely'],
  ['rph.chen', 'Pharmacist (second verifier)'],
  ['admin', 'Administrator'],
  ['surveyor', 'Auditor (read-only)'],
];
const DEMO_PASSWORD = 'MediSave!2026';

export default function Login() {
  const { login, notice } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [demo, setDemo] = useState(false);
  useEffect(() => {
    fetch('/api/health').then((r) => r.json()).then((h) => setDemo(!!h.demo)).catch(() => {});
  }, []);

  const submit = async (u = username, p = password) => {
    setBusy(true);
    setErr(null);
    try {
      await login(u, p);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Cannot reach the server');
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <div className="login-art">
        <div className="brand" style={{ padding: 0 }}><img src="/favicon.svg" alt="" /><span>Medi<b>Save</b></span></div>
        <div>
          <h1>Emergency kits that are always complete, in date and traceable.</h1>
          <ul>
            <li>Scan the drug and the kit slot with a phone camera</li>
            <li>Pharmacist verifies remotely with an electronic signature</li>
            <li>Near-expiry and recall alerts pinpointed to kit and slot</li>
            <li>DSCSA package-level tracing and 21 CFR Part 11 audit trail</li>
          </ul>
        </div>
        <div className="tiny" style={{ opacity: 0.7 }}>For surgery centers and outpatient clinics</div>
      </div>
      <div className="login-form">
        <form
          className="card stack"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div>
            <h2>Sign in</h2>
            <p className="muted small" style={{ margin: '4px 0 0' }}>Use your own account. Signatures and audit entries are recorded under your name.</p>
          </div>
          {notice && <div className="alert amber">{notice}</div>}
          <label className="field">Username<input autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} /></label>
          <label className="field">Password<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          {err && <div className="err">{err}</div>}
          <button className="btn primary lg block" disabled={busy || !username || !password}>{busy ? 'Signing in…' : 'Sign in'}</button>
          {demo && (
            <div className="demo-users">
              <div className="muted" style={{ marginBottom: 4 }}>Demo accounts (password <code>{DEMO_PASSWORD}</code>):</div>
              {DEMO.map(([u, d]) => (
                <div key={u}>
                  <button type="button" onClick={() => { setUsername(u); setPassword(DEMO_PASSWORD); submit(u, DEMO_PASSWORD); }}>{u}</button>{' '}
                  <span className="muted">· {d}</span>
                </div>
              ))}
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
