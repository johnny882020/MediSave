/**
 * Recalls: openFDA enforcement-report sync (drugs and dietary supplements), manual entry, and
 * matching to the exact package, kit and slot ("pinpoints recalled lots to the exact kit and slot").
 */
import type { Db, Row } from '../db.ts';
import { audit, type Actor, SYSTEM_ACTOR } from '../lib/audit.ts';
import { ndc10Candidates, ndcDigits, toGtin14, isValidGtin } from '../lib/gs1.ts';
import { nowIso, parseJson, addDays, todayIso } from '../lib/util.ts';
import { refreshKitStatus } from './kitstate.ts';

const ACTIVE_STATUSES = "('in_stock','in_kit','quarantined')";

export interface RecallInput {
  source: 'openfda_drug' | 'openfda_food' | 'manual';
  recall_number: string;
  product_type: 'drug' | 'supplement';
  classification?: string | null;
  status?: string | null;
  recalling_firm?: string | null;
  product_description?: string | null;
  reason?: string | null;
  code_info?: string | null;
  ndc10_list: string[]; // 10-digit package NDCs or 8/9-digit product-level prefixes
  lots: string[];
  gtins: string[];
  recall_initiation_date?: string | null;
  report_date?: string | null;
}

const normLot = (s: string) => s.toUpperCase().replace(/\s+/g, '');
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Does this recall cover this package? Returns the basis of the match, or null. */
export function recallCoversPackage(recall: Row, pkg: Row): RecallMatchBasis | null {
  const ndcs: string[] = typeof recall.ndc10_list === 'string' ? parseJson(recall.ndc10_list, []) : recall.ndc10_list;
  const gtins: string[] = typeof recall.gtins === 'string' ? parseJson(recall.gtins, []) : recall.gtins;
  const lots: string[] = typeof recall.lots === 'string' ? parseJson(recall.lots, []) : recall.lots;
  const byNdc = !!pkg.ndc10 && ndcs.some((n) => pkg.ndc10.startsWith(n));
  const byGtin = !!pkg.gtin && gtins.includes(pkg.gtin);
  if (!byNdc && !byGtin) return null;
  const kind = byNdc ? 'ndc' : 'gtin';
  if (lots.length) {
    if (!pkg.lot) return null;
    return lots.map(normLot).includes(normLot(pkg.lot)) ? (kind === 'ndc' ? 'ndc_lot' : 'gtin_lot') : null;
  }
  const code = String(recall.code_info ?? '').toUpperCase();
  if (recall.source !== 'manual' && /\bLOT/.test(code)) {
    if (!pkg.lot) return null;
    const re = new RegExp(`(^|[^A-Z0-9])${escapeRe(normLot(pkg.lot))}([^A-Z0-9]|$)`);
    return re.test(code) ? (kind === 'ndc' ? 'ndc_lot' : 'gtin_lot') : null;
  }
  return 'ndc_all_lots';
}
export type RecallMatchBasis = 'ndc_lot' | 'ndc_all_lots' | 'gtin_lot';

function recordMatch(db: Db, actor: Actor, recall: Row, pkg: Row, basis: RecallMatchBasis): boolean {
  const r = db.run(
    `INSERT OR IGNORE INTO recall_matches (recall_id, package_id, site_id, kit_id, slot_id, match_basis, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'open', ?)`,
    recall.id, pkg.id, pkg.site_id, pkg.kit_id, pkg.slot_id, basis, nowIso(),
  );
  if (!r.changes) return false;
  if (!pkg.hold_reason) db.run("UPDATE packages SET hold_reason = 'recall', updated_at = ? WHERE id = ?", nowIso(), pkg.id);
  audit(db, actor, {
    action: 'recall.match_found',
    entityType: 'package',
    entityId: pkg.id,
    siteId: pkg.site_id,
    details: { recall_number: recall.recall_number, basis, kit_id: pkg.kit_id, slot_id: pkg.slot_id, lot: pkg.lot },
  });
  if (pkg.kit_id) refreshKitStatus(db, pkg.kit_id);
  return true;
}

