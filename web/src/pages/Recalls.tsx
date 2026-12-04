import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth, useSiteQuery } from '../auth';
import { post, ApiError } from '../api';
import { useData, Spinner, PageHead, Icon, Tabs, Field, KV, Modal, SignatureDialog, useToast, Empty, ExpiryBadge, StatusBadge, PACKAGE_STATUS, fmtDate, ago, activate, Missing } from '../ui';

interface Match { id: number; recall_id: number; recall_number: string; classification: string | null; reason: string; product_type: string; status: string; match_basis: string; product_name: string; lot: string; serial: string | null; expiry: string; kit_id: number | null; kit_code: string | null; kit_location: string | null; slot_code: string | null; created_at: string }
interface Recall { id: number; source: string; recall_number: string; product_type: string; classification: string | null; status: string; recalling_firm: string | null; product_description: string; reason: string | null; report_date: string | null; matches: number; open_matches: number }
const MATCH_STATUS: Record<string, [string, string]> = { open: ['Open: action needed', 'red'], removed: ['Removed', 'green'], not_affected: ['Not affected', ''] };
const CLASS: Record<string, [string, string]> = { 'Class I': ['Class I', 'red'], 'Class II': ['Class II', 'amber'], 'Class III': ['Class III', 'blue'] };

export default function Recalls() {
  const [tab, setTab] = useState<'matches' | 'all'>('matches');
  const { can } = useAuth();
  const toast = useToast();
  const [syncing, setSyncing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [rev, setRev] = useState(0);
  const { data: meta } = useData<{ openfda_last_sync: string | null }>('/api/dashboard', [rev]);
  const sync = async () => {
    setSyncing(true);
    try {
      const r = await post<{ fetched: number; created: number; newMatches: number }>('/api/recalls/sync', { days: 365 });
      toast(`openFDA: ${r.fetched} enforcement reports checked (${r.created} new), ${r.newMatches} new match(es) in your stock`, r.newMatches ? 'error' : 'success');
      setRev((x) => x + 1);
    } catch (e) {
      toast((e as ApiError).message, 'error');
    } finally {
      setSyncing(false);
    }
  };
  return (
    <>
      <PageHead
        title="Recalls"
        sub={<>FDA enforcement reports for drugs and dietary supplements, matched to your stock down to kit and slot. {meta && <span>openFDA last synced {meta.openfda_last_sync ? ago(meta.openfda_last_sync) : 'never'}.</span>}</>}
        actions={can('recalls.manage') && (
          <>
            <button className="btn" onClick={() => setCreating(true)}>+ Manual recall</button>
            <button className="btn primary" disabled={syncing} onClick={sync}>{syncing ? 'Syncing…' : 'Sync with openFDA'}</button>
          </>
        )}
      />
      <Tabs value={tab} onChange={setTab} tabs={[['matches', 'Affected units'], ['all', 'Recall list']]} />
      {tab === 'matches' ? <Matches key={rev} /> : <RecallList key={rev} />}
      {creating && <NewRecall onClose={() => setCreating(false)} onDone={(n) => { setCreating(false); setRev((x) => x + 1); toast(`Recall saved. ${n} matching unit(s) found.`, n ? 'error' : 'success'); }} />}
    </>
  );
}

function Matches() {
  const q = useSiteQuery();
  const { can } = useAuth();
  const toast = useToast();
  const { data, reload } = useData<Match[]>(`/api/recall-matches${q}`, [q]);
  const [resolving, setResolving] = useState<Match | null>(null);
  const [resolution, setResolution] = useState<'removed' | 'not_affected'>('removed');
  const [note, setNote] = useState('');
  if (!data) return <Spinner />;
  if (!data.length) return <div className="card"><Empty>No recalled units in your stock or kits.</Empty></div>;
  return (
    <>
      <div className="card table-wrap" tabIndex={0}>
        <table className="t">
          <thead><tr><th>Recall</th><th>Unit</th><th>Where</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {data.map((m) => (
              <tr key={m.id}>
                <td><Link to={`/recalls/${m.recall_id}`}><b>{m.recall_number}</b></Link> {m.classification && <StatusBadge value={m.classification} map={CLASS} />}<div className="tiny muted" style={{ maxWidth: 320 }}>{m.reason}</div></td>
                <td className="small">{m.product_name}<div className="tiny muted">Lot {m.lot}{m.serial ? ` · SN ${m.serial}` : ''} · match on {m.match_basis.replace(/_/g, ' ')}</div></td>
                <td className="small">{m.kit_code ? <Link to={`/kits/${m.kit_id}`}><b>Kit {m.kit_code}</b> / slot {m.slot_code}</Link> : 'Pharmacy stock'}<div className="tiny muted">{m.kit_location}</div></td>
                <td><StatusBadge value={m.status} map={MATCH_STATUS} /></td>
                <td>{m.status === 'open' && can('recalls.resolve') && <button className="btn sm" onClick={() => { setResolving(m); setNote(''); setResolution('removed'); }}>Resolve</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {resolving && (
        <SignatureDialog
          title={`Resolve recall ${resolving.recall_number}`}
          meaning="I reviewed this recall match and attest to the recorded resolution"
          onClose={() => setResolving(null)}
          onSign={async (password) => {
            if (!note.trim()) throw new Error('Enter a note');
            await post(`/api/recall-matches/${resolving.id}/resolve`, { resolution, note, password });
            setResolving(null);
            reload();
            toast('Recall match resolved', 'success');
          }}
        >
          <div className="small">{resolving.product_name} lot <b>{resolving.lot}</b>{resolving.kit_code ? ` in kit ${resolving.kit_code} / ${resolving.slot_code}` : ''}</div>
          {resolving.kit_code && <div className="alert amber small">Tip: removing it during a kit restock (reason “Recalled”) resolves this automatically and keeps the kit record complete.</div>}
          <Field label="Resolution">
            <select value={resolution} onChange={(e) => setResolution(e.target.value as 'removed' | 'not_affected')}>
              <option value="removed">Removed from use and quarantined</option>
              <option value="not_affected">Not affected (lot/serial outside the recall scope)</option>
            </select>
          </Field>
          <Field label="Note"><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What you checked or did" /></Field>
        </SignatureDialog>
      )}
    </>
  );
}

function RecallList() {
  const [search, setSearch] = useState('');
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const nav = useNavigate();
  const path = `/api/recalls?scope=${scope}${search ? `&search=${encodeURIComponent(search)}` : ''}`;
  const { data } = useData<Recall[]>(path, [path]);
  return (
    <>
      <div className="row wrap" style={{ marginBottom: 12 }}>
        <input aria-label="Search recall number, product or firm" placeholder="Search recall number, product or firm…" value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 320 }} />
        <select value={scope} onChange={(e) => setScope(e.target.value as 'mine' | 'all')} style={{ width: 'auto' }}>
          <option value="mine">Affecting my sites + manual</option>
          <option value="all">All synced recalls</option>
        </select>
      </div>
      {!data ? <Spinner /> : !data.length ? <div className="card"><Empty>No recalls. Use “Sync with openFDA” to download FDA enforcement reports.</Empty></div> : (
        <div className="card table-wrap" tabIndex={0}>
          <table className="t">
            <thead><tr><th>Recall</th><th>Product</th><th>Firm</th><th>Reported</th><th>Your units</th></tr></thead>
            <tbody>
              {data.map((r) => (
                <tr key={r.id} className="click" {...activate(() => nav(`/recalls/${r.id}`))}>
                  <td className="nowrap"><b>{r.recall_number}</b><div className="row" style={{ gap: 4, marginTop: 2 }}>{r.classification && <StatusBadge value={r.classification} map={CLASS} />}<span className="badge">{r.product_type === 'supplement' ? 'Supplement' : 'Drug'}</span></div></td>
                  <td className="small" style={{ maxWidth: 420 }}>{r.product_description.slice(0, 160)}{r.product_description.length > 160 ? '…' : ''}<div className="tiny muted">{(r.reason ?? '').slice(0, 120)}</div></td>
                  <td className="small">{r.recalling_firm ?? '—'}<div className="tiny muted">{r.source === 'manual' ? 'Entered manually' : 'openFDA'}</div></td>
                  <td className="nowrap small">{fmtDate(r.report_date)}</td>
                  <td>{r.open_matches ? <span className="badge red">{r.open_matches} open</span> : r.matches ? <span className="badge green">{r.matches} resolved</span> : <span className="muted">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function NewRecall({ onClose, onDone }: { onClose: () => void; onDone: (matches: number) => void }) {
  const [f, setF] = useState({ recall_number: '', product_type: 'drug', classification: 'Class II', recalling_firm: '', product_description: '', reason: '', ndcs: '', gtins: '', lots: '' });
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    try {
      const r = await post<{ new_matches: number }>('/api/recalls', f);
      onDone(r.new_matches);
    } catch (e) {
      setErr((e as ApiError).message);
    }
  };
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal wide title="Enter a recall" onClose={onClose} footer={<><Missing items={[[!f.product_description, 'product description']]} /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!f.product_description} onClick={save}>Save & match stock</button></>}>
      <p className="small muted" style={{ margin: 0 }}>For recall notices from a wholesaler, manufacturer letter or state board that are not (yet) in openFDA.</p>
      <div className="form-grid">
        <Field label="Recall / notice number"><input value={f.recall_number} onChange={set('recall_number')} /></Field>
        <Field label="Type"><select value={f.product_type} onChange={set('product_type')}><option value="drug">Drug</option><option value="supplement">Dietary supplement</option></select></Field>
        <Field label="Classification"><select value={f.classification} onChange={set('classification')}><option>Class I</option><option>Class II</option><option>Class III</option><option value="">Not classified</option></select></Field>
        <Field label="Recalling firm"><input value={f.recalling_firm} onChange={set('recalling_firm')} /></Field>
      </div>
      <Field label="Product description" required><input value={f.product_description} onChange={set('product_description')} /></Field>
      <Field label="Reason"><input value={f.reason} onChange={set('reason')} /></Field>
      <div className="form-grid">
        <Field label="NDCs" hint="Comma or space separated"><input value={f.ndcs} onChange={set('ndcs')} placeholder="0999-1104-03" /></Field>
        <Field label="GTINs / UPCs" hint="For supplements and OTC"><input value={f.gtins} onChange={set('gtins')} /></Field>
        <Field label="Lots" hint="Empty = all lots"><input value={f.lots} onChange={set('lots')} /></Field>
      </div>
      {err && <div className="err">{err}</div>}
    </Modal>
  );
}

export function RecallDetail() {
  const { id } = useParams();
  const { data: r } = useData<Recall & { code_info: string | null; distribution_pattern: string | null; recall_initiation_date: string | null; ndc10_list: string[]; lots: string[]; gtins: string[]; matches: (Match & { package_status: string; site_name: string; resolved_by_name: string | null; resolution_note: string | null })[] }>(`/api/recalls/${id}`, [id]);
  if (!r) return <Spinner />;
  return (
    <>
      <div className="row" style={{ marginBottom: 6 }}><Link to="/recalls" className="small"><Icon name="back" size={14} /> Recalls</Link></div>
      <PageHead title={`Recall ${r.recall_number}`} sub={<span className="row wrap" style={{ gap: 6 }}>{r.classification && <StatusBadge value={r.classification} map={CLASS} />}<span className="badge">{r.status}</span><span className="badge">{r.source === 'manual' ? 'Manual' : 'openFDA'}</span></span>} />
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-body stack">
          <div><b>{r.product_description}</b></div>
          <KV rows={[
            ['Recalling firm', r.recalling_firm], ['Reason', r.reason], ['Initiated', fmtDate(r.recall_initiation_date)], ['Reported', fmtDate(r.report_date)],
            ['NDCs', r.ndc10_list.join(', ') || null], ['GTIN / UPC', r.gtins.join(', ') || null], ['Lots', r.lots.join(', ') || 'All lots'], ['Code info', r.code_info],
          ]} />
        </div>
      </div>
      <div className="card">
        <div className="card-head"><h2>Units in your sites ({r.matches.length})</h2></div>
        {!r.matches.length ? <Empty>None of your units match this recall.</Empty> : (
          <div className="table-wrap" tabIndex={0}>
            <table className="t">
              <thead><tr><th>Unit</th><th>Where</th><th>Unit status</th><th>Match</th><th>Resolution</th></tr></thead>
              <tbody>
                {r.matches.map((m) => (
                  <tr key={m.id}>
                    <td className="small">{m.product_name}<div className="tiny muted">Lot {m.lot}{m.serial ? ` · SN ${m.serial}` : ''}</div></td>
                    <td className="small">{m.kit_code ? `Kit ${m.kit_code} / ${m.slot_code}` : 'Stock'}<div className="tiny muted">{m.site_name}</div></td>
                    <td><StatusBadge value={m.package_status} map={PACKAGE_STATUS} /> <ExpiryBadge date={m.expiry} /></td>
                    <td><StatusBadge value={m.status} map={MATCH_STATUS} /></td>
                    <td className="tiny">{m.resolved_by_name ? `${m.resolved_by_name}: ${m.resolution_note}` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
