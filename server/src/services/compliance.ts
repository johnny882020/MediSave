/**
 * DSCSA compliance workflows for a dispenser:
 *  - product verification at the package level          §582(g)(1)(C), §582(d)(4)(A)
 *  - suspect / illegitimate product investigations       §582(d)(4)(A)-(B); FDA Form 3911 within 24 h
 *  - responding to FDA / State / trading-partner requests §582(g)(1)(D)-(E), §582(d)(1)(C)
 *  - recall-match resolution, disposal, adverse events (MedWatch)
 */
import type { Row } from '../db.ts';
import { parseBarcode, gtinFromNdc10 } from '../lib/gs1.ts';
import { applySignature } from '../lib/security.ts';
import { buildEpcisDocument, type ExportEvent } from '../lib/epcis.ts';
import { HttpError, addBusinessDays, badRequest, canonicalJson, daysBetween, nowIso, parseJson, sha256, todayIso } from '../lib/util.ts';
import { type Ctx, log, mustGet, requireSite } from './context.ts';
import { PACKAGE_SELECT, findProduct, partnerAuthorizationProblem } from './inventory.ts';
import { recallsBlocking } from './recalls.ts';
import { refreshKitStatus } from './kitstate.ts';

// ------------------------------------------------------------------ verification ------------
export interface VerifyInput {
  site_id: number;
  raw?: string;
  gtin?: string;
  serial?: string;
  lot?: string;
  expiry?: string;
}

/** Optional connection to a Verification Router Service (manufacturer response). */
async function verifyWithVrs(gtin: string, serial: string, lot: string | null, expiry: string | null): Promise<{ configured: boolean; verified?: boolean; detail?: string }> {
  const url = process.env.VRS_ENDPOINT;
  if (!url) return { configured: false };
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(process.env.VRS_TOKEN ? { authorization: `Bearer ${process.env.VRS_TOKEN}` } : {}) },
      body: JSON.stringify({ gtin, serialNumber: serial, lotNumber: lot, expirationDate: expiry, requestReason: 'Suspect product' }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json()) as { verified?: boolean; verificationFailureReason?: string };
    return { configured: true, verified: body.verified === true, detail: body.verificationFailureReason };
  } catch (e) {
    return { configured: true, detail: `VRS unavailable: ${(e as Error).message}` };
  }
}

