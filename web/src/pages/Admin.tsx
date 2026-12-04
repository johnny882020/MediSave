import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { api, post, ApiError } from '../api';
import { useData, Spinner, PageHead, Tabs, Field, Modal, SignatureDialog, useToast, Empty, Icon, fmtDate, activate, Missing } from '../ui';

type Tab = 'users' | 'sites' | 'products' | 'partners' | 'templates';
type Row = Record<string, any>;

const ROLES: Record<string, string> = { admin: 'Administrator', pharmacist: 'Pharmacist', technician: 'Technician', auditor: 'Auditor (read-only)' };
const PARTNER_TYPES: Record<string, string> = {
  manufacturer: 'Manufacturer', wholesale_distributor: 'Wholesale distributor', repackager: 'Repackager', dispenser: 'Dispenser',
  '3pl': 'Third-party logistics', reverse_distributor: 'Reverse distributor', supplement_supplier: 'Supplement supplier',
};
const CATEGORIES: Record<string, string> = { rx: 'Rx', otc: 'OTC', supplement: 'Dietary supplement' };

export default function Admin() {
  const { can } = useAuth();
  const all: [Tab, string, string][] = [
    ['users', 'Users', 'users.manage'], ['sites', 'Sites', 'sites.manage'], ['products', 'Products', 'catalog.manage'],
    ['partners', 'Trading partners', 'partners.manage'], ['templates', 'Kit templates', 'templates.manage'],
  ];
  const tabs = all.filter(([, , p]) => can(p));
  const [tab, setTab] = useState<Tab>(tabs[0]?.[0] ?? 'products');
  return (
    <>
      <PageHead title="Administration" sub="Users and access, sites, the product catalog, trading partner authorization and kit templates. Every change is audited." />
      <Tabs<Tab> value={tab} onChange={setTab} tabs={tabs.map(([v, l]) => [v, l])} />
      {tab === 'users' && <Users />}
      {tab === 'sites' && <Sites />}
      {tab === 'products' && <Products />}
      {tab === 'partners' && <Partners />}
      {tab === 'templates' && <Templates />}
    </>
  );
}

/** Small form helper: a modal that edits a flat object and saves it. */
function EditModal({ title, initial, fields, onSave, onClose, extra }: {
  title: string; initial: Row; onClose: () => void; onSave: (v: Row) => Promise<void>; extra?: (v: Row, set: (p: Row) => void) => ReactNode;
  fields: [key: string, label: string, kind?: 'text' | 'date' | 'number' | 'password' | Record<string, string>, hint?: string][];
}) {
  const [v, setV] = useState<Row>(initial);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      await onSave(v);
    } catch (e) {
      setErr((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal wide title={title} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={save}>Save</button></>}>
      <div className="form-grid">
        {fields.map(([k, label, kind = 'text', hint]) => (
          <Field key={k} label={label} hint={hint}>
            {typeof kind === 'object' ? (
              <select value={v[k] ?? ''} onChange={(e) => setV({ ...v, [k]: e.target.value })}>
                <option value="">—</option>
                {Object.entries(kind).map(([o, l]) => <option key={o} value={o}>{l}</option>)}
              </select>
            ) : (
              <input type={kind} value={v[k] ?? ''} autoComplete={kind === 'password' ? 'new-password' : undefined} onChange={(e) => setV({ ...v, [k]: kind === 'number' ? Number(e.target.value) : e.target.value })} />
            )}
          </Field>
        ))}
      </div>
      {extra?.(v, (p) => setV({ ...v, ...p }))}
      {err && <div className="err">{err}</div>}
    </Modal>
  );
}

const clean = (v: Row) => Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x === '' ? null : x]));

