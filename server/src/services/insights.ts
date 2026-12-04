/**
 * "Stay ready": readiness scoring, expiry forecasting, FEFO replacement suggestions and the
 * prospective/retrospective reports described in AJHP 2018 (30-day expiring-kit report,
 * user/area productivity, data-entry error rate, pharmacist review time).
 */
import type { Row } from '../db.ts';
import { addDays, daysBetween, nowIso, todayIso } from '../lib/util.ts';
import { verifyAuditChain } from '../lib/audit.ts';
import { type Ctx, siteFilter } from './context.ts';
import { riskBand } from './kitstate.ts';

export function kitRisk(k: Row, today = todayIso()): { score: number; band: string; reasons: string[] } {
  const reasons: string[] = [];
  let score = 5;
  const bump = (n: number, why: string) => {
    score = Math.max(score, n);
    reasons.push(why);
  };
  if (k.expires_at) {
    const d = daysBetween(today, k.expires_at);
    if (d < 0) bump(100, `Contains expired medication (since ${k.expires_at})`);
    else if (d <= 7) bump(90, `Earliest item expires in ${d} day(s)`);
    else if (d <= 30) bump(70, `Earliest item expires in ${d} days`);
    else if (d <= 60) bump(40, `Earliest item expires in ${d} days`);
  }
  if (k.status === 'action_required') bump(95, 'Recalled or held item inside the kit');
  if (k.status === 'needs_restock') bump(60, 'Kit used or incomplete: restock and verify');
  if (k.status === 'empty') bump(50, 'Kit has never been filled');
  if (k.status === 'pending_verification') {
    const hrs = k.submitted_at ? (Date.parse(nowIso()) - Date.parse(k.submitted_at)) / 3600_000 : 0;
    bump(hrs > 24 ? 55 : 30, `Awaiting pharmacist verification${hrs > 1 ? ` for ${Math.round(hrs)} h` : ''}`);
  }
  if (k.status === 'ready' && k.last_verified_at && daysBetween(k.last_verified_at.slice(0, 10), today) > 30) bump(35, 'Not verified in more than 30 days');
  const band = score >= 90 ? 'critical' : score >= 60 ? 'high' : score >= 35 ? 'medium' : 'low';
  return { score, band, reasons };
}

export function listKits(ctx: Ctx, q: { site_id?: unknown; status?: unknown; search?: unknown }): Row[] {
  const f = siteFilter(ctx, q.site_id, 'k.site_id');
  const where = [f.sql];
  const params: (string | number)[] = [...f.params];
  if (q.status) (where.push('k.status = ?'), params.push(String(q.status)));
  if (q.search) (where.push('(k.code LIKE ? OR k.location LIKE ?)'), params.push(`%${q.search}%`, `%${q.search}%`));
  return ctx.db
    .all(
      `SELECT k.*, t.name AS template_name, t.kit_type, s.name AS site_name,
              (SELECT submitted_at FROM kit_fills f WHERE f.kit_id = k.id AND f.status = 'pending_verification') AS submitted_at,
              (SELECT COUNT(*) FROM recall_matches m WHERE m.kit_id = k.id AND m.status = 'open') AS open_recalls
         FROM kits k JOIN kit_templates t ON t.id = k.template_id JOIN sites s ON s.id = k.site_id
        WHERE ${where.join(' AND ')} AND k.status != 'retired' ORDER BY k.code`,
      ...params,
    )
    .map((k) => ({ ...k, expiry_band: riskBand(k.expires_at), days_to_expiry: k.expires_at ? daysBetween(todayIso(), k.expires_at) : null, risk: kitRisk(k) }));
}

/** First-expire-first-out replacement suggestions for kit items nearing expiry. */
export function fefoSuggestions(ctx: Ctx, siteId: unknown, horizonDays = 60): Row[] {
  const f = siteFilter(ctx, siteId, 'p.site_id');
  const limit = addDays(todayIso(), horizonDays);
  const items = ctx.db.all(
    `SELECT p.*, pr.name AS product_name, pr.strength, k.code AS kit_code, s.slot_code, st.min_days_to_expiry
       FROM packages p JOIN products pr ON pr.id = p.product_id JOIN kits k ON k.id = p.kit_id
       JOIN template_slots s ON s.id = p.slot_id JOIN sites st ON st.id = p.site_id
      WHERE ${f.sql} AND p.status = 'in_kit' AND p.expiry <= ? ORDER BY p.expiry`,
    ...f.params, limit,
  );
  const reserved: number[] = [];
  return items.map((it) => {
    const minExpiry = addDays(todayIso(), it.min_days_to_expiry);
    const replacement = ctx.db.get(
      `SELECT id, lot, expiry, serial, storage_location FROM packages
        WHERE site_id = ? AND product_id = ? AND status = 'in_stock' AND hold_reason IS NULL AND expiry > ? AND expiry >= ?
          ${reserved.length ? `AND id NOT IN (${reserved.map(() => '?').join(',')})` : ''}
        ORDER BY expiry LIMIT 1`,
      it.site_id, it.product_id, it.expiry, minExpiry, ...reserved,
    );
    if (replacement) reserved.push(replacement.id);
    return {
      kit_id: it.kit_id,
      kit_code: it.kit_code,
      slot_code: it.slot_code,
      package_id: it.id,
      product: `${it.product_name} ${it.strength ?? ''}`.trim(),
      lot: it.lot,
      expiry: it.expiry,
      days_to_expiry: daysBetween(todayIso(), it.expiry),
      replacement: replacement ?? null,
      action: replacement
        ? `Exchange ${it.product_name} lot ${it.lot}${it.serial ? ` SN ${it.serial}` : ''} (exp ${it.expiry}) in ${it.kit_code}/${it.slot_code} with lot ${replacement.lot}${replacement.serial ? ` SN ${replacement.serial}` : ''} (exp ${replacement.expiry}) from ${replacement.storage_location ?? 'stock'}`
        : `Order ${it.product_name}: no in-stock unit expires after ${it.expiry} (needed for ${it.kit_code}/${it.slot_code})`,
    };
  });
}