export async function verifyProduct(ctx: Ctx, input: VerifyInput): Promise<Row> {
  const { db } = ctx;
  const siteId = requireSite(ctx, input.site_id);
  let { gtin, serial, lot, expiry } = input;
  let warnings: string[] = [];
  if (input.raw) {
    const p = parseBarcode(input.raw);
    gtin = p.gtin ?? (p.ndc10 ? gtinFromNdc10(p.ndc10) : undefined);
    serial = p.serial ?? serial;
    lot = p.lot ?? lot;
    expiry = p.expiry ?? expiry;
    warnings = p.warnings;
  }
  if (!gtin) throw badRequest('A product identifier (GTIN/NDC) is required');
  const checks: { check: string; ok: boolean; detail?: string }[] = [];
  const add = (check: string, ok: boolean, detail?: string) => checks.push({ check, ok, detail });

  add('Barcode / GTIN format valid', !warnings.some((w) => /check digit|Invalid/.test(w)), warnings.join('; ') || undefined);
  const product = findProduct(ctx, { gtin, ndc10: gtin.slice(1, 3) === '03' ? gtin.slice(3, 13) : null });
  add('Product is in the catalog', !!product, product ? `${product.name} ${product.strength ?? ''}` : 'Unknown GTIN/NDC');
  add('Complete product identifier (GTIN, serial, lot, expiry)', !!(gtin && serial && lot && expiry), !serial ? 'No serial number (not serialized)' : undefined);
  let pkg: Row | undefined;
  if (serial) pkg = db.get('SELECT * FROM packages WHERE gtin = ? AND serial = ?', gtin, serial);
  else if (lot) pkg = db.get('SELECT * FROM packages WHERE site_id = ? AND gtin = ? AND lot = ? ORDER BY id LIMIT 1', siteId, gtin, lot);
  add('Received with transaction information (TI/TS on file)', !!pkg?.transaction_id, pkg ? undefined : 'No receiving record for this identifier');
  if (pkg?.transaction_id) {
    const tx = db.get('SELECT t.*, tp.name AS partner_name, tp.authorized, tp.license_expires FROM transactions t LEFT JOIN trading_partners tp ON tp.id = t.partner_id WHERE t.id = ?', pkg.transaction_id)!;
    add('Transaction statement affirmed', !!tx.ts_affirmed);
    const problem = tx.partner_name ? partnerAuthorizationProblem({ name: tx.partner_name, authorized: tx.authorized, license_expires: tx.license_expires }) : 'No trading partner';
    add('Seller is an authorized trading partner', !problem, problem ?? tx.partner_name);
  }
  if (pkg) {
    add('Lot matches transaction record', !lot || !pkg.lot || pkg.lot === lot, `Recorded lot ${pkg.lot}`);
    add('Expiry matches transaction record', !expiry || !pkg.expiry || pkg.expiry === expiry, `Recorded expiry ${pkg.expiry}`);
    add('Package is at this site', pkg.site_id === siteId);
    add('Package not dispensed / destroyed / returned', !['dispensed', 'destroyed', 'returned', 'transferred'].includes(pkg.status), `Status: ${pkg.status}`);
  }
  const exp = expiry ?? pkg?.expiry;
  add('Not expired', !exp || daysBetween(todayIso(), exp) >= 0, exp ? `Expires ${exp}` : undefined);
  const recalls = recallsBlocking(db, { gtin, ndc10: product?.ndc10 ?? null, lot: lot ?? pkg?.lot ?? null });
  add('Not subject to an open recall', !recalls.length, recalls.map((r) => r.recall_number).join(', ') || undefined);
  if (serial) {
    const vrs = await verifyWithVrs(gtin, serial, lot ?? null, expiry ?? null);
    if (vrs.configured) add('Manufacturer verification (VRS)', vrs.verified === true, vrs.detail);
  }

  const failed = checks.filter((c) => !c.ok);
  // Missing serial alone (e.g. supplements) is informational, not a failure.
  const hardFailures = failed.filter((c) => !c.check.startsWith('Complete product identifier') || !!product?.dscsa_covered);
  const result = hardFailures.length ? 'not_verified' : 'verified';
  const id = db.insert('verifications', {
    site_id: siteId,
    package_id: pkg?.id ?? null,
    gtin, serial: serial ?? null, lot: lot ?? null, expiry: expiry ?? null,
    result,
    reasons: JSON.stringify(hardFailures.map((c) => c.check + (c.detail ? `: ${c.detail}` : ''))),
    responder: process.env.VRS_ENDPOINT ? 'local+vrs' : 'local',
    requested_by: ctx.user.id,
    requested_at: nowIso(),
  });
  if (pkg) db.run('UPDATE packages SET verification_status = ?, verified_at = ? WHERE id = ?', result, nowIso(), pkg.id);
  log(ctx, 'dscsa.verification', 'verification', id, siteId, { gtin, serial, lot, result, failures: hardFailures.map((c) => c.check) });
  return {
    id,
    result,
    suspect: result === 'not_verified' && !!product?.dscsa_covered,
    product: product ?? null,
    package: pkg ? db.get(`${PACKAGE_SELECT} WHERE p.id = ?`, pkg.id) : null,
    identifiers: { gtin, serial, lot, expiry },
    checks,
  };
}

// ------------------------------------------------------------------ investigations ----------
export const ILLEGITIMATE_TYPES = ['counterfeit', 'diverted', 'stolen', 'intentional_adulteration', 'unfit_for_distribution', 'fraudulent_transaction'] as const;

