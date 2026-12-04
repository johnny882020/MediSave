import { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../auth';
import { api, post, ApiError } from '../api';
import { useData, Spinner, PageHead, Icon, Modal, SignatureDialog, useToast, ExpiryBadge, fmtDate, fmtDateTime, Missing, Field } from '../ui';
import { Scanner, beep, type ScannerHandle, type InputMethod } from '../components/Scanner';
import { SlotGrid, type Kit, type Item, type Slot } from './KitDetail';

interface Scan { id: number; ts: string; action: 'add' | 'remove' | 'reject'; slot_code: string | null; product_name: string | null; lot: string | null; expiry: string | null; result: string; message: string | null; user_name: string }
interface FillData { id: number; status: string; started_by: number; started_by_name: string; started_at: string; kit: Kit; scans: Scan[]; rejected_scans: number }
interface Preview {
  parsed: { kind: string; gtin?: string; serial?: string; lot?: string; expiry?: string; ndc10?: string; upc?: string; slotCode?: string };
  product: { id: number; name: string; strength: string | null; category: string; dscsa_covered: number } | null;
  package: { id: number; status: string; lot: string; expiry: string; serial: string | null; kit_code: string | null } | null;
}
type Feedback = { kind: 'ok' | 'bad' | 'info'; title: string; detail?: string } | null;

const REASONS: [string, string, string][] = [
  ['administered', 'Used on a patient', 'Recorded as dispensed'],
  ['expired', 'Expired / short-dated', 'Moves to quarantine'],
  ['recalled', 'Recalled', 'Quarantine; closes the recall match'],
  ['damaged', 'Damaged', 'Moves to quarantine'],
  ['exchange', 'FEFO exchange', 'Returns to pharmacy stock'],
  ['wrong_item', 'Placed by mistake', 'Returns to pharmacy stock'],
];

export default function Fill() {
  const { id } = useParams();
  const { user, sites } = useAuth();
  const toast = useToast();
  const nav = useNavigate();
  const { data: fill, error, setData } = useData<FillData>(`/api/fills/${id}`, [id]);
  const [step, setStep] = useState<'item' | 'slot'>('item');
  const [item, setItem] = useState<{ raw: string; preview: Preview } | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [needLot, setNeedLot] = useState<{ slot: string } | null>(null);
  const [lot, setLot] = useState('');
  const [expiry, setExpiry] = useState('');
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<{ item: Item; slot: Slot } | null>(null);
  const [seal, setSeal] = useState('');
  const [signing, setSigning] = useState(false);
  const scanner = useRef<ScannerHandle>(null);

  if (error) return <div className="alert red">{error}</div>;
  if (!fill) return <Spinner />;
  const kit = fill.kit;
  const site = sites.find((s) => s.id === kit.site_id);
  const total = kit.slots.reduce((a, s) => a + s.par_quantity, 0);
  const filled = kit.slots.reduce((a, s) => a + Math.min(s.filled, s.par_quantity), 0);
  const shortCritical = kit.slots.filter((s) => s.critical && s.filled < s.par_quantity);
  const changed = fill.scans.some((s) => s.action !== 'reject');
  const techCheck = site?.require_pharmacist_verification === 0 && fill.rejected_scans === 0;
  const targets = item?.preview.product ? kit.slots.filter((s) => s.allowed_product_ids.includes(item.preview.product!.id)).map((s) => s.id) : [];

  if (fill.status !== 'in_progress') {
    return (
      <>
        <PageHead title={`Fill #${fill.id} · ${kit.code}`} />
        <div className="alert blue">This fill session is {fill.status.replace('_', ' ')}. <Link to={`/kits/${kit.id}`}>Back to kit</Link></div>
      </>
    );
  }

  const reset = () => {
    setStep('item');
    setItem(null);
    setNeedLot(null);
    setLot('');
    setExpiry('');
  };
  const refresh = async () => setData(await api<FillData>(`/api/fills/${fill.id}`));

  const place = async (slotRaw: string, lotV?: string, expV?: string, method?: InputMethod) => {
    if (!item) return;
    setBusy(true);
    try {
      const r = await post<{ slot_code: string; product: string; lot: string; expiry: string; serial: string | null; days_to_expiry: number; fill: FillData }>(`/api/fills/${fill.id}/place`, {
        item: item.raw, slot: slotRaw, lot: lotV || undefined, expiry: expV || undefined, input_method: method,
      });
      beep(true);
      setFeedback({ kind: 'ok', title: `${r.product} placed in ${r.slot_code}`, detail: `Lot ${r.lot}${r.serial ? ` · SN ${r.serial}` : ''} · expires ${fmtDate(r.expiry)} (${r.days_to_expiry} days)` });
      setData(r.fill);
      reset();
    } catch (e) {
      const err = e as ApiError;
      if (err.code === 'needs_lot_expiry') {
        setNeedLot({ slot: slotRaw });
        setFeedback({ kind: 'info', title: 'Enter lot and expiry', detail: err.message });
      } else {
        beep(false);
        setFeedback({ kind: 'bad', title: 'Rejected: do not place this item', detail: err.message });
        reset();
        refresh().catch(() => {});
      }
    } finally {
      setBusy(false);
      scanner.current?.focus();
    }
  };

  const onScan = async (raw: string, method: InputMethod) => {
    if (busy) return;
    // Scans refused here never reach the server's checks; record them anyway (scan log).
    const logRefused = (message: string) => post('/api/scans', { context: step === 'item' ? 'fill_item' : 'fill_slot', raw, fill_id: fill.id, input_method: method, message }).catch(() => {});
    const isSlot = raw.toUpperCase().startsWith('MSS:');
    if (raw.toUpperCase().startsWith('MSK:')) {
      logRefused('Kit label scanned instead of ' + (step === 'item' ? 'a medication' : 'a slot label'));
      setFeedback({ kind: 'info', title: 'That is the kit label', detail: step === 'item' ? 'Scan a medication barcode.' : 'Scan the slot label inside the kit.' });
      return;
    }
    if (step === 'slot' && isSlot) return place(raw, undefined, undefined, method);
    if (step === 'item' && isSlot) {
      beep(false);
      logRefused('Slot label scanned before the medication');
      setFeedback({ kind: 'bad', title: 'Scan the medication first', detail: 'Step 1 is the item barcode, step 2 is the slot label.' });
      return;
    }
    // item scan (or a new item scanned instead of a slot: replace it)
    setBusy(true);
    try {
      const p = await post<Preview>('/api/scan/parse', { raw, context: 'fill_item', fill_id: fill.id, input_method: method });
      if (!p.product) {
        beep(false);
        setFeedback({ kind: 'bad', title: 'Unknown product', detail: p.parsed.kind === 'unknown' ? 'This barcode is not a recognised medication code.' : 'This product is not in the catalog. Receive it into inventory first.' });
        reset();
        return;
      }
      const slots = kit.slots.filter((s) => s.allowed_product_ids.includes(p.product!.id));
      setItem({ raw, preview: p });
      setStep('slot');
      setFeedback(
        slots.length
          ? { kind: 'info', title: `Now scan slot ${slots.map((s) => s.slot_code).join(' or ')}`, detail: `${p.product.name}${p.product.strength ? ' ' + p.product.strength : ''} goes in ${slots.map((s) => `${s.slot_code} (${s.label})`).join(', ')}` }
          : { kind: 'bad', title: 'This product does not belong in this kit', detail: 'Scanning a slot will be rejected and logged.' },
      );
      if (!slots.length) beep(false);
    } catch (e) {
      setFeedback({ kind: 'bad', title: 'Scan failed', detail: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const submit = async (password?: string) => {
    const r = await post<FillData>(`/api/fills/${fill.id}/submit`, { seal_number: seal || undefined, password });
    if (r.status === 'approved') toast('Tech-check passed. Kit is verified and ready.', 'success');
    else toast('Submitted. The pharmacist has been notified.', 'success');
    nav(`/kits/${kit.id}`);
  };
  const trySubmit = () => {
    if (techCheck) setSigning(true);
    else submit().catch((e: ApiError) => toast(e.message, 'error'));
  };
  const cancel = () => post(`/api/fills/${fill.id}/cancel`).then(() => nav(`/kits/${kit.id}`), (e: ApiError) => toast(e.message, 'error'));

  const pv = item?.preview;
  return (
    <>
      <div className="row" style={{ marginBottom: 6 }}><Link to={`/kits/${kit.id}`} className="small"><Icon name="back" size={14} /> {kit.code}</Link></div>
      <PageHead
        title={`Filling ${kit.code}`}
        sub={`${kit.template_name} · started by ${fill.started_by_name} ${fmtDateTime(fill.started_at)}`}
        actions={!changed && <button className="btn sm" onClick={cancel}>Cancel session</button>}
      />
      {fill.started_by !== user!.id && <div className="alert amber" style={{ marginBottom: 12 }}>This session was started by {fill.started_by_name}.</div>}

      <div className="grid two" style={{ alignItems: 'start' }}>
        <div className="stack">
          <div className="scan-panel">
            <div className="scan-steps">
              <div className={`scan-step ${step === 'item' ? 'active' : 'done'}`}><span className="n">{step === 'item' ? 1 : '✓'}</span> Scan medication</div>
              <div className={`scan-step ${step === 'slot' ? 'active' : ''}`}><span className="n">2</span> Scan slot label</div>
            </div>
            <div className="scan-body">
              <Scanner ref={scanner} onScan={onScan} disabled={busy} prompt={step === 'item' ? 'Scan the medication barcode' : 'Scan the slot label in the kit'} />
              {feedback && (
                <div className={`feedback ${feedback.kind}`} role="status">
                  <div className="icon">{feedback.kind === 'ok' ? '✓' : feedback.kind === 'bad' ? '✕' : 'ℹ'}</div>
                  <div>{feedback.title}{feedback.detail && <div className="detail">{feedback.detail}</div>}</div>
                </div>
              )}
              {needLot && (
                <div className="form-grid">
                  <Field label="Lot (as printed on the package)" required><input value={lot} onChange={(e) => setLot(e.target.value.toUpperCase())} autoFocus /></Field>
                  <Field label="Expiry date" required hint={expiry ? `Expires ${fmtDate(expiry)}` : 'Use the date printed on the package'}><input type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} /></Field>
                  <Missing items={[[!lot, 'lot'], [!expiry, 'expiry date']]} />
                  <button className="btn primary" disabled={!lot || !expiry || busy} onClick={() => place(needLot.slot, lot, expiry)} style={{ alignSelf: 'end' }}>Place item</button>
                </div>
              )}
              {pv?.product && (
                <div className="card pad" style={{ boxShadow: 'none' }}>
                  <div className="row between"><b>{pv.product.name} {pv.product.strength}</b><button className="btn ghost sm" onClick={() => { reset(); setFeedback(null); }}>Clear</button></div>
                  <div className="item-preview" style={{ marginTop: 6 }}>
                    <div><div className="k">Lot</div>{pv.parsed.lot ?? pv.package?.lot ?? '—'}</div>
                    <div><div className="k">Expiry</div>{pv.parsed.expiry ?? pv.package?.expiry ?? '—'}</div>
                    <div><div className="k">Serial</div>{pv.parsed.serial ?? '—'}</div>
                    <div><div className="k">{pv.product.dscsa_covered ? 'DSCSA' : 'Category'}</div>{pv.product.dscsa_covered ? (pv.package ? 'TI on file' : <span style={{ color: 'var(--red)' }}>No TI record</span>) : pv.product.category.toUpperCase()}</div>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="card">
            <div className="card-head"><h2>Scan log</h2><span className="tiny muted">{fill.rejected_scans} rejected</span></div>
            {fill.scans.length === 0 ? (
              <div className="card-body muted small">Nothing scanned yet.</div>
            ) : (
              <div className="table-wrap" tabIndex={0}>
                <table className="t">
                  <tbody>
                    {[...fill.scans].reverse().slice(0, 12).map((s) => (
                      <tr key={s.id}>
                        <td style={{ width: 28 }}>{s.action === 'add' ? <span style={{ color: 'var(--green)' }}>＋</span> : s.action === 'remove' ? <span style={{ color: 'var(--amber)' }}>－</span> : <span style={{ color: 'var(--red)' }}>✕</span>}</td>
                        <td className="small">
                          {s.action === 'reject' ? <span style={{ color: 'var(--red)' }}>{s.message}</span> : <>{s.product_name} · lot {s.lot}{s.action === 'remove' && <span className="muted"> ({s.result.replace('_', ' ')})</span>}</>}
                          <div className="tiny muted">{s.slot_code ? `Slot ${s.slot_code} · ` : ''}{fmtDateTime(s.ts)}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        <div className="stack">
          <div className="card">
            <div className="card-head">
              <h2>Kit contents</h2>
              <span className="pill-count">{filled}/{total}</span>
            </div>
            <div className="card-body stack">
              <div className="progress"><span style={{ width: `${total ? (filled / total) * 100 : 0}%` }} /></div>
              <SlotGrid slots={kit.slots} targets={targets} onRemove={(i, s) => setRemoving({ item: i, slot: s })} />
            </div>
          </div>
        </div>
      </div>

      <div className="sticky-actions">
        <div className="card pad row wrap" style={{ gap: 10 }}>
          <label className="field" style={{ flex: '1 1 160px' }}>Tamper seal number<input value={seal} onChange={(e) => setSeal(e.target.value.toUpperCase())} placeholder="e.g. S-104233" /></label>
          <div style={{ flex: '2 1 260px' }} className="small">
            {shortCritical.length ? (
              <span style={{ color: 'var(--amber)' }}>Still missing: {shortCritical.map((s) => `${s.slot_code} (${s.filled}/${s.par_quantity})`).join(', ')}</span>
            ) : techCheck ? (
              <span>All slots filled with zero scan exceptions. This site allows a <b>technology-assisted check</b>: you sign and the kit is ready.</span>
            ) : (
              <span>All required slots filled. A pharmacist will verify remotely{fill.rejected_scans ? ` (${fill.rejected_scans} rejected scan(s) will be shown to them)` : ''}.</span>
            )}
          </div>
          <button className="btn success lg" disabled={shortCritical.length > 0 || !changed} onClick={trySubmit}>
            <Icon name="check" /> {techCheck ? 'Sign & complete' : 'Submit for verification'}
          </button>
        </div>
      </div>

      {removing && (
        <RemoveDialog
          item={removing.item}
          slot={removing.slot}
          onClose={() => setRemoving(null)}
          onRemove={async (reason) => {
            const r = await post<FillData>(`/api/fills/${fill.id}/remove`, { package_id: removing.item.id, reason });
            setData(r);
            setRemoving(null);
            toast(`Removed lot ${removing.item.lot} from ${removing.slot.slot_code}`, 'success');
          }}
        />
      )}
      {signing && (
        <SignatureDialog
          title="Technology-assisted check"
          meaning="Technology-assisted check: every item was barcode-verified with no exceptions"
          confirmLabel="Sign & complete"
          onClose={() => setSigning(false)}
          onSign={(pw) => submit(pw)}
        >
          <p className="small" style={{ margin: 0 }}>{kit.code}: {filled}/{total} items, every one matched to its slot by two barcodes. Seal {seal || '(none)'}.</p>
        </SignatureDialog>
      )}
    </>
  );
}

function RemoveDialog({ item, slot, onClose, onRemove }: { item: Item; slot: Slot; onClose: () => void; onRemove: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState(item.recall ? 'recalled' : '');
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal
      title={`Remove from ${slot.slot_code}`}
      onClose={onClose}
      footer={<><Missing items={[[!reason, 'a reason']]} /><button className="btn" onClick={onClose}>Cancel</button><button className="btn danger" disabled={!reason} onClick={() => onRemove(reason).catch((e) => setErr(e.message))}>Remove</button></>}
    >
      <div className="small">{item.product_name} {item.strength} · lot <b>{item.lot}</b> · <ExpiryBadge date={item.expiry} /></div>
      <div className="stack" style={{ gap: 6 }}>
        {REASONS.map(([v, l, d]) => (
          <label key={v} className={`card pad row ${reason === v ? 'target' : ''}`} style={{ cursor: 'pointer', boxShadow: 'none', padding: '10px 12px', borderColor: reason === v ? 'var(--navy)' : undefined }}>
            <input type="radio" name="reason" checked={reason === v} onChange={() => setReason(v)} style={{ width: 'auto' }} />
            <div><b>{l}</b><div className="tiny muted">{d}</div></div>
          </label>
        ))}
      </div>
      {err && <div className="err">{err}</div>}
    </Modal>
  );
}