/** Match one recall against every active package. Returns the number of new matches. */
export function matchRecall(db: Db, recallId: number, actor: Actor = SYSTEM_ACTOR): number {
  const recall = db.get('SELECT * FROM recalls WHERE id = ?', recallId)!;
  const ndcs: string[] = parseJson(recall.ndc10_list, []);
  const gtins: string[] = parseJson(recall.gtins, []);
  if (!ndcs.length && !gtins.length) return 0;
  const conds: string[] = [];
  const params: string[] = [];
  for (const n of ndcs) {
    conds.push('ndc10 LIKE ?');
    params.push(n + '%');
  }
  if (gtins.length) {
    conds.push(`gtin IN (${gtins.map(() => '?').join(',')})`);
    params.push(...gtins);
  }
  const candidates = db.all(`SELECT * FROM packages WHERE status IN ${ACTIVE_STATUSES} AND (${conds.join(' OR ')})`, ...params);
  let n = 0;
  db.tx(() => {
    for (const p of candidates) {
      const basis = recallCoversPackage(recall, p);
      if (basis && recordMatch(db, actor, recall, p, basis)) n++;
    }
  });
  return n;
}

/** Check a newly received / scanned package against all recalls on file. */
export function checkPackageAgainstRecalls(db: Db, packageId: number, actor: Actor = SYSTEM_ACTOR): Row[] {
  const pkg = db.get('SELECT * FROM packages WHERE id = ?', packageId)!;
  const hits: Row[] = [];
  const recalls = db.all("SELECT * FROM recalls WHERE status IS NULL OR status NOT IN ('Terminated','Completed')");
  for (const r of recalls) {
    const basis = recallCoversPackage(r, pkg);
    if (basis) {
      recordMatch(db, actor, r, pkg, basis);
      hits.push(r);
    }
  }
  return hits;
}

/** Recalls that would block placing this package into a kit (no DB writes). */
export function recallsBlocking(db: Db, pkg: { ndc10?: string | null; gtin?: string | null; lot?: string | null }): Row[] {
  const recalls = db.all("SELECT * FROM recalls WHERE status IS NULL OR status NOT IN ('Terminated','Completed')");
  return recalls.filter((r) => recallCoversPackage(r, pkg));
}

export function upsertRecall(db: Db, input: RecallInput, actor: Actor): { id: number; created: boolean } {
  const existing = db.get('SELECT id FROM recalls WHERE recall_number = ?', input.recall_number);
  const data = {
    source: input.source,
    recall_number: input.recall_number,
    product_type: input.product_type,
    classification: input.classification ?? null,
    status: input.status ?? null,
    recalling_firm: input.recalling_firm ?? null,
    product_description: input.product_description ?? null,
    reason: input.reason ?? null,
    code_info: input.code_info ?? null,
    ndc10_list: JSON.stringify([...new Set(input.ndc10_list)]),
    lots: JSON.stringify([...new Set(input.lots.map((l) => l.trim()).filter(Boolean))]),
    gtins: JSON.stringify([...new Set(input.gtins)]),
    recall_initiation_date: input.recall_initiation_date ?? null,
    report_date: input.report_date ?? null,
  };
  if (existing) {
    db.update('recalls', existing.id, data);
    return { id: existing.id, created: false };
  }
  const id = db.insert('recalls', { ...data, created_at: nowIso() });
  audit(db, actor, { action: 'recall.created', entityType: 'recall', entityId: id, details: { recall_number: input.recall_number, source: input.source } });
  return { id, created: true };
}

// ------------------------------------------------------------------ openFDA -----------------
const fdaDate = (s?: string) => (s && /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : s ?? null);

/** Extract NDC prefixes (10-digit package or 8/9-digit product) from an openFDA enforcement record. */
export function extractNdcs(rec: Row): string[] {
  const out = new Set<string>();
  for (const n of [...(rec.openfda?.package_ndc ?? [])]) ndc10Candidates(n).forEach((c) => out.add(c));
  for (const n of [...(rec.openfda?.product_ndc ?? [])]) {
    const d = ndcDigits(n);
    if (d.length === 8 || d.length === 9) out.add(d);
  }
  const text = `${rec.product_description ?? ''} ${rec.code_info ?? ''}`;
  for (const m of text.matchAll(/\b(\d{4,5}-\d{3,4}-\d{1,2})\b/g)) ndc10Candidates(m[1]).forEach((c) => out.add(c));
  for (const m of text.matchAll(/NDC[^0-9]{0,12}(\d{4,5}-\d{3,4})(?!-?\d)/gi)) {
    const d = ndcDigits(m[1]);
    if (d.length === 8 || d.length === 9) out.add(d);
  }
  return [...out];
}

