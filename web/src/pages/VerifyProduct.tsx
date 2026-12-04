import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth, useSiteQuery } from '../auth';
import { post, ApiError } from '../api';
import { useData, PageHead, Icon, SitePicker, Field, useToast, fmtDateTime } from '../ui';
import { Scanner, beep, type InputMethod } from '../components/Scanner';

interface Result {
  id: number; result: 'verified' | 'not_verified'; suspect: boolean;
  product: { name: string; strength: string | null } | null;
  package: { id: number; status: string; kit_code: string | null; slot_code: string | null } | null;
  identifiers: { gtin: string; serial?: string; lot?: string; expiry?: string };
  checks: { check: string; ok: boolean; detail?: string }[];
}

/**
 * DSCSA product verification (§582(d)(4)): checks the product identifier against the transaction
 * record, partner authorization, recalls and expiry, plus the manufacturer via VRS when configured.
 */
export default function VerifyProduct() {
  const { siteId, can } = useAuth();
  const q = useSiteQuery();
  const nav = useNavigate();
  const toast = useToast();
  const [site, setSite] = useState<number | null>(siteId);
  const [r, setR] = useState<Result | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const { data: history, reload } = useData<{ id: number; gtin: string; serial: string | null; lot: string | null; result: string; requested_at: string; requested_by_name: string; reasons: string[] }[]>(`/api/verify/history${q}`, [q]);
  const onScan = async (raw: string, method: InputMethod) => {
    setErr(null);
    try {
      const res = await post<Result>('/api/verify', { site_id: site, raw, input_method: method });
      beep(res.result === 'verified');
      setR(res);
      setReason(res.checks.filter((c) => !c.ok).map((c) => c.check + (c.detail ? ` (${c.detail})` : '')).join('; '));
      reload();
    } catch (e) {
      setErr((e as ApiError).message);
    }
  };
  const quarantine = async () => {
    try {
      const inv = await post<{ id: number }>('/api/investigations', {
        site_id: site, package_id: r!.package?.id, gtin: r!.identifiers.gtin, serial: r!.identifiers.serial, lot: r!.identifiers.lot, expiry: r!.identifiers.expiry,
        source: 'verification_failure', reason: `Verification failed: ${reason}`,
      });
      nav(`/investigations/${inv.id}`);
    } catch (e) {
      toast((e as ApiError).message, 'error');
    }
  };
  return (
    <>
      <PageHead title="Verify a product" sub="Scan a package to check its product identifier against the transaction record, the seller's authorization, recalls and expiry." />
      <div className="grid two" style={{ alignItems: 'start' }}>
        <div className="stack">
          <div className="scan-panel"><div className="scan-body">
            {!siteId && <SitePicker value={site} onChange={setSite} />}
            <Scanner onScan={onScan} prompt="Scan the package's 2D barcode" disabled={!site} />
            {err && <div className="err">{err}</div>}
          </div></div>
          {r && (
            <div className="card">
              <div className="card-head">
                <h2>{r.product ? `${r.product.name} ${r.product.strength ?? ''}` : 'Unknown product'}</h2>
                {r.result === 'verified' ? <span className="badge green">Verified</span> : <span className="badge red">Not verified</span>}
              </div>
              <div className="card-body stack">
                <div className="tiny muted mono">GTIN {r.identifiers.gtin} · SN {r.identifiers.serial ?? '—'} · lot {r.identifiers.lot ?? '—'} · exp {r.identifiers.expiry ?? '—'}</div>
                <ul className="check-list">
                  {r.checks.map((c) => (
                    <li key={c.check}><span className={c.ok ? 'ok' : 'no'}>{c.ok ? '✓' : '✕'}</span><div>{c.check}{c.detail && <div className="tiny muted">{c.detail}</div>}</div></li>
                  ))}
                </ul>
                {r.suspect && can('investigations.open') && (
                  <div className="alert red stack" style={{ display: 'block' }}>
                    <b>This is suspect product.</b> Under DSCSA it must be quarantined and investigated. Do not use it.
                    <Field label="Reason"><textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
                    <button className="btn danger" style={{ marginTop: 8 }} onClick={quarantine}>Quarantine & open investigation</button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
        <div className="card">
          <div className="card-head"><h2>Recent verifications</h2></div>
          <div className="table-wrap" tabIndex={0}>
            <table className="t">
              <tbody>
                {(history ?? []).slice(0, 15).map((v) => (
                  <tr key={v.id}>
                    <td>{v.result === 'verified' ? <span className="badge green">Verified</span> : <span className="badge red">Not verified</span>}</td>
                    <td className="small"><span className="mono">{v.gtin}</span> {v.serial ? `SN ${v.serial}` : `lot ${v.lot ?? '—'}`}<div className="tiny muted">{v.requested_by_name} · {fmtDateTime(v.requested_at)}</div>{v.reasons.length > 0 && <div className="tiny" style={{ color: 'var(--red)' }}>{v.reasons[0]}</div>}</td>
                  </tr>
                ))}
                {history?.length === 0 && <tr><td className="muted">No verifications yet.</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="card-body tiny muted"><Icon name="shield" size={12} /> Manufacturer verification through a Verification Router Service is used when the server is configured with a VRS endpoint.</div>
        </div>
      </div>
    </>
  );
}