export function openInvestigation(ctx: Ctx, input: { site_id: number; package_id?: number | null; gtin?: string; serial?: string; lot?: string; expiry?: string; quantity?: number; source: string; reason: string }): Row {
  const { db } = ctx;
  const siteId = requireSite(ctx, input.site_id);
  if (!input.reason?.trim()) throw badRequest('reason is required');
  const pkg = input.package_id ? mustGet(db, 'packages', input.package_id, 'Package') : undefined;
  if (pkg && pkg.site_id !== siteId) throw badRequest('Package belongs to another site');
  const now = nowIso();
  const id = db.tx(() => {
    const iid = db.insert('investigations', {
      site_id: siteId,
      package_id: pkg?.id ?? null,
      // Unknown units (not in inventory) are still identified from the catalog by GTIN for Form 3911.
      product_id: pkg?.product_id ?? (input.gtin ? db.get<{ id: number }>('SELECT id FROM products WHERE gtin = ?', input.gtin)?.id ?? null : null),
      gtin: pkg?.gtin ?? input.gtin ?? null,
      serial: pkg?.serial ?? input.serial ?? null,
      lot: pkg?.lot ?? input.lot ?? null,
      expiry: pkg?.expiry ?? input.expiry ?? null,
      quantity: input.quantity ?? 1,
      source: input.source,
      reason: input.reason,
      status: 'suspect',
      opened_by: ctx.user.id,
      opened_at: now,
    });
    if (pkg) {
      // Quarantine: physically segregate and block from use while investigating (§582(d)(4)(A)(i)).
      db.run("UPDATE packages SET status = 'quarantined', hold_reason = 'suspect', kit_id = NULL, slot_id = NULL, storage_location = 'Quarantine', updated_at = ? WHERE id = ?", now, pkg.id);
      if (pkg.kit_id) refreshKitStatus(db, pkg.kit_id);
    }
    log(ctx, 'dscsa.investigation_opened', 'investigation', iid, siteId, { package_id: pkg?.id, reason: input.reason, source: input.source, quarantined_from_kit: pkg?.kit_id ?? null });
    return iid;
  });
  return investigationDetail(ctx, id);
}

export function investigationDetail(ctx: Ctx, id: number): Row {
  const inv = ctx.db.get(
    `SELECT i.*, pr.name AS product_name, pr.strength, pr.dosage_form, pr.ndc, pr.manufacturer, s.name AS site_name, s.address AS site_address,
            s.city AS site_city, s.state AS site_state, s.zip AS site_zip, s.phone AS site_phone,
            a.full_name AS opened_by_name, b.full_name AS determination_by_name
       FROM investigations i LEFT JOIN products pr ON pr.id = i.product_id JOIN sites s ON s.id = i.site_id
       JOIN users a ON a.id = i.opened_by LEFT JOIN users b ON b.id = i.determination_by WHERE i.id = ?`,
    id,
  );
  if (!inv) throw new HttpError(404, 'Investigation not found');
  requireSite(ctx, inv.site_id);
  const hoursLeft = inv.fda_notification_due && !inv.fda_notified_at ? (Date.parse(inv.fda_notification_due) - Date.parse(nowIso())) / 3600_000 : null;
  return { ...inv, fda_hours_remaining: hoursLeft === null ? null : Math.round(hoursLeft * 10) / 10, form_3911: form3911(inv) };
}

/** Data for FDA Form 3911 (Drug Notification). The form itself is submitted through the FDA portal. */
function form3911(inv: Row): Row | null {
  if (inv.status !== 'illegitimate' && inv.status !== 'closed') return null;
  return {
    notification_type: 'Illegitimate product',
    date_of_notification: inv.fda_notified_at ?? null,
    company_name: inv.site_name,
    company_address: [inv.site_address, inv.site_city, inv.site_state, inv.site_zip].filter(Boolean).join(', '),
    company_category: 'Dispenser',
    contact_phone: inv.site_phone,
    product_name: inv.product_name,
    ndc: inv.ndc,
    strength: inv.strength,
    dosage_form: inv.dosage_form,
    serial_number: inv.serial,
    lot_number: inv.lot,
    expiration_date: inv.expiry,
    quantity: inv.quantity,
    classification_of_notification: inv.illegitimate_type,
    description: inv.determination_note ?? inv.reason,
    determination_date: inv.determination_at,
  };
}