// ------------------------------------------------------------------ users -------------------
function Users() {
  const { user, sites } = useAuth();
  const toast = useToast();
  const { data, reload } = useData<Row[]>('/api/users', []);
  const [edit, setEdit] = useState<Row | null>(null);
  if (!data) return <Spinner />;
  const siteName = (id: number) => sites.find((s) => s.id === id)?.name ?? `#${id}`;
  return (
    <div className="card">
      <div className="card-head"><h2>Users ({data.length})</h2><button className="btn sm primary" onClick={() => setEdit({ role: 'technician', site_ids: sites.map((s) => s.id) })}>+ Add user</button></div>
      <div className="table-wrap" tabIndex={0}>
        <table className="t">
          <thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Sites</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {data.map((u) => (
              <tr key={u.id}>
                <td>{u.full_name}{u.credentials && <span className="muted">, {u.credentials}</span>}<div className="tiny muted">{u.license_number && `License ${u.license_number}`}</div></td>
                <td className="mono small">{u.username}</td>
                <td>{ROLES[u.role]}</td>
                <td className="small">{u.site_ids.map(siteName).join(', ') || '—'}</td>
                <td>{u.active ? (u.locked_until && u.locked_until > new Date().toISOString() ? <span className="badge red">Locked</span> : <span className="badge green">Active</span>) : <span className="badge">Deactivated</span>}{u.must_change_password ? <div className="tiny muted">Must change password</div> : null}</td>
                <td><button className="btn sm" onClick={() => setEdit(u)}>Edit</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="card-body tiny muted">User IDs are never reused or deleted (21 CFR 11.300(a)). Deactivate people who leave. A password set here must be changed at next sign-in.</div>
      {edit && (
        <EditModal
          title={edit.id ? `Edit ${edit.full_name}` : 'Add user'}
          initial={{ ...edit, password: '' }}
          fields={[
            ...(edit.id ? [] : [['username', 'Username'] as [string, string]]),
            ['full_name', 'Full name'], ['role', 'Role', ROLES], ['credentials', 'Credentials', 'text', 'e.g. PharmD, RPh, CPhT'], ['license_number', 'License number'], ['email', 'Email'],
            ['password', edit.id ? 'Reset password' : 'Temporary password', 'password', 'At least 12 characters with upper, lower, digit and symbol'],
          ]}
          extra={(v, set) => (
            <div className="field">Sites
              <div className="check-grid">
                {sites.map((s) => (
                  <label key={s.id} className="check"><input type="checkbox" checked={(v.site_ids ?? []).includes(s.id)} onChange={(e) => set({ site_ids: e.target.checked ? [...(v.site_ids ?? []), s.id] : v.site_ids.filter((x: number) => x !== s.id) })} /> {s.name}</label>
                ))}
              </div>
              {edit.id && edit.id !== user?.id && (
                <label className="check" style={{ marginTop: 10 }}><input type="checkbox" checked={!!v.active} onChange={(e) => set({ active: e.target.checked })} /> Active (can sign in)</label>
              )}
            </div>
          )}
          onClose={() => setEdit(null)}
          onSave={async (v) => {
            const body = { username: v.username, full_name: v.full_name, role: v.role, credentials: v.credentials || null, license_number: v.license_number || null, email: v.email || null, site_ids: v.site_ids, password: v.password || undefined, active: edit.id ? !!v.active : undefined };
            if (edit.id) await api(`/api/users/${edit.id}`, { method: 'PATCH', body });
            else await post('/api/users', body);
            setEdit(null);
            reload();
            toast('Saved', 'success');
          }}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ sites -------------------
function Sites() {
  const toast = useToast();
  const { refresh } = useAuth();
  const { data, reload } = useData<Row[]>('/api/sites', []);
  const [edit, setEdit] = useState<Row | null>(null);
  if (!data) return <Spinner />;
  return (
    <div className="card">
      <div className="card-head"><h2>Sites ({data.length})</h2><button className="btn sm primary" onClick={() => setEdit({ require_pharmacist_verification: 1, min_days_to_expiry: 30 })}>+ Add site</button></div>
      <div className="table-wrap" tabIndex={0}>
        <table className="t">
          <thead><tr><th>Site</th><th>GLN</th><th>License / DEA</th><th>Kit verification</th><th>Min. days to expiry</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {data.map((s) => (
              <tr key={s.id}>
                <td>{s.name}<div className="tiny muted">{[s.address, s.city, s.state, s.zip].filter(Boolean).join(', ')}</div></td>
                <td className="mono small">{s.gln ?? '—'}</td>
                <td className="small">{s.state_license ?? '—'}<div className="tiny muted">DEA {s.dea_number ?? '—'}</div></td>
                <td>{s.require_pharmacist_verification ? <span className="badge blue">Pharmacist</span> : <span className="badge violet">Tech-check-tech</span>}</td>
                <td className="num">{s.min_days_to_expiry}</td>
                <td><button className="btn sm" onClick={() => setEdit(s)}>Edit</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit && (
        <EditModal
          title={edit.id ? `Edit ${edit.name}` : 'Add site'}
          initial={edit}
          fields={[
            ['name', 'Name'], ['address', 'Street address'], ['city', 'City'], ['state', 'State', 'text', '2 letters'], ['zip', 'ZIP'], ['phone', 'Phone'],
            ['gln', 'GLN', 'text', '13 digits, used in EPCIS and tracing responses'], ['state_license', 'State pharmacy license'], ['dea_number', 'DEA number'],
            ['min_days_to_expiry', 'Min. days to expiry when filling', 'number', 'Items expiring sooner are rejected at the slot'],
          ]}
          extra={(v, set) => (
            <label className="check" style={{ marginTop: 10 }}>
              <input type="checkbox" checked={!!v.require_pharmacist_verification} onChange={(e) => set({ require_pharmacist_verification: e.target.checked ? 1 : 0 })} />
              Require pharmacist verification of every kit (turn off to allow tech-check-tech where your state permits it)
            </label>
          )}
          onClose={() => setEdit(null)}
          onSave={async (v) => {
            const { id: _i, created_at: _c, ...body } = clean(v);
            if (edit.id) await api(`/api/sites/${edit.id}`, { method: 'PATCH', body });
            else await post('/api/sites', body);
            setEdit(null);
            reload();
            void refresh();
            toast('Saved', 'success');
          }}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ products ----------------
const PRODUCT_FIELDS: [string, string, ('text' | Record<string, string>)?, string?][] = [
  ['category', 'Category', CATEGORIES], ['name', 'Name'], ['generic_name', 'Generic name'], ['strength', 'Strength'], ['dosage_form', 'Dosage form'], ['route', 'Route'],
  ['package_description', 'Package'], ['ndc', 'NDC', 'text', 'Drugs: 10- or 11-digit NDC'], ['gtin', 'GTIN', 'text', 'Derived from the NDC when empty'], ['upc', 'UPC', 'text', 'Supplements'],
  ['manufacturer', 'Manufacturer'], ['controlled_schedule', 'DEA schedule', { II: 'C-II', III: 'C-III', IV: 'C-IV', V: 'C-V' }], ['storage', 'Storage', { room: 'Room temperature', refrigerated: 'Refrigerated', frozen: 'Frozen' }],
];

function Products() {
  const toast = useToast();
  const [search, setSearch] = useState('');
  const path = `/api/products?active=all${search ? `&search=${encodeURIComponent(search)}` : ''}`;
  const { data, reload } = useData<Row[]>(path, [path]);
  const [edit, setEdit] = useState<Row | null>(null);
  const [ndc, setNdc] = useState('');
  const lookup = async () => {
    try {
      const r = await api<{ result: Row | null; error?: string }>(`/api/products/lookup?ndc=${encodeURIComponent(ndc)}`);
      if (!r.result) return toast(r.error ?? 'NDC not found in the FDA NDC directory', 'error');
      setEdit({ category: 'rx', ...clean(r.result), ndc });
    } catch (e) {
      toast((e as ApiError).message, 'error');
    }
  };
  return (
    <div className="card">
      <div className="card-head">
        <input aria-label="Search name, NDC, GTIN" placeholder="Search name, NDC, GTIN…" value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 280 }} />
        <div className="row wrap">
          <input aria-label="NDC to look up" placeholder="NDC to look up" value={ndc} onChange={(e) => setNdc(e.target.value)} style={{ width: 150 }} />
          <button className="btn sm" disabled={!ndc} onClick={lookup}>Look up in openFDA</button>
          <button className="btn sm primary" onClick={() => setEdit({ category: 'rx', storage: 'room' })}>+ Add product</button>
        </div>
      </div>
      {!data ? <Spinner /> : !data.length ? <Empty>No products.</Empty> : (
        <div className="table-wrap" tabIndex={0}>
          <table className="t">
            <thead><tr><th>Product</th><th>Category</th><th>NDC / GTIN</th><th>Manufacturer</th><th>Storage</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {data.map((p) => (
                <tr key={p.id} style={{ opacity: p.active ? 1 : 0.5 }}>
                  <td>{p.name} {p.strength}<div className="tiny muted">{[p.dosage_form, p.package_description].filter(Boolean).join(' · ')}</div></td>
                  <td>{p.category === 'supplement' ? <span className="badge violet">Supplement</span> : <span className="badge">{CATEGORIES[p.category]}</span>}{p.controlled_schedule && <span className="badge red" style={{ marginLeft: 4 }}>C-{p.controlled_schedule}</span>}</td>
                  <td className="tiny mono">{p.ndc ?? p.upc ?? '—'}<br />{p.gtin}</td>
                  <td className="small">{p.manufacturer}</td>
                  <td className="small">{p.storage}</td>
                  <td><button className="btn sm" onClick={() => setEdit(p)}>Edit</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && (
        <EditModal
          title={edit.id ? `Edit ${edit.name}` : 'Add product'}
          initial={edit}
          fields={PRODUCT_FIELDS}
          extra={edit.id ? (v, set) => <label className="check" style={{ marginTop: 10 }}><input type="checkbox" checked={!!v.active} onChange={(e) => set({ active: e.target.checked ? 1 : 0 })} /> Active (available for receiving and kit templates)</label> : undefined}
          onClose={() => setEdit(null)}
          onSave={async (v) => {
            const body = Object.fromEntries(PRODUCT_FIELDS.map(([k]) => [k, v[k] === '' ? null : v[k] ?? null]));
            if (edit.id) await api(`/api/products/${edit.id}`, { method: 'PATCH', body: { ...body, active: !!v.active } });
            else await post('/api/products', body);
            setEdit(null);
            reload();
            toast('Saved', 'success');
          }}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ partners ----------------
function Partners() {
  const toast = useToast();
  const { data, reload } = useData<Row[]>('/api/partners', []);
  const [edit, setEdit] = useState<Row | null>(null);
  const [auth, setAuth] = useState<Row | null>(null);
  const [evidence, setEvidence] = useState('');
  if (!data) return <Spinner />;
  return (
    <div className="card">
      <div className="card-head"><h2>Trading partners ({data.length})</h2><button className="btn sm primary" onClick={() => setEdit({ partner_type: 'wholesale_distributor' })}>+ Add partner</button></div>
      <div className="card-body small muted" style={{ paddingBottom: 0 }}>DSCSA §582(d)(3): you may only buy from authorized trading partners. Verify the license (or FDA registration for manufacturers) and sign. Receipts from unauthorized partners are blocked.</div>
      <div className="table-wrap" tabIndex={0}>
        <table className="t">
          <thead><tr><th>Partner</th><th>Type</th><th>License / registration</th><th>GLN</th><th>Authorization</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {data.map((p) => (
              <tr key={p.id}>
                <td>{p.name}<div className="tiny muted">{p.address}</div></td>
                <td className="small">{PARTNER_TYPES[p.partner_type]}</td>
                <td className="small">{p.license_number ? `${p.license_state ?? ''} ${p.license_number}` : '—'}{p.license_expires && <div className="tiny muted">expires {fmtDate(p.license_expires)}</div>}{p.fda_registration && <div className="tiny muted">FDA reg. {p.fda_registration}</div>}</td>
                <td className="mono small">{p.gln ?? '—'}</td>
                <td>{p.authorization_problem ? <><span className="badge red">Not authorized</span><div className="tiny" style={{ color: 'var(--red)', maxWidth: 220 }}>{p.authorization_problem}</div></> : <><span className="badge green">Authorized</span><div className="tiny muted">verified {fmtDate(p.authorization_verified_at)}</div></>}</td>
                <td className="nowrap">
                  <button className="btn sm" onClick={() => setEdit(p)}>Edit</button>{' '}
                  <button className={`btn sm ${p.authorized ? '' : 'success'}`} onClick={() => { setAuth(p); setEvidence(''); }}>{p.authorized ? 'Revoke' : 'Authorize'}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit && (
        <EditModal
          title={edit.id ? `Edit ${edit.name}` : 'Add trading partner'}
          initial={edit}
          fields={[
            ['name', 'Name'], ['partner_type', 'Type', PARTNER_TYPES], ['address', 'Address'], ['gln', 'GLN', 'text', 'Used to match EPCIS shipments'],
            ['license_number', 'License number'], ['license_state', 'License state'], ['license_expires', 'License expires', 'date'], ['fda_registration', 'FDA registration (manufacturers)'],
            ['contact_email', 'Contact email'], ['contact_phone', 'Contact phone'], ['notes', 'Notes'],
          ]}
          onClose={() => setEdit(null)}
          onSave={async (v) => {
            const { id: _i, created_at: _c, authorized: _a, authorization_problem: _p, authorization_verified_at: _v, authorization_verified_by: _b, ...body } = clean(v);
            if (edit.id) await api(`/api/partners/${edit.id}`, { method: 'PATCH', body });
            else await post('/api/partners', body);
            setEdit(null);
            reload();
            toast(edit.id ? 'Saved. Changing license data requires re-authorization.' : 'Saved', 'success');
          }}
        />
      )}
      {auth && (
        <SignatureDialog
          title={auth.authorized ? `Revoke ${auth.name}` : `Authorize ${auth.name}`}
          meaning={auth.authorized ? 'I revoke this trading partner’s authorization' : 'I verified this trading partner’s license or registration and that it is authorized under DSCSA'}
          danger={!!auth.authorized}
          onClose={() => setAuth(null)}
          onSign={async (password) => {
            await post(`/api/partners/${auth.id}/authorize`, { authorized: !auth.authorized, password, evidence: evidence || undefined });
            setAuth(null);
            reload();
            toast(auth.authorized ? 'Authorization revoked' : 'Partner authorized', 'success');
          }}
        >
          <div className="small">License {auth.license_state} {auth.license_number ?? '—'}{auth.license_expires && `, expires ${fmtDate(auth.license_expires)}`}{auth.fda_registration && ` · FDA registration ${auth.fda_registration}`}</div>
          <Field label="How you verified it" hint="e.g. State board license lookup, FDA wholesale distributor database"><input value={evidence} onChange={(e) => setEvidence(e.target.value)} /></Field>
        </SignatureDialog>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ templates ---------------
interface SlotDraft { slot_code: string; label: string; allowed_product_ids: number[]; par_quantity: number; critical: boolean }

function Templates() {
  const { data, reload } = useData<Row[]>('/api/templates', []);
  const [open, setOpen] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  if (!data) return <Spinner />;
  return (
    <div className="stack">
      <div className="card">
        <div className="card-head"><h2>Kit templates ({data.length})</h2><button className="btn sm primary" onClick={() => setCreating(true)}>+ New template</button></div>
        <div className="table-wrap" tabIndex={0}>
          <table className="t">
            <thead><tr><th>Template</th><th>Type</th><th className="num">Slots</th><th className="num">Kits in use</th></tr></thead>
            <tbody>
              {data.map((t) => (
                <tr key={t.id} className="click" {...activate(() => setOpen(open === t.id ? null : t.id), 'button')} aria-expanded={open === t.id}>
                  <td>{t.name}<div className="tiny muted">{t.description}</div></td>
                  <td className="small">{t.kit_type}</td>
                  <td className="num">{t.slot_count}</td>
                  <td className="num">{t.kit_count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="card-body tiny muted">Templates are versioned by creating a new one, so kits already in use keep the layout they were filled against.</div>
      </div>
      {open && <TemplateView id={open} />}
      {creating && <NewTemplate onClose={() => setCreating(false)} onDone={() => { setCreating(false); reload(); }} />}
    </div>
  );
}

function TemplateView({ id }: { id: number }) {
  const { data: t } = useData<Row>(`/api/templates/${id}`, [id]);
  if (!t) return <Spinner />;
  return (
    <div className="card">
      <div className="card-head"><h2>{t.name}</h2></div>
      <div className="table-wrap" tabIndex={0}>
        <table className="t">
          <thead><tr><th>Slot</th><th>Label</th><th>Allowed products</th><th className="num">Par</th><th>Critical</th><th>Slot barcode</th></tr></thead>
          <tbody>
            {t.slots.map((s: Row) => (
              <tr key={s.id}>
                <td className="mono">{s.slot_code}</td>
                <td>{s.label}</td>
                <td className="small">{s.products.map((p: Row) => `${p.name} ${p.strength ?? ''}`).join('; ')}</td>
                <td className="num">{s.par_quantity}</td>
                <td>{s.critical ? <span className="badge red">Critical</span> : <span className="badge">No</span>}</td>
                <td className="tiny mono">{s.label_barcode}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function NewTemplate({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { data: products } = useData<Row[]>('/api/products', []);
  const toast = useToast();
  const [f, setF] = useState({ name: '', kit_type: '', description: '' });
  const [slots, setSlots] = useState<SlotDraft[]>([{ slot_code: 'A1', label: '', allowed_product_ids: [], par_quantity: 1, critical: true }]);
  const [err, setErr] = useState<string | null>(null);
  const upd = (i: number, p: Partial<SlotDraft>) => setSlots(slots.map((s, j) => (j === i ? { ...s, ...p } : s)));
  const save = async () => {
    try {
      await post('/api/templates', { ...f, slots });
      toast('Template created', 'success');
      onDone();
    } catch (e) {
      setErr((e as ApiError).message);
    }
  };
  return (
    <Modal wide title="New kit template" onClose={onClose} footer={<><Missing items={[[!f.name, 'template name'], [!slots.length, 'at least one slot'], [slots.some((s) => !s.label), 'a label for every slot'], [slots.some((s) => !s.allowed_product_ids.length), 'allowed products for every slot']]} /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!f.name || !slots.length || slots.some((s) => !s.label || !s.allowed_product_ids.length)} onClick={save}>Create</button></>}>
      <div className="form-grid">
        <Field label="Name" required><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Rapid Sequence Intubation Kit" /></Field>
        <Field label="Kit type"><input value={f.kit_type} onChange={(e) => setF({ ...f, kit_type: e.target.value })} placeholder="e.g. RSI" /></Field>
        <Field label="Description"><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      </div>
      <h3 className="small" style={{ margin: '14px 0 6px' }}>Slots</h3>
      <div className="stack">
        {slots.map((s, i) => (
          <div key={i} className="slot-editor">
            <input value={s.slot_code} onChange={(e) => upd(i, { slot_code: e.target.value.toUpperCase() })} style={{ width: 70 }} aria-label="Slot code" />
            <input value={s.label} onChange={(e) => upd(i, { label: e.target.value })} placeholder="Label, e.g. Epinephrine 1 mg/10 mL syringe" />
            <select multiple value={s.allowed_product_ids.map(String)} onChange={(e) => upd(i, { allowed_product_ids: Array.from(e.target.selectedOptions, (o) => Number(o.value)) })} aria-label="Allowed products">
              {(products ?? []).map((p) => <option key={p.id} value={p.id}>{p.name} {p.strength ?? ''}</option>)}
            </select>
            <input type="number" min={1} max={50} value={s.par_quantity} onChange={(e) => upd(i, { par_quantity: Number(e.target.value) })} style={{ width: 64 }} aria-label="Par quantity" />
            <label className="check"><input type="checkbox" checked={s.critical} onChange={(e) => upd(i, { critical: e.target.checked })} /> Critical</label>
            <button className="btn sm" onClick={() => setSlots(slots.filter((_, j) => j !== i))} title="Remove slot"><Icon name="x" size={14} /></button>
          </div>
        ))}
        <button className="btn sm" onClick={() => setSlots([...slots, { slot_code: nextCode(slots), label: '', allowed_product_ids: [], par_quantity: 1, critical: true }])}>+ Add slot</button>
      </div>
      <div className="tiny muted" style={{ marginTop: 8 }}>Hold Ctrl (or ⌘) to choose more than one allowed product (e.g. interchangeable manufacturers). After creating, print slot labels from any kit that uses the template. <Link to="/kits">Kits</Link></div>
      {err && <div className="err">{err}</div>}
    </Modal>
  );
}

function nextCode(slots: SlotDraft[]) {
  const last = slots[slots.length - 1]?.slot_code ?? 'A0';
  const m = /^([A-Z]*)(\d+)$/.exec(last);
  return m ? `${m[1]}${Number(m[2]) + 1}` : `S${slots.length + 1}`;
}
