import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { useData, Spinner, PageHead, Empty, Icon, ago, fmtDateTime } from '../ui';

interface Pending { id: number; kit_code: string; location: string | null; site_id: number; site_name: string; template_name: string; started_by: number; started_by_name: string; submitted_at: string; seal_number: string | null; rejected_scans: number; items_added: number; review_started_at: string | null }

export default function VerifyQueue() {
  const { siteId, user } = useAuth();
  const nav = useNavigate();
  const { data, error } = useData<Pending[]>('/api/verifications/pending');
  if (error) return <div className="alert red">{error}</div>;
  if (!data) return <Spinner />;
  const rows = data.filter((r) => !siteId || r.site_id === siteId);
  return (
    <>
      <PageHead title="Verification queue" sub="Kits filled by technicians, waiting for an independent pharmacist check. Oldest first." />
      {rows.length === 0 ? (
        <div className="card"><Empty><Icon name="check" size={28} /><br />Nothing waiting. All submitted kits are verified.</Empty></div>
      ) : (
        <div className="stack">
          {rows.map((r) => {
            const hrs = (Date.now() - Date.parse(r.submitted_at)) / 3600_000;
            const own = r.started_by === user!.id;
            return (
              <div key={r.id} className="card" style={{ cursor: own ? 'default' : 'pointer' }} onClick={() => !own && nav(`/verify/${r.id}`)}>
                <div className="card-body row wrap" style={{ gap: 16 }}>
                  <div style={{ minWidth: 110 }}>
                    <div style={{ fontWeight: 800, fontSize: '1.15rem', color: 'var(--navy)' }}>{r.kit_code}</div>
                    <div className="tiny muted">{r.site_name}</div>
                  </div>
                  <div style={{ flex: 1, minWidth: 180 }}>
                    <div className="small"><b>{r.template_name}</b>{r.location ? <span className="muted"> · {r.location}</span> : null}</div>
                    <div className="tiny muted">Filled by {r.started_by_name} · submitted {fmtDateTime(r.submitted_at)}{r.seal_number ? ` · seal ${r.seal_number}` : ''}</div>
                  </div>
                  <div className="row wrap" style={{ gap: 6 }}>
                    <span className="badge">{r.items_added} item(s) scanned</span>
                    {r.rejected_scans > 0 ? <span className="badge amber">{r.rejected_scans} rejected scan(s)</span> : <span className="badge green">No exceptions</span>}
                    <span className={`badge ${hrs > 24 ? 'red' : hrs > 4 ? 'amber' : 'blue'}`}><Icon name="clock" size={12} /> waiting {ago(r.submitted_at).replace(' ago', '')}</span>
                    {r.review_started_at && <span className="badge violet">Review opened</span>}
                  </div>
                  {own ? <span className="tiny muted">You filled this kit; another pharmacist must verify it.</span> : <button className="btn success">Review</button>}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
