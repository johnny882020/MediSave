/**
 * Emergency medication kits: templates, slot labels, the dual-barcode fill workflow and remote
 * pharmacist verification (AJHP 2018; One-Pager "Scan -> Verify remotely -> Stay ready").
 */
import type { Row } from '../db.ts';
import { parseBarcode } from '../lib/gs1.ts';
import { applySignature } from '../lib/security.ts';
import { HttpError, badRequest, conflict, daysBetween, nowIso, parseJson, todayIso } from '../lib/util.ts';
import { type Ctx, log, mustGet, requireSite } from './context.ts';
import { ScanError, resolveScan, PACKAGE_SELECT, type ScanOverrides } from './inventory.ts';
import { recallsBlocking } from './recalls.ts';
import { refreshKitStatus, slotCounts, riskBand } from './kitstate.ts';

export function getKit(ctx: Ctx, kitId: number): Row {
  const kit = ctx.db.get(
    `SELECT k.*, t.name AS template_name, t.kit_type, s.name AS site_name, u.full_name AS last_verified_by_name
       FROM kits k JOIN kit_templates t ON t.id = k.template_id JOIN sites s ON s.id = k.site_id
       LEFT JOIN users u ON u.id = k.last_verified_by WHERE k.id = ?`,
    kitId,
  );
  if (!kit) throw new HttpError(404, 'Kit not found');
  requireSite(ctx, kit.site_id);
  return kit;
}

export function kitDetail(ctx: Ctx, kitId: number): Row {
  const kit = getKit(ctx, kitId);
  const contents = ctx.db.all(`${PACKAGE_SELECT} WHERE p.kit_id = ? AND p.status = 'in_kit' ORDER BY s.sort_order, p.expiry`, kitId);
  const openMatches = ctx.db.all(
    `SELECT m.*, r.recall_number, r.classification, r.reason FROM recall_matches m JOIN recalls r ON r.id = m.recall_id
      WHERE m.kit_id = ? AND m.status = 'open'`,
    kitId,
  );
  const slots = slotCounts(ctx.db, kitId).map((s) => ({
    ...s,
    allowed_product_ids: parseJson<number[]>(s.allowed_product_ids, []),
    items: contents.filter((c) => c.slot_id === s.id).map((c) => ({ ...c, risk: riskBand(c.expiry), recall: openMatches.find((m) => m.package_id === c.id) ?? null })),
  }));
  const fills = ctx.db.all(
    `SELECT f.*, a.full_name AS started_by_name, b.full_name AS reviewed_by_name, sg.signer_name, sg.meaning AS signature_meaning, sg.signed_at
       FROM kit_fills f JOIN users a ON a.id = f.started_by LEFT JOIN users b ON b.id = f.reviewed_by
       LEFT JOIN signatures sg ON sg.id = f.signature_id WHERE f.kit_id = ? ORDER BY f.id DESC LIMIT 20`,
    kitId,
  );
  return {
    ...kit,
    risk: riskBand(kit.expires_at),
    days_to_expiry: kit.expires_at ? daysBetween(todayIso(), kit.expires_at) : null,
    label_barcode: `MSK:${kit.code}`,
    slots,
    open_recall_matches: openMatches,
    fills,
    active_fill: fills.find((f) => f.status === 'in_progress' || f.status === 'pending_verification') ?? null,
  };
}