/** Kits and packages expiring per month: the prospective workload report (AJHP 2018). */
export function expiryForecast(ctx: Ctx, siteId: unknown, months = 6): Row[] {
  const f = siteFilter(ctx, siteId);
  const out: Row[] = [];
  const start = todayIso().slice(0, 7);
  for (let i = 0; i < months; i++) {
    const d = new Date(start + '-01T00:00:00Z');
    d.setUTCMonth(d.getUTCMonth() + i);
    const ym = d.toISOString().slice(0, 7);
    const kits = ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM kits WHERE ${f.sql} AND status != 'retired' AND substr(expires_at, 1, 7) = ?`, ...f.params, ym)!.n;
    const pk = ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM packages WHERE ${f.sql} AND status IN ('in_stock','in_kit') AND substr(expiry, 1, 7) = ?`, ...f.params, ym)!.n;
    out.push({ month: ym, kits_expiring: kits, packages_expiring: pk });
  }
  return out;
}

export function dashboard(ctx: Ctx, siteId: unknown): Row {
  const { db } = ctx;
  const kits = listKits(ctx, { site_id: siteId });
  const f = siteFilter(ctx, siteId);
  const count = (sql: string, ...p: (string | number)[]) => db.get<{ n: number }>(sql, ...f.params, ...p)!.n;
  const byStatus: Record<string, number> = {};
  for (const k of kits) byStatus[k.status] = (byStatus[k.status] ?? 0) + 1;
  const ready = kits.filter((k) => k.status === 'ready' && k.expiry_band !== 'expired').length;
  return {
    generated_at: nowIso(),
    kits: {
      total: kits.length,
      by_status: byStatus,
      expired: kits.filter((k) => k.expiry_band === 'expired').length,
      expiring_30: kits.filter((k) => ['critical', 'warning'].includes(k.expiry_band)).length,
      readiness_pct: kits.length ? Math.round((ready / kits.length) * 100) : 100,
    },
    top_risks: kits.filter((k) => k.risk.score >= 35).sort((a, b) => b.risk.score - a.risk.score).slice(0, 8),
    pending_verifications: count(`SELECT COUNT(*) AS n FROM kit_fills f JOIN kits k ON k.id = f.kit_id WHERE ${f.sql.replace('site_id', 'k.site_id')} AND f.status = 'pending_verification'`),
    open_recall_matches: count(`SELECT COUNT(*) AS n FROM recall_matches WHERE ${f.sql} AND status = 'open'`),
    open_investigations: count(`SELECT COUNT(*) AS n FROM investigations WHERE ${f.sql} AND status IN ('suspect','illegitimate')`),
    fda_notifications_due: count(`SELECT COUNT(*) AS n FROM investigations WHERE ${f.sql} AND status = 'illegitimate' AND fda_notified_at IS NULL`),
    open_info_requests: count(`SELECT COUNT(*) AS n FROM info_requests WHERE ${f.sql} AND status = 'open'`),
    stock: {
      in_stock: count(`SELECT COUNT(*) AS n FROM packages WHERE ${f.sql} AND status = 'in_stock'`),
      in_kits: count(`SELECT COUNT(*) AS n FROM packages WHERE ${f.sql} AND status = 'in_kit'`),
      quarantined: count(`SELECT COUNT(*) AS n FROM packages WHERE ${f.sql} AND status = 'quarantined'`),
      expired_in_stock: count(`SELECT COUNT(*) AS n FROM packages WHERE ${f.sql} AND status IN ('in_stock','in_kit') AND expiry < ?`, todayIso()),
    },
    forecast: expiryForecast(ctx, siteId, 6),
    suggestions: fefoSuggestions(ctx, siteId, 45).slice(0, 10),
    openfda_last_sync: db.getSetting('openfda_last_sync') ?? null,
    audit_chain: ctx.user.role === 'technician' ? null : verifyAuditChain(db),
  };
}

