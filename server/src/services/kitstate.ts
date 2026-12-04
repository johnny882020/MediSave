import type { Db, Row } from '../db.ts';
import { daysBetween, nowIso, todayIso } from '../lib/util.ts';

export type RiskBand = 'expired' | 'critical' | 'warning' | 'watch' | 'ok' | 'unknown';

export function riskBand(expiry: string | null | undefined, today = todayIso()): RiskBand {
  if (!expiry) return 'unknown';
  const d = daysBetween(today, expiry);
  if (d < 0) return 'expired';
  if (d <= 7) return 'critical';
  if (d <= 30) return 'warning';
  if (d <= 60) return 'watch';
  return 'ok';
}

/** Per-slot fill counts for a kit. */
export function slotCounts(db: Db, kitId: number): Row[] {
  return db.all(
    `SELECT s.id, s.slot_code, s.label, s.par_quantity, s.critical, s.allowed_product_ids, s.sort_order,
            (SELECT COUNT(*) FROM packages p WHERE p.kit_id = k.id AND p.slot_id = s.id AND p.status = 'in_kit') AS filled,
            (SELECT MIN(p.expiry) FROM packages p WHERE p.kit_id = k.id AND p.slot_id = s.id AND p.status = 'in_kit') AS earliest_expiry
       FROM kits k JOIN template_slots s ON s.template_id = k.template_id
      WHERE k.id = ? ORDER BY s.sort_order, s.slot_code`,
    kitId,
  );
}

/**
 * Recompute a kit's status and expiry from its contents and open work. Called after every change
 * that could affect a kit, so the stored status is always derived, never hand-edited.
 */
export function refreshKitStatus(db: Db, kitId: number): Row {
  const kit = db.get('SELECT * FROM kits WHERE id = ?', kitId)!;
  const expires = db.get<{ e: string | null }>("SELECT MIN(expiry) AS e FROM packages WHERE kit_id = ? AND status = 'in_kit'", kitId)?.e ?? null;
  let status: string = kit.status;
  if (kit.status !== 'retired') {
    const fill = db.get("SELECT status FROM kit_fills WHERE kit_id = ? AND status IN ('in_progress','pending_verification') ORDER BY id DESC LIMIT 1", kitId);
    const holds = db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM packages p WHERE p.kit_id = ? AND p.status = 'in_kit'
         AND (p.hold_reason IS NOT NULL OR EXISTS (SELECT 1 FROM recall_matches m WHERE m.package_id = p.id AND m.status = 'open'))`,
      kitId,
    )!.n;
    const slots = slotCounts(db, kitId);
    const short = slots.some((s) => s.filled < s.par_quantity);
    const contents = slots.reduce((a, s) => a + s.filled, 0);
    if (fill) status = fill.status;
    else if (holds > 0) status = 'action_required';
    else if (contents === 0 && !kit.last_verified_at) status = 'empty';
    else if (short || !kit.last_verified_at || (kit.opened_at && kit.opened_at > kit.last_verified_at)) status = 'needs_restock';
    else status = 'ready';
  }
  if (status !== kit.status || expires !== kit.expires_at) {
    db.run('UPDATE kits SET status = ?, expires_at = ?, updated_at = ? WHERE id = ?', status, expires, nowIso(), kitId);
  }
  return { ...kit, status, expires_at: expires };
}
