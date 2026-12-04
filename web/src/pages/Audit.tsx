import { useState } from 'react';
import { api } from '../api';
import { useSiteQuery } from '../auth';
import { useData, Spinner, PageHead, Tabs, Field, Icon, Empty, csvHref, fmtDateTime, activate } from '../ui';

type Tab = 'log' | 'scans' | 'signatures';
interface Entry { id: number; ts: string; username: string; action: string; entity_type: string | null; entity_id: string | null; site_id: number | null; details: Record<string, unknown>; ip: string | null; hash: string; prev_hash: string }
interface Chain { ok: boolean; entries: number; firstBrokenId?: number; problem?: string; headHash: string }
interface Sig { id: number; signer_name: string; signer_username: string; signer_role: string; meaning: string; entity_type: string; entity_id: number; record_sha256: string; signed_at: string; signature_sha256: string }

/** 21 CFR Part 11 audit trail: append-only, hash-chained, with a tamper check and e-signature register. */
export default function Audit() {
  const [tab, setTab] = useState<Tab>('log');
  const [chain, setChain] = useState<Chain | null>(null);
  const [checking, setChecking] = useState(false);
  const verify = async () => {
    setChecking(true);
    try {
      setChain(await api<Chain>('/api/audit/verify'));
    } finally {
      setChecking(false);
    }
  };
  return (
    <>
      <PageHead
        title="Audit trail"
        sub="Every create, change, signature and export is recorded with who, when and what. Entries are hash-chained, so any edit or deletion is detectable (21 CFR Part 11 §11.10(e))."
        actions={<button className="btn" onClick={verify} disabled={checking}><Icon name="shield" /> {checking ? 'Checking…' : 'Verify integrity'}</button>}
      />
      {chain && (
        <div className={`alert ${chain.ok ? 'green' : 'red'}`} style={{ marginBottom: 14 }}>
          <Icon name={chain.ok ? 'check' : 'alert'} />
          <div>
            {chain.ok ? <><b>Chain intact.</b> All {chain.entries.toLocaleString()} entries verified.</> : <><b>Chain broken at entry #{chain.firstBrokenId}.</b> {chain.problem}</>}
            <div className="tiny mono" style={{ wordBreak: 'break-all' }}>Head hash {chain.headHash}</div>
          </div>
        </div>
      )}
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[['log', 'Audit log'], ['scans', 'Scan log'], ['signatures', 'Electronic signatures']]} />
      {tab === 'log' ? <Log /> : tab === 'scans' ? <ScanLog /> : <Signatures />}
    </>
  );
}

