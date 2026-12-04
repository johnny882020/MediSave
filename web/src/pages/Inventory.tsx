import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth, useSiteQuery } from '../auth';
import { post, ApiError } from '../api';
import { useData, Spinner, PageHead, Icon, Field, KV, StatusBadge, PACKAGE_STATUS, SignatureDialog, useToast, Empty, ExpiryBadge, csvHref, fmtDate, fmtDateTime, activate, Missing } from '../ui';

export interface Pkg {
  id: number; site_id: number; product_id: number; product_name: string; strength: string | null; category: string; product_ndc: string | null; dscsa_covered: number;
  gtin: string | null; serial: string | null; lot: string; expiry: string; status: string; hold_reason: string | null; kit_id: number | null; kit_code: string | null; slot_code: string | null;
  storage_location: string | null; partner_name: string | null; transaction_id: number | null; transaction_date: string | null; verification_status: string | null;
}

export default function Inventory() {
  const q = useSiteQuery('&');
  const { siteId, can } = useAuth();
  const toast = useToast();
  const nav = useNavigate();
  const [f, setF] = useState({ status: '', category: '', expiring_days: '', hold: false, search: '' });
  const [sel, setSel] = useState<number[]>([]);
  const [disposing, setDisposing] = useState(false);
  const qs = `/api/packages?x=1${q}${f.status ? `&status=${f.status}` : ''}${f.category ? `&category=${f.category}` : ''}${f.expiring_days ? `&expiring_days=${f.expiring_days}` : ''}${f.hold ? '&hold=1' : ''}${f.search ? `&search=${encodeURIComponent(f.search)}` : ''}`;
  const { data, reload } = useData<Pkg[]>(qs, [qs]);
  const disposable = (p: Pkg) => ['in_stock', 'quarantined'].includes(p.status) && !['suspect', 'illegitimate'].includes(p.hold_reason ?? '');
  const chosen = (data ?? []).filter((p) => sel.includes(p.id));

  return (
    <>
      <PageHead
        title="Inventory"
        sub="Every unit, by expiry. Drugs, OTC and dietary supplements."
        actions={
          <>
            <a className="btn" href={csvHref(qs)}><Icon name="print" /> Export CSV</a>
            <Link className="btn" to="/verify-product"><Icon name="shield" /> Verify a product</Link>
            {can('inventory.dispose') && <button className="btn danger" disabled={!chosen.length || !siteId} title={!siteId ? 'Choose a site first' : ''} onClick={() => setDisposing(true)}>Dispose / return ({chosen.length})</button>}
          </>
        }
      />
      <div className="row wrap" style={{ marginBottom: 12 }}>
        <input aria-label="Search product, lot, serial, NDC, kit" placeholder="Search product, lot, serial, NDC, kit…" value={f.search} onChange={(e) => setF({ ...f, search: e.target.value })} style={{ maxWidth: 280 }} />
        <select aria-label="Status" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} style={{ width: 'auto' }}>
          <option value="">Active (stock, kits, quarantine)</option>
          {Object.entries(PACKAGE_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select aria-label="Category" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} style={{ width: 'auto' }}>
          <option value="">All categories</option><option value="rx">Rx drugs</option><option value="otc">OTC</option><option value="supplement">Dietary supplements</option>
        </select>
        <select aria-label="Expiry" value={f.expiring_days} onChange={(e) => setF({ ...f, expiring_days: e.target.value })} style={{ width: 'auto' }}>
          <option value="">Any expiry</option><option value="0">Expired</option><option value="30">Expiring ≤ 30 days</option><option value="90">Expiring ≤ 90 days</option>
        </select>
        <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={f.hold} onChange={(e) => setF({ ...f, hold: e.target.checked })} style={{ width: 'auto' }} /> On hold only</label>
      </div>
      {!data ? <Spinner /> : data.length === 0 ? <div className="card"><Empty>No units match.</Empty></div> : (
        <div className="card table-wrap" tabIndex={0}>
          <table className="t">
            <thead><tr>{can('inventory.dispose') && <th><span className="sr-only">Select for disposal</span></th>}<th>Product</th><th>Lot / serial</th><th>Expiry</th><th>Status</th><th>Location</th><th>Received from</th></tr></thead>
            <tbody>
              {data.map((p) => (
                <tr key={p.id} className="click" {...activate(() => nav(`/packages/${p.id}`))}>
                  {can('inventory.dispose') && (
                    <td onClick={(e) => e.stopPropagation()}>
                      {disposable(p) && <input type="checkbox" aria-label={`Select ${p.product_name} lot ${p.lot}${p.serial ? ` SN ${p.serial}` : ''}`} style={{ width: 'auto' }} checked={sel.includes(p.id)} onChange={(e) => setSel((s) => (e.target.checked ? [...s, p.id] : s.filter((x) => x !== p.id)))} />}
                    </td>
                  )}
                  <td>{p.product_name} {p.strength}<div className="tiny muted">{p.category.toUpperCase()}{p.product_ndc ? ` · NDC ${p.product_ndc}` : ''}</div></td>
                  <td className="small">{p.lot}<div className="tiny muted mono">{p.serial ?? 'not serialized'}</div></td>
                  <td className="nowrap"><ExpiryBadge date={p.expiry} /><div className="tiny muted">{fmtDate(p.expiry)}</div></td>
                  <td><StatusBadge value={p.status} map={PACKAGE_STATUS} />{p.hold_reason && <div className="tiny" style={{ color: 'var(--red)' }}>Hold: {p.hold_reason}</div>}</td>
                  <td className="small">{p.kit_code ? <>Kit <b>{p.kit_code}</b> / {p.slot_code}</> : p.storage_location ?? '—'}</td>
                  <td className="small">{p.partner_name ?? '—'}<div className="tiny muted">{fmtDate(p.transaction_date)}</div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {disposing && <DisposeDialog pkgs={chosen} siteId={siteId!} onClose={() => setDisposing(false)} onDone={(n) => { setDisposing(false); setSel([]); reload(); toast(`${n} unit(s) recorded`, 'success'); }} />}
    </>
  );
}

function DisposeDialog({ pkgs, siteId, onClose, onDone }: { pkgs: Pkg[]; siteId: number; onClose: () => void; onDone: (n: number) => void }) {
  const { data: partners } = useData<{ id: number; name: string; partner_type: string }[]>('/api/partners');
  const [method, setMethod] = useState<'destroyed' | 'returned'>('returned');
  const [partner, setPartner] = useState<number | ''>('');
  const [note, setNote] = useState('');
  return (
    <SignatureDialog
      title="Dispose or return product"
      meaning="I authorized the disposal of the listed product"
      confirmLabel={method === 'returned' ? 'Sign & return' : 'Sign & destroy'}
      danger
      onClose={onClose}
      onSign={async (password) => {
        const r = await post<{ count: number }>('/api/packages/dispose', { site_id: siteId, package_ids: pkgs.map((p) => p.id), method, partner_id: partner || undefined, note, password });
        onDone(r.count);
      }}
    >
      <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>{pkgs.map((p) => <li key={p.id}>{p.product_name} lot {p.lot}{p.serial ? ` SN ${p.serial}` : ''} (exp {p.expiry})</li>)}</ul>
      <div className="form-grid">
        <Field label="Method"><select value={method} onChange={(e) => setMethod(e.target.value as 'destroyed' | 'returned')}><option value="returned">Return (e.g. reverse distributor)</option><option value="destroyed">Destroy on site</option></select></Field>
        {method === 'returned' && <Field label="Returned to"><select value={partner} onChange={(e) => setPartner(Number(e.target.value))}><option value="">Choose…</option>{partners?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>}
      </div>
      <Field label="Note"><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason, witness, return authorization number" /></Field>
    </SignatureDialog>
  );
}

export function PackageDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const nav = useNavigate();
  const toast = useToast();
  const { data: p, reload } = useData<Pkg & { history: { id: number; ts: string; username: string; action: string; details: Record<string, unknown> }[]; recalls: { id: number; recall_number: string; status: string; reason: string }[]; verifications: { id: number; result: string; requested_at: string }[] }>(`/api/packages/${id}`, [id]);
  const [investigating, setInvestigating] = useState(false);
  const [reason, setReason] = useState('');
  if (!p) return <Spinner />;
  const verify = async () => {
    const r = await post<{ result: string }>('/api/verify', { site_id: p.site_id, gtin: p.gtin, serial: p.serial ?? undefined, lot: p.lot, expiry: p.expiry });
    toast(r.result === 'verified' ? 'Verified: identifiers match the transaction record' : 'NOT verified: see checks on the Verify page', r.result === 'verified' ? 'success' : 'error');
    reload();
  };
  const investigate = async () => {
    try {
      const inv = await post<{ id: number }>('/api/investigations', { site_id: p.site_id, package_id: p.id, source: 'manual', reason });
      nav(`/investigations/${inv.id}`);
    } catch (e) {
      toast((e as ApiError).message, 'error');
    }
  };
  return (
    <>
      <div className="row" style={{ marginBottom: 6 }}><Link to="/inventory" className="small"><Icon name="back" size={14} /> Inventory</Link></div>
      <PageHead
        title={`${p.product_name} ${p.strength ?? ''}`}
        sub={<span className="row wrap" style={{ gap: 6 }}><StatusBadge value={p.status} map={PACKAGE_STATUS} /><ExpiryBadge date={p.expiry} />{p.hold_reason && <span className="badge red">Hold: {p.hold_reason}</span>}</span>}
        actions={
          <>
            {p.gtin && <button className="btn" onClick={verify}><Icon name="shield" /> Verify identifiers</button>}
            {can('investigations.open') && !['suspect', 'illegitimate'].includes(p.hold_reason ?? '') && <button className="btn danger" onClick={() => setInvestigating(true)}>Quarantine as suspect</button>}
          </>
        }
      />
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-body">
          <KV rows={[
            ['GTIN', <span className="mono">{p.gtin}</span>], ['NDC', p.product_ndc], ['Serial', <span className="mono">{p.serial ?? 'not serialized'}</span>], ['Lot', p.lot], ['Expiry', fmtDate(p.expiry)],
            ['Category', `${p.category.toUpperCase()}${p.dscsa_covered ? ' · DSCSA product' : ''}`], ['Location', p.kit_code ? `Kit ${p.kit_code} / slot ${p.slot_code}` : p.storage_location],
            ['Received from', p.partner_name], ['Transaction', p.transaction_id ? <Link to={`/transactions/${p.transaction_id}`}>#{p.transaction_id} · {fmtDate(p.transaction_date)}</Link> : null], ['Verification', p.verification_status ?? 'not verified'],
          ]} />
        </div>
      </div>
      {investigating && (
        <div className="card pad stack" style={{ marginBottom: 14, borderColor: '#f3b4ac' }}>
          <b>Quarantine and open a suspect-product investigation</b>
          <div className="small muted">The unit is removed from use (and from its kit) immediately. A pharmacist determines whether it is illegitimate.</div>
          <Field label="Why is it suspect?" required><textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Label print quality differs, seal looks tampered" /></Field>
          <div className="row"><Missing items={[[!reason.trim(), 'why it is suspect']]} /><button className="btn" onClick={() => setInvestigating(false)}>Cancel</button><button className="btn danger" disabled={!reason.trim()} onClick={investigate}>Quarantine & investigate</button></div>
        </div>
      )}
      {p.recalls.length > 0 && (
        <div className="alert red" style={{ marginBottom: 14 }}><Icon name="alert" /><div>{p.recalls.map((r) => <div key={r.id}>Recall <Link to={`/recalls`}>{r.recall_number}</Link> · {r.status}</div>)}</div></div>
      )}
      <div className="card">
        <div className="card-head"><h2>Chain of custody</h2><span className="tiny muted">From the tamper-evident audit trail</span></div>
        <div className="card-body">
          <ul className="timeline">
            {p.transaction_id && <li><b>received</b> <span className="muted">· from {p.partner_name ?? 'unknown'} · {fmtDate(p.transaction_date)}</span><div className="tiny muted">Transaction #{p.transaction_id}: TI/TS on file</div></li>}
            {p.history.map((h) => (
              <li key={h.id}><b>{h.action.replace(/[._]/g, ' ')}</b> <span className="muted">· {h.username} · {fmtDateTime(h.ts)}</span>
                <div className="tiny muted">{Object.entries(h.details).filter(([k]) => !['package_id', 'packages'].includes(k)).slice(0, 6).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ')}</div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </>
  );
}
