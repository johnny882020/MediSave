import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './auth';
import { api } from './api';
import { Icon, Spinner, PageHead, Modal } from './ui';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Kits from './pages/Kits';
import KitDetail from './pages/KitDetail';
import Fill from './pages/Fill';
import VerifyQueue from './pages/VerifyQueue';
import Review from './pages/Review';
import ScanLookup from './pages/ScanLookup';
import Account, { ForcedChangePassword } from './pages/ChangePassword';

const KitLabels = lazy(() => import('./pages/KitLabels'));
// Compliance & admin screens load on first use to keep the mobile kit workflow fast.
const named = <M extends Record<string, unknown>>(f: () => Promise<M>, k: keyof M) => lazy(() => f().then((m) => ({ default: m[k] as () => ReactNode })));
const Receiving = lazy(() => import('./pages/Receiving'));
const TransactionDetail = named(() => import('./pages/Receiving'), 'TransactionDetail');
const Inventory = lazy(() => import('./pages/Inventory'));
const PackageDetail = named(() => import('./pages/Inventory'), 'PackageDetail');
const VerifyProduct = lazy(() => import('./pages/VerifyProduct'));
const Recalls = lazy(() => import('./pages/Recalls'));
const RecallDetail = named(() => import('./pages/Recalls'), 'RecallDetail');
const Investigations = lazy(() => import('./pages/Investigations'));
const InvestigationDetail = named(() => import('./pages/Investigations'), 'InvestigationDetail');
const InfoRequests = lazy(() => import('./pages/InfoRequests'));
const InfoRequestDetail = named(() => import('./pages/InfoRequests'), 'InfoRequestDetail');
const AdverseEvents = lazy(() => import('./pages/AdverseEvents'));
const AdverseEventDetail = named(() => import('./pages/AdverseEvents'), 'AdverseEventDetail');
const Reports = lazy(() => import('./pages/Reports'));
const Audit = lazy(() => import('./pages/Audit'));
const Admin = lazy(() => import('./pages/Admin'));

const ROLE_LABEL: Record<string, string> = { admin: 'Administrator', pharmacist: 'Pharmacist', technician: 'Pharmacy technician', auditor: 'Auditor (read-only)' };

const ADMIN_PERMS = ['users.manage', 'sites.manage', 'catalog.manage', 'partners.manage', 'templates.manage'];

/** Compliance & admin menu, filtered by the signed-in user's permissions. */
function useCompliance() {
  const { can } = useAuth();
  return [
    { to: '/receiving', label: 'Receiving', icon: 'box', show: can('inventory.receive') },
    { to: '/inventory', label: 'Inventory', icon: 'kit' },
    { to: '/verify-product', label: 'Verify a product', icon: 'check' },
    { to: '/recalls', label: 'Recalls', icon: 'recall' },
    { to: '/investigations', label: 'Suspect product', icon: 'alert' },
    { to: '/requests', label: 'Info requests', icon: 'clock', show: can('requests.manage') || can('audit.read') },
    { to: '/adverse-events', label: 'Adverse events', icon: 'sign' },
    { to: '/reports', label: 'Reports', icon: 'dashboard', show: can('reports.read') },
    { to: '/audit', label: 'Audit trail', icon: 'shield', show: can('audit.read') },
    { to: '/admin', label: 'Administration', icon: 'more', show: ADMIN_PERMS.some(can) },
  ].filter((n) => n.show !== false);
}

export default function App() {
  const { user, loading } = useAuth();
  if (loading) return <Spinner />;
  if (!user) return <Login />;
  if (user.must_change_password) return <ForcedChangePassword />;
  return <Shell />;
}

function usePendingCount() {
  const { can, siteId } = useAuth();
  const [n, setN] = useState(0);
  const loc = useLocation();
  useEffect(() => {
    if (!can('kits.verify')) return;
    api<unknown[]>('/api/verifications/pending')
      .then((r) => setN(siteId ? (r as { site_id: number }[]).filter((x) => x.site_id === siteId).length : r.length))
      .catch(() => {});
  }, [loc.pathname, siteId, can]);
  return n;
}

/** Shown before the automatic sign-out so work in progress is not lost by surprise. */
function IdleWarning() {
  const { idleLeft, stayActive, logout } = useAuth();
  if (idleLeft == null) return null;
  const m = Math.floor(idleLeft / 60);
  const s = String(idleLeft % 60).padStart(2, '0');
  return (
    <Modal
      title="Are you still there?"
      alert
      onClose={stayActive}
      footer={<>
        <button className="btn" onClick={() => logout('You signed out.')}>Sign out now</button>
        <button className="btn primary lg" autoFocus onClick={stayActive}>Stay signed in</button>
      </>}
    >
      <div className="stack">
        <p style={{ margin: 0, fontSize: 18 }}>For security you will be signed out in <b className="mono">{m}:{s}</b>.</p>
        <p className="muted" style={{ margin: 0 }}>Anything you have not saved will not be kept. Choose <b>Stay signed in</b> to continue where you are.</p>
      </div>
    </Modal>
  );
}