export function decideInvestigation(ctx: Ctx, id: number, input: { decision: 'cleared' | 'illegitimate'; note: string; illegitimate_type?: string; password: string }): Row {
  const { db } = ctx;
  const inv = investigationDetail(ctx, id);
  if (inv.status !== 'suspect') throw badRequest('This investigation already has a determination');
  if (!input.note?.trim()) throw badRequest('A note describing the determination is required');
  if (input.decision === 'illegitimate' && !ILLEGITIMATE_TYPES.includes(input.illegitimate_type as never)) throw badRequest(`illegitimate_type must be one of ${ILLEGITIMATE_TYPES.join(', ')}`);
  const sig = applySignature(db, ctx.user, input.password, 'investigation_determination', 'investigation', id, { id, decision: input.decision, note: input.note, gtin: inv.gtin, serial: inv.serial, lot: inv.lot }, ctx.ip);
  const now = nowIso();
  db.tx(() => {
    if (input.decision === 'cleared') {
      db.update('investigations', id, { status: 'cleared', determination_by: ctx.user.id, determination_at: now, determination_note: input.note, closed_at: now });
      if (inv.package_id) db.run("UPDATE packages SET status = 'in_stock', hold_reason = NULL, storage_location = 'Pharmacy stock', updated_at = ? WHERE id = ? AND hold_reason = 'suspect'", now, inv.package_id);
    } else {
      // Notify FDA (Form 3911) and immediate trading partners within 24 hours of the determination (§582(d)(4)(B)(ii)).
      db.update('investigations', id, {
        status: 'illegitimate',
        determination_by: ctx.user.id,
        determination_at: now,
        determination_note: input.note,
        illegitimate_type: input.illegitimate_type,
        fda_notification_due: new Date(Date.parse(now) + 24 * 3600_000).toISOString(),
      });
      if (inv.package_id) db.run("UPDATE packages SET hold_reason = 'illegitimate', updated_at = ? WHERE id = ?", now, inv.package_id);
    }
    log(ctx, 'dscsa.investigation_determined', 'investigation', id, inv.site_id, { decision: input.decision, illegitimate_type: input.illegitimate_type, signature_id: sig.id });
  });
  return investigationDetail(ctx, id);
}

export function updateIllegitimate(ctx: Ctx, id: number, input: { fda_notified?: boolean; fda_incident_number?: string; partners_notified?: boolean; disposition?: string; close?: boolean }): Row {
  const { db } = ctx;
  const inv = investigationDetail(ctx, id);
  if (inv.status !== 'illegitimate') throw badRequest('Only an illegitimate-product investigation can be updated');
  const now = nowIso();
  const patch: Row = {};
  if (input.fda_notified && !inv.fda_notified_at) patch.fda_notified_at = now;
  if (input.fda_incident_number) patch.fda_incident_number = input.fda_incident_number;
  if (input.partners_notified && !inv.partners_notified_at) patch.partners_notified_at = now;
  if (input.disposition) patch.disposition = input.disposition;
  if (input.close) {
    if (!(inv.fda_notified_at || patch.fda_notified_at) || !(inv.partners_notified_at || patch.partners_notified_at) || !(inv.disposition || patch.disposition)) {
      throw badRequest('Record FDA notification, trading-partner notification and disposition before closing');
    }
    patch.status = 'closed';
    patch.closed_at = now;
    if (inv.package_id && /destroy/i.test(String(patch.disposition ?? inv.disposition))) db.run("UPDATE packages SET status = 'destroyed', updated_at = ? WHERE id = ?", now, inv.package_id);
    if (inv.package_id && /return/i.test(String(patch.disposition ?? inv.disposition))) db.run("UPDATE packages SET status = 'returned', updated_at = ? WHERE id = ?", now, inv.package_id);
  }
  db.update('investigations', id, patch);
  log(ctx, 'dscsa.investigation_updated', 'investigation', id, inv.site_id, patch);
  return investigationDetail(ctx, id);
}