export function extractUpcGtins(rec: Row): string[] {
  const text = `${rec.product_description ?? ''} ${rec.code_info ?? ''}`;
  const out = new Set<string>();
  for (const m of text.matchAll(/UPC[^0-9]{0,12}((?:\d[\s-]?){11,13}\d)/gi)) {
    const d = m[1].replace(/\D/g, '');
    if (isValidGtin(d)) out.add(toGtin14(d));
  }
  for (const m of text.matchAll(/\b(\d{12,13})\b/g)) if (isValidGtin(m[1])) out.add(toGtin14(m[1]));
  return [...out];
}

export function openFdaToRecall(rec: Row, kind: 'drug' | 'supplement'): RecallInput {
  return {
    source: kind === 'drug' ? 'openfda_drug' : 'openfda_food',
    recall_number: rec.recall_number,
    product_type: kind,
    classification: rec.classification,
    status: rec.status,
    recalling_firm: rec.recalling_firm,
    product_description: rec.product_description,
    reason: rec.reason_for_recall,
    code_info: rec.code_info,
    ndc10_list: kind === 'drug' ? extractNdcs(rec) : [],
    lots: [],
    gtins: extractUpcGtins(rec),
    recall_initiation_date: fdaDate(rec.recall_initiation_date),
    report_date: fdaDate(rec.report_date),
  };
}

async function fetchOpenFda(url: string): Promise<Row[]> {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000), headers: { 'User-Agent': 'MediSave/1.0' } });
  if (res.status === 404) return []; // openFDA returns 404 for "no matches"
  if (!res.ok) throw new Error(`openFDA responded ${res.status}`);
  const body = (await res.json()) as { results?: Row[] };
  return body.results ?? [];
}

/** Pull recent enforcement reports from openFDA and match them to inventory. */
export async function syncOpenFda(db: Db, actor: Actor, days = 365): Promise<{ fetched: number; created: number; newMatches: number }> {
  const to = todayIso().replace(/-/g, '');
  const from = addDays(todayIso(), -days).replace(/-/g, '');
  const base = 'https://api.fda.gov';
  const key = process.env.OPENFDA_API_KEY ? `&api_key=${encodeURIComponent(process.env.OPENFDA_API_KEY)}` : '';
  const records: { rec: Row; kind: 'drug' | 'supplement' }[] = [];
  for (let skip = 0; skip < 5000; skip += 1000) {
    const page = await fetchOpenFda(`${base}/drug/enforcement.json?search=report_date:[${from}+TO+${to}]&limit=1000&skip=${skip}${key}`);
    page.forEach((rec) => records.push({ rec, kind: 'drug' }));
    if (page.length < 1000) break;
  }
  for (let skip = 0; skip < 3000; skip += 1000) {
    const page = await fetchOpenFda(`${base}/food/enforcement.json?search=report_date:[${from}+TO+${to}]+AND+product_description:supplement&limit=1000&skip=${skip}${key}`);
    page.forEach((rec) => records.push({ rec, kind: 'supplement' }));
    if (page.length < 1000) break;
  }
  let created = 0;
  let newMatches = 0;
  const ids: number[] = [];
  db.tx(() => {
    for (const { rec, kind } of records) {
      if (!rec.recall_number) continue;
      const r = upsertRecall(db, openFdaToRecall(rec, kind), actor);
      if (r.created) created++;
      ids.push(r.id);
    }
  });
  for (const id of ids) newMatches += matchRecall(db, id, actor);
  db.setSetting('openfda_last_sync', nowIso());
  audit(db, actor, { action: 'recall.openfda_sync', details: { fetched: records.length, created, newMatches, days } });
  return { fetched: records.length, created, newMatches };
}
