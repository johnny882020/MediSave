import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './auth';
import { api } from './api';
import { Icon, Spinner, PageHead, Empty } from './ui';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Kits from './pages/Kits';
import KitDetail from './pages/KitDetail';
import Fill from './pages/Fill';
import VerifyQueue from './pages/VerifyQueue';
import Review from './pages/Review';
import ScanLookup from './pages/ScanLookup';

const KitLabels = lazy(() => import('./pages/KitLabels'));

const ROLE_LABEL: Record<string, string> = { admin: 'Administrator', pharmacist: 'Pharmacist', technician: 'Pharmacy technician', auditor: 'Auditor (read-only)' };

/** Pages planned for Deliverable 4: shown in the menu so the full product shape is visible. */
const LATER = [
  { path: '/receiving', label: 'Receiving (DSCSA)' },
  { path: '/inventory', label: 'Inventory' },
  { path: '/recalls', label: 'Recalls' },
  { path: '/investigations', label: 'Suspect product' },
  { path: '/requests', label: 'Info requests' },
  { path: '/reports', label: 'Reports' },
  { path: '/audit', label: 'Audit trail' },
  { path: '/admin', label: 'Administration' },
];

export default function App() {
  const { user, loading } = useAuth();
  if (loading) return <Spinner />;
  if (!user) return <Login />;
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
  return (
    <div className="shell">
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
          {LATER.map((l) => (
            <NavLink key={l.path} to={l.path} style={{ opacity: 0.55 }}>
              <Icon name="box" size={16} /> {l.label}
            </NavLink>
          ))}
        </nav>
        <div className="foot">DSCSA · 21 CFR Part 11<br />Demo build</div>
      </aside>
      <div className="main">
        <header className="topbar">
          <div className="mobile-brand"><img src="/favicon.svg" alt="" /><span className="hide-narrow">Medi<b>Save</b></span></div>
          <select aria-label="Site" className="site-select" value={siteId ?? ''} onChange={(e) => setSiteId(e.target.value ? Number(e.target.value) : null)}>
            {sites.length > 1 && <option value="">All my sites</option>}
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <div className="hide-mobile" style={{ flex: 1 }} />
          <div className="who">
            <div style={{ fontWeight: 650 }}>{user!.full_name}{user!.credentials ? `, ${user!.credentials}` : ''}</div>
            <div className="tiny muted">{ROLE_LABEL[user!.role]}</div>
          </div>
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
            {LATER.map((l) => <Route key={l.path} path={l.path} element={<Later title={l.label} />} />)}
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

function Later({ title }: { title: string }): ReactNode {
  return (
    <>
      <PageHead title={title} sub="Planned for Deliverable 4 (DSCSA & compliance screens). The server API for this area is already built and tested." />
      <div className="card"><Empty>This screen is part of the next deliverable.</Empty></div>
    </>
  );
}

function More() {
  const { user, logout } = useAuth();
  return (
    <>
      <PageHead title="More" sub={`${user!.full_name} · ${ROLE_LABEL[user!.role]}`} />
      <div className="card">
        {LATER.map((l) => (
          <NavLink key={l.path} to={l.path} className="risk-row" style={{ gridTemplateColumns: '1fr auto', color: 'inherit' }}>
            <span>{l.label}</span><span className="badge">Deliverable 4</span>
          </NavLink>
        ))}
      </div>
      <button className="btn block" style={{ marginTop: 14 }} onClick={() => logout()}><Icon name="logout" /> Sign out</button>
    </>
  );
}
