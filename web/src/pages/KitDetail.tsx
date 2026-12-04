import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../auth';
import { post, ApiError } from '../api';
import { useData, Spinner, PageHead, KitStatus, ExpiryBadge, FillStatus, Icon, Modal, useToast, fmtDate, fmtDateTime } from '../ui';

export interface Item { id: number; product_name: string; strength: string | null; lot: string; expiry: string; serial: string | null; gtin: string | null; recall: { recall_number: string; classification: string | null } | null }
export interface Slot { id: number; slot_code: string; label: string; par_quantity: number; critical: number; filled: number; allowed_product_ids: number[]; items: Item[] }
export interface Kit {
  id: number; code: string; status: string; site_id: number; site_name: string; template_id: number; template_name: string; location: string | null; seal_number: string | null;
  expires_at: string | null; days_to_expiry: number | null; risk: string; last_verified_at: string | null; last_verified_by_name: string | null; opened_at: string | null;
  slots: Slot[]; open_recall_matches: { id: number; recall_number: string; classification: string | null; reason: string; package_id: number }[];
  fills: Fill[]; active_fill: Fill | null; label_barcode: string;
}
export interface Fill { id: number; status: string; started_at: string; started_by: number; started_by_name: string; submitted_at: string | null; reviewed_by_name: string | null; signer_name: string | null; signed_at: string | null; seal_number: string | null; auto_verified: number; rejection_reason: string | null }

