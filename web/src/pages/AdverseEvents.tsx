import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth, useSiteQuery } from '../auth';
import { api, post, ApiError } from '../api';
import { useData, Spinner, PageHead, Icon, Field, KV, Modal, SitePicker, useToast, Empty, StatusBadge, fmtDate, fmtDateTime, activate, Missing } from '../ui';

const SERIOUS: Record<string, string> = {
  death: 'Death', life_threatening: 'Life-threatening', hospitalization: 'Hospitalization', disability: 'Disability or permanent damage',
  congenital_anomaly: 'Congenital anomaly', required_intervention: 'Required intervention to prevent impairment', other_serious: 'Other serious event',
};
const STATUS: Record<string, [string, string]> = { draft: ['Draft', 'amber'], submitted: ['Submitted to FDA', 'green'] };

interface AE {
  id: number; site_id: number; product_id: number | null; package_id: number | null; product_name: string | null; category: string | null;
  lot: string | null; expiry: string | null; event_date: string; description: string; serious: number; seriousness: string[]; outcome: string | null;
  patient_age: string | null; patient_sex: string | null; reporter_name: string | null; status: string; submitted_at: string | null; fda_report_number: string | null; created_at: string;
}
interface Product { id: number; name: string; strength: string | null; category: string }

/** MedWatch (FDA 3500) adverse-event reports for drugs and dietary supplements. */
export default function AdverseEvents() {
  const q = useSiteQuery();
  const { can } = useAuth();
  const nav = useNavigate();
  const [creating, setCreating] = useState(false);
  const { data } = useData<AE[]>(`/api/adverse-events${q}`, [q]);
  return (
    <>
      <PageHead
        title="Adverse events"
        sub="Record adverse events for drugs and dietary supplements and prepare the FDA MedWatch 3500 report. Collect only the minimum patient information (age and sex)."
        actions={can('adverse_events.manage') && <button className="btn primary" onClick={() => setCreating(true)}>+ Report an event</button>}
      />
      {!data ? <Spinner /> : !data.length ? <div className="card"><Empty>No adverse events recorded.</Empty></div> : (
        <div className="card table-wrap" tabIndex={0}>
          <table className="t">
            <thead><tr><th>#</th><th>Event date</th><th>Product</th><th>What happened</th><th>Serious</th><th>Status</th></tr></thead>
            <tbody>
              {data.map((a) => (
                <tr key={a.id} className="click" {...activate(() => nav(`/adverse-events/${a.id}`))}>
                  <td>{a.id}</td>
                  <td className="nowrap">{fmtDate(a.event_date)}</td>
                  <td>{a.product_name ?? '—'}<div className="tiny muted">{a.category === 'supplement' ? 'Dietary supplement' : 'Drug'}{a.lot && ` · lot ${a.lot}`}</div></td>
                  <td className="small" style={{ maxWidth: 340 }}>{a.description.slice(0, 120)}</td>
                  <td>{a.serious ? <span className="badge red">Serious</span> : <span className="badge">Non-serious</span>}</td>
                  <td><StatusBadge value={a.status} map={STATUS} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {creating && <AEForm onClose={() => setCreating(false)} onSaved={(a) => nav(`/adverse-events/${a.id}`)} />}
    </>
  );
}

function AEForm({ initial, onClose, onSaved }: { initial?: AE; onClose: () => void; onSaved: (a: AE) => void }) {
  const { siteId } = useAuth();
  const { data: products } = useData<Product[]>('/api/products', []);
  const [site, setSite] = useState<number | null>(initial?.site_id ?? siteId);
  const [f, setF] = useState({
    product_id: initial?.product_id ? String(initial.product_id) : '', lot: initial?.lot ?? '', expiry: initial?.expiry ?? '',
    event_date: initial?.event_date ?? new Date().toISOString().slice(0, 10), description: initial?.description ?? '', outcome: initial?.outcome ?? '',
    patient_age: initial?.patient_age ?? '', patient_sex: initial?.patient_sex ?? '',
  });
  const [ser, setSer] = useState<string[]>(initial?.seriousness ?? []);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    const body = { site_id: site, ...f, product_id: f.product_id ? Number(f.product_id) : null, package_id: initial?.package_id ?? null, lot: f.lot || null, expiry: f.expiry || null, outcome: f.outcome || null, patient_age: f.patient_age || null, patient_sex: f.patient_sex || null, seriousness: ser };
    try {
      onSaved(initial ? await api<AE>(`/api/adverse-events/${initial.id}`, { method: 'PUT', body }) : await post<AE>('/api/adverse-events', body));
    } catch (e) {
      setErr((e as ApiError).message);
    }
  };
  return (
    <Modal wide title={initial ? `Edit adverse event #${initial.id}` : 'Report an adverse event'} onClose={onClose} footer={<><Missing items={[[!site, 'site'], [!f.event_date, 'date of event'], [!f.description, 'description of the event']]} /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!site || !f.description || !f.event_date} onClick={save}>Save draft</button></>}>
      <div className="form-grid">
        {!siteId && !initial && <SitePicker value={site} onChange={setSite} />}
        <Field label="Product">
          <select value={f.product_id} onChange={set('product_id')}>
            <option value="">Choose…</option>
            {(products ?? []).map((p) => <option key={p.id} value={p.id}>{p.name} {p.strength ?? ''}{p.category === 'supplement' ? ' (supplement)' : ''}</option>)}
          </select>
        </Field>
        <Field label="Lot"><input value={f.lot} onChange={set('lot')} /></Field>
        <Field label="Expiry"><input type="date" value={f.expiry} onChange={set('expiry')} /></Field>
        <Field label="Date of event" required><input type="date" value={f.event_date} onChange={set('event_date')} /></Field>
        <Field label="Patient age"><input value={f.patient_age} onChange={set('patient_age')} placeholder="e.g. 67" /></Field>
        <Field label="Patient sex"><select value={f.patient_sex} onChange={set('patient_sex')}><option value="">—</option><option value="F">Female</option><option value="M">Male</option></select></Field>
      </div>
      <Field label="Describe the event" required><textarea rows={4} value={f.description} onChange={set('description')} placeholder="What happened, when, treatment given, relevant history (no names or record numbers)." /></Field>
      <Field label="Outcome"><input value={f.outcome} onChange={set('outcome')} placeholder="e.g. Recovered after treatment" /></Field>
      <div className="field">Seriousness (check all that apply)
        <div className="check-grid">
          {Object.entries(SERIOUS).map(([k, l]) => (
            <label key={k} className="check"><input type="checkbox" checked={ser.includes(k)} onChange={(e) => setSer(e.target.checked ? [...ser, k] : ser.filter((s) => s !== k))} /> {l}</label>
          ))}
        </div>
      </div>
      {err && <div className="err">{err}</div>}
    </Modal>
  );
}

export function AdverseEventDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const toast = useToast();
  const { data: a, reload, setData } = useData<AE & { ndc: string | null; manufacturer: string | null; medwatch_3500: Record<string, Record<string, unknown> | string> }>(`/api/adverse-events/${id}`, [id]);
  const [editing, setEditing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [num, setNum] = useState('');
  if (!a) return <Spinner />;
  const mw = a.medwatch_3500;
  const section = (title: string, v: unknown) => (
    <div key={title}>
      <h3 className="small" style={{ margin: '10px 0 4px' }}>{title}</h3>
      <KV rows={Object.entries(v as Record<string, unknown>).map(([k, x]) => [k.replace(/_/g, ' '), x == null || x === '' ? '—' : Array.isArray(x) ? (x.length ? x.map((s) => SERIOUS[s] ?? s).join(', ') : 'None') : String(x)])} />
    </div>
  );
  return (
    <>
      <div className="row" style={{ marginBottom: 6 }}><Link to="/adverse-events" className="small"><Icon name="back" size={14} /> Adverse events</Link></div>
      <PageHead
        title={`Adverse event #${a.id}`}
        sub={<span className="row wrap" style={{ gap: 6 }}><StatusBadge value={a.status} map={STATUS} />{a.serious ? <span className="badge red">Serious</span> : <span className="badge">Non-serious</span>}</span>}
        actions={a.status === 'draft' && can('adverse_events.manage') && (
          <>
            <button className="btn" onClick={() => setEditing(true)}>Edit</button>
            <button className="btn success" onClick={() => setSubmitting(true)}>Mark submitted to FDA</button>
          </>
        )}
      />
      {a.status === 'submitted' ? (
        <div className="alert green" style={{ marginBottom: 14 }}><Icon name="check" /><div>Submitted {fmtDateTime(a.submitted_at)}{a.fda_report_number && <> · FDA report number <b>{a.fda_report_number}</b></>}</div></div>
      ) : (
        <div className="alert blue" style={{ marginBottom: 14 }}><Icon name="alert" /><div>Enter this data on the FDA MedWatch online form, then record the report number here.{a.serious ? ' Serious events for dietary supplements must reach FDA within 15 business days if you are the responsible person.' : ''}</div></div>
      )}
      <div className="card">
        <div className="card-head">
          <h2>{String(mw.form)}</h2>
          <div className="row">
            <button className="btn sm" onClick={() => navigator.clipboard?.writeText(JSON.stringify(mw, null, 2)).then(() => toast('Copied', 'success'))}>Copy</button>
            <a className="btn sm" href={String(mw.submit_at)} target="_blank" rel="noreferrer">Open MedWatch</a>
          </div>
        </div>
        <div className="card-body">
          {section('A. Patient', mw.section_a_patient)}
          {section('B. Adverse event', mw.section_b_event)}
          {section('C/D. Product', mw.section_c_d_product)}
          {section('G. Reporter', mw.section_g_reporter)}
        </div>
      </div>
      {editing && <AEForm initial={a} onClose={() => setEditing(false)} onSaved={(x) => { setEditing(false); setData({ ...a, ...x }); toast('Saved', 'success'); }} />}
      {submitting && (
        <Modal title="Record FDA submission" onClose={() => setSubmitting(false)} footer={<><button className="btn" onClick={() => setSubmitting(false)}>Cancel</button><button className="btn success" onClick={async () => {
          try {
            await post(`/api/adverse-events/${a.id}/submit`, { fda_report_number: num || undefined });
            setSubmitting(false);
            reload();
          } catch (e) {
            toast((e as ApiError).message, 'error');
          }
        }}>Mark submitted</button></>}>
          <Field label="FDA report / confirmation number" hint="Shown by MedWatch after you submit."><input value={num} onChange={(e) => setNum(e.target.value)} /></Field>
        </Modal>
      )}
    </>
  );
}
