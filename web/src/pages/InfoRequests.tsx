import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth, useSiteQuery } from '../auth';
import { post, ApiError } from '../api';
import { useData, Spinner, PageHead, Icon, Field, KV, Modal, SignatureDialog, SitePicker, useToast, Empty, StatusBadge, fmtDate, fmtDateTime, activate, Missing } from '../ui';

const REQUESTER: Record<string, string> = { fda: 'FDA', state: 'State official', trading_partner: 'Trading partner' };
const REASON: Record<string, string> = { recall: 'Recall', suspect_product: 'Suspect product investigation', illegitimate_product: 'Illegitimate product investigation', other: 'Other' };
const STATUS: Record<string, [string, string]> = { open: ['Open', 'amber'], responded: ['Responded', 'green'] };
interface Req { id: number; site_id: number; requester_type: string; requester_name: string; requester_contact: string | null; reason: string; gtin: string | null; serial: string | null; lot: string | null; ndc10: string | null; received_at: string; due_at: string; status: string; overdue: boolean; responded_at: string | null; notes: string | null }

export default function InfoRequests() {
  const q = useSiteQuery();
  const { can } = useAuth();
  const nav = useNavigate();
  const [creating, setCreating] = useState(false);
  const { data } = useData<Req[]>(`/api/info-requests${q}`, [q]);
  return (
    <>
      <PageHead
        title="Information requests"
        sub="Requests from FDA, state officials or trading partners for transaction history during a recall or investigation. Respond within 2 business days (§582(d)(1)(C))."
        actions={can('requests.manage') && <button className="btn primary" onClick={() => setCreating(true)}>+ Log a request</button>}
      />
      {!data ? <Spinner /> : !data.length ? <div className="card"><Empty>No requests.</Empty></div> : (
        <div className="card table-wrap" tabIndex={0}>
          <table className="t">
            <thead><tr><th>#</th><th>From</th><th>Reason</th><th>Identifiers</th><th>Due</th><th>Status</th></tr></thead>
            <tbody>
              {data.map((r) => (
                <tr key={r.id} className="click" {...activate(() => nav(`/requests/${r.id}`))}>
                  <td>{r.id}</td>
                  <td>{r.requester_name}<div className="tiny muted">{REQUESTER[r.requester_type]}</div></td>
                  <td className="small">{REASON[r.reason]}</td>
                  <td className="tiny mono">{[r.gtin && `GTIN ${r.gtin}`, r.ndc10 && `NDC ${r.ndc10}`, r.lot && `lot ${r.lot}`, r.serial && `SN ${r.serial}`].filter(Boolean).join(' · ')}</td>
                  <td className="nowrap small" style={{ color: r.overdue ? 'var(--red)' : undefined, fontWeight: r.overdue ? 700 : undefined }}>{fmtDateTime(r.due_at)}{r.overdue && <div className="tiny">OVERDUE</div>}</td>
                  <td><StatusBadge value={r.status} map={STATUS} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {creating && <NewRequest onClose={() => setCreating(false)} onDone={(id) => nav(`/requests/${id}`)} />}
    </>
  );
}

function NewRequest({ onClose, onDone }: { onClose: () => void; onDone: (id: number) => void }) {
  const { siteId } = useAuth();
  const [site, setSite] = useState<number | null>(siteId);
  const [f, setF] = useState({ requester_type: 'state', requester_name: '', requester_contact: '', reason: 'recall', ndc: '', gtin: '', lot: '', serial: '', notes: '' });
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    try {
      const r = await post<{ id: number }>('/api/info-requests', { site_id: site, ...f, ndc: f.ndc || undefined, gtin: f.gtin || undefined, lot: f.lot || undefined, serial: f.serial || undefined });
      onDone(r.id);
    } catch (e) {
      setErr((e as ApiError).message);
    }
  };
  return (
    <Modal wide title="Log an information request" onClose={onClose} footer={<><Missing items={[[!site, 'site'], [!f.requester_name, 'name / agency']]} /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!f.requester_name || !site} onClick={save}>Save</button></>}>
      <div className="form-grid">
        {!siteId && <SitePicker value={site} onChange={setSite} />}
        <Field label="Requested by"><select value={f.requester_type} onChange={set('requester_type')}>{Object.entries(REQUESTER).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Name / agency" required><input value={f.requester_name} onChange={set('requester_name')} placeholder="Ohio Board of Pharmacy" /></Field>
        <Field label="Contact"><input value={f.requester_contact} onChange={set('requester_contact')} /></Field>
        <Field label="Reason"><select value={f.reason} onChange={set('reason')}>{Object.entries(REASON).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      </div>
      <div className="form-grid">
        <Field label="NDC"><input value={f.ndc} onChange={set('ndc')} /></Field>
        <Field label="GTIN"><input value={f.gtin} onChange={set('gtin')} /></Field>
        <Field label="Lot"><input value={f.lot} onChange={set('lot')} /></Field>
        <Field label="Serial"><input value={f.serial} onChange={set('serial')} /></Field>
      </div>
      <Field label="Notes"><input value={f.notes} onChange={set('notes')} /></Field>
      {err && <div className="err">{err}</div>}
    </Modal>
  );
}

interface Bundle {
  package_count: number;
  transactions: { transaction_information: { transaction_date: string; shipment_date: string | null; seller: { name: string; gln: string | null }; po_number: string | null; invoice_number: string | null; lines: { product_name: string; ndc: string; lot: string; expiry: string; quantity: number }[] }; transaction_statement: { affirmed: boolean } }[];
  custody: { package_id: number; gtin: string; serial: string | null; lot: string; expiry: string; status: string; kit: string | null; slot: string | null; history: { ts: string; action: string; username: string }[] }[];
  epcis: unknown;
}

export function InfoRequestDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const toast = useToast();
  const { data: r, reload } = useData<Req & { preview: Bundle; signature: { signer_name: string; signed_at: string; meaning: string } | null; response_sha256: string | null }>(`/api/info-requests/${id}`, [id]);
  const [signing, setSigning] = useState(false);
  if (!r) return <Spinner />;
  const b = r.preview;
  const hoursLeft = (Date.parse(r.due_at) - Date.now()) / 3600_000;
  return (
    <>
      <div className="row" style={{ marginBottom: 6 }}><Link to="/requests" className="small"><Icon name="back" size={14} /> Information requests</Link></div>
      <PageHead
        title={`Request #${r.id} · ${r.requester_name}`}
        sub={<span className="row wrap" style={{ gap: 6 }}><StatusBadge value={r.status} map={STATUS} /><span className="badge">{REASON[r.reason]}</span></span>}
        actions={
          <>
            <a className="btn" href={`/api/info-requests/${r.id}/download?kind=epcis`}>EPCIS 2.0 file</a>
            <a className="btn" href={`/api/info-requests/${r.id}/download`}>Full package (JSON)</a>
            {r.status === 'open' && can('requests.manage') && <button className="btn success" disabled={!b.package_count} onClick={() => setSigning(true)}><Icon name="sign" /> Sign & mark responded</button>}
          </>
        }
      />
      {r.status === 'open' ? (
        <div className={`alert ${hoursLeft < 0 ? 'red' : hoursLeft < 24 ? 'amber' : 'blue'}`} style={{ marginBottom: 14 }}>
          <Icon name="clock" /><div>Received {fmtDateTime(r.received_at)}. Response due <b>{fmtDateTime(r.due_at)}</b> ({hoursLeft < 0 ? `overdue by ${Math.round(-hoursLeft)} h` : `${Math.round(hoursLeft)} h left`}).</div>
        </div>
      ) : (
        <div className="alert green" style={{ marginBottom: 14 }}><Icon name="check" /><div>Responded {fmtDateTime(r.responded_at)}{r.signature && <> · signed by {r.signature.signer_name}</>}. Response fingerprint <span className="mono tiny">{r.response_sha256}</span></div></div>
      )}
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-body">
          <KV rows={[['Requested by', `${r.requester_name} (${REQUESTER[r.requester_type]})`], ['Contact', r.requester_contact], ['GTIN', r.gtin], ['NDC', r.ndc10], ['Lot', r.lot], ['Serial', r.serial], ['Notes', r.notes], ['Matching units', b.package_count]]} />
        </div>
      </div>
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-head"><h2>Transaction information & statements ({b.transactions.length})</h2>{r.lot && <span className="small muted">Requested lot in bold</span>}</div>
        {!b.transactions.length ? <Empty>No matching transactions at this site.</Empty> : (
          <div className="table-wrap" tabIndex={0}>
            <table className="t">
              <thead><tr><th>Date</th><th>Seller</th><th>PO / invoice</th><th>Products</th><th>TS</th></tr></thead>
              <tbody>
                {b.transactions.map((t, n) => (
                  <tr key={n}>
                    <td className="nowrap">{fmtDate(t.transaction_information.transaction_date)}</td>
                    <td>{t.transaction_information.seller.name}<div className="tiny muted">GLN {t.transaction_information.seller.gln ?? '—'}</div></td>
                    <td className="small">{t.transaction_information.po_number ?? '—'} / {t.transaction_information.invoice_number ?? '—'}</td>
                    <td className="small">{t.transaction_information.lines.map((l, k) => { const hit = (!r.lot || l.lot === r.lot); return <div key={k} style={hit ? { fontWeight: 700 } : { color: 'var(--muted)' }}>{l.product_name} · NDC {l.ndc} · lot {l.lot} · ×{l.quantity}</div>; })}</td>
                    <td>{t.transaction_statement.affirmed ? <span className="badge green">Affirmed</span> : <span className="badge red">No</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div className="card">
        <div className="card-head"><h2>Custody of each unit ({b.custody.length})</h2></div>
        <div className="table-wrap" tabIndex={0}>
          <table className="t">
            <thead><tr><th>Unit</th><th>Current status</th><th>Handling events</th></tr></thead>
            <tbody>
              {b.custody.map((c) => (
                <tr key={c.package_id}>
                  <td className="small mono">SN {c.serial ?? '—'}<div className="tiny muted">lot {c.lot} · exp {c.expiry}</div></td>
                  <td className="small">{c.status.replace('_', ' ')}{c.kit && ` · kit ${c.kit}/${c.slot}`}</td>
                  <td className="tiny">{c.history.map((h, k) => <div key={k}>{fmtDateTime(h.ts)} · {h.action.replace(/[._]/g, ' ')} · {h.username}</div>)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {signing && (
        <SignatureDialog
          title="Respond to information request"
          meaning="I attest that the transaction information and transaction statements provided are complete and accurate"
          onClose={() => setSigning(false)}
          onSign={async (password) => {
            await post(`/api/info-requests/${r.id}/respond`, { password });
            setSigning(false);
            reload();
            toast('Response signed. Send the downloaded files to the requester.', 'success');
          }}
        >
          <div className="small">{b.package_count} unit(s), {b.transactions.length} transaction(s). Download the EPCIS file or full package and send it to {r.requester_name}.</div>
        </SignatureDialog>
      )}
    </>
  );
}