// ------------------------------------------------------------------ recall resolution -------
export function resolveRecallMatch(ctx: Ctx, matchId: number, input: { resolution: 'removed' | 'not_affected'; note: string; password: string }): Row {
  const { db } = ctx;
  const m = mustGet(db, 'recall_matches', matchId, 'Recall match');
  requireSite(ctx, m.site_id);
  if (m.status !== 'open') throw badRequest('Already resolved');
  if (!input.note?.trim()) throw badRequest('A note is required');
  const recall = db.get('SELECT * FROM recalls WHERE id = ?', m.recall_id)!;
  const sig = applySignature(db, ctx.user, input.password, 'recall_resolution', 'recall_match', matchId, { matchId, recall: recall.recall_number, package_id: m.package_id, resolution: input.resolution, note: input.note }, ctx.ip);
  const now = nowIso();
  db.tx(() => {
    db.update('recall_matches', matchId, { status: input.resolution, resolved_by: ctx.user.id, resolved_at: now, resolution_note: `${input.note} [signature #${sig.id}]` });
    const pkg = db.get('SELECT * FROM packages WHERE id = ?', m.package_id)!;
    if (input.resolution === 'removed') {
      db.run("UPDATE packages SET status = 'quarantined', hold_reason = 'recall', kit_id = NULL, slot_id = NULL, storage_location = 'Quarantine (recall)', updated_at = ? WHERE id = ?", now, pkg.id);
    } else {
      const other = db.get("SELECT 1 FROM recall_matches WHERE package_id = ? AND status = 'open'", pkg.id);
      if (!other && pkg.hold_reason === 'recall') db.run('UPDATE packages SET hold_reason = NULL, updated_at = ? WHERE id = ?', now, pkg.id);
    }
    log(ctx, 'recall.match_resolved', 'recall_match', matchId, m.site_id, { recall: recall.recall_number, resolution: input.resolution, package_id: pkg.id, kit_id: pkg.kit_id });
    if (pkg.kit_id) refreshKitStatus(db, pkg.kit_id);
  });
  return db.get('SELECT * FROM recall_matches WHERE id = ?', matchId)!;
}

// ------------------------------------------------------------------ disposal ----------------
export function disposePackages(ctx: Ctx, input: { site_id: number; package_ids: number[]; method: 'destroyed' | 'returned'; partner_id?: number | null; note?: string; password: string }): Row {
  const { db } = ctx;
  const siteId = requireSite(ctx, input.site_id);
  if (!input.package_ids?.length) throw badRequest('package_ids required');
  const pkgs = input.package_ids.map((id) => mustGet(db, 'packages', id, `Package ${id}`));
  for (const p of pkgs) {
    if (p.site_id !== siteId) throw badRequest(`Package ${p.id} belongs to another site`);
    if (!['in_stock', 'quarantined'].includes(p.status)) throw badRequest(`Package ${p.id} is ${p.status}; remove it from its kit first`);
    if (p.hold_reason === 'suspect' || p.hold_reason === 'illegitimate') throw badRequest(`Package ${p.id} is under investigation; dispose of it through the investigation`);
  }
  if (input.method === 'returned' && !input.partner_id) throw badRequest('Returns require a trading partner (e.g. reverse distributor)');
  const sig = applySignature(db, ctx.user, input.password, 'disposal', 'disposal', siteId, { packages: input.package_ids, method: input.method, partner_id: input.partner_id }, ctx.ip);
  const now = nowIso();
  const txId = db.tx(() => {
    const tid = db.insert('transactions', {
      site_id: siteId,
      direction: input.method === 'returned' ? 'outbound_return' : 'disposal',
      partner_id: input.partner_id ?? null,
      transaction_date: todayIso(),
      shipment_date: input.method === 'returned' ? todayIso() : null,
      ts_affirmed: input.method === 'returned' ? 1 : 0,
      source: 'system',
      notes: `${input.note ?? ''} [signature #${sig.id}]`.trim(),
      created_by: ctx.user.id,
      created_at: now,
    });
    for (const p of pkgs) {
      db.run('UPDATE packages SET status = ?, storage_location = NULL, updated_at = ? WHERE id = ?', input.method, now, p.id);
      db.insert('transaction_lines', { transaction_id: tid, product_id: p.product_id, gtin: p.gtin, lot: p.lot, expiry: p.expiry, quantity: 1, ndc: db.get('SELECT ndc FROM products WHERE id = ?', p.product_id)?.ndc });
    }
    log(ctx, `inventory.${input.method}`, 'transaction', tid, siteId, { packages: input.package_ids, signature_id: sig.id });
    return tid;
  });
  return { transaction_id: txId, count: pkgs.length };
}

