import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth, useSiteQuery } from '../auth';
import { post, ApiError } from '../api';
import { useData, Spinner, PageHead, Icon, Field, KV, SignatureDialog, useToast, Empty, StatusBadge, fmtDate, fmtDateTime, activate, Missing } from '../ui';

const STATUS: Record<string, [string, string]> = { suspect: ['Suspect: quarantined', 'amber'], illegitimate: ['Illegitimate', 'red'], cleared: ['Cleared', 'green'], closed: ['Closed', ''] };
const SOURCE: Record<string, string> = { verification_failure: 'Verification failed', manual: 'Staff observation', trading_partner_notice: 'Trading partner notice', fda_notice: 'FDA notice' };
const TYPES: Record<string, string> = { counterfeit: 'Counterfeit', diverted: 'Diverted', stolen: 'Stolen', intentional_adulteration: 'Intentionally adulterated', unfit_for_distribution: 'Unfit for distribution', fraudulent_transaction: 'Fraudulent transaction' };

interface Inv { id: number; site_id: number; status: string; source: string; reason: string; product_name: string | null; gtin: string | null; serial: string | null; lot: string | null; expiry: string | null; quantity: number; opened_by_name: string; opened_at: string; fda_notification_due: string | null; fda_notified_at: string | null; package_id: number | null }

