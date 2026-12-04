import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth, useSiteQuery } from '../auth';
import { post, ApiError } from '../api';
import { useData, Spinner, PageHead, Icon, Tabs, Field, SitePicker, KV, StatusBadge, PACKAGE_STATUS, useToast, Empty, ExpiryBadge, fmtDate, fmtDateTime, activate } from '../ui';
import { Scanner, beep, type InputMethod } from '../components/Scanner';

interface Partner { id: number; name: string; partner_type: string; authorized: number; authorization_problem: string | null; gln: string | null }
interface Product { id: number; name: string; strength: string | null; category: string; gtin: string | null; dscsa_covered: number }
interface Line { key: number; product_id: number; product_name: string; gtin: string; serial: string; lot: string; expiry: string; quantity: number }

const TS_DEFAULT =
  'Seller has complied with each applicable subsection of FD&C Act Sec. 581(27)(A)-(G): it is authorized as required under DSCSA; received the product from a person authorized as required; received transaction information and a transaction statement from the prior owner; did not knowingly ship suspect or illegitimate product; had systems and processes in place to comply with verification requirements; did not knowingly provide false transaction information; and did not knowingly alter the transaction history.';

export default function Receiving() {
  const [tab, setTab] = useState<'manual' | 'epcis' | 'history'>('manual');
  return (
    <>
      <PageHead title="Receiving" sub="Accept ownership only with transaction information (TI), an affirmed transaction statement (TS) and an authorized trading partner (DSCSA §582(d))." />
      <Tabs value={tab} onChange={setTab} tabs={[['manual', 'Scan / manual entry'], ['epcis', 'EPCIS file (electronic TI/TS)'], ['history', 'Transaction history']]} />
      {tab === 'manual' && <ManualReceive />}
      {tab === 'epcis' && <EpcisReceive />}
      {tab === 'history' && <TransactionList />}
    </>
  );
}

function PartnerSelect({ partners, value, onChange }: { partners: Partner[]; value: number | null; onChange: (id: number) => void }) {
  const p = partners.find((x) => x.id === value);
  return (
    <Field label="Seller (trading partner)">
      <select value={value ?? ''} onChange={(e) => onChange(Number(e.target.value))}>
        <option value="" disabled>Choose…</option>
        {partners.map((x) => <option key={x.id} value={x.id}>{x.name}{x.authorization_problem ? ' (not authorized)' : ''}</option>)}
      </select>
      {p?.authorization_problem && <span className="err">{p.authorization_problem}. Receipt will be blocked.</span>}
      {p && !p.authorization_problem && <span className="hint" style={{ color: 'var(--green)' }}>✓ Authorized trading partner</span>}
    </Field>
  );
}

