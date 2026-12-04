import type React from 'react';
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { api } from './api';
import { useAuth } from './auth';

// ------------------------------------------------------------------ icons --------------------
const P: Record<string, string> = {
  dashboard: 'M3 13h8V3H3zm0 8h8v-6H3zm10 0h8V11h-8zm0-18v6h8V3z',
  kit: 'M20 7h-4V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2zM10 5h4v2h-4zm3 10v3h-2v-3H8v-2h3v-3h2v3h3v2z',
  scan: 'M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 8v8M10 8v8M13 8v8M17 8v8',
  check: 'M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z',
  shield: 'M12 2 4 5v6c0 5.5 3.4 10.7 8 12 4.6-1.3 8-6.5 8-12V5zm-1.5 14.5-4-4 1.4-1.4 2.6 2.6 5.6-5.6 1.4 1.4z',
  alert: 'M12 2 1 21h22zm1 15h-2v-2h2zm0-4h-2V9h2z',
  box: 'M21 16.5c0 .4-.2.7-.5.9l-7.9 4.4a1 1 0 0 1-1.2 0l-7.9-4.4a1 1 0 0 1-.5-.9v-9c0-.4.2-.7.5-.9l7.9-4.4a1 1 0 0 1 1.2 0l7.9 4.4c.3.2.5.5.5.9z',
  recall: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-2h2zm0-4h-2V7h2z',
  more: 'M4 6h16v2H4zm0 5h16v2H4zm0 5h16v2H4z',
  logout: 'M16 17v-3H9v-4h7V7l5 5zM14 2a2 2 0 0 1 2 2v2h-2V4H5v16h9v-2h2v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z',
  camera: 'M12 15.2A3.2 3.2 0 1 0 12 8.8a3.2 3.2 0 0 0 0 6.4zM9 2 7.2 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-3.2L15 2z',
  print: 'M19 8H5a3 3 0 0 0-3 3v6h4v4h12v-4h4v-6a3 3 0 0 0-3-3zm-3 11H8v-5h8zm3-7a1 1 0 1 1 0-2 1 1 0 0 1 0 2zM18 3H6v4h12z',
  back: 'M20 11H7.8l5.6-5.6L12 4l-8 8 8 8 1.4-1.4L7.8 13H20z',
  sign: 'M3 17.2V21h3.8l11-11-3.8-3.8zM20.7 7a1 1 0 0 0 0-1.4l-2.3-2.3a1 1 0 0 0-1.4 0l-1.8 1.8 3.8 3.8z',
  x: 'M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z',
  clock: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm4.2 14.2L11 13V7h1.5v5.2l4.5 2.7z',
};
export function Icon({ name, size = 18, className }: { name: keyof typeof P | string; size?: number; className?: string }) {
  const stroke = name === 'scan';
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className={className} aria-hidden="true" fill={stroke ? 'none' : 'currentColor'} stroke={stroke ? 'currentColor' : 'none'} strokeWidth={stroke ? 2 : 0} strokeLinecap="round">
      <path d={P[name] ?? P.box} />
    </svg>
  );
}

// ------------------------------------------------------------------ formatting ---------------
export const fmtDate = (s?: string | null) => (s ? new Date(s.length === 10 ? s + 'T00:00:00Z' : s).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: s.length === 10 ? 'UTC' : undefined }) : '—');
export const fmtDateTime = (s?: string | null) => (s ? new Date(s).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—');
export function ago(s?: string | null) {
  if (!s) return '—';
  const m = Math.round((Date.now() - Date.parse(s)) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}
export const daysUntil = (d?: string | null) => (d ? Math.round((Date.parse(d + 'T00:00:00Z') - Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00Z')) / 86400000) : null);

// ------------------------------------------------------------------ badges -------------------
const KIT_STATUS: Record<string, [string, string]> = {
  ready: ['Ready', 'green'],
  needs_restock: ['Needs restock', 'amber'],
  action_required: ['Action required', 'red'],
  pending_verification: ['Awaiting pharmacist', 'violet'],
  in_progress: ['Being filled', 'blue'],
  empty: ['Empty', ''],
  retired: ['Retired', ''],
};
export function KitStatus({ status, expired }: { status: string; expired?: boolean }) {
  if (expired && status === 'ready') return <span className="badge red"><span className="d" />Expired item</span>;
  const [label, color] = KIT_STATUS[status] ?? [status, ''];
  return <span className={`badge ${color}`}><span className="d" />{label}</span>;
}
export function ExpiryBadge({ date }: { date?: string | null }) {
  const d = daysUntil(date);
  if (d === null) return <span className="badge">No expiry</span>;
  const cls = d < 0 ? 'red' : d <= 7 ? 'red' : d <= 30 ? 'amber' : d <= 60 ? 'blue' : 'green';
  const txt = d < 0 ? `Expired ${-d}d ago` : d === 0 ? 'Expires today' : `${d}d left`;
  return <span className={`badge ${cls}`} title={fmtDate(date)}>{txt}</span>;
}
const FILL_STATUS: Record<string, [string, string]> = {
  in_progress: ['In progress', 'blue'], pending_verification: ['Awaiting verification', 'violet'], approved: ['Verified', 'green'], rejected: ['Rejected', 'red'], cancelled: ['Cancelled', ''],
};
export const FillStatus = ({ status }: { status: string }) => {
  const [l, c] = FILL_STATUS[status] ?? [status, ''];
  return <span className={`badge ${c}`}>{l}</span>;
};

// ------------------------------------------------------------------ layout bits --------------
export const Spinner = () => <div className="center"><div className="spinner" /></div>;
export const Empty = ({ children }: { children: ReactNode }) => <div className="empty">{children}</div>;
export function PageHead({ title, sub, actions }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <p className="muted">{sub}</p>}
      </div>
      {actions && <div className="row wrap">{actions}</div>}
    </div>
  );
}

export function Modal({ title, onClose, children, footer, wide, alert }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; alert?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const id = useId();
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role={alert ? 'alertdialog' : 'dialog'} aria-modal="true" aria-labelledby={id} aria-describedby={alert ? `${id}-body` : undefined}>
        <div className="modal-head">
          <h2 id={id}>{title}</h2>
          <button className="btn ghost sm" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
        </div>
        <div className="modal-body" id={`${id}-body`}>{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ toasts -------------------
type Toast = { id: number; text: string; kind: 'info' | 'error' | 'success' };
const ToastCtx = createContext<(text: string, kind?: Toast['kind']) => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, kind: Toast['kind'] = 'info') => {
    const id = Math.random();
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>)}
      </div>
    </ToastCtx.Provider>
  );
}

// ------------------------------------------------------------------ data hook ----------------
export function useData<T>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const n = ++seq.current;
    setLoading(true);
    try {
      const d = await api<T>(path);
      if (n === seq.current) {
        setData(d);
        setError(null);
      }
    } catch (e) {
      if (n === seq.current) setError((e as Error).message);
    } finally {
      if (n === seq.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ...deps]);
  useEffect(() => {
    load();
  }, [load]);
  return { data, error, loading, reload: load, setData };
}