// ------------------------------------------------------------------ templates & kits --------
export function createTemplate(ctx: Ctx, input: { name: string; kit_type?: string | null; description?: string | null; slots: { slot_code: string; label: string; allowed_product_ids: number[]; par_quantity?: number; critical?: boolean }[] }): Row {
  const { db } = ctx;
  if (!input.slots?.length) throw badRequest('A template needs at least one slot');
  const codes = new Set<string>();
  for (const s of input.slots) {
    if (!/^[A-Za-z0-9-]{1,12}$/.test(s.slot_code)) throw badRequest(`Invalid slot code "${s.slot_code}" (letters, digits, dash; max 12)`);
    if (codes.has(s.slot_code)) throw badRequest(`Duplicate slot code ${s.slot_code}`);
    codes.add(s.slot_code);
    if (!s.allowed_product_ids?.length) throw badRequest(`Slot ${s.slot_code} needs at least one allowed product`);
    for (const pid of s.allowed_product_ids) mustGet(db, 'products', pid, `Product ${pid}`);
  }
  const id = db.tx(() => {
    const tid = db.insert('kit_templates', { name: input.name, kit_type: input.kit_type ?? null, description: input.description ?? null, created_at: nowIso() });
    input.slots.forEach((s, i) =>
      db.insert('template_slots', {
        template_id: tid,
        slot_code: s.slot_code,
        label: s.label,
        allowed_product_ids: JSON.stringify(s.allowed_product_ids),
        par_quantity: s.par_quantity ?? 1,
        critical: s.critical === false ? 0 : 1,
        sort_order: i,
      }),
    );
    log(ctx, 'template.created', 'kit_template', tid, null, { name: input.name, slots: input.slots.length });
    return tid;
  });
  return templateDetail(ctx, id);
}

