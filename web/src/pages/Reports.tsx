import { useState } from 'react';
import { useSiteQuery } from '../auth';
import { useData, Spinner, PageHead, Tabs, Field, Empty, StatusBadge, PACKAGE_STATUS, csvHref, fmtDate, fmtDateTime } from '../ui';

type Tab = 'expiry' | 'productivity' | 'verifications' | 'forecast';
const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => iso(new Date(Date.now() - n * 86400_000));

export default function Reports() {
  const [tab, setTab] = useState<Tab>('expiry');
  return (
    <>
      <PageHead title="Reports" sub="Survey-ready evidence and operational metrics. Every report can be downloaded as CSV." />
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[['expiry', 'Expiry'], ['productivity', 'Productivity'], ['verifications', 'Kit verification log'], ['forecast', 'Expiry forecast']]} />
      {tab === 'expiry' && <Expiry />}
      {tab === 'productivity' && <Productivity />}
      {tab === 'verifications' && <Verifications />}
      {tab === 'forecast' && <Forecast />}
    </>
  );
}

function Expiry() {
  const sq = useSiteQuery('&');
  const [days, setDays] = useState(60);
  const path = `/api/reports/expiry?days=${days}${sq}`;
  const { data } = useData<Record<string, string | number>[]>(path, [path]);
  return (
    <div className="card">
      <div className="card-head">
        <div className="row wrap">
          <Field label="Expiring within"><select value={days} onChange={(e) => setDays(Number(e.target.value))}>{[30, 60, 90, 180].map((d) => <option key={d} value={d}>{d} days</option>)}</select></Field>
        </div>
        <a className="btn sm" href={csvHref(path)}>Download CSV</a>
      </div>
      {!data ? <Spinner /> : !data.length ? <Empty>Nothing expires in this window.</Empty> : (
        <div className="table-wrap" tabIndex={0}>
          <table className="t">
            <thead><tr><th>Expiry</th><th>Days</th><th>Product</th><th>Lot / serial</th><th>Where</th><th>Status</th></tr></thead>
            <tbody>
              {data.map((r, i) => (
                <tr key={i}>
                  <td className="nowrap">{fmtDate(String(r.expiry))}</td>
                  <td style={{ color: Number(r.days_left) < 0 ? 'var(--red)' : Number(r.days_left) <= 30 ? 'var(--amber)' : undefined, fontWeight: 700 }}>{r.days_left}</td>
                  <td>{r.product} {r.strength}<div className="tiny muted">NDC {r.ndc}</div></td>
                  <td className="tiny mono">{r.lot}<br />{r.serial}</td>
                  <td className="small">{r.kit ? `Kit ${r.kit} / ${r.slot}` : r.location}<div className="tiny muted">{r.site}</div></td>
                  <td><StatusBadge value={String(r.status)} map={PACKAGE_STATUS} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function DateRange({ from, to, setFrom, setTo }: { from: string; to: string; setFrom: (s: string) => void; setTo: (s: string) => void }) {
  return (
    <div className="row wrap">
      <Field label="From"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
      <Field label="To"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
    </div>
  );
}

interface Prod {
  fillers: { user: string; role: string; fills_submitted: number; items_placed: number; scans_rejected: number; avg_fill_minutes: number | null; error_rate_pct: number }[];
  verifiers: { user: string; kits_reviewed: number; approved: number; rejected: number; avg_review_minutes: number | null; avg_turnaround_hours: number | null }[];
  tech_check_verified: number;
}

function Productivity() {
  const sq = useSiteQuery('&');
  const [from, setFrom] = useState(daysAgo(30));
  const [to, setTo] = useState(iso(new Date()));
  const path = `/api/reports/productivity?from=${from}&to=${to}${sq}`;
  const { data } = useData<Prod>(path, [path]);
  return (
    <div className="stack">
      <div className="card"><div className="card-body"><DateRange from={from} to={to} setFrom={setFrom} setTo={setTo} /></div></div>
      {!data ? <Spinner /> : (
        <>
          <div className="card">
            <div className="card-head"><h2>Kit fillers</h2></div>
            {!data.fillers.length ? <Empty>No fills submitted in this period.</Empty> : (
              <div className="table-wrap" tabIndex={0}>
                <table className="t">
                  <thead><tr><th>Person</th><th className="num">Kits filled</th><th className="num">Items placed</th><th className="num">Scans rejected</th><th className="num">Error rate</th><th className="num">Avg. minutes / kit</th></tr></thead>
                  <tbody>
                    {data.fillers.map((r) => (
                      <tr key={r.user}><td>{r.user}<div className="tiny muted">{r.role}</div></td><td className="num">{r.fills_submitted}</td><td className="num">{r.items_placed}</td><td className="num">{r.scans_rejected}</td><td className="num">{r.error_rate_pct}%</td><td className="num">{r.avg_fill_minutes ?? '—'}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          <div className="card">
            <div className="card-head"><h2>Pharmacist verification</h2><span className="small muted">{data.tech_check_verified} kit(s) verified by tech-check-tech</span></div>
            {!data.verifiers.length ? <Empty>No pharmacist reviews in this period.</Empty> : (
              <div className="table-wrap" tabIndex={0}>
                <table className="t">
                  <thead><tr><th>Pharmacist</th><th className="num">Kits reviewed</th><th className="num">Approved</th><th className="num">Rejected</th><th className="num">Avg. minutes / review</th><th className="num">Avg. turnaround (h)</th></tr></thead>
                  <tbody>
                    {data.verifiers.map((r) => (
                      <tr key={r.user}><td>{r.user}</td><td className="num">{r.kits_reviewed}</td><td className="num">{r.approved}</td><td className="num">{r.rejected}</td><td className="num">{r.avg_review_minutes ?? '—'}</td><td className="num">{r.avg_turnaround_hours ?? '—'}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Verifications() {
  const sq = useSiteQuery('&');
  const [from, setFrom] = useState(daysAgo(90));
  const [to, setTo] = useState(iso(new Date()));
  const path = `/api/reports/verifications?from=${from}&to=${to}${sq}`;
  const { data } = useData<Record<string, string | number | null>[]>(path, [path]);
  return (
    <div className="card">
      <div className="card-head"><DateRange from={from} to={to} setFrom={setFrom} setTo={setTo} /><a className="btn sm" href={csvHref(path)}>Download CSV</a></div>
      {!data ? <Spinner /> : !data.length ? <Empty>No verifications in this period.</Empty> : (
        <div className="table-wrap" tabIndex={0}>
          <table className="t">
            <thead><tr><th>Kit</th><th>Result</th><th>Filled by</th><th>Seal</th><th>Signed by</th><th>Record fingerprint</th></tr></thead>
            <tbody>
              {data.map((r) => (
                <tr key={String(r.fill_id)}>
                  <td>{r.kit}<div className="tiny muted">{r.location}</div></td>
                  <td>{r.status === 'approved' ? <span className="badge green">Approved</span> : <span className="badge red">Rejected</span>}{r.auto_verified ? <div className="tiny muted">Tech-check</div> : null}</td>
                  <td className="small">{r.filled_by}<div className="tiny muted">{fmtDateTime(String(r.submitted_at))}</div></td>
                  <td className="small mono">{r.seal_number ?? '—'}</td>
                  <td className="small">{r.signer_name}<div className="tiny muted">{fmtDateTime(r.signed_at as string)}</div></td>
                  <td className="tiny mono" title={String(r.record_sha256 ?? '')}>{String(r.record_sha256 ?? '').slice(0, 16)}…</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Forecast() {
  const sq = useSiteQuery('&');
  const path = `/api/reports/forecast?months=12${sq}`;
  const { data } = useData<{ month: string; kits_expiring: number; packages_expiring: number }[]>(path, [path]);
  if (!data) return <Spinner />;
  const max = Math.max(1, ...data.map((d) => d.packages_expiring));
  return (
    <div className="card">
      <div className="card-head"><h2>Units and kits expiring by month</h2><span className="small muted">Plan restocking and order timing</span></div>
      <div className="card-body">
        <div className="bars">
          {data.map((d) => (
            <div key={d.month} className="bar-row">
              <span className="small">{new Date(d.month + '-01T00:00:00Z').toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })}</span>
              <div className="bar-track"><div className="bar-fill" style={{ width: `${(d.packages_expiring / max) * 100}%` }} /></div>
              <span className="small num">{d.packages_expiring} units</span>
              <span className="small num muted">{d.kits_expiring} kits</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
