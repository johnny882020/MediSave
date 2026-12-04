import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth, useSiteQuery } from '../auth';
import { post, ApiError } from '../api';
import { useData, Spinner, PageHead, KitStatus, ExpiryBadge, Empty, Modal, Icon, useToast, fmtDate, activate, Missing, Field } from '../ui';

export interface KitRow {
  id: number; code: string; status: string; template_name: string; kit_type: string | null; site_name: string; location: string | null;
  expires_at: string | null; expiry_band: string; days_to_expiry: number | null; open_recalls: number; last_verified_at: string | null; seal_number: string | null;
  risk: { score: number; band: string; reasons: string[] };
}

const FILTERS: [string, string][] = [
  ['', 'All'],
  ['attention', 'Needs action'],
  ['expiring', 'Expiring ≤ 30d'],
  ['pending_verification', 'Awaiting pharmacist'],
  ['ready', 'Ready'],
];

export default function Kits() {
  const q = useSiteQuery('&');
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const { can } = useAuth();
  const nav = useNavigate();
  const { data, error } = useData<KitRow[]>(`/api/kits?x=1${q}`, [q]);
  const filter = params.get('filter') ?? params.get('status') ?? '';
  if (error) return <div className="alert red">{error}</div>;
  if (!data) return <Spinner />;

  const rows = data
    .filter((k) => {
      if (filter === 'attention') return ['action_required', 'needs_restock', 'empty'].includes(k.status) || k.expiry_band === 'expired';
      if (filter === 'expiring') return ['expired', 'critical', 'warning'].includes(k.expiry_band);
      if (filter) return k.status === filter;
      return true;
    })
    .filter((k) => !search || `${k.code} ${k.location ?? ''} ${k.template_name}`.toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => b.risk.score - a.risk.score || a.code.localeCompare(b.code));

  return (
    <>
      <PageHead
        title="Emergency kits"
        sub={`${data.length} active kits · sorted by risk`}
        actions={can('kits.manage') && <button className="btn primary" onClick={() => setCreating(true)}>+ New kit</button>}
      />
      <div className="row wrap" style={{ marginBottom: 14 }}>
        <input aria-label="Search kit code, location or type" placeholder="Search kit code, location or type…" value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 320 }} />
        <div className="row wrap" style={{ gap: 6 }}>
          {FILTERS.map(([v, l]) => (
            <button key={v} className={`btn sm ${filter === v ? 'primary' : ''}`} onClick={() => setParams(v ? (['attention', 'expiring'].includes(v) ? { filter: v } : { status: v }) : {})}>{l}</button>
          ))}
        </div>
      </div>
      {rows.length === 0 ? (
        <div className="card"><Empty>No kits match.</Empty></div>
      ) : (
        <div className="grid cards">
          {rows.map((k) => (
            <div key={k.id} className="card" style={{ cursor: 'pointer' }} {...activate(() => nav(`/kits/${k.id}`))}>
              <div className="card-body stack" style={{ gap: 8 }}>
                <div className="row between">
                  <div style={{ fontWeight: 800, fontSize: '1.15rem', color: 'var(--navy)' }}>{k.code}</div>
                  <span className={`score ${k.risk.band}`} title="Risk score (0-100)">{k.risk.score}</span>
                </div>
                <div className="row wrap" style={{ gap: 6 }}>
                  <KitStatus status={k.status} expired={k.expiry_band === 'expired'} />
                  {k.expires_at && <ExpiryBadge date={k.expires_at} />}
                  {k.open_recalls > 0 && <span className="badge red">Recall ×{k.open_recalls}</span>}
                </div>
                <div className="small">{k.template_name}</div>
                <div className="tiny muted">{k.location ?? 'No location'} · {k.site_name}</div>
                <div className="tiny muted">{k.last_verified_at ? `Verified ${fmtDate(k.last_verified_at)}` : 'Never verified'}{k.seal_number ? ` · Seal ${k.seal_number}` : ''}</div>
                {k.risk.score >= 35 && <div className="tiny" style={{ color: k.risk.band === 'critical' ? 'var(--red)' : 'var(--amber)' }}>{k.risk.reasons[0]}</div>}
              </div>
            </div>
          ))}
        </div>
      )}
      {creating && <NewKit onClose={() => setCreating(false)} onCreated={(id) => nav(`/kits/${id}`)} />}
    </>
  );
}

function NewKit({ onClose, onCreated }: { onClose: () => void; onCreated: (id: number) => void }) {
  const { sites, siteId } = useAuth();
  const toast = useToast();
  const { data: templates } = useData<{ id: number; name: string; slot_count: number }[]>('/api/templates');
  const [f, setF] = useState({ site_id: siteId ?? sites[0]?.id, template_id: 0, code: '', location: '' });
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    try {
      const k = await post<{ id: number }>('/api/kits', { ...f, template_id: f.template_id || templates?.[0]?.id });
      toast(`Kit ${f.code} created`, 'success');
      onCreated(k.id);
    } catch (e) {
      setErr((e as ApiError).message);
    }
  };
  return (
    <Modal title="New kit" onClose={onClose} footer={<><Missing items={[[!f.code, 'kit code']]} /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!f.code} onClick={save}>Create kit</button></>}>
      <label className="field">Site
        <select value={f.site_id} onChange={(e) => setF({ ...f, site_id: Number(e.target.value) })}>{sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
      </label>
      <label className="field">Kit type (template)
        <select value={f.template_id || templates?.[0]?.id} onChange={(e) => setF({ ...f, template_id: Number(e.target.value) })}>
          {templates?.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.slot_count} slots)</option>)}
        </select>
      </label>
      <div className="form-grid">
        <Field label="Kit code" required><input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} placeholder="CB-003" /></Field>
        <label className="field">Location<input value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} placeholder="OR 3 crash cart" /></label>
      </div>
      {err && <div className="err">{err}</div>}
      <div className="tiny muted"><Icon name="print" size={14} /> After creating, print the kit and slot labels from the kit page.</div>
    </Modal>
  );
}