function Shell() {
  const { user, sites, siteId, setSiteId, logout, can } = useAuth();
  const pending = usePendingCount();
  const nav: { to: string; label: string; icon: string; count?: number; show?: boolean }[] = [
    { to: '/', label: 'Dashboard', icon: 'dashboard' },
    { to: '/kits', label: 'Kits', icon: 'kit' },
    { to: '/scan', label: 'Scan', icon: 'scan' },
    { to: '/verify', label: 'Verify', icon: 'shield', count: pending, show: can('kits.verify') },
  ];
  const visible = nav.filter((n) => n.show !== false);
  const compliance = useCompliance();
  return (
    <div className="shell">
      <IdleWarning />
      <aside className="sidebar">
        <div className="brand"><img src="/favicon.svg" alt="" /><span>Medi<b>Save</b></span></div>
        <nav className="nav">
          {visible.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.to === '/'}>
              <Icon name={n.icon} /> {n.label}
              {!!n.count && <span className="count">{n.count}</span>}
            </NavLink>
          ))}
          <div className="section">Compliance & admin</div>
          {compliance.map((n) => (
            <NavLink key={n.to} to={n.to}>
              <Icon name={n.icon} /> {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="foot">DSCSA · 21 CFR Part 11</div>
      </aside>
      <div className="main">
        <header className="topbar">
          <div className="mobile-brand"><img src="/favicon.svg" alt="" /><span className="hide-narrow">Medi<b>Save</b></span></div>
          <select aria-label="Site" className="site-select" value={siteId ?? ''} onChange={(e) => setSiteId(e.target.value ? Number(e.target.value) : null)}>
            {sites.length === 0 && <option value="">No sites yet</option>}
            {sites.length > 1 && <option value="">All my sites</option>}
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <div className="hide-mobile" style={{ flex: 1 }} />
          <NavLink to="/account" className="who" title="My account" style={{ color: 'inherit' }}>
            <div style={{ fontWeight: 650 }}>{user!.full_name}{user!.credentials ? `, ${user!.credentials}` : ''}</div>
            <div className="tiny muted">{ROLE_LABEL[user!.role]}</div>
          </NavLink>
          <button className="btn ghost sm" onClick={() => logout()} title="Sign out"><Icon name="logout" /></button>
        </header>
        <main className="content">
          <Suspense fallback={<Spinner />}>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/kits" element={<Kits />} />
            <Route path="/kits/:id" element={<KitDetail />} />
            <Route path="/kits/:id/labels" element={<KitLabels />} />
            <Route path="/fills/:id" element={<Fill />} />
            <Route path="/scan" element={<ScanLookup />} />
            <Route path="/verify" element={can('kits.verify') ? <VerifyQueue /> : <Navigate to="/" />} />
            <Route path="/verify/:id" element={can('kits.verify') ? <Review /> : <Navigate to="/" />} />
            <Route path="/more" element={<More />} />
            <Route path="/account" element={<Account />} />
            <Route path="/receiving" element={can('inventory.receive') ? <Receiving /> : <Navigate to="/" />} />
            <Route path="/transactions/:id" element={<TransactionDetail />} />
            <Route path="/inventory" element={<Inventory />} />
            <Route path="/packages/:id" element={<PackageDetail />} />
            <Route path="/verify-product" element={<VerifyProduct />} />
            <Route path="/recalls" element={<Recalls />} />
            <Route path="/recalls/:id" element={<RecallDetail />} />
            <Route path="/investigations" element={<Investigations />} />
            <Route path="/investigations/:id" element={<InvestigationDetail />} />
            <Route path="/requests" element={<InfoRequests />} />
            <Route path="/requests/:id" element={<InfoRequestDetail />} />
            <Route path="/adverse-events" element={<AdverseEvents />} />
            <Route path="/adverse-events/:id" element={<AdverseEventDetail />} />
            <Route path="/reports" element={can('reports.read') ? <Reports /> : <Navigate to="/" />} />
            <Route path="/audit" element={can('audit.read') ? <Audit /> : <Navigate to="/" />} />
            <Route path="/admin" element={ADMIN_PERMS.some(can) ? <Admin /> : <Navigate to="/" />} />
            <Route path="*" element={<Navigate to="/" />} />
          </Routes>
          </Suspense>
        </main>
        <nav className="bottom-nav">
          {visible.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.to === '/'}>
              <Icon name={n.icon} size={22} />
              {n.label}
              {!!n.count && <span className="dot">{n.count}</span>}
            </NavLink>
          ))}
          {visible.length < 5 && (
            <NavLink to="/more"><Icon name="more" size={22} />More</NavLink>
          )}
        </nav>
      </div>
    </div>
  );
}

function More() {
  const { user, logout } = useAuth();
  const items = useCompliance();
  return (
    <>
      <PageHead title="More" sub={`${user!.full_name} · ${ROLE_LABEL[user!.role]}`} />
      <div className="card">
        {items.map((n) => (
          <NavLink key={n.to} to={n.to} className="more-row">
            <Icon name={n.icon} /><span>{n.label}</span><Icon name="back" size={14} className="flip" />
          </NavLink>
        ))}
      </div>
      <NavLink to="/account" className="btn block" style={{ marginTop: 14 }}>Change my password</NavLink>
      <button className="btn block" style={{ marginTop: 10 }} onClick={() => logout()}><Icon name="logout" /> Sign out</button>
    </>
  );
}