// ------------------------------------------------------------------ info requests -----------
export function createInfoRequest(ctx: Ctx, input: Row): Row {
  const siteId = requireSite(ctx, input.site_id);
  if (!input.gtin && !input.lot && !input.serial && !input.ndc10) throw badRequest('Provide at least one identifier (GTIN, NDC, lot or serial)');
  const received = input.received_at ?? nowIso();
  const id = ctx.db.insert('info_requests', {
    site_id: siteId,
    requester_type: input.requester_type,
    requester_name: input.requester_name,
    requester_contact: input.requester_contact ?? null,
    reason: input.reason,
    gtin: input.gtin ?? null,
    serial: input.serial ?? null,
    lot: input.lot ?? null,
    ndc10: input.ndc10 ?? null,
    received_at: received,
    // Dispensers must provide TI/TS within 2 business days of a request (§582(d)(1)(C)); respond promptly.
    due_at: addBusinessDays(received, 2),
    status: 'open',
    notes: input.notes ?? null,
    created_by: ctx.user.id,
  });
  log(ctx, 'dscsa.info_request_received', 'info_request', id, siteId, { requester: input.requester_name, reason: input.reason });
  return infoRequestDetail(ctx, id);
}

/** Compile TI/TS (and internal handling events) for the packages matching a request. */
export function compileTracingPackage(ctx: Ctx, req: Row): Row {
  const criteria = { site_id: Number(req.site_id), gtin: req.gtin ?? null, serial: req.serial ?? null, lot: req.lot ?? null, ndc10: req.ndc10 ?? null };
  const { db } = ctx;
  const where = ['p.site_id = ?'];
  const params: (string | number)[] = [criteria.site_id];
  if (criteria.gtin) (where.push('p.gtin = ?'), params.push(criteria.gtin));
  if (criteria.ndc10) (where.push('p.ndc10 = ?'), params.push(criteria.ndc10));
  if (criteria.lot) (where.push('p.lot = ?'), params.push(criteria.lot));
  if (criteria.serial) (where.push('p.serial = ?'), params.push(criteria.serial));
  const packages = db.all(`${PACKAGE_SELECT} WHERE ${where.join(' AND ')} ORDER BY p.id`, ...params);
  const txIds = [...new Set(packages.map((p) => p.transaction_id).filter(Boolean))];
  const site = db.get('SELECT * FROM sites WHERE id = ?', criteria.site_id)!;
  const transactions = txIds.map((tid) => {
    const t = db.get('SELECT t.*, tp.name AS seller_name, tp.address AS seller_address, tp.gln AS seller_gln, tp.license_number AS seller_license FROM transactions t LEFT JOIN trading_partners tp ON tp.id = t.partner_id WHERE t.id = ?', tid)!;
    return {
      transaction_information: {
        transaction_date: t.transaction_date,
        shipment_date: t.shipment_date,
        seller: { name: t.seller_name, address: t.seller_address, gln: t.seller_gln, license: t.seller_license },
        buyer: { name: site.name, address: [site.address, site.city, site.state, site.zip].filter(Boolean).join(', '), gln: site.gln, license: site.state_license },
        po_number: t.po_number,
        invoice_number: t.invoice_number,
        lines: db.all('SELECT product_name, strength, dosage_form, container_size, ndc, gtin, lot, expiry, quantity FROM transaction_lines WHERE transaction_id = ?', tid),
      },
      transaction_statement: { affirmed: !!t.ts_affirmed, text: t.ts_text },
      source: t.source,
      source_document_sha256: t.raw_document_sha256,
    };
  });
  const events: ExportEvent[] = [];
  for (const p of packages) {
    const tx = p.transaction_id ? db.get('SELECT t.*, tp.gln FROM transactions t LEFT JOIN trading_partners tp ON tp.id = t.partner_id WHERE t.id = ?', p.transaction_id) : null;
    events.push({ bizStep: 'receiving', disposition: 'in_progress', eventTime: p.received_at ?? p.created_at, gtin: p.gtin, serial: p.serial, lot: p.lot, expiry: p.expiry, readPoint: site.gln, source: tx?.gln ? `https://id.gs1.org/414/${tx.gln}` : null, destination: site.gln ? `https://id.gs1.org/414/${site.gln}` : null, po: tx?.po_number, invoice: tx?.invoice_number, tsAffirmed: tx ? !!tx.ts_affirmed : undefined });
    if (p.status === 'dispensed') events.push({ bizStep: 'dispensing', disposition: 'dispensed', eventTime: p.updated_at, gtin: p.gtin, serial: p.serial, lot: p.lot, expiry: p.expiry, readPoint: site.gln });
    if (p.status === 'destroyed') events.push({ bizStep: 'destroying', disposition: 'destroyed', eventTime: p.updated_at, gtin: p.gtin, serial: p.serial, lot: p.lot, expiry: p.expiry, readPoint: site.gln });
    if (p.status === 'returned') events.push({ bizStep: 'shipping', disposition: 'returned', eventTime: p.updated_at, gtin: p.gtin, serial: p.serial, lot: p.lot, expiry: p.expiry, readPoint: site.gln });
  }
  const custody = packages.map((p) => ({
    package_id: p.id, gtin: p.gtin, serial: p.serial, lot: p.lot, expiry: p.expiry, status: p.status, kit: p.kit_code, slot: p.slot_code,
    history: db.all("SELECT ts, username, action, details FROM audit_log WHERE (entity_type = 'package' AND entity_id = ?) OR (details LIKE ? OR details LIKE ?) ORDER BY id", String(p.id), `%"package_id":${p.id},%`, `%"package_id":${p.id}}%`).map((h) => ({ ...h, details: parseJson(h.details, {}) })),
  }));
  return { generated_at: nowIso(), dispenser: { name: site.name, gln: site.gln, license: site.state_license }, criteria, package_count: packages.length, transactions, custody, epcis: buildEpcisDocument(events, site.gln) };
}