// ------------------------------------------------------------------ e-signature ---------------
/**
 * 21 CFR Part 11 signing dialog: shows the signer's printed name, the meaning of the signature
 * and requires the password again for every signature.
 */
export function SignatureDialog({ title, meaning, children, confirmLabel = 'Sign', danger, onSign, onClose }: {
  title: string;
  meaning: string;
  children?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  onSign: (password: string) => Promise<void>;
  onClose: () => void;
}) {
  const { user } = useAuth();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      await onSign(password);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <Missing items={[[!password, 'your password']]} />
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className={`btn ${danger ? 'danger' : 'success'}`} disabled={!password || busy} onClick={submit}>
            <Icon name="sign" /> {busy ? 'Signing…' : confirmLabel}
          </button>
        </>
      }
    >
      {children}
      <div className="sig-box">
        <div className="tiny muted">Electronic signature (21 CFR Part 11)</div>
        <div style={{ marginTop: 4 }}><b>{user?.full_name}{user?.credentials ? `, ${user.credentials}` : ''}</b> <span className="muted">({user?.username})</span></div>
        <div className="meaning" style={{ marginTop: 6 }}>“{meaning}”</div>
        <div className="tiny muted" style={{ marginTop: 6 }}>Date and time are recorded by the server when you sign. Your signature is linked to a SHA-256 fingerprint of this record.</div>
      </div>
      <label className="field">
        Re-enter your password to sign
        <input type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && password && submit()} autoComplete="current-password" />
      </label>
      {err && <div className="err">{err}</div>}
    </Modal>
  );
}

// ------------------------------------------------------------------ tabs & misc --------------
/**
 * Props that make a clickable row or card usable from the keyboard as well (Tab to it,
 * Enter or Space to open), not only with a mouse or a finger.
 */
export function activate(fn: () => void, role: 'link' | 'button' = 'link') {
  return {
    role,
    tabIndex: 0,
    onClick: fn,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fn();
      }
    },
  };
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: [T, ReactNode][]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map(([v, l]) => (
        <button key={v} role="tab" aria-selected={value === v} className={value === v ? 'active' : ''} onClick={() => onChange(v)}>{l}</button>
      ))}
    </div>
  );
}

/** Generic coloured status badge: map of value -> [label, colour]. */
export function StatusBadge({ value, map }: { value: string; map: Record<string, [string, string]> }) {
  const [l, c] = map[value] ?? [value.replace(/_/g, ' '), ''];
  return <span className={`badge ${c}`}>{l}</span>;
}

export const PACKAGE_STATUS: Record<string, [string, string]> = {
  in_stock: ['In stock', 'green'], in_kit: ['In kit', 'blue'], quarantined: ['Quarantined', 'red'], dispensed: ['Dispensed', ''],
  returned: ['Returned', ''], destroyed: ['Destroyed', ''], transferred: ['Transferred', ''],
};

/** Use the site chosen in the top bar, or ask for one when "All my sites" is selected. */
export function SitePicker({ value, onChange }: { value: number | null; onChange: (id: number) => void }) {
  const { sites } = useAuth();
  return (
    <label className="field">Site
      <select value={value ?? ''} onChange={(e) => onChange(Number(e.target.value))}>
        <option value="" disabled>Choose a site…</option>
        {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
    </label>
  );
}

export function Field({ label, hint, required, children }: { label: string; hint?: string; required?: boolean; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}{required && <span className="req" title="Required"> *<span className="sr-only"> (required)</span></span>}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

/**
 * Names the required entries that are still blank, next to the button they block
 * (FDA HFE guidance, Table B.1: alert the user when required fields are left blank).
 */
export function Missing({ items }: { items: [boolean, string][] }) {
  const left = items.filter(([blank]) => blank).map(([, label]) => label);
  if (!left.length) return null;
  return <span className="missing" role="status">Still needed: {left.join(', ')}</span>;
}

export function KV({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="kv">
      {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v ?? '—'}</dd></div>)}
    </dl>
  );
}

export function csvHref(path: string) {
  return path + (path.includes('?') ? '&' : '?') + 'format=csv';
}
