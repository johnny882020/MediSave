import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../auth';
import { post, ApiError } from '../api';
import { Spinner, PageHead, Icon, SignatureDialog, useToast, ExpiryBadge, FillStatus, daysUntil, fmtDate, fmtDateTime } from '../ui';
import type { Kit } from './KitDetail';

interface Scan { id: number; ts: string; action: string; slot_code: string | null; product_name: string | null; lot: string | null; message: string | null; result: string; user_name: string }
interface FillData { id: number; status: string; started_by: number; started_by_name: string; started_at: string; submitted_at: string | null; seal_number: string | null; notes: string | null; kit: Kit; scans: Scan[]; rejected_scans: number }

/**
 * Remote pharmacist review. Everything the pharmacist needs to verify without opening the kit:
 * each item matched to its slot by two barcodes, lots, expiries, serials and every rejected scan.
 */
export default function Review() {
  const { id } = useParams();
  const { user, sites } = useAuth();
  const nav = useNavigate();
  const toast = useToast();
  const [f, setF] = useState<FillData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [mode, setMode] = useState<'approve' | 'reject' | null>(null);
  const [reason, setReason] = useState('');
  useEffect(() => {
    post<FillData>(`/api/fills/${id}/review`).then(setF, (e: ApiError) => setErr(e.message));
  }, [id]);
  if (err) return <div className="alert red">{err}</div>;
  if (!f) return <Spinner />;
  const k = f.kit;
  const site = sites.find((s) => s.id === k.site_id);
  const minDays = site?.min_days_to_expiry ?? 30;
  const items = k.slots.flatMap((s) => s.items.map((i) => ({ ...i, slot: s })));
  const missing = k.slots.filter((s) => s.critical && s.filled < s.par_quantity);
  const soon = items.filter((i) => (daysUntil(i.expiry) ?? 999) < Math.max(minDays, 60));
  const rejects = f.scans.filter((s) => s.action === 'reject');
  const removals = f.scans.filter((s) => s.action === 'remove');
  const own = f.started_by === user!.id;
  const pending = f.status === 'pending_verification';

  const decide = async (password: string) => {
    await post(`/api/fills/${f.id}/verify`, { decision: mode, password, reason: mode === 'reject' ? reason : undefined });
    toast(mode === 'approve' ? `${k.code} verified and ready` : `${k.code} sent back for correction`, mode === 'approve' ? 'success' : 'info');
    nav('/verify');
  };

  return (
    <>
      <div className="row" style={{ marginBottom: 6 }}><Link to="/verify" className="small"><Icon name="back" size={14} /> Verification queue</Link></div>
      <PageHead
        title={<span className="row wrap" style={{ gap: 10 }}>Verify {k.code} <FillStatus status={f.status} /></span>}
        sub={`${k.template_name} · ${k.location ?? ''} · ${k.site_name}`}
      />

      <div className="grid kpis" style={{ marginBottom: 14 }}>
        <Check ok={!missing.length} label="Completeness" text={missing.length ? `Missing ${missing.map((s) => s.slot_code).join(', ')}` : `All ${k.slots.length} slots at par`} />
        <Check ok={!items.some((i) => (daysUntil(i.expiry) ?? 0) < minDays)} label="Expiry" text={`Earliest ${fmtDate(k.expires_at)} · site minimum ${minDays} days`} />
        <Check ok={!k.open_recall_matches.length} label="Recalls" text={k.open_recall_matches.length ? `${k.open_recall_matches.length} open recall match(es)` : 'No recalled lots'} />
        <Check ok={!rejects.length} warn label="Scan exceptions" text={rejects.length ? `${rejects.length} rejected scan(s), see below` : 'None: every item matched first time'} />
      </div>

      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-head">
          <h2>Contents ({items.length} units)</h2>
          <span className="tiny muted">Filled by {f.started_by_name} · submitted {fmtDateTime(f.submitted_at)} · seal <b className="mono">{f.seal_number ?? '—'}</b></span>
        </div>
        <div className="table-wrap" tabIndex={0}>
          <table className="t">
            <thead><tr><th>Slot</th><th>Medication</th><th>Lot</th><th>Serial</th><th>Expiry</th></tr></thead>
            <tbody>
              {k.slots.map((s) =>
                s.items.length === 0 ? (
                  <tr key={s.id}>
                    <td className="mono"><b>{s.slot_code}</b></td>
                    <td colSpan={4} style={{ color: s.critical ? 'var(--red)' : 'var(--muted)' }}>{s.label}: empty (par {s.par_quantity}){!s.critical && ' · optional'}</td>
                  </tr>
                ) : (
                  s.items.map((i, n) => (
                    <tr key={i.id}>
                      <td className="mono">{n === 0 && <b>{s.slot_code}</b>}{n === 0 && s.filled < s.par_quantity && <div className="tiny" style={{ color: 'var(--amber)' }}>{s.filled}/{s.par_quantity}</div>}</td>
                      <td>{i.product_name} {i.strength}{i.recall && <div><span className="badge red">Recall {i.recall.recall_number}</span></div>}</td>
                      <td className="mono">{i.lot}</td>
                      <td className="mono tiny">{i.serial ?? '—'}</td>
                      <td className="nowrap"><ExpiryBadge date={i.expiry} /><div className="tiny muted">{fmtDate(i.expiry)}</div></td>
                    </tr>
                  ))
                ),
              )}
            </tbody>
          </table>
        </div>
      </div>

      {(rejects.length > 0 || removals.length > 0) && (
        <div className="card" style={{ marginBottom: 14 }}>
          <div className="card-head"><h2>Exceptions & removals during this fill</h2></div>
          <div className="table-wrap" tabIndex={0}>
            <table className="t">
              <tbody>
                {[...rejects, ...removals].sort((a, b) => a.id - b.id).map((s) => (
                  <tr key={s.id}>
                    <td style={{ width: 120 }}>{s.action === 'reject' ? <span className="badge red">Rejected scan</span> : <span className="badge amber">Removed</span>}</td>
                    <td className="small">{s.action === 'reject' ? s.message : `${s.product_name} lot ${s.lot} from ${s.slot_code} (${s.result.replace('_', ' ')})`}<div className="tiny muted">{s.user_name} · {fmtDateTime(s.ts)}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="card-body tiny muted">Rejected scans were blocked by the system and never entered the kit. They are shown so you can coach and so the error rate is reported.</div>
        </div>
      )}

      {soon.length > 0 && <div className="alert amber" style={{ marginBottom: 14 }}><Icon name="clock" /><div>{soon.length} unit(s) expire within 60 days. Kit expiry will be {fmtDate(k.expires_at)}.</div></div>}

      {pending && (
        <div className="sticky-actions">
          <div className="card pad row wrap" style={{ gap: 10, justifyContent: 'flex-end' }}>
            {own ? (
              <span className="small" style={{ color: 'var(--red)', marginRight: 'auto' }}>You filled this kit. Independent verification by another pharmacist is required.</span>
            ) : (
              <span className="small muted" style={{ marginRight: 'auto' }}>Your signature confirms contents, lots, expiries and slot placement.</span>
            )}
            <button className="btn danger lg" disabled={own} onClick={() => setMode('reject')}>Reject</button>
            <button className="btn success lg" disabled={own || missing.length > 0} onClick={() => setMode('approve')}><Icon name="sign" /> Approve & sign</button>
          </div>
        </div>
      )}

      {mode === 'approve' && (
        <SignatureDialog title={`Verify ${k.code}`} meaning="I verified the contents, lot numbers, expiration dates and slot placement of this kit" confirmLabel="Approve & sign" onClose={() => setMode(null)} onSign={decide}>
          <p className="small" style={{ margin: 0 }}>{items.length} units in {k.slots.length} slots · kit expires {fmtDate(k.expires_at)} · seal {f.seal_number ?? 'none'}.</p>
        </SignatureDialog>
      )}
      {mode === 'reject' && (
        <SignatureDialog title={`Reject ${k.code}`} meaning="I reviewed this kit and rejected it for correction" confirmLabel="Reject & sign" danger onClose={() => setMode(null)} onSign={(pw) => (reason.trim() ? decide(pw) : Promise.reject(new Error('Enter a reason first')))}>
          <label className="field">Reason (sent to the technician)<textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Slot B2 contains 5 mL syringe instead of 10 mL" autoFocus /></label>
        </SignatureDialog>
      )}
    </>
  );
}

function Check({ ok, warn, label, text }: { ok: boolean; warn?: boolean; label: string; text: string }) {
  const cls = ok ? 'ok' : warn ? 'alert-amber' : 'alert-red';
  return (
    <div className={`card kpi ${cls}`}>
      <div className="label">{label}</div>
      <div className="value" style={{ fontSize: '1.3rem' }}>{ok ? '✓ Pass' : warn ? '! Review' : '✕ Fail'}</div>
      <div className="sub">{text}</div>
    </div>
  );
}