export function infoRequestDetail(ctx: Ctx, id: number): Row {
  const r = mustGet(ctx.db, 'info_requests', id, 'Request');
  requireSite(ctx, r.site_id);
  const sig = r.signature_id ? ctx.db.get('SELECT * FROM signatures WHERE id = ?', r.signature_id) : null;
  return { ...r, overdue: r.status === 'open' && r.due_at < nowIso(), signature: sig };
}

export function respondInfoRequest(ctx: Ctx, id: number, password: string): Row {
  const r = infoRequestDetail(ctx, id);
  if (r.status !== 'open') throw badRequest('Already responded');
  const bundle = compileTracingPackage(ctx, r);
  if (!bundle.package_count) throw badRequest('No matching packages: record a "no records" response in notes instead');
  const sig = applySignature(ctx.db, ctx.user, password, 'info_request_response', 'info_request', id, bundle, ctx.ip);
  ctx.db.update('info_requests', id, { status: 'responded', responded_at: nowIso(), responded_by: ctx.user.id, signature_id: sig.id, response_sha256: sha256(canonicalJson(bundle)) });
  log(ctx, 'dscsa.info_request_responded', 'info_request', id, r.site_id, { packages: bundle.package_count, signature_id: sig.id });
  return { request: infoRequestDetail(ctx, id), bundle };
}