export default function Investigations() {
  const q = useSiteQuery();
  const nav = useNavigate();
  const { data } = useData<Inv[]>(`/api/investigations${q}`, [q]);
  return (
    <>
      <PageHead title="Suspect & illegitimate product" sub="DSCSA §582(d)(4): quarantine, investigate, and notify FDA and trading partners within 24 hours of an illegitimate-product determination." actions={<Link className="btn" to="/verify-product"><Icon name="shield" /> Verify a product</Link>} />
      {!data ? <Spinner /> : !data.length ? <div className="card"><Empty>No investigations.</Empty></div> : (
        <div className="card table-wrap" tabIndex={0}>
          <table className="t">
            <thead><tr><th>#</th><th>Product</th><th>Identifiers</th><th>Why</th><th>Status</th><th>Opened</th></tr></thead>
            <tbody>
              {data.map((i) => (
                <tr key={i.id} className="click" {...activate(() => nav(`/investigations/${i.id}`))}>
                  <td>{i.id}</td>
                  <td>{i.product_name ?? <span className="muted">Unknown product</span>}<div className="tiny muted">Qty {i.quantity}</div></td>
                  <td className="tiny mono">{i.gtin ?? '—'}<br />SN {i.serial ?? '—'} · lot {i.lot ?? '—'}</td>
                  <td className="small" style={{ maxWidth: 300 }}>{SOURCE[i.source] ?? i.source}<div className="tiny muted">{i.reason.slice(0, 110)}</div></td>
                  <td><StatusBadge value={i.status} map={STATUS} />{i.status === 'illegitimate' && !i.fda_notified_at && <div className="tiny" style={{ color: 'var(--red)', fontWeight: 700 }}>FDA notice due {fmtDateTime(i.fda_notification_due)}</div>}</td>
                  <td className="small nowrap">{fmtDate(i.opened_at)}<div className="tiny muted">{i.opened_by_name}</div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function InvestigationDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const toast = useToast();
  const { data: i, reload } = useData<Inv & Record<string, any>>(`/api/investigations/${id}`, [id]);
  const [deciding, setDeciding] = useState<'cleared' | 'illegitimate' | null>(null);
  const [note, setNote] = useState('');
  const [type, setType] = useState('counterfeit');
  const [u, setU] = useState({ fda_incident_number: '', disposition: '' });
  if (!i) return <Spinner />;
  const update = async (body: Record<string, unknown>) => {
    try {
      await post(`/api/investigations/${i.id}/update`, body);
      reload();
      toast('Recorded', 'success');
    } catch (e) {
      toast((e as ApiError).message, 'error');
    }
  };
  const hrs = i.fda_hours_remaining as number | null;
  return (
    <>
      <div className="row" style={{ marginBottom: 6 }}><Link to="/investigations" className="small"><Icon name="back" size={14} /> Investigations</Link></div>
      <PageHead
        title={`Investigation #${i.id}`}
        sub={<span className="row wrap" style={{ gap: 6 }}><StatusBadge value={i.status} map={STATUS} />{i.illegitimate_type && <span className="badge red">{TYPES[i.illegitimate_type]}</span>}</span>}
        actions={i.status === 'suspect' && can('investigations.decide') && (
          <>
            <button className="btn" onClick={() => { setDeciding('cleared'); setNote(''); }}>Clear (legitimate)</button>
            <button className="btn danger" onClick={() => { setDeciding('illegitimate'); setNote(''); }}>Determine illegitimate</button>
          </>
        )}
      />
      {i.status === 'illegitimate' && hrs !== null && (
        <div className={`alert ${hrs < 0 ? 'red' : 'amber'}`} style={{ marginBottom: 14 }}>
          <Icon name="clock" />
          <div><b className="countdown">{hrs < 0 ? `FDA notification OVERDUE by ${Math.abs(hrs).toFixed(1)} h` : `${hrs.toFixed(1)} hours left`}</b> to notify FDA (Form 3911) and your immediate trading partners. Due {fmtDateTime(i.fda_notification_due)}.</div>
        </div>
      )}
      {i.status === 'suspect' && <div className="alert amber" style={{ marginBottom: 14 }}><Icon name="alert" /><div>The unit is quarantined and cannot be placed in a kit or dispensed until a pharmacist makes a determination.</div></div>}

      <div className="grid two" style={{ alignItems: 'start' }}>
        <div className="card">
          <div className="card-head"><h2>Product & identifiers</h2></div>
          <div className="card-body">
            <KV rows={[
              ['Product', `${i.product_name ?? 'Unknown'} ${i.strength ?? ''}`], ['NDC', i.ndc], ['GTIN', <span className="mono">{i.gtin}</span>], ['Serial', <span className="mono">{i.serial}</span>],
              ['Lot', i.lot], ['Expiry', fmtDate(i.expiry)], ['Quantity', i.quantity], ['Unit', i.package_id ? <Link to={`/packages/${i.package_id}`}>Package #{i.package_id}</Link> : 'Not in inventory'],
              ['Source', SOURCE[i.source]], ['Reason', i.reason], ['Opened', `${fmtDateTime(i.opened_at)} by ${i.opened_by_name}`],
              ['Determination', i.determination_at ? `${fmtDateTime(i.determination_at)} by ${i.determination_by_name}: ${i.determination_note}` : 'Pending'],
            ]} />
          </div>
        </div>

        {(i.status === 'illegitimate' || i.status === 'closed') && (
          <div className="card">
            <div className="card-head"><h2>Required notifications & disposition</h2></div>
            <div className="card-body stack">
              <Step done={!!i.fda_notified_at} title="Notify FDA (Form 3911)" when={i.fda_notified_at}>
                <div className="row wrap">
                  <input aria-label="FDA incident number" placeholder="FDA incident number" value={u.fda_incident_number} onChange={(e) => setU({ ...u, fda_incident_number: e.target.value })} style={{ maxWidth: 200 }} />
                  <button className="btn sm primary" onClick={() => update({ fda_notified: true, fda_incident_number: u.fda_incident_number || undefined })}>Mark FDA notified</button>
                  <a className="btn sm" href="https://www.accessdata.fda.gov/scripts/cder/email/drugnotification/" target="_blank" rel="noreferrer">Open FDA portal</a>
                </div>
              </Step>
              <Step done={!!i.partners_notified_at} title="Notify immediate trading partners" when={i.partners_notified_at}>
                <button className="btn sm primary" onClick={() => update({ partners_notified: true })}>Mark partners notified</button>
              </Step>
              <Step done={!!i.disposition} title="Disposition (quarantine, destroy or return)" when={i.disposition}>
                <div className="row wrap">
                  <input aria-label="e.g. Returned to manufacturer RA-5512" placeholder="e.g. Returned to manufacturer RA-5512" value={u.disposition} onChange={(e) => setU({ ...u, disposition: e.target.value })} style={{ maxWidth: 300 }} />
                  <button className="btn sm primary" disabled={!u.disposition} onClick={() => update({ disposition: u.disposition })}>Save</button>
                </div>
              </Step>
              {i.status === 'illegitimate' && <><Missing items={[[!i.fda_notified_at, 'FDA notification date'], [!i.partners_notified_at, 'trading partners notification date'], [!i.disposition, 'disposition']]} /><button className="btn" disabled={!i.fda_notified_at || !i.partners_notified_at || !i.disposition} onClick={() => update({ close: true })}>Close investigation</button></>}
              {i.fda_incident_number && <div className="small">FDA incident number: <b>{i.fda_incident_number}</b></div>}
            </div>
          </div>
        )}
      </div>

      {i.form_3911 && (
        <div className="card" style={{ marginTop: 14 }}>
          <div className="card-head"><h2>FDA Form 3911 data</h2><button className="btn sm" onClick={() => navigator.clipboard?.writeText(JSON.stringify(i.form_3911, null, 2)).then(() => toast('Copied', 'success'))}>Copy</button></div>
          <div className="card-body"><KV rows={Object.entries(i.form_3911 as Record<string, unknown>).map(([k, v]) => [k.replace(/_/g, ' '), v == null ? '—' : typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? fmtDateTime(v) : String(v)])} /></div>
        </div>
      )}

      {deciding && (
        <SignatureDialog
          title={deciding === 'cleared' ? 'Clear: product is legitimate' : 'Determine: product is illegitimate'}
          meaning="I made the recorded determination for this suspect product investigation"
          danger={deciding === 'illegitimate'}
          onClose={() => setDeciding(null)}
          onSign={async (password) => {
            await post(`/api/investigations/${i.id}/decide`, { decision: deciding, note, illegitimate_type: deciding === 'illegitimate' ? type : undefined, password });
            setDeciding(null);
            reload();
          }}
        >
          {deciding === 'illegitimate' && (
            <>
              <Field label="Type"><select value={type} onChange={(e) => setType(e.target.value)}>{Object.entries(TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
              <div className="alert red small">This starts the 24-hour clock to notify FDA and your trading partners. The unit stays quarantined.</div>
            </>
          )}
          {deciding === 'cleared' && <div className="alert green small">The unit returns to stock and can be used.</div>}
          <Field label="Determination note (what you checked)"><textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </SignatureDialog>
      )}
    </>
  );
}

function Step({ done, title, when, children }: { done: boolean; title: string; when: string | null; children: ReactNode }) {
  return (
    <div className="row" style={{ alignItems: 'flex-start' }}>
      <span style={{ fontSize: '1.1rem', color: done ? 'var(--green)' : 'var(--muted)', width: 20 }}>{done ? '✓' : '○'}</span>
      <div style={{ flex: 1 }}>
        <b className="small">{title}</b>
        {done ? <div className="tiny muted">{when && when.length > 20 ? fmtDateTime(when) : when}</div> : <div style={{ marginTop: 6 }}>{children}</div>}
      </div>
    </div>
  );
}