function Log() {
  const [f, setF] = useState({ username: '', action: '', entity_type: '', from: '', to: '' });
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<number | null>(null);
  const qs = new URLSearchParams(Object.entries({ ...f, offset: String(offset) }).filter(([, v]) => v)).toString();
  const path = `/api/audit${qs ? '?' + qs : ''}`;
  const { data } = useData<{ total: number; rows: Entry[] }>(path, [path]);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => { setOffset(0); setF({ ...f, [k]: e.target.value }); };
  return (
    <div className="card">
      <div className="card-body">
        <div className="form-grid">
          <Field label="User"><input value={f.username} onChange={set('username')} placeholder="username" /></Field>
          <Field label="Action starts with"><input value={f.action} onChange={set('action')} placeholder="e.g. fill. or recall." /></Field>
          <Field label="Record type">
            <select value={f.entity_type} onChange={set('entity_type')}>
              <option value="">All</option>
              {['kit', 'kit_fill', 'package', 'transaction', 'recall', 'recall_match', 'investigation', 'info_request', 'adverse_event', 'user', 'site', 'product', 'trading_partner', 'template', 'session', 'audit_log'].map((t) => <option key={t} value={t}>{t.replace(/_/g, ' ')}</option>)}
            </select>
          </Field>
          <Field label="From"><input type="date" value={f.from} onChange={set('from')} /></Field>
          <Field label="To"><input type="date" value={f.to} onChange={set('to')} /></Field>
        </div>
      </div>
      <div className="card-head" style={{ borderTop: '1px solid var(--line)' }}>
        <span className="small muted">{data ? `${data.total.toLocaleString()} entries` : ''}</span>
        <a className="btn sm" href={csvHref(path)}>Download CSV</a>
      </div>
      {!data ? <Spinner /> : !data.rows.length ? <Empty>No entries match.</Empty> : (
        <>
          <div className="table-wrap" tabIndex={0}>
            <table className="t">
              <thead><tr><th>#</th><th>When</th><th>User</th><th>Action</th><th>Record</th><th>Details</th></tr></thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id} className="click" {...activate(() => setOpen(open === r.id ? null : r.id), 'button')} aria-expanded={open === r.id}>
                    <td className="tiny muted">{r.id}</td>
                    <td className="nowrap small">{fmtDateTime(r.ts)}</td>
                    <td className="small">{r.username}</td>
                    <td className="small mono">{r.action}</td>
                    <td className="small">{r.entity_type ? `${r.entity_type.replace(/_/g, ' ')} ${r.entity_id ?? ''}` : '—'}</td>
                    <td className="tiny" style={{ maxWidth: 380 }}>
                      {open === r.id ? (
                        <>
                          <pre className="json">{JSON.stringify(r.details, null, 2)}</pre>
                          <div className="mono" style={{ wordBreak: 'break-all' }}>hash {r.hash}<br />prev {r.prev_hash}{r.ip && <><br />ip {r.ip}</>}</div>
                        </>
                      ) : <span className="muted">{summarize(r.details)}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="card-body row" style={{ justifyContent: 'space-between' }}>
            <button className="btn sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 200))}>Newer</button>
            <span className="small muted">{offset + 1}–{offset + data.rows.length} of {data.total}</span>
            <button className="btn sm" disabled={offset + 200 >= data.total} onClick={() => setOffset(offset + 200)}>Older</button>
          </div>
        </>
      )}
    </div>
  );
}

interface Scan { id: number; ts: string; user_name: string; username: string; site_name: string | null; context: string; input_method: string | null; raw: string; kind: string | null; gtin: string | null; serial: string | null; lot: string | null; expiry: string | null; ndc10: string | null; kit: string | null; kit_code: string | null; slot_code: string | null; product_name: string | null; result: string; code: string | null; message: string | null }
const SCREENS: Record<string, string> = { lookup: 'Scan lookup', receiving: 'Receiving', fill_item: 'Kit fill: item', fill_slot: 'Kit fill: slot', verify: 'Verify product' };
const RESULTS: Record<string, [string, string]> = { ok: ['Accepted', 'green'], rejected: ['Rejected', 'red'], not_found: ['Not found', 'amber'], unreadable: ['Unreadable', 'amber'], suspect: ['Suspect', 'red'], needs_input: ['Needed lot/expiry', 'blue'] };
const INPUT: Record<string, string> = { camera: 'Camera', scanner: 'Handheld scanner', manual: 'Typed' };

/** Every barcode users scanned or typed, with what MediSave did with it. Append-only. */
function ScanLog() {
  const site = useSiteQuery('&');
  const [f, setF] = useState({ q: '', context: '', result: '', from: '', to: '' });
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const path = `/api/scans?${qs}${site}`;
  const { data } = useData<Scan[]>(path, [path]);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="card">
      <div className="card-body">
        <p className="small muted" style={{ marginTop: 0 }}>Every barcode scanned or typed on a scanning screen is stored here permanently, with who, when, where, how it was entered and what MediSave did with it. Entries cannot be changed or deleted.</p>
        <div className="form-grid">
          <Field label="Search"><input value={f.q} onChange={set('q')} placeholder="serial, lot, GTIN, NDC or kit" /></Field>
          <Field label="Screen">
            <select value={f.context} onChange={set('context')}>
              <option value="">All</option>
              {Object.entries(SCREENS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
          <Field label="Result">
            <select value={f.result} onChange={set('result')}>
              <option value="">All</option>
              {Object.entries(RESULTS).map(([k, [v]]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
          <Field label="From"><input type="date" value={f.from} onChange={set('from')} /></Field>
          <Field label="To"><input type="date" value={f.to} onChange={set('to')} /></Field>
        </div>
      </div>
      <div className="card-head" style={{ borderTop: '1px solid var(--line)' }}>
        <span className="small muted">{data ? `${data.length.toLocaleString()} scans${data.length === 500 ? ' (latest 500; download the CSV for more)' : ''}` : ''}</span>
        <a className="btn sm" href={csvHref(path)}>Download CSV</a>
      </div>
      {!data ? <Spinner /> : !data.length ? <Empty>No scans recorded yet.</Empty> : (
        <div className="table-wrap" tabIndex={0}>
          <table className="t">
            <thead><tr><th>When</th><th>User</th><th>Screen</th><th>Scanned</th><th>Identified as</th><th>Result</th></tr></thead>
            <tbody>
              {data.map((r) => {
                const [label, colour] = RESULTS[r.result] ?? [r.result, ''];
                return (
                  <tr key={r.id}>
                    <td className="nowrap small">{fmtDateTime(r.ts)}<div className="tiny muted">{r.site_name ?? ''}</div></td>
                    <td className="small">{r.user_name}<div className="tiny muted">{r.input_method ? INPUT[r.input_method] : ''}</div></td>
                    <td className="small">{SCREENS[r.context] ?? r.context}</td>
                    <td className="tiny mono" style={{ maxWidth: 260, wordBreak: 'break-all' }}>{r.raw.replace(/\u001d/g, '<GS>')}</td>
                    <td className="small">
                      {r.product_name ?? (r.kit ?? r.kit_code ? `Kit ${r.kit ?? r.kit_code}` : r.slot_code ? `Slot ${r.slot_code}` : '—')}
                      <div className="tiny muted">{[r.lot && `Lot ${r.lot}`, r.serial && `SN ${r.serial}`, r.expiry && `Exp ${r.expiry}`].filter(Boolean).join(' · ')}</div>
                    </td>
                    <td className="small"><span className={`badge ${colour}`}>{label}</span>{r.message && <div className="tiny muted" style={{ maxWidth: 280 }}>{r.message}</div>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function summarize(d: Record<string, unknown>) {
  const s = Object.entries(d).filter(([, v]) => v !== null && typeof v !== 'object').map(([k, v]) => `${k}: ${v}`).join(' · ');
  return s.length > 90 ? s.slice(0, 90) + '…' : s;
}

function Signatures() {
  const { data } = useData<Sig[]>('/api/signatures', []);
  if (!data) return <Spinner />;
  return (
    <div className="card table-wrap" tabIndex={0}>
      <table className="t">
        <thead><tr><th>Signed</th><th>Signer</th><th>Meaning</th><th>Record</th><th>Fingerprints</th></tr></thead>
        <tbody>
          {data.map((s) => (
            <tr key={s.id}>
              <td className="nowrap small">{fmtDateTime(s.signed_at)}</td>
              <td className="small">{s.signer_name}<div className="tiny muted">{s.signer_username} · {s.signer_role}</div></td>
              <td className="small" style={{ maxWidth: 320 }}>{s.meaning}</td>
              <td className="small">{s.entity_type.replace(/_/g, ' ')} #{s.entity_id}</td>
              <td className="tiny mono" title={`record ${s.record_sha256}\nsignature ${s.signature_sha256}`}>rec {s.record_sha256.slice(0, 12)}…<br />sig {s.signature_sha256.slice(0, 12)}…</td>
            </tr>
          ))}
          {!data.length && <tr><td><Empty>No signatures yet.</Empty></td></tr>}
        </tbody>
      </table>
    </div>
  );
}
