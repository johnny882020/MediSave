import { Link, useNavigate } from 'react-router-dom';
import { useAuth, useSiteQuery } from '../auth';
import { useData, Spinner, PageHead, KitStatus, ExpiryBadge, Empty, Icon, fmtDate, ago, activate } from '../ui';

interface Dash {
  kits: { total: number; by_status: Record<string, number>; expired: number; expiring_30: number; readiness_pct: number };
  top_risks: { id: number; code: string; template_name: string; site_name: string; location: string | null; status: string; expires_at: string | null; expiry_band: string; risk: { score: number; band: string; reasons: string[] } }[];
  pending_verifications: number;
  open_recall_matches: number;
  open_investigations: number;
  fda_notifications_due: number;
  open_info_requests: number;
  stock: { in_stock: number; in_kits: number; quarantined: number; expired_in_stock: number };
  forecast: { month: string; kits_expiring: number; packages_expiring: number }[];
  suggestions: { kit_id: number; kit_code: string; slot_code: string; product: string; lot: string; expiry: string; days_to_expiry: number; replacement: unknown; action: string }[];
  openfda_last_sync: string | null;
  audit_chain: { ok: boolean; entries: number } | null;
}

export default function Dashboard() {
  const q = useSiteQuery();
  const { site, user, can } = useAuth();
  const nav = useNavigate();
  const { data: d, error } = useData<Dash>(`/api/dashboard${q}`, [q]);
  if (error) return <div className="alert red">{error}</div>;
  if (!d) return <Spinner />;
  const attention = (d.kits.by_status.action_required ?? 0) + (d.kits.by_status.needs_restock ?? 0) + (d.kits.by_status.empty ?? 0) + d.kits.expired;
  const maxF = Math.max(1, ...d.forecast.map((f) => f.packages_expiring));
  return (
    <>
      <PageHead
        title={`Good ${new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 18 ? 'afternoon' : 'evening'}, ${user!.full_name.split(' ')[0]}`}
        sub={`${site ? site.name : 'All my sites'} · kit readiness overview`}
        actions={can('kits.fill') && <Link className="btn primary" to="/scan"><Icon name="scan" /> Scan</Link>}
      />

      {d.kits.total === 0 && <GettingStarted />}

      <div className="grid kpis" style={{ marginBottom: 16 }}>
        <div className={`card kpi ${!d.kits.total ? '' : d.kits.readiness_pct >= 90 ? 'ok' : d.kits.readiness_pct >= 70 ? 'alert-amber' : 'alert-red'}`}>
          <div className="label">Kit readiness</div>
          <div className="value">{d.kits.total ? `${d.kits.readiness_pct}%` : '—'}</div>
          <div className="meter" style={{ margin: '6px 0 4px' }}><span style={{ width: `${d.kits.total ? d.kits.readiness_pct : 0}%` }} /></div>
          <div className="sub">{d.kits.by_status.ready ?? 0} of {d.kits.total} kits ready</div>
        </div>
        <Kpi label="Kits needing action" value={attention} cls={attention ? 'alert-red' : 'ok'} sub="Recall, used, empty or expired" to="/kits?filter=attention" />
        <Kpi label="Awaiting pharmacist" value={d.pending_verifications} cls={d.pending_verifications ? 'alert-amber' : 'ok'} sub="Remote verification queue" to={can('kits.verify') ? '/verify' : '/kits?status=pending_verification'} />
        <Kpi label="Expiring ≤ 30 days" value={d.kits.expiring_30} cls={d.kits.expiring_30 ? 'alert-amber' : 'ok'} sub="Kits with an item near expiry" to="/kits?filter=expiring" />
        <Kpi label="Open recall matches" value={d.open_recall_matches} cls={d.open_recall_matches ? 'alert-red' : 'ok'} sub={d.openfda_last_sync ? `openFDA synced ${ago(d.openfda_last_sync)}` : 'openFDA not synced yet'} />
        <Kpi label="Suspect product" value={d.open_investigations} cls={d.fda_notifications_due ? 'alert-red' : d.open_investigations ? 'alert-amber' : 'ok'} sub={d.fda_notifications_due ? `${d.fda_notifications_due} FDA notification due` : 'Open DSCSA investigations'} />
      </div>

      <div className="grid two">
        <div className="card">
          <div className="card-head"><h2>Highest-risk kits</h2><Link to="/kits" className="small">All kits →</Link></div>
          {d.top_risks.length === 0 ? (
            <Empty>All kits are ready and in date.</Empty>
          ) : (
            d.top_risks.map((k) => (
              <div key={k.id} className="risk-row" style={{ cursor: 'pointer' }} {...activate(() => nav(`/kits/${k.id}`))}>
                <div>
                  <div style={{ fontWeight: 750, color: 'var(--navy)' }}>{k.code}</div>
                  <KitStatus status={k.status} expired={k.expiry_band === 'expired'} />
                </div>
                <div className="small">
                  <div>{k.template_name}{k.location ? <span className="muted"> · {k.location}</span> : null}</div>
                  <div className="muted tiny">{k.risk.reasons.join(' · ')}</div>
                </div>
                <div className={`score ${k.risk.band}`}>{k.risk.score}</div>
              </div>
            ))
          )}
        </div>

        <div className="stack">
          <div className="card">
            <div className="card-head"><h2>Expiry forecast</h2><span className="tiny muted">Units expiring per month</span></div>
            <div className="card-body">
              <div className="bars">
                {d.forecast.map((f, i) => (
                  <div className="bar" key={f.month}>
                    <div className="v">{f.packages_expiring}</div>
                    <div className={`col ${i > 1 ? 'soft' : ''}`} style={{ height: `${(f.packages_expiring / maxF) * 100}%` }} />
                    <div className="m">{new Date(f.month + '-01T00:00:00Z').toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })}</div>
                  </div>
                ))}
              </div>
              <div className="tiny muted" style={{ marginTop: 8 }}>Plan restocking workload ahead: {d.forecast.slice(0, 2).reduce((a, f) => a + f.kits_expiring, 0)} kit(s) reach their earliest expiry within two months.</div>
            </div>
          </div>
          <div className="card">
            <div className="card-head"><h2>Stock</h2></div>
            <div className="card-body grid" style={{ gridTemplateColumns: 'repeat(4, 1fr)', textAlign: 'center' }}>
              <Mini n={d.stock.in_stock} l="In pharmacy stock" />
              <Mini n={d.stock.in_kits} l="In kits" />
              <Mini n={d.stock.quarantined} l="Quarantined" warn={d.stock.quarantined > 0} />
              <Mini n={d.stock.expired_in_stock} l="Expired, not removed" warn={d.stock.expired_in_stock > 0} />
            </div>
          </div>
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-head">
          <h2>AI suggestions: first-expire-first-out replacements</h2>
          <span className="badge blue">Next 45 days</span>
        </div>
        {d.suggestions.length === 0 ? (
          <Empty>No kit items expire in the next 45 days.</Empty>
        ) : (
          <div className="table-wrap" tabIndex={0}>
            <table className="t">
              <thead><tr><th>Kit / slot</th><th>Item</th><th>Expires</th><th>Suggested action</th></tr></thead>
              <tbody>
                {d.suggestions.map((s) => (
                  <tr key={`${s.kit_id}-${s.slot_code}-${s.lot}`} className="click" {...activate(() => nav(`/kits/${s.kit_id}`))}>
                    <td className="nowrap"><b>{s.kit_code}</b> / {s.slot_code}</td>
                    <td>{s.product}<div className="tiny muted">Lot {s.lot}</div></td>
                    <td className="nowrap"><ExpiryBadge date={s.expiry} /><div className="tiny muted">{fmtDate(s.expiry)}</div></td>
                    <td className="small">{s.replacement ? s.action : <span style={{ color: 'var(--red)' }}>{s.action}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {d.audit_chain && (
        <div className={`alert ${d.audit_chain.ok ? 'green' : 'red'}`} style={{ marginTop: 16 }}>
          <Icon name="shield" />
          <div>
            <b>Audit trail {d.audit_chain.ok ? 'intact' : 'BROKEN'}</b> · {d.audit_chain.entries.toLocaleString()} hash-chained entries verified just now (21 CFR 11.10(e)).
          </div>
        </div>
      )}
    </>
  );
}

function Kpi({ label, value, sub, cls, to }: { label: string; value: number; sub: string; cls: string; to?: string }) {
  const body = (
    <div className={`card kpi ${cls}`} style={{ height: '100%' }}>
      <div className="label">{label}</div>
      <div className="value">{value}</div>
      <div className="sub">{sub}</div>
    </div>
  );
  return to ? <Link to={to} style={{ color: 'inherit', textDecoration: 'none' }}>{body}</Link> : body;
}
const Mini = ({ n, l, warn }: { n: number; l: string; warn?: boolean }) => (
  <div>
    <div style={{ fontSize: '1.35rem', fontWeight: 750, color: warn ? 'var(--red)' : 'var(--navy)' }}>{n}</div>
    <div className="tiny muted">{l}</div>
  </div>
);

/** First steps on a new install, in the order the data depends on each other. */
function GettingStarted() {
  const { can, sites } = useAuth();
  const admin = can('users.manage');
  const { data: users } = useData<unknown[]>(admin ? '/api/users' : null, [admin]);
  const { data: partners } = useData<{ authorized: number }[]>('/api/partners', []);
  const { data: products } = useData<unknown[]>('/api/products', []);
  const { data: templates } = useData<unknown[]>('/api/templates', []);
  const steps: [boolean, string, string, string][] = [
    [sites.length > 0, 'Add your sites', 'Name, address, GLN, state license and DEA number; choose pharmacist verification or tech-check.', '/admin'],
    [(users?.length ?? 0) > 1, 'Add people', 'One account per person with the right role and sites. Never share accounts: signatures carry the person\'s name.', '/admin'],
    [!!partners?.some((p) => p.authorized), 'Authorize trading partners', 'Record each supplier\'s license or FDA registration and sign. Receipts from others are blocked.', '/admin'],
    [(products?.length ?? 0) > 0, 'Build the product catalog', 'Look up each drug by NDC in openFDA; add supplements by UPC.', '/admin'],
    [(templates?.length ?? 0) > 0, 'Create kit templates and kits', 'Slots, allowed products and par levels; then create kits and print their labels.', '/admin'],
    [false, 'Receive stock', 'Scan packages or upload the seller\'s EPCIS file, then fill kits by scanning item and slot.', '/receiving'],
  ];
  if (!can('sites.manage')) return <div className="alert blue" style={{ marginBottom: 16 }}><Icon name="kit" /><div>No kits have been set up yet. An administrator sets up sites, products and kit templates first.</div></div>;
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="card-head"><h2>Getting started</h2><span className="small muted">A new MediSave install: set it up in this order</span></div>
      <div className="card-body">
        <ol className="check-list">
          {steps.map(([done, title, text, to], i) => (
            <li key={title}><span className={done ? 'ok' : 'no'} style={{ color: done ? undefined : 'var(--muted)' }}>{done ? '✓' : i + 1}</span><div><Link to={to}><b>{title}</b></Link><div className="tiny muted">{text}</div></div></li>
          ))}
        </ol>
      </div>
    </div>
  );
}
