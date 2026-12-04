import { useState } from 'react';
import { useAuth } from '../auth';
import { Link, useNavigate } from 'react-router-dom';
import { post } from '../api';
import { PageHead, Icon, ExpiryBadge, fmtDate } from '../ui';
import { Scanner, beep, type InputMethod } from '../components/Scanner';

interface Result {
  raw: string;
  parsed: { kind: string; gtin?: string; serial?: string; lot?: string; expiry?: string; ndc10?: string; slotCode?: string; templateId?: number; kitCode?: string; warnings: string[] };
  product: { id: number; name: string; strength: string | null; ndc: string | null; category: string; dscsa_covered: number; manufacturer?: string | null } | null;
  package: { id: number; status: string; hold_reason: string | null; lot: string; expiry: string; serial: string | null; kit_id: number | null; kit_code: string | null; slot_code: string | null; slot_label: string | null; partner_name: string | null; transaction_date: string | null } | null;
  kit: { id: number; code: string } | null;
}

const STATUS: Record<string, string> = { in_stock: 'In pharmacy stock', in_kit: 'In a kit', dispensed: 'Dispensed', quarantined: 'Quarantined', returned: 'Returned', destroyed: 'Destroyed', transferred: 'Transferred' };

/** "Scan anything": kit label opens the kit; a medication shows where that exact unit is and its history. */
export default function ScanLookup() {
  const nav = useNavigate();
  const { siteId } = useAuth();
  const [r, setR] = useState<Result | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const onScan = async (raw: string, method: InputMethod) => {
    setErr(null);
    try {
      const res = await post<Omit<Result, 'raw'>>('/api/scan/parse', { raw, context: 'lookup', site_id: siteId, input_method: method });
      if (res.kit) {
        beep(true);
        nav(`/kits/${res.kit.id}`);
        return;
      }
      beep(!!(res.product || res.parsed.kind === 'slot_label'));
      setR({ raw, ...res });
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const p = r?.package;
  return (
    <>
      <PageHead title="Scan" sub="Scan a kit label to open the kit, or a medication to see exactly where that unit is." />
      <div className="scan-panel" style={{ marginBottom: 14 }}>
        <div className="scan-body"><Scanner onScan={onScan} prompt="Scan a kit label or medication" /></div>
      </div>
      {err && <div className="alert red">{err}</div>}
      {r && (
        <div className="card">
          <div className="card-head">
            <h2>{r.product ? `${r.product.name} ${r.product.strength ?? ''}` : r.parsed.kind === 'slot_label' ? `Slot label ${r.parsed.slotCode}` : 'Unrecognised barcode'}</h2>
            <span className="badge">{r.parsed.kind.toUpperCase().replace('_', ' ')}</span>
          </div>
          <div className="card-body stack">
            {r.parsed.kind === 'slot_label' && <div className="small">This is a slot (location) label. Use it during a kit fill, after scanning the medication.</div>}
            {r.product && (
              <div className="item-preview">
                <div><div className="k">NDC</div>{r.product.ndc ?? '—'}</div>
                <div><div className="k">GTIN</div><span className="mono">{r.parsed.gtin ?? '—'}</span></div>
                <div><div className="k">Lot</div>{r.parsed.lot ?? p?.lot ?? '—'}</div>
                <div><div className="k">Expiry</div>{r.parsed.expiry ? fmtDate(r.parsed.expiry) : '—'}</div>
                <div><div className="k">Serial</div><span className="mono">{r.parsed.serial ?? '—'}</span></div>
                <div><div className="k">Type</div>{r.product.category.toUpperCase()}{r.product.dscsa_covered ? ' · DSCSA' : ''}</div>
              </div>
            )}
            {r.product && !p && r.product.dscsa_covered === 1 && r.parsed.serial && (
              <div className="alert red"><Icon name="alert" /><div><b>No transaction record for this serial number.</b> Do not use it. Under DSCSA it must be quarantined and investigated as suspect product.</div></div>
            )}
            {p && (
              <div className="alert blue" style={{ alignItems: 'center' }}>
                <Icon name="box" />
                <div style={{ flex: 1 }}>
                  <b>{STATUS[p.status] ?? p.status}</b>
                  {p.kit_code && <> · kit <Link to={`/kits/${p.kit_id}`}>{p.kit_code}</Link> slot <b>{p.slot_code}</b> ({p.slot_label})</>}
                  {p.hold_reason && <> · <span style={{ color: 'var(--red)' }}>on hold: {p.hold_reason}</span></>}
                  <div className="tiny">Received {fmtDate(p.transaction_date)}{p.partner_name ? ` from ${p.partner_name}` : ''} · lot {p.lot}</div>
                </div>
                <ExpiryBadge date={p.expiry} />
              </div>
            )}
            {r.parsed.warnings.length > 0 && <div className="tiny muted">{r.parsed.warnings.join(' · ')}</div>}
            <div className="tiny muted mono" style={{ wordBreak: 'break-all' }}>Raw: {r.raw.replace(/\u001d/g, '<GS>')}</div>
          </div>
        </div>
      )}
    </>
  );
}