function ManualReceive() {
  const { siteId } = useAuth();
  const toast = useToast();
  const nav = useNavigate();
  const { data: partners } = useData<Partner[]>('/api/partners');
  const { data: products } = useData<Product[]>('/api/products');
  const today = new Date().toISOString().slice(0, 10);
  const [site, setSite] = useState<number | null>(siteId);
  const [h, setH] = useState({ partner_id: null as number | null, transaction_date: today, shipment_date: today, po_number: '', invoice_number: '', storage_location: 'Pharmacy stock' });
  const [lines, setLines] = useState<Line[]>([]);
  const [ts, setTs] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  if (!partners || !products) return <Spinner />;

  const onScan = async (raw: string, method: InputMethod) => {
    setMsg(null);
    try {
      const r = await post<{ parsed: { gtin?: string; serial?: string; lot?: string; expiry?: string; kind: string }; product: Product | null; package: unknown }>('/api/scan/parse', { raw, context: 'receiving', site_id: site, input_method: method });
      if (!r.product) {
        beep(false);
        setMsg(r.parsed.kind === 'unknown' ? 'Not a product barcode.' : `GTIN ${r.parsed.gtin ?? ''} is not in the catalog. Add it under Administration › Products, or import the EPCIS file (it carries product master data).`);
        return;
      }
      if (r.package) {
        beep(false);
        setMsg(`Serial ${r.parsed.serial} was already received. A duplicate serial can indicate suspect product.`);
        return;
      }
      if (r.parsed.serial && lines.some((l) => l.gtin === r.parsed.gtin && l.serial === r.parsed.serial)) {
        beep(false);
        setMsg('Already scanned in this receipt.');
        return;
      }
      beep(true);
      setLines((ls) => [...ls, { key: Date.now(), product_id: r.product!.id, product_name: `${r.product!.name} ${r.product!.strength ?? ''}`, gtin: r.parsed.gtin ?? r.product!.gtin ?? '', serial: r.parsed.serial ?? '', lot: r.parsed.lot ?? '', expiry: r.parsed.expiry ?? '', quantity: 1 }]);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const addManual = (pid: number) => {
    const p = products.find((x) => x.id === pid)!;
    setLines((ls) => [...ls, { key: Date.now(), product_id: p.id, product_name: `${p.name} ${p.strength ?? ''}`, gtin: p.gtin ?? '', serial: '', lot: '', expiry: '', quantity: 1 }]);
  };
  const upd = (key: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const needsTs = lines.some((l) => products.find((p) => p.id === l.product_id)?.dscsa_covered);
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await post<{ transaction: { id: number }; package_count: number; recall_hits: unknown[] }>('/api/receive', {
        site_id: site, ...h, ts_affirmed: ts, ts_text: ts ? TS_DEFAULT : undefined,
        items: lines.map((l) => ({ product_id: l.product_id, gtin: l.gtin || undefined, serial: l.serial || undefined, lot: l.lot || undefined, expiry: l.expiry || undefined, quantity: l.serial ? 1 : l.quantity })),
      });
      toast(`Received ${r.package_count} unit(s)${r.recall_hits.length ? `. ${r.recall_hits.length} matched an open recall and were placed on hold.` : ''}`, r.recall_hits.length ? 'error' : 'success');
      nav(`/transactions/${r.transaction.id}`);
    } catch (e) {
      setErr((e as ApiError).message);
      setBusy(false);
    }
  };

  return (
    <div className="stack lg">
      <div className="card">
        <div className="card-head"><h2>1. Transaction information</h2></div>
        <div className="card-body form-grid">
          {!siteId && <SitePicker value={site} onChange={setSite} />}
          <PartnerSelect partners={partners} value={h.partner_id} onChange={(v) => setH({ ...h, partner_id: v })} />
          <Field label="Transaction date"><input type="date" value={h.transaction_date} onChange={(e) => setH({ ...h, transaction_date: e.target.value })} /></Field>
          <Field label="Shipment date"><input type="date" value={h.shipment_date} onChange={(e) => setH({ ...h, shipment_date: e.target.value })} /></Field>
          <Field label="PO number"><input value={h.po_number} onChange={(e) => setH({ ...h, po_number: e.target.value })} /></Field>
          <Field label="Invoice number"><input value={h.invoice_number} onChange={(e) => setH({ ...h, invoice_number: e.target.value })} /></Field>
          <Field label="Store in"><input value={h.storage_location} onChange={(e) => setH({ ...h, storage_location: e.target.value })} /></Field>
        </div>
      </div>

      <div className="card">
        <div className="card-head"><h2>2. Products ({lines.reduce((a, l) => a + (l.serial ? 1 : l.quantity), 0)} units)</h2></div>
        <div className="card-body stack">
          <Scanner onScan={onScan} prompt="Scan each package (2D DataMatrix carries GTIN, serial, lot and expiry)" />
          {msg && <div className="alert amber">{msg}</div>}
          <div className="row wrap">
            <span className="small muted">No barcode?</span>
            <select aria-label="Add a product by name" value="" onChange={(e) => e.target.value && addManual(Number(e.target.value))} style={{ maxWidth: 360 }}>
              <option value="">Add a product by name…</option>
              {products.map((p) => <option key={p.id} value={p.id}>{p.name} {p.strength} ({p.category.toUpperCase()})</option>)}
            </select>
          </div>
          {lines.length > 0 && (
            <div className="table-wrap" tabIndex={0}>
              <table className="t">
                <thead><tr><th>Product</th><th>Serial</th><th>Lot</th><th>Expiry</th><th>Qty</th><th><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {lines.map((l) => (
                    <tr key={l.key}>
                      <td>{l.product_name}<div className="tiny muted mono">{l.gtin}</div></td>
                      <td><input value={l.serial} onChange={(e) => upd(l.key, { serial: e.target.value })} style={{ minWidth: 100 }} /></td>
                      <td><input value={l.lot} onChange={(e) => upd(l.key, { lot: e.target.value.toUpperCase() })} style={{ minWidth: 90 }} /></td>
                      <td><input type="date" value={l.expiry} onChange={(e) => upd(l.key, { expiry: e.target.value })} /></td>
                      <td><input type="number" min={1} disabled={!!l.serial} value={l.serial ? 1 : l.quantity} onChange={(e) => upd(l.key, { quantity: Number(e.target.value) })} style={{ width: 70 }} /></td>
                      <td><button className="btn ghost sm" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}><Icon name="x" size={14} /></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-head"><h2>3. Transaction statement</h2>{!needsTs && lines.length > 0 && <span className="badge">Not required for OTC / supplements</span>}</div>
        <div className="card-body stack">
          <label className="row" style={{ alignItems: 'flex-start', cursor: 'pointer' }}>
            <input type="checkbox" checked={ts} onChange={(e) => setTs(e.target.checked)} style={{ width: 'auto', marginTop: 3 }} />
            <span className="small">The seller provided this transaction statement with the shipment: <i className="muted">“{TS_DEFAULT}”</i></span>
          </label>
          {err && <div className="alert red">{err}</div>}
          <div><button className="btn primary lg" disabled={busy || !lines.length || !h.partner_id || !site} onClick={submit}><Icon name="check" /> Accept ownership & receive</button></div>
        </div>
      </div>
    </div>
  );
}

interface Shipment {
  eventTime: string; seller: { id?: string; name?: string }; buyer: { id?: string; name?: string }; po?: string; invoice?: string; tsAffirmed: boolean; warnings: string[];
  matched_partner: { id: number; name: string; authorized: boolean; problem: string | null } | null;
  items: { gtin: string; serial?: string; lot?: string; expiry?: string; quantity: number; product_id: number | null; product_name: string | null }[];
}

function EpcisReceive() {
  const { siteId } = useAuth();
  const toast = useToast();
  const nav = useNavigate();
  const { data: partners } = useData<Partner[]>('/api/partners');
  const [site, setSite] = useState<number | null>(siteId);
  const [content, setContent] = useState('');
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState<{ format: string; shipments: Shipment[] } | null>(null);
  const [idx, setIdx] = useState(0);
  const [partner, setPartner] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async (text: string) => {
    setErr(null);
    setPreview(null);
    try {
      const p = await post<{ format: string; shipments: Shipment[] }>('/api/receive/epcis/preview', { content: text });
      setPreview(p);
      setIdx(0);
      setPartner(p.shipments[0]?.matched_partner?.id ?? null);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const s = preview?.shipments[idx];
  const receive = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await post<{ transaction: { id: number }; package_count: number; recall_hits: unknown[] }>('/api/receive/epcis', { site_id: site, partner_id: partner, content, shipment_index: idx });
      toast(`Received ${r.package_count} unit(s) from EPCIS`, 'success');
      nav(`/transactions/${r.transaction.id}`);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="stack lg">
      <div className="card">
        <div className="card-head"><h2>Upload the seller's EPCIS document</h2><span className="tiny muted">EPCIS 1.2 XML or 2.0 JSON-LD</span></div>
        <div className="card-body stack">
          <input
            type="file"
            accept=".xml,.json,.jsonld"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              const t = await f.text();
              setFileName(f.name);
              setContent(t);
              load(t);
            }}
          />
          <details>
            <summary className="small muted" style={{ cursor: 'pointer' }}>…or paste the document</summary>
            <textarea rows={6} value={content} onChange={(e) => setContent(e.target.value)} className="mono" style={{ marginTop: 8 }} />
            <button className="btn sm" style={{ marginTop: 6 }} disabled={!content} onClick={() => load(content)}>Read document</button>
          </details>
          {err && <div className="alert red">{err}</div>}
        </div>
      </div>
      {preview && s && (
        <div className="card">
          <div className="card-head">
            <h2>{fileName || 'Document'} · {preview.format.toUpperCase().replace('_', ' ')}</h2>
            {preview.shipments.length > 1 && (
              <select aria-label="Shipment" value={idx} onChange={(e) => setIdx(Number(e.target.value))} style={{ width: 'auto' }}>
                {preview.shipments.map((x, i) => <option key={i} value={i}>Shipment {i + 1} · {x.items.length} items</option>)}
              </select>
            )}
          </div>
          <div className="card-body stack">
            <KV rows={[
              ['Seller in file', `${s.seller.name ?? ''} ${s.seller.id ?? ''}`],
              ['Buyer in file', `${s.buyer.name ?? ''} ${s.buyer.id ?? ''}`],
              ['Shipped', fmtDateTime(s.eventTime)],
              ['PO / invoice', `${s.po ?? '—'} / ${s.invoice ?? '—'}`],
              ['Transaction statement', s.tsAffirmed ? <span className="badge green">Affirmed in file</span> : <span className="badge red">Missing</span>],
              ['Matched partner', s.matched_partner ? `${s.matched_partner.name}${s.matched_partner.problem ? ` (${s.matched_partner.problem})` : ''}` : 'No match: choose below'],
            ]} />
            {s.warnings.length > 0 && <div className="alert amber">{s.warnings.join(' · ')}</div>}
            <div className="table-wrap" tabIndex={0}>
              <table className="t">
                <thead><tr><th>Product</th><th>GTIN</th><th>Serial</th><th>Lot</th><th>Expiry</th><th>Qty</th></tr></thead>
                <tbody>
                  {s.items.map((it, i) => (
                    <tr key={i}>
                      <td>{it.product_name ?? <span className="muted">New product (from file master data)</span>}{!it.product_id && <span className="badge blue" style={{ marginLeft: 6 }}>new</span>}</td>
                      <td className="mono tiny">{it.gtin}</td><td className="mono tiny">{it.serial ?? '—'}</td><td>{it.lot ?? '—'}</td><td>{fmtDate(it.expiry)}</td><td>{it.quantity}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="form-grid">
              {!siteId && <SitePicker value={site} onChange={setSite} />}
              {partners && <PartnerSelect partners={partners} value={partner} onChange={setPartner} />}
            </div>
            <div><button className="btn primary lg" disabled={busy || !partner || !site} onClick={receive}><Icon name="check" /> Receive {s.items.reduce((a, i) => a + i.quantity, 0)} unit(s)</button></div>
          </div>
        </div>
      )}
    </div>
  );
}

interface Tx { id: number; direction: string; transaction_date: string; partner_name: string | null; po_number: string | null; invoice_number: string | null; ts_affirmed: number; source: string; units: number; created_by_name: string }
const DIRECTION: Record<string, [string, string]> = { inbound: ['Received', 'green'], outbound_return: ['Returned', 'amber'], outbound_transfer: ['Transferred', 'blue'], disposal: ['Destroyed', 'red'] };

function TransactionList() {
  const q = useSiteQuery();
  const nav = useNavigate();
  const { data } = useData<Tx[]>(`/api/transactions${q}`, [q]);
  if (!data) return <Spinner />;
  if (!data.length) return <div className="card"><Empty>No transactions yet.</Empty></div>;
  return (
    <div className="card table-wrap" tabIndex={0}>
      <table className="t">
        <thead><tr><th>#</th><th>Date</th><th>Type</th><th>Partner</th><th>PO / invoice</th><th>Units</th><th>TS</th><th>Source</th></tr></thead>
        <tbody>
          {data.map((t) => (
            <tr key={t.id} className="click" {...activate(() => nav(`/transactions/${t.id}`))}>
              <td>{t.id}</td><td className="nowrap">{fmtDate(t.transaction_date)}</td><td><StatusBadge value={t.direction} map={DIRECTION} /></td>
              <td>{t.partner_name ?? '—'}</td><td className="small">{t.po_number ?? '—'} / {t.invoice_number ?? '—'}</td><td>{t.units}</td>
              <td>{t.ts_affirmed ? '✓' : '—'}</td><td className="tiny">{t.source.replace('_', ' ')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function TransactionDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { data: t } = useData<Record<string, any>>(`/api/transactions/${id}`, [id]);
  if (!t) return <Spinner />;
  return (
    <>
      <div className="row" style={{ marginBottom: 6 }}><Link to="/receiving" className="small"><Icon name="back" size={14} /> Receiving</Link></div>
      <PageHead title={`Transaction #${t.id}`} sub={<StatusBadge value={t.direction} map={DIRECTION} />} />
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-head"><h2>Transaction information (TI)</h2></div>
        <div className="card-body">
          <KV rows={[
            ['Trading partner', t.partner_name], ['Partner address', t.partner_address], ['Partner GLN', t.partner_gln], ['Partner license', t.partner_license],
            ['Transaction date', fmtDate(t.transaction_date)], ['Shipment date', fmtDate(t.shipment_date)], ['PO', t.po_number], ['Invoice', t.invoice_number],
            ['Source', t.source], ['Source document SHA-256', t.raw_document_sha256 ? <span className="mono tiny">{t.raw_document_sha256}</span> : null], ['Recorded', fmtDateTime(t.created_at)], ['Notes', t.notes],
          ]} />
        </div>
      </div>
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-head"><h2>Transaction statement (TS)</h2>{t.ts_affirmed ? <span className="badge green">Affirmed</span> : <span className="badge">Not affirmed</span>}</div>
        <div className="card-body small">{t.ts_text ?? <span className="muted">None</span>}</div>
      </div>
      <div className="card">
        <div className="card-head"><h2>Packages ({t.packages.length})</h2><span className="tiny muted">Records kept 6 years (§582(d)(1)(A)(ii))</span></div>
        <div className="table-wrap" tabIndex={0}>
          <table className="t">
            <thead><tr><th>Product</th><th>Serial</th><th>Lot</th><th>Expiry</th><th>Status</th><th>Where</th></tr></thead>
            <tbody>
              {t.packages.map((p: any) => (
                <tr key={p.id} className="click" {...activate(() => nav(`/packages/${p.id}`))}>
                  <td>{p.product_name} {p.strength}</td><td className="mono tiny">{p.serial ?? '—'}</td><td>{p.lot}</td><td><ExpiryBadge date={p.expiry} /></td>
                  <td><StatusBadge value={p.status} map={PACKAGE_STATUS} /></td><td className="small">{p.kit_code ? `${p.kit_code} / ${p.slot_code}` : p.storage_location ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