export function templateDetail(ctx: Ctx, id: number): Row {
  const t = mustGet(ctx.db, 'kit_templates', id, 'Template');
  const slots = ctx.db.all('SELECT * FROM template_slots WHERE template_id = ? ORDER BY sort_order', id).map((s) => {
    const ids = parseJson<number[]>(s.allowed_product_ids, []);
    const products = ids.length ? ctx.db.all(`SELECT id, name, strength, ndc, category FROM products WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids) : [];
    return { ...s, allowed_product_ids: ids, products, label_barcode: `MSS:${id}:${s.slot_code}` };
  });
  return { ...t, slots };
}

export function createKit(ctx: Ctx, input: { site_id: number; template_id: number; code: string; location?: string | null }): Row {
  const siteId = requireSite(ctx, input.site_id);
  mustGet(ctx.db, 'kit_templates', input.template_id, 'Template');
  if (!/^[A-Za-z0-9-]{2,24}$/.test(input.code)) throw badRequest('Kit code must be 2-24 letters, digits or dashes');
  if (ctx.db.get('SELECT id FROM kits WHERE code = ?', input.code)) throw conflict(`Kit code ${input.code} already exists`);
  const now = nowIso();
  const id = ctx.db.insert('kits', { site_id: siteId, template_id: input.template_id, code: input.code, location: input.location ?? null, status: 'empty', created_at: now, updated_at: now });
  log(ctx, 'kit.created', 'kit', id, siteId, { code: input.code, template_id: input.template_id, location: input.location });
  return kitDetail(ctx, id);
}

/** Record that a kit was opened/used (e.g. during a code). It must be restocked and re-verified. */
export function markKitOpened(ctx: Ctx, kitId: number, note?: string | null): Row {
  const kit = getKit(ctx, kitId);
  ctx.db.run('UPDATE kits SET opened_at = ?, updated_at = ? WHERE id = ?', nowIso(), nowIso(), kitId);
  log(ctx, 'kit.opened', 'kit', kitId, kit.site_id, { note });
  refreshKitStatus(ctx.db, kitId);
  return kitDetail(ctx, kitId);
}

// ------------------------------------------------------------------ fill workflow -----------
function getFill(ctx: Ctx, fillId: number): { fill: Row; kit: Row } {
  const fill = mustGet(ctx.db, 'kit_fills', fillId, 'Fill session');
  const kit = getKit(ctx, fill.kit_id);
  return { fill, kit };
}

export function startFill(ctx: Ctx, kitId: number): Row {
  const kit = getKit(ctx, kitId);
  if (kit.status === 'retired') throw badRequest('Kit is retired');
  const open = ctx.db.get("SELECT * FROM kit_fills WHERE kit_id = ? AND status IN ('in_progress','pending_verification')", kitId);
  if (open) {
    if (open.status === 'in_progress') return fillDetail(ctx, open.id);
    throw conflict('This kit is awaiting pharmacist verification');
  }
  const id = ctx.db.insert('kit_fills', { kit_id: kitId, status: 'in_progress', started_by: ctx.user.id, started_at: nowIso() });
  log(ctx, 'kit.fill_started', 'kit', kitId, kit.site_id, { fill_id: id });
  refreshKitStatus(ctx.db, kitId);
  return fillDetail(ctx, id);
}

export function fillDetail(ctx: Ctx, fillId: number): Row {
  const { fill } = getFill(ctx, fillId);
  const scans = ctx.db.all(
    `SELECT fs.*, u.full_name AS user_name, s.slot_code, pr.name AS product_name, p.lot, p.expiry, p.serial
       FROM fill_scans fs JOIN users u ON u.id = fs.user_id LEFT JOIN template_slots s ON s.id = fs.slot_id
       LEFT JOIN packages p ON p.id = fs.package_id LEFT JOIN products pr ON pr.id = p.product_id
      WHERE fs.fill_id = ? ORDER BY fs.id`,
    fillId,
  );
  return {
    ...fill,
    kit: kitDetail(ctx, fill.kit_id),
    scans,
    rejected_scans: scans.filter((s) => s.action === 'reject').length,
    started_by_name: ctx.db.get('SELECT full_name FROM users WHERE id = ?', fill.started_by)?.full_name,
  };
}

function rejectScan(ctx: Ctx, fillId: number, raw: string, code: string, message: string, slotId: number | null = null, packageId: number | null = null): never {
  ctx.db.insert('fill_scans', { fill_id: fillId, ts: nowIso(), user_id: ctx.user.id, action: 'reject', slot_id: slotId, package_id: packageId, raw: raw.slice(0, 200), result: code, message });
  throw new ScanError(code, message);
}

/**
 * Dual-barcode placement: the item barcode identifies the package; the slot (location) label
 * proves where it was put. Every check below must pass, otherwise the scan is rejected and logged
 * (rejected scans feed the data-entry error-rate report).
 */
export function placeItem(ctx: Ctx, fillId: number, input: { item: string; slot: string } & ScanOverrides): Row {
  const { db } = ctx;
  const { fill, kit } = getFill(ctx, fillId);
  if (fill.status !== 'in_progress') throw badRequest('This fill session is not open for scanning');
  if (fill.started_by !== ctx.user.id && ctx.user.role !== 'pharmacist') throw new HttpError(403, 'Only the person who started this fill can scan into it');
  const site = db.get('SELECT * FROM sites WHERE id = ?', kit.site_id)!;

  const slotScan = parseBarcode(input.slot ?? '');
  if (slotScan.kind !== 'slot_label') rejectScan(ctx, fillId, input.slot ?? '', 'not_a_slot_label', 'Second scan must be the slot (location) label in the kit');
  if (slotScan.templateId !== kit.template_id) rejectScan(ctx, fillId, input.slot, 'wrong_kit_type', 'That slot label belongs to a different kit type');
  const slot = db.get('SELECT * FROM template_slots WHERE template_id = ? AND slot_code = ?', kit.template_id, slotScan.slotCode);
  if (!slot) rejectScan(ctx, fillId, input.slot, 'unknown_slot', `Slot ${slotScan.slotCode} does not exist in this kit`);

  let resolved;
  try {
    resolved = db.tx(() => resolveScan(ctx, kit.site_id, input.item, input));
  } catch (e) {
    if (e instanceof ScanError) {
      const d = e.details as { code: string };
      if (d.code === 'needs_lot_expiry') throw e; // UI prompt, not an error
      rejectScan(ctx, fillId, input.item, d.code, e.message, slot.id);
    }
    throw e;
  }
  const { pkg, product } = resolved;
  const allowed = parseJson<number[]>(slot.allowed_product_ids, []);
  if (!allowed.includes(product.id)) rejectScan(ctx, fillId, input.item, 'wrong_slot', `${product.name} does not belong in slot ${slot.slot_code} (${slot.label})`, slot.id, pkg.id);
  if (pkg.status === 'in_kit') rejectScan(ctx, fillId, input.item, 'already_in_kit', pkg.kit_id === kit.id ? 'This package is already in this kit' : 'This package is recorded in another kit', slot.id, pkg.id);
  if (pkg.status !== 'in_stock') rejectScan(ctx, fillId, input.item, 'unavailable', `Package status is "${pkg.status}"; it cannot be placed`, slot.id, pkg.id);
  if (pkg.hold_reason) rejectScan(ctx, fillId, input.item, 'on_hold', `Package is on hold (${pkg.hold_reason})`, slot.id, pkg.id);
  const days = daysBetween(todayIso(), pkg.expiry);
  if (days < 0) rejectScan(ctx, fillId, input.item, 'expired', `EXPIRED on ${pkg.expiry}`, slot.id, pkg.id);
  if (days < site.min_days_to_expiry) rejectScan(ctx, fillId, input.item, 'expires_too_soon', `Expires ${pkg.expiry} (${days} days). Site policy requires at least ${site.min_days_to_expiry} days.`, slot.id, pkg.id);
  const recalls = recallsBlocking(db, pkg);
  if (recalls.length) rejectScan(ctx, fillId, input.item, 'recalled', `RECALLED: ${recalls[0].recall_number} (${recalls[0].classification ?? 'class n/a'}) - ${String(recalls[0].reason ?? '').slice(0, 140)}`, slot.id, pkg.id);
  const filled = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM packages WHERE kit_id = ? AND slot_id = ? AND status = 'in_kit'", kit.id, slot.id)!.n;
  if (filled >= slot.par_quantity) rejectScan(ctx, fillId, input.item, 'slot_full', `Slot ${slot.slot_code} already has ${filled}/${slot.par_quantity}`, slot.id, pkg.id);

  db.tx(() => {
    db.run("UPDATE packages SET status = 'in_kit', kit_id = ?, slot_id = ?, storage_location = ?, updated_at = ? WHERE id = ?", kit.id, slot.id, `Kit ${kit.code}`, nowIso(), pkg.id);
    db.insert('fill_scans', { fill_id: fillId, ts: nowIso(), user_id: ctx.user.id, action: 'add', slot_id: slot.id, package_id: pkg.id, raw: input.item.slice(0, 200), result: 'ok', message: null });
    log(ctx, 'kit.item_added', 'kit', kit.id, kit.site_id, { fill_id: fillId, slot: slot.slot_code, package_id: pkg.id, product: product.name, lot: pkg.lot, expiry: pkg.expiry, serial: pkg.serial });
    refreshKitStatus(db, kit.id);
  });
  return { ok: true, slot_code: slot.slot_code, product: product.name, lot: pkg.lot, expiry: pkg.expiry, serial: pkg.serial, days_to_expiry: days, fill: fillDetail(ctx, fillId) };
}

export const REMOVAL_REASONS = {
  administered: { status: 'dispensed', hold: null },
  expired: { status: 'quarantined', hold: 'expired' },
  damaged: { status: 'quarantined', hold: 'damaged' },
  recalled: { status: 'quarantined', hold: 'recall' },
  wrong_item: { status: 'in_stock', hold: null },
  exchange: { status: 'in_stock', hold: null },
} as const;
export type RemovalReason = keyof typeof REMOVAL_REASONS;

export function removeItem(ctx: Ctx, fillId: number, packageId: number, reason: RemovalReason): Row {
  const { db } = ctx;
  const { fill, kit } = getFill(ctx, fillId);
  if (fill.status !== 'in_progress') throw badRequest('This fill session is not open');
  const r = REMOVAL_REASONS[reason];
  if (!r) throw badRequest(`reason must be one of ${Object.keys(REMOVAL_REASONS).join(', ')}`);
  const pkg = db.get("SELECT * FROM packages WHERE id = ? AND kit_id = ? AND status = 'in_kit'", packageId, kit.id);
  if (!pkg) throw badRequest('That package is not in this kit');
  db.tx(() => {
    db.run(
      'UPDATE packages SET status = ?, hold_reason = COALESCE(?, hold_reason), kit_id = NULL, slot_id = NULL, storage_location = ?, updated_at = ? WHERE id = ?',
      r.status, r.hold, r.status === 'in_stock' ? 'Pharmacy stock' : r.status === 'quarantined' ? 'Quarantine' : null, nowIso(), packageId,
    );
    db.insert('fill_scans', { fill_id: fillId, ts: nowIso(), user_id: ctx.user.id, action: 'remove', slot_id: pkg.slot_id, package_id: packageId, raw: null, result: reason, message: null });
    if (reason === 'recalled') db.run("UPDATE recall_matches SET status = 'removed', resolved_by = ?, resolved_at = ?, resolution_note = 'Removed from kit during restock' WHERE package_id = ? AND status = 'open'", ctx.user.id, nowIso(), packageId);
    log(ctx, 'kit.item_removed', 'kit', kit.id, kit.site_id, { fill_id: fillId, package_id: packageId, reason, lot: pkg.lot, expiry: pkg.expiry });
    refreshKitStatus(db, kit.id);
  });
  return fillDetail(ctx, fillId);
}

function kitSnapshot(ctx: Ctx, kitId: number): Row {
  const d = kitDetail(ctx, kitId);
  return {
    kit: d.code,
    template: d.template_name,
    slots: d.slots.map((s: Row) => ({ slot: s.slot_code, par: s.par_quantity, items: s.items.map((i: Row) => ({ package_id: i.id, gtin: i.gtin, serial: i.serial, lot: i.lot, expiry: i.expiry })) })),
  };
}

/** Submit the fill for verification. With tech-check enabled and zero exceptions it self-verifies. */
export function submitFill(ctx: Ctx, fillId: number, input: { seal_number?: string | null; notes?: string | null; password?: string }): Row {
  const { db } = ctx;
  const { fill, kit } = getFill(ctx, fillId);
  if (fill.status !== 'in_progress') throw badRequest('This fill session is not open');
  const short = slotCounts(db, kit.id).filter((s) => s.critical && s.filled < s.par_quantity);
  if (short.length) throw new HttpError(422, `Kit is incomplete: ${short.map((s) => `${s.slot_code} ${s.filled}/${s.par_quantity}`).join(', ')}`, { code: 'incomplete', slots: short });
  const site = db.get('SELECT * FROM sites WHERE id = ?', kit.site_id)!;
  const rejects = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM fill_scans WHERE fill_id = ? AND action = 'reject'", fillId)!.n;
  const now = nowIso();
  db.update('kit_fills', fillId, { status: 'pending_verification', submitted_at: now, seal_number: input.seal_number ?? null, notes: input.notes ?? null });
  log(ctx, 'kit.fill_submitted', 'kit', kit.id, kit.site_id, { fill_id: fillId, seal_number: input.seal_number, rejected_scans: rejects });

  if (!site.require_pharmacist_verification && rejects === 0 && input.password) {
    const sig = applySignature(db, ctx.user, input.password, 'tech_check', 'kit_fill', fillId, kitSnapshot(ctx, kit.id), ctx.ip);
    finalizeApproval(ctx, fillId, kit, sig.id, true);
  } else {
    refreshKitStatus(db, kit.id);
  }
  return fillDetail(ctx, fillId);
}

function finalizeApproval(ctx: Ctx, fillId: number, kit: Row, signatureId: number, auto: boolean) {
  const { db } = ctx;
  const now = nowIso();
  db.tx(() => {
    db.update('kit_fills', fillId, { status: 'approved', reviewed_by: ctx.user.id, reviewed_at: now, signature_id: signatureId, auto_verified: auto ? 1 : 0 });
    const fill = db.get('SELECT * FROM kit_fills WHERE id = ?', fillId)!;
    db.run('UPDATE kits SET last_verified_at = ?, last_verified_by = ?, seal_number = COALESCE(?, seal_number), updated_at = ? WHERE id = ?', now, ctx.user.id, fill.seal_number, now, kit.id);
    db.run("UPDATE packages SET verification_status = 'pharmacist_verified', verified_at = ? WHERE kit_id = ? AND status = 'in_kit'", now, kit.id);
    log(ctx, auto ? 'kit.tech_check_verified' : 'kit.verified', 'kit', kit.id, kit.site_id, { fill_id: fillId, signature_id: signatureId });
    refreshKitStatus(db, kit.id);
  });
}

export function pendingVerifications(ctx: Ctx): Row[] {
  const sites = ctx.user.site_ids;
  if (!sites.length) return [];
  return ctx.db.all(
    `SELECT f.*, k.code AS kit_code, k.location, k.site_id, s.name AS site_name, t.name AS template_name, u.full_name AS started_by_name,
            (SELECT COUNT(*) FROM fill_scans x WHERE x.fill_id = f.id AND x.action = 'reject') AS rejected_scans,
            (SELECT COUNT(*) FROM fill_scans x WHERE x.fill_id = f.id AND x.action = 'add') AS items_added
       FROM kit_fills f JOIN kits k ON k.id = f.kit_id JOIN sites s ON s.id = k.site_id JOIN kit_templates t ON t.id = k.template_id
       JOIN users u ON u.id = f.started_by
      WHERE f.status = 'pending_verification' AND k.site_id IN (${sites.map(() => '?').join(',')}) ORDER BY f.submitted_at`,
    ...sites,
  );
}

export function openReview(ctx: Ctx, fillId: number): Row {
  const { fill, kit } = getFill(ctx, fillId);
  if (fill.status === 'pending_verification' && !fill.review_started_at) {
    ctx.db.update('kit_fills', fillId, { review_started_at: nowIso() });
    log(ctx, 'kit.review_opened', 'kit', kit.id, kit.site_id, { fill_id: fillId });
  }
  return fillDetail(ctx, fillId);
}

export function verifyFill(ctx: Ctx, fillId: number, input: { decision: 'approve' | 'reject'; password: string; reason?: string | null }): Row {
  const { db } = ctx;
  const { fill, kit } = getFill(ctx, fillId);
  if (fill.status !== 'pending_verification') throw badRequest('This fill is not awaiting verification');
  if (fill.started_by === ctx.user.id) throw new HttpError(403, 'Independent check required: you cannot verify a kit you filled');
  if (!fill.review_started_at) db.update('kit_fills', fillId, { review_started_at: nowIso() });
  if (input.decision === 'approve') {
    const sig = applySignature(db, ctx.user, input.password, 'kit_verification', 'kit_fill', fillId, kitSnapshot(ctx, kit.id), ctx.ip);
    finalizeApproval(ctx, fillId, kit, sig.id, false);
  } else if (input.decision === 'reject') {
    if (!input.reason?.trim()) throw badRequest('A reason is required to reject');
    const sig = applySignature(db, ctx.user, input.password, 'kit_rejection', 'kit_fill', fillId, { ...kitSnapshot(ctx, kit.id), reason: input.reason }, ctx.ip);
    db.update('kit_fills', fillId, { status: 'rejected', reviewed_by: ctx.user.id, reviewed_at: nowIso(), rejection_reason: input.reason, signature_id: sig.id });
    log(ctx, 'kit.verification_rejected', 'kit', kit.id, kit.site_id, { fill_id: fillId, reason: input.reason });
    refreshKitStatus(db, kit.id);
  } else throw badRequest('decision must be approve or reject');
  return fillDetail(ctx, fillId);
}

export function cancelFill(ctx: Ctx, fillId: number): Row {
  const { fill, kit } = getFill(ctx, fillId);
  if (fill.status !== 'in_progress') throw badRequest('Only an open fill can be cancelled');
  const added = ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM fill_scans WHERE fill_id = ? AND action IN ('add','remove')", fillId)!.n;
  if (added) throw badRequest('Items were already changed in this session; submit it for verification instead');
  ctx.db.update('kit_fills', fillId, { status: 'cancelled' });
  log(ctx, 'kit.fill_cancelled', 'kit', kit.id, kit.site_id, { fill_id: fillId });
  refreshKitStatus(ctx.db, kit.id);
  return kitDetail(ctx, kit.id);
}
