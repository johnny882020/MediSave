import { useState } from 'react';
import { useAuth } from '../auth';
import { ApiError } from '../api';

export default function Login() {
  const { login, notice } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    // Say what is missing rather than silently disabling the button (FDA HFE guidance, Table B.1).
    if (!username.trim() || !password) {
      setErr(!username.trim() ? 'Enter your username.' : 'Enter your password.');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await login(username, password);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Cannot reach the server');
      setBusy(false);
    }
  };

  return (
    <main className="login-wrap">
      <section className="login-art" aria-label="About MediSave">
        <div className="brand" style={{ padding: 0 }}><img src="/favicon.svg" alt="" /><span>Medi<b>Save</b></span></div>
        <div>
          <p className="tagline">Emergency kits that are always complete, in date and traceable.</p>
          <ul>
            <li>Scan the drug and the kit slot with a phone camera</li>
            <li>Pharmacist verifies remotely with an electronic signature</li>
            <li>Near-expiry and recall alerts pinpointed to kit and slot</li>
            <li>DSCSA package-level tracing and 21 CFR Part 11 audit trail</li>
          </ul>
        </div>
        <div className="tiny" style={{ opacity: 0.7 }}>For surgery centers and outpatient clinics</div>
      </section>
      <div className="login-form">
        <form
          noValidate
          className="card stack"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div>
            <h1>Sign in</h1>
            <p className="muted small" style={{ margin: '4px 0 0' }}>Use your own account. Signatures and audit entries are recorded under your name.</p>
          </div>
          {notice && <div className="alert amber" role="status">{notice}</div>}
          <label className="field">Username<input autoFocus required autoComplete="username" aria-invalid={!!err && !username.trim()} value={username} onChange={(e) => setUsername(e.target.value)} /></label>
          <label className="field">Password<input type="password" required autoComplete="current-password" aria-invalid={!!err && !!username.trim() && !password} value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          {err && <div className="err" role="alert">{err}</div>}
          <button type="submit" className="btn primary lg block" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        </form>
      </div>
    </main>
  );
}
