/**
 * Scan log: every barcode a user scans or types on a scanning screen is stored, with what
 * MediSave did with it (accepted, rejected and why, not found, unreadable, suspect).
 * Records are append-only (database triggers). They support investigations ("who scanned this
 * serial, where, when"), the data-entry error rate, and human-factors review of real use
 * (FDA human factors guidance, section 8.3: data from actual use).
 */
import { parseBarcode, type ParsedBarcode } from '../lib/gs1.ts';
import { nowIso, toCsv } from '../lib/util.ts';
import type { Param, Row } from '../db.ts';
import { siteFilter, type Ctx } from './context.ts';

export const SCAN_CONTEXTS = ['lookup', 'receiving', 'fill_item', 'fill_slot', 'verify'] as const;
export type ScanContext = (typeof SCAN_CONTEXTS)[number];
export const INPUT_METHODS = ['camera', 'scanner', 'manual'] as const;
export type InputMethod = (typeof INPUT_METHODS)[number];
export type ScanResult = 'ok' | 'rejected' | 'not_found' | 'unreadable' | 'suspect' | 'needs_input';

export interface ScanRecord {
  context: ScanContext;
  raw: string;
  site_id?: number | null;
  input_method?: InputMethod | null;
  result: ScanResult;
  code?: string | null;
  message?: string | null;
  product_id?: number | null;
  package_id?: number | null;
  kit_id?: number | null;
  fill_id?: number | null;
  parsed?: ParsedBarcode;
}

function safeParse(raw: string): ParsedBarcode | null {
  try {
    return raw ? parseBarcode(raw) : null;
  } catch {
    return null;
  }
}

/** Store one scan. Never throws: a logging failure must not block the clinical workflow. */
export function recordScan(ctx: Ctx, r: ScanRecord): number | null {
  try {
    const p = r.parsed ?? safeParse(r.raw);
    // A user with a single site: attribute site-less scans (e.g. "All my sites" lookups) to it.
    const site = r.site_id ?? (ctx.user.site_ids.length === 1 ? ctx.user.site_ids[0] : null);
    return ctx.db.insert('scan_events', {
      ts: nowIso(),
      user_id: ctx.user.id,
      site_id: site,
      context: r.context,
      input_method: r.input_method ?? null,
      raw: r.raw.slice(0, 500),
      kind: p?.kind ?? null,
      gtin: p?.gtin ?? null,
      serial: p?.serial ?? null,
      lot: p?.lot ?? null,
      expiry: p?.expiry ?? null,
      ndc10: p?.ndc10 ?? null,
      upc: p?.upc ?? null,
      kit_code: p?.kitCode ?? null,
      slot_code: p?.slotCode ?? null,
      result: r.result,
      code: r.code ?? null,
      message: r.message ? r.message.slice(0, 300) : null,
      product_id: r.product_id ?? null,
      package_id: r.package_id ?? null,
      kit_id: r.kit_id ?? null,
      fill_id: r.fill_id ?? null,
    });
  } catch (e) {
    console.error('scan log write failed:', (e as Error).message);
    return null;
  }
}

export function inputMethod(v: unknown): InputMethod | null {
  return (INPUT_METHODS as readonly string[]).includes(String(v)) ? (v as InputMethod) : null;
}

export interface ScanQuery {
  site_id?: unknown;
  user_id?: number;
  context?: string;
  result?: string;
  q?: string;
  from?: string;
  to?: string;
  limit?: number;
}

export function listScans(ctx: Ctx, f: ScanQuery): Row[] {
  const sf = siteFilter(ctx, f.site_id, 's.site_id');
  const where = [f.site_id ? sf.sql : `(${sf.sql} OR s.site_id IS NULL)`];
  const params: Param[] = [...sf.params];
  if (f.user_id) { where.push('s.user_id = ?'); params.push(f.user_id); }
  if (f.context) { where.push('s.context = ?'); params.push(f.context); }
  if (f.result) { where.push('s.result = ?'); params.push(f.result); }
  if (f.from) { where.push('s.ts >= ?'); params.push(f.from); }
  if (f.to) { where.push('s.ts < ?'); params.push(f.to + 'T23:59:59.999Z'); }
  if (f.q) {
    where.push('(s.raw LIKE ? OR s.gtin LIKE ? OR s.serial LIKE ? OR s.lot LIKE ? OR s.ndc10 LIKE ? OR s.kit_code LIKE ?)');
    const like = `%${f.q}%`;
    params.push(like, like, like, like, like, like);
  }
  return ctx.db.all(
    `SELECT s.*, u.full_name AS user_name, u.username, si.name AS site_name, pr.name AS product_name, k.code AS kit
     FROM scan_events s
     JOIN users u ON u.id = s.user_id
     LEFT JOIN sites si ON si.id = s.site_id
     LEFT JOIN products pr ON pr.id = s.product_id
     LEFT JOIN kits k ON k.id = s.kit_id
     WHERE ${where.join(' AND ')}
     ORDER BY s.id DESC LIMIT ?`,
    ...params, Math.min(Math.max(f.limit ?? 500, 1), 5000),
  );
}

export function scansCsv(rows: Row[]): string {
  return toCsv(rows.map((r) => ({
    time_utc: r.ts, user: r.username, site: r.site_name ?? '', screen: r.context, input: r.input_method ?? '',
    scanned: String(r.raw).replace(/\u001d/g, '<GS>'), type: r.kind ?? '', gtin: r.gtin ?? '', serial: r.serial ?? '', lot: r.lot ?? '',
    expiry: r.expiry ?? '', ndc: r.ndc10 ?? '', kit: r.kit ?? r.kit_code ?? '', slot: r.slot_code ?? '', product: r.product_name ?? '',
    result: r.result, reason: r.code ?? '', message: r.message ?? '',
  })));
}
