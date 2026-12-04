import { Link, useParams } from 'react-router-dom';
import { useData, Spinner, PageHead, Icon } from '../ui';
import { Barcode } from '../components/Barcode';
import type { Kit } from './KitDetail';

interface Template { id: number; name: string; slots: { id: number; slot_code: string; label: string; par_quantity: number; label_barcode: string; products: { name: string; strength: string | null }[] }[] }

/**
 * Location labels (AJHP 2018 dual-barcode method): one kit label plus one label per slot.
 * The slot label is what proves *where* an item was placed during a fill.
 */
export default function KitLabels() {
  const { id } = useParams();
  const { data: k } = useData<Kit>(`/api/kits/${id}`, [id]);
  const { data: t } = useData<Template>(k ? `/api/templates/${k.template_id}` : null, [k?.template_id]);
  if (!k || !t) return <Spinner />;
  return (
    <>
      <div className="row no-print" style={{ marginBottom: 6 }}><Link to={`/kits/${k.id}`} className="small"><Icon name="back" size={14} /> {k.code}</Link></div>
      <PageHead
        title={`Labels · ${k.code}`}
        sub="Stick the kit label on the outside and each slot label in its compartment. Slot labels are the same for every kit of this type."
        actions={<button className="btn primary no-print" onClick={() => window.print()}><Icon name="print" /> Print</button>}
      />
      <h3 style={{ margin: '4px 0 8px' }}>Kit label</h3>
      <div className="labels" style={{ marginBottom: 18 }}>
        <div className="label-card">
          <Barcode text={k.label_barcode} />
          <div>
            <div className="lc">{k.code}</div>
            <div className="small">{t.name}</div>
            <div className="tiny muted">{k.location ?? ''}</div>
          </div>
        </div>
      </div>
      <h3 style={{ margin: '4px 0 8px' }}>Slot labels · {t.name}</h3>
      <div className="labels">
        {t.slots.map((s) => (
          <div className="label-card" key={s.id}>
            <Barcode text={s.label_barcode} />
            <div style={{ minWidth: 0 }}>
              <div className="lc">{s.slot_code}</div>
              <div className="small" style={{ fontWeight: 600 }}>{s.label}</div>
              <div className="tiny muted">Par {s.par_quantity} · {s.products.map((p) => `${p.name}${p.strength ? ' ' + p.strength : ''}`).join(' / ')}</div>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