export function expiryReport(ctx: Ctx, siteId: unknown, days: number): Row[] {
  const f = siteFilter(ctx, siteId, 'p.site_id');
  return ctx.db.all(
    `SELECT st.name AS site, COALESCE(k.code, '') AS kit, COALESCE(k.location, p.storage_location) AS location, COALESCE(s.slot_code, '') AS slot,
            pr.name AS product, pr.strength, pr.ndc, p.lot, p.serial, p.expiry, p.status,
            CAST(julianday(p.expiry) - julianday(?) AS INTEGER) AS days_left
       FROM packages p JOIN products pr ON pr.id = p.product_id JOIN sites st ON st.id = p.site_id
       LEFT JOIN kits k ON k.id = p.kit_id LEFT JOIN template_slots s ON s.id = p.slot_id
      WHERE ${f.sql} AND p.status IN ('in_stock','in_kit') AND p.expiry <= ? ORDER BY p.expiry, kit, slot`,
    todayIso(), ...f.params, addDays(todayIso(), days),
  );
}

export function productivityReport(ctx: Ctx, siteId: unknown, from: string, to: string): Row {
  const f = siteFilter(ctx, siteId, 'k.site_id');
  const range = [from, to + 'T23:59:59.999Z'];
  const fillers = ctx.db.all(
    `SELECT u.full_name AS user, u.role, COUNT(DISTINCT f.id) AS fills_submitted,
            SUM((SELECT COUNT(*) FROM fill_scans x WHERE x.fill_id = f.id AND x.action = 'add')) AS items_placed,
            SUM((SELECT COUNT(*) FROM fill_scans x WHERE x.fill_id = f.id AND x.action = 'reject')) AS scans_rejected,
            ROUND(AVG((julianday(f.submitted_at) - julianday(f.started_at)) * 1440), 1) AS avg_fill_minutes
       FROM kit_fills f JOIN kits k ON k.id = f.kit_id JOIN users u ON u.id = f.started_by
      WHERE ${f.sql} AND f.submitted_at BETWEEN ? AND ? GROUP BY u.id ORDER BY fills_submitted DESC`,
    ...f.params, ...range,
  ).map((r) => ({ ...r, error_rate_pct: r.items_placed + r.scans_rejected ? Math.round((r.scans_rejected / (r.items_placed + r.scans_rejected)) * 1000) / 10 : 0 }));
  const verifiers = ctx.db.all(
    `SELECT u.full_name AS user, COUNT(*) AS kits_reviewed,
            SUM(CASE WHEN f.status = 'approved' THEN 1 ELSE 0 END) AS approved,
            SUM(CASE WHEN f.status = 'rejected' THEN 1 ELSE 0 END) AS rejected,
            ROUND(AVG((julianday(f.reviewed_at) - julianday(COALESCE(f.review_started_at, f.reviewed_at))) * 1440), 1) AS avg_review_minutes,
            ROUND(AVG((julianday(f.reviewed_at) - julianday(f.submitted_at)) * 24), 1) AS avg_turnaround_hours
       FROM kit_fills f JOIN kits k ON k.id = f.kit_id JOIN users u ON u.id = f.reviewed_by
      WHERE ${f.sql} AND f.auto_verified = 0 AND f.reviewed_at BETWEEN ? AND ? GROUP BY u.id`,
    ...f.params, ...range,
  );
  const auto = ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM kit_fills f JOIN kits k ON k.id = f.kit_id WHERE ${f.sql} AND f.auto_verified = 1 AND f.reviewed_at BETWEEN ? AND ?`, ...f.params, ...range)!.n;
  return { from, to, fillers, verifiers, tech_check_verified: auto };
}

/** Survey-ready evidence: every kit verification with its electronic signature. */
export function verificationLog(ctx: Ctx, siteId: unknown, from: string, to: string): Row[] {
  const f = siteFilter(ctx, siteId, 'k.site_id');
  return ctx.db.all(
    `SELECT k.code AS kit, k.location, f.id AS fill_id, f.status, u.full_name AS filled_by, f.started_at, f.submitted_at, f.seal_number,
            sg.signer_name, sg.signer_role, sg.meaning, sg.signed_at, sg.record_sha256, f.auto_verified, f.rejection_reason
       FROM kit_fills f JOIN kits k ON k.id = f.kit_id JOIN users u ON u.id = f.started_by LEFT JOIN signatures sg ON sg.id = f.signature_id
      WHERE ${f.sql} AND f.status IN ('approved','rejected') AND f.reviewed_at BETWEEN ? AND ? ORDER BY f.reviewed_at`,
    ...f.params, from, to + 'T23:59:59.999Z',
  );
}