export default function KitDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const { can, user } = useAuth();
  const { data: k, error, reload } = useData<Kit>(`/api/kits/${id}`, [id]);
  const [opening, setOpening] = useState(false);
  if (error) return <div className="alert red">{error}</div>;
  if (!k) return <Spinner />;
  const total = k.slots.reduce((a, s) => a + s.par_quantity, 0);
  const filled = k.slots.reduce((a, s) => a + Math.min(s.filled, s.par_quantity), 0);
  const af = k.active_fill;

  const startFill = async () => {
    try {
      const f = await post<{ id: number }>(`/api/kits/${k.id}/fills`);
      nav(`/fills/${f.id}`);
    } catch (e) {
      toast((e as ApiError).message, 'error');
    }
  };

  return (
    <>
      <div className="row" style={{ marginBottom: 6 }}><Link to="/kits" className="small"><Icon name="back" size={14} /> Kits</Link></div>
      <PageHead
        title={<span className="row wrap" style={{ gap: 10 }}>{k.code} <KitStatus status={k.status} expired={k.risk === 'expired'} /></span>}
        sub={`${k.template_name} · ${k.location ?? 'no location'} · ${k.site_name}`}
        actions={
          <>
            <Link className="btn" to={`/kits/${k.id}/labels`}><Icon name="print" /> Labels</Link>
            {can('kits.fill') && k.status === 'ready' && <button className="btn" onClick={() => setOpening(true)}>Mark used / opened</button>}
            {can('kits.verify') && af?.status === 'pending_verification' && af.started_by !== user!.id && (
              <Link className="btn success" to={`/verify/${af.id}`}><Icon name="shield" /> Verify</Link>
            )}
            {can('kits.fill') && af?.status !== 'pending_verification' && (
              <button className="btn primary" onClick={startFill}><Icon name="scan" /> {af ? 'Continue filling' : k.status === 'empty' ? 'Fill kit' : 'Restock / exchange'}</button>
            )}
          </>
        }
      />

      {k.open_recall_matches.map((m) => (
        <div key={m.id} className="alert red" style={{ marginBottom: 10 }}>
          <Icon name="alert" />
          <div><b>Recall {m.recall_number}{m.classification ? ` (${m.classification})` : ''}</b>: an affected unit is in this kit. Open a restock session and remove it with reason “Recalled”.<div className="tiny">{m.reason}</div></div>
        </div>
      ))}
      {af?.status === 'pending_verification' && (
        <div className="alert blue" style={{ marginBottom: 10 }}><Icon name="clock" /><div>Filled by {af.started_by_name}, submitted {fmtDateTime(af.submitted_at)}. Waiting for pharmacist verification{af.seal_number ? ` · seal ${af.seal_number}` : ''}.</div></div>
      )}

      <div className="grid kpis" style={{ marginBottom: 16 }}>
        <div className="card kpi"><div className="label">Completeness</div><div className="value">{filled}/{total}</div><div className="progress" style={{ marginTop: 6 }}><span style={{ width: `${total ? (filled / total) * 100 : 0}%` }} /></div></div>
        <div className="card kpi"><div className="label">Kit expires</div><div className="value" style={{ fontSize: '1.2rem', marginTop: 8 }}>{fmtDate(k.expires_at)}</div><div className="sub">{k.expires_at ? <ExpiryBadge date={k.expires_at} /> : 'Empty kit'}</div></div>
        <div className="card kpi"><div className="label">Last verified</div><div className="value" style={{ fontSize: '1.2rem', marginTop: 8 }}>{fmtDate(k.last_verified_at)}</div><div className="sub">{k.last_verified_by_name ?? '—'}</div></div>
        <div className="card kpi"><div className="label">Tamper seal</div><div className="value mono" style={{ fontSize: '1.2rem', marginTop: 8 }}>{k.seal_number ?? '—'}</div><div className="sub">{k.opened_at ? `Opened ${fmtDateTime(k.opened_at)}` : 'Sealed'}</div></div>
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-head"><h2>Contents by slot</h2><span className="tiny muted">Earliest expiry first</span></div>
        <div className="card-body"><SlotGrid slots={k.slots} /></div>
      </div>

      <div className="card">
        <div className="card-head"><h2>Fill & verification history</h2></div>
        <div className="table-wrap" tabIndex={0}>
          <table className="t">
            <thead><tr><th>Session</th><th>Filled by</th><th>Status</th><th>Signed by</th><th>Seal</th></tr></thead>
            <tbody>
              {k.fills.length === 0 && <tr><td colSpan={5} className="muted">No fills yet.</td></tr>}
              {k.fills.map((f) => (
                <tr key={f.id}>
                  <td className="nowrap">#{f.id}<div className="tiny muted">{fmtDateTime(f.started_at)}</div></td>
                  <td>{f.started_by_name}</td>
                  <td><FillStatus status={f.status} />{f.auto_verified ? <div className="tiny muted">Tech-check</div> : null}{f.rejection_reason && <div className="tiny" style={{ color: 'var(--red)' }}>{f.rejection_reason}</div>}</td>
                  <td>{f.signer_name ? <>{f.signer_name}<div className="tiny muted">{fmtDateTime(f.signed_at)}</div></> : '—'}</td>
                  <td className="mono">{f.seal_number ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {opening && (
        <OpenedDialog kitId={k.id} onClose={() => setOpening(false)} onDone={() => { setOpening(false); reload(); toast('Kit marked as used. It now needs restocking.', 'success'); }} />
      )}
    </>
  );
}

export function SlotGrid({ slots, targets, onRemove }: { slots: Slot[]; targets?: number[]; onRemove?: (item: Item, slot: Slot) => void }) {
  return (
    <div className="slots">
      {slots.map((s) => {
        const state = s.filled >= s.par_quantity ? 'full' : 'short';
        return (
          <div key={s.id} className={`slot ${state} ${targets?.includes(s.id) ? 'target' : ''}`}>
            <div className="row between">
              <div><span className="code">{s.slot_code}</span> <span className="small">{s.label}</span></div>
              <span className="pill-count" style={{ color: state === 'full' ? 'var(--green)' : 'var(--amber)' }}>{s.filled}/{s.par_quantity}</span>
            </div>
            {!s.critical && <div className="tiny muted">Optional slot</div>}
            {s.items.map((i) => (
              <div className="item" key={i.id}>
                <div>
                  <div>Lot <b>{i.lot}</b>{i.serial ? <span className="muted"> · SN {i.serial}</span> : null}</div>
                  {i.recall && <span className="badge red">Recall {i.recall.recall_number}</span>}
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <ExpiryBadge date={i.expiry} />
                  {onRemove && <button className="btn ghost sm" title="Remove from kit" onClick={() => onRemove(i, s)}><Icon name="x" size={14} /></button>}
                </div>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

function OpenedDialog({ kitId, onClose, onDone }: { kitId: number; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal
      title="Mark kit as used / opened"
      onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={() => post(`/api/kits/${kitId}/opened`, { note }).then(onDone, (e) => setErr(e.message))}>Mark opened</button></>}
    >
      <p className="small" style={{ margin: 0 }}>Use this when the seal is broken (code event, procedure use). The kit becomes “Needs restock” until it is refilled and verified again.</p>
      <label className="field">Note (optional)<input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Code blue OR 2, 14:05" /></label>
      {err && <div className="err">{err}</div>}
    </Modal>
  );
}