// ------------------------------------------------------------------ adverse events ----------
export const SERIOUSNESS = ['death', 'life_threatening', 'hospitalization', 'disability', 'congenital_anomaly', 'required_intervention', 'other_serious'] as const;

export function saveAdverseEvent(ctx: Ctx, id: number | null, input: Row): Row {
  const { db } = ctx;
  const siteId = requireSite(ctx, input.site_id);
  const seriousness = (Array.isArray(input.seriousness) ? input.seriousness : []).filter((s: string) => SERIOUSNESS.includes(s as never));
  const data = {
    site_id: siteId,
    product_id: input.product_id ?? null,
    package_id: input.package_id ?? null,
    lot: input.lot ?? null,
    expiry: input.expiry ?? null,
    event_date: input.event_date,
    description: input.description,
    serious: seriousness.length ? 1 : 0,
    seriousness: JSON.stringify(seriousness),
    outcome: input.outcome ?? null,
    // Minimum necessary: age and sex only, no patient identifiers.
    patient_age: input.patient_age ?? null,
    patient_sex: input.patient_sex ?? null,
    reporter_name: input.reporter_name ?? ctx.user.full_name,
    updated_at: nowIso(),
  };
  if (!data.event_date || !data.description) throw badRequest('event_date and description are required');
  if (id) {
    const ex = mustGet(db, 'adverse_events', id, 'Adverse event');
    if (ex.status === 'submitted') throw badRequest('Submitted reports cannot be edited');
    db.update('adverse_events', id, data);
    log(ctx, 'ae.updated', 'adverse_event', id, siteId, {});
  } else {
    id = db.insert('adverse_events', { ...data, status: 'draft', created_by: ctx.user.id, created_at: nowIso() });
    log(ctx, 'ae.created', 'adverse_event', id, siteId, { serious: !!data.serious });
  }
  return adverseEventDetail(ctx, id);
}

export function adverseEventDetail(ctx: Ctx, id: number): Row {
  const ae = ctx.db.get('SELECT a.*, p.name AS product_name, p.category, p.ndc, p.manufacturer FROM adverse_events a LEFT JOIN products p ON p.id = a.product_id WHERE a.id = ?', id);
  if (!ae) throw new HttpError(404, 'Adverse event not found');
  requireSite(ctx, ae.site_id);
  const seriousness = parseJson<string[]>(ae.seriousness, []);
  return {
    ...ae,
    seriousness,
    medwatch_3500: {
      form: 'FDA 3500 (voluntary)',
      section_a_patient: { age: ae.patient_age, sex: ae.patient_sex },
      section_b_event: { outcomes: seriousness, date_of_event: ae.event_date, description: ae.description, outcome: ae.outcome },
      section_c_d_product: { name: ae.product_name, category: ae.category === 'supplement' ? 'Dietary supplement' : 'Drug', ndc: ae.ndc, manufacturer: ae.manufacturer, lot: ae.lot, expiration_date: ae.expiry },
      section_g_reporter: { name: ae.reporter_name },
      submit_at: 'https://www.accessdata.fda.gov/scripts/medwatch/',
    },
  };
}

export function submitAdverseEvent(ctx: Ctx, id: number, input: { fda_report_number?: string }): Row {
  const ae = adverseEventDetail(ctx, id);
  if (ae.status === 'submitted') throw badRequest('Already submitted');
  ctx.db.update('adverse_events', id, { status: 'submitted', submitted_at: nowIso(), fda_report_number: input.fda_report_number ?? null, updated_at: nowIso() });
  log(ctx, 'ae.submitted', 'adverse_event', id, ae.site_id, { fda_report_number: input.fda_report_number });
  return adverseEventDetail(ctx, id);
}
