/**
 * Products, trading partners, DSCSA receiving (TI/TS) and package-level inventory.
 */
import type { Row } from '../db.ts';
import { parseBarcode, type ParsedBarcode, ndc10Candidates, gtinFromNdc10, isValidGtin, toGtin14, ndc10FromGtin } from '../lib/gs1.ts';
import { HttpError, badRequest, conflict, nowIso, sha256, todayIso } from '../lib/util.ts';
import { type Ctx, log, actorOf, requireSite, mustGet } from './context.ts';
import { checkPackageAgainstRecalls } from './recalls.ts';
import { parseEpcisShipments } from '../lib/epcis.ts';

export class ScanError extends HttpError {
  constructor(code: string, message: string, extra: Record<string, unknown> = {}) {
    super(422, message, { code, ...extra });
  }
}

export const PACKAGE_SELECT = `
  SELECT p.*, pr.name AS product_name, pr.strength, pr.dosage_form, pr.category, pr.ndc AS product_ndc,
         pr.dscsa_covered, pr.controlled_schedule, k.code AS kit_code, s.slot_code, s.label AS slot_label,
         t.transaction_date, tp.name AS partner_name
    FROM packages p
    LEFT JOIN products pr ON pr.id = p.product_id
    LEFT JOIN kits k ON k.id = p.kit_id
    LEFT JOIN template_slots s ON s.id = p.slot_id
    LEFT JOIN transactions t ON t.id = p.transaction_id
    LEFT JOIN trading_partners tp ON tp.id = t.partner_id`;

// ------------------------------------------------------------------ products ----------------
export function findProduct(ctx: Ctx, ids: { gtin?: string | null; ndc10?: string | null; upc?: string | null }): Row | undefined {
  const { db } = ctx;
  if (ids.gtin) {
    const p = db.get('SELECT * FROM products WHERE gtin = ? AND active = 1', ids.gtin);
    if (p) return p;
  }
  if (ids.ndc10) {
    const p = db.get('SELECT * FROM products WHERE ndc10 = ? AND active = 1', ids.ndc10);
    if (p) return p;
  }
  if (ids.upc) return db.get('SELECT * FROM products WHERE upc = ? AND active = 1', ids.upc);
  return undefined;
}

export interface ProductInput {
  category: 'rx' | 'otc' | 'supplement';
  name: string;
  generic_name?: string | null;
  strength?: string | null;
  dosage_form?: string | null;
  route?: string | null;
  package_description?: string | null;
  ndc?: string | null;
  gtin?: string | null;
  upc?: string | null;
  manufacturer?: string | null;
  controlled_schedule?: string | null;
  storage?: string | null;
}

export function normalizeProduct(input: ProductInput): Row {
  let ndc10: string | null = null;
  if (input.ndc) {
    const c = ndc10Candidates(input.ndc);
    if (!c.length) throw badRequest(`Invalid NDC "${input.ndc}"`);
    ndc10 = c[0];
  }
  let gtin = input.gtin ? toGtin14(input.gtin.replace(/\D/g, '')) : null;
  if (gtin && !isValidGtin(gtin)) throw badRequest('GTIN check digit is invalid');
  const upc = input.upc ? input.upc.replace(/\D/g, '') : null;
  if (upc && (upc.length !== 12 || !isValidGtin(upc))) throw badRequest('UPC must be 12 digits with a valid check digit');
  if (!gtin && ndc10 && input.category !== 'supplement') gtin = gtinFromNdc10(ndc10);
  if (!gtin && upc) gtin = toGtin14(upc);
  if (!ndc10 && gtin) ndc10 = ndc10FromGtin(gtin) ?? null;
  if (input.category !== 'supplement' && !ndc10) throw badRequest('Drugs require an NDC');
  return {
    ...input,
    ndc10,
    gtin,
    upc,
    // DSCSA "product" = Rx drug in finished dosage form (FD&C §581(13)). OTC drugs and dietary supplements are outside DSCSA tracing.
    dscsa_covered: input.category === 'rx' ? 1 : 0,
  };
}

export function createProduct(ctx: Ctx, input: ProductInput): Row {
  const data = normalizeProduct(input);
  if (data.gtin && ctx.db.get('SELECT id FROM products WHERE gtin = ?', data.gtin)) throw conflict('A product with this GTIN already exists');
  const id = ctx.db.insert('products', { ...data, created_at: nowIso() });
  log(ctx, 'product.created', 'product', id, null, { name: data.name, ndc: data.ndc, gtin: data.gtin, category: data.category });
  return ctx.db.get('SELECT * FROM products WHERE id = ?', id)!;
}

/** Look up an NDC in the openFDA NDC directory (used to pre-fill the product form). */
export async function lookupNdc(ndc: string): Promise<Row | null> {
  const cands = ndc10Candidates(ndc);
  const queries = new Set<string>([ndc]);
  for (const c of cands) for (const l of ['4-4-2', '5-3-2', '5-4-1'] as const) {
    const [a, b] = l.split('-').map(Number);
    queries.add(`${c.slice(0, a)}-${c.slice(a, a + b)}-${c.slice(a + b)}`);
  }
  const search = [...queries].map((q) => `packaging.package_ndc:"${q}"`).join('+OR+');
  const res = await fetch(`https://api.fda.gov/drug/ndc.json?search=${search}&limit=1`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) return null;
  const r = ((await res.json()) as { results?: Row[] }).results?.[0];
  if (!r) return null;
  const pkg = (r.packaging ?? []).find((p: Row) => [...queries].includes(p.package_ndc)) ?? r.packaging?.[0];
  return {
    category: r.product_type?.includes('PRESCRIPTION') ? 'rx' : 'otc',
    name: r.brand_name ?? r.generic_name,
    generic_name: r.generic_name,
    strength: (r.active_ingredients ?? []).map((a: Row) => `${a.name} ${a.strength}`).join('; '),
    dosage_form: r.dosage_form,
    route: (r.route ?? []).join(', '),
    package_description: pkg?.description,
    ndc: pkg?.package_ndc ?? ndc,
    manufacturer: r.labeler_name,
    controlled_schedule: r.dea_schedule ?? null,
  };
}

// ------------------------------------------------------------------ trading partners --------
export function partnerAuthorizationProblem(p: Row): string | null {
  if (!p.authorized) return `${p.name} has not been verified as an authorized trading partner`;
  if (p.license_expires && p.license_expires < todayIso()) return `${p.name}'s license expired on ${p.license_expires}`;
  return null;
}

// ------------------------------------------------------------------ receiving ---------------
export interface ReceiveItem {
  product_id?: number;
  gtin?: string;
  ndc?: string;
  serial?: string | null;
  lot?: string | null;
  expiry?: string | null;
  quantity?: number;
}

export interface ReceiveInput {
  site_id: number;
  partner_id: number;
  transaction_date: string;
  shipment_date?: string | null;
  po_number?: string | null;
  invoice_number?: string | null;
  ts_affirmed: boolean;
  ts_text?: string | null;
  source?: 'manual' | 'epcis_json' | 'epcis_xml';
  raw_document?: string | null;
  notes?: string | null;
  storage_location?: string | null;
  items: ReceiveItem[];
}

export const DEFAULT_TS =
  'Seller has complied with each applicable subsection of FD&C Act Sec. 581(27)(A)-(G): it is authorized as required under DSCSA; received the product from a person authorized as required; received transaction information and a transaction statement from the prior owner; did not knowingly ship suspect or illegitimate product; had systems and processes in place to comply with verification requirements; did not knowingly provide false transaction information; and did not knowingly alter the transaction history.';

/**
 * Accept ownership of product from a trading partner (DSCSA §582(d)(1)(A)): requires the TI and
 * an affirmed TS for covered products, and an authorized trading partner (§582(d)(3)).
 */
export function receive(ctx: Ctx, input: ReceiveInput): Row {
  const { db } = ctx;
  const siteId = requireSite(ctx, input.site_id);
  const partner = mustGet(db, 'trading_partners', input.partner_id, 'Trading partner');
  if (!input.items?.length) throw badRequest('At least one item is required');

  type Resolved = { product: Row; gtin: string | null; ndc10: string | null; serial: string | null; lot: string | null; expiry: string | null; quantity: number };
  const resolved: Resolved[] = input.items.map((it, i) => {
    const product = it.product_id
      ? mustGet(db, 'products', it.product_id, 'Product')
      : findProduct(ctx, { gtin: it.gtin ? toGtin14(it.gtin) : null, ndc10: it.ndc ? ndc10Candidates(it.ndc)[0] : it.gtin ? ndc10FromGtin(toGtin14(it.gtin)) : null });
    if (!product) throw badRequest(`Item ${i + 1}: product ${it.gtin ?? it.ndc ?? ''} is not in the catalog`);
    const serial = it.serial?.trim() || null;
    const quantity = serial ? 1 : Math.max(1, Math.floor(Number(it.quantity ?? 1)));
    if (quantity > 5000) throw badRequest(`Item ${i + 1}: quantity too large`);
    if (product.dscsa_covered && (!it.lot || !it.expiry)) throw badRequest(`Item ${i + 1}: lot and expiration date are required for DSCSA products`);
    if (it.expiry && !/^\d{4}-\d{2}-\d{2}$/.test(it.expiry)) throw badRequest(`Item ${i + 1}: expiry must be YYYY-MM-DD`);
    return { product, gtin: it.gtin ? toGtin14(it.gtin) : product.gtin, ndc10: product.ndc10, serial, lot: it.lot?.trim() || null, expiry: it.expiry || null, quantity };
  });

  const covered = resolved.some((r) => r.product.dscsa_covered);
  if (covered) {
    const problem = partnerAuthorizationProblem(partner);
    if (problem) throw new HttpError(422, `DSCSA §582(d)(3): ${problem}. Receipt blocked.`, { code: 'partner_not_authorized' });
    if (!input.ts_affirmed) throw new HttpError(422, 'A transaction statement must be affirmed before accepting ownership of DSCSA products', { code: 'ts_missing' });
  }
  for (const r of resolved) {
    if (r.serial && db.get('SELECT id FROM packages WHERE gtin = ? AND serial = ?', r.gtin, r.serial)) {
      throw new HttpError(409, `Serial ${r.serial} for GTIN ${r.gtin} was already received. Duplicate serial numbers may indicate suspect product.`, { code: 'duplicate_serial' });
    }
  }

  const now = nowIso();
  const out = db.tx(() => {
    const txId = db.insert('transactions', {
      site_id: siteId,
      direction: 'inbound',
      partner_id: partner.id,
      transaction_date: input.transaction_date,
      shipment_date: input.shipment_date ?? null,
      po_number: input.po_number ?? null,
      invoice_number: input.invoice_number ?? null,
      ts_affirmed: input.ts_affirmed ? 1 : 0,
      ts_text: input.ts_affirmed ? input.ts_text || DEFAULT_TS : null,
      source: input.source ?? 'manual',
      raw_document: input.raw_document ?? null,
      raw_document_sha256: input.raw_document ? sha256(input.raw_document) : null,
      notes: input.notes ?? null,
      created_by: ctx.user.id,
      created_at: now,
    });
    // Group into TI lines: product + lot + expiry.
    const lines = new Map<string, { r: Resolved; qty: number; id?: number }>();
    for (const r of resolved) {
      const key = `${r.product.id}|${r.gtin}|${r.lot}|${r.expiry}`;
      const l = lines.get(key) ?? { r, qty: 0 };
      l.qty += r.quantity;
      lines.set(key, l);
    }
    for (const l of lines.values()) {
      l.id = db.insert('transaction_lines', {
        transaction_id: txId,
        product_id: l.r.product.id,
        product_name: l.r.product.name,
        strength: l.r.product.strength,
        dosage_form: l.r.product.dosage_form,
        container_size: l.r.product.package_description,
        ndc: l.r.product.ndc,
        gtin: l.r.gtin,
        lot: l.r.lot,
        expiry: l.r.expiry,
        quantity: l.qty,
      });
    }
    const pkgIds: number[] = [];
    for (const r of resolved) {
      const line = lines.get(`${r.product.id}|${r.gtin}|${r.lot}|${r.expiry}`)!;
      for (let i = 0; i < r.quantity; i++) {
        pkgIds.push(
          db.insert('packages', {
            site_id: siteId,
            product_id: r.product.id,
            gtin: r.gtin,
            ndc10: r.ndc10,
            serial: r.serial,
            lot: r.lot,
            expiry: r.expiry,
            status: 'in_stock',
            transaction_id: txId,
            transaction_line_id: line.id,
            storage_location: input.storage_location ?? 'Pharmacy stock',
            received_at: now,
            created_by: ctx.user.id,
            created_at: now,
            updated_at: now,
          }),
        );
      }
    }
    log(ctx, 'inventory.received', 'transaction', txId, siteId, {
      partner: partner.name,
      po: input.po_number,
      invoice: input.invoice_number,
      packages: pkgIds.length,
      ts_affirmed: !!input.ts_affirmed,
      source: input.source ?? 'manual',
    });
    const recallHits = pkgIds.flatMap((id) => checkPackageAgainstRecalls(db, id, actorOf(ctx)).map((r) => ({ package_id: id, recall_number: r.recall_number })));
    return { txId, pkgIds, recallHits };
  });
  return { transaction: db.get('SELECT * FROM transactions WHERE id = ?', out.txId), package_count: out.pkgIds.length, recall_hits: out.recallHits };
}

/** Parse an EPCIS file for preview; creates nothing. */
export function previewEpcis(ctx: Ctx, content: string): Row {
  let parsed;
  try {
    parsed = parseEpcisShipments(content);
  } catch (e) {
    throw badRequest(`Could not read EPCIS file: ${(e as Error).message}`);
  }
  return {
    format: parsed.format,
    shipments: parsed.shipments.map((s) => {
      const partner =
        (s.seller.id && ctx.db.get('SELECT * FROM trading_partners WHERE gln IS NOT NULL AND ? LIKE \'%\' || gln || \'%\'', s.seller.id)) ||
        (s.seller.name && ctx.db.get('SELECT * FROM trading_partners WHERE name = ? COLLATE NOCASE', s.seller.name)) ||
        null;
      return {
        ...s,
        matched_partner: partner ? { id: partner.id, name: partner.name, authorized: !!partner.authorized, problem: partnerAuthorizationProblem(partner) } : null,
        items: s.items.map((it) => {
          const p = findProduct(ctx, { gtin: it.gtin, ndc10: ndc10FromGtin(it.gtin) });
          return { ...it, product_id: p?.id ?? null, product_name: p?.name ?? s.products[it.gtin]?.name ?? null };
        }),
      };
    }),
  };
}

/** Receive the shipments from an EPCIS file. Unknown products are added from the file's master data. */
export function receiveEpcis(ctx: Ctx, input: { site_id: number; partner_id: number; content: string; shipment_index?: number; storage_location?: string | null }): Row {
  const parsed = parseEpcisShipments(input.content);
  const s = parsed.shipments[input.shipment_index ?? 0];
  if (!s) throw badRequest('Shipment not found in file');
  for (const gtin of new Set(s.items.map((i) => i.gtin))) {
    if (findProduct(ctx, { gtin, ndc10: ndc10FromGtin(gtin) })) continue;
    const m = s.products[gtin] ?? {};
    const ndc10 = ndc10FromGtin(gtin);
    createProduct(ctx, {
      category: ndc10 ? 'rx' : 'otc',
      name: m.name ?? `Product ${gtin}`,
      strength: m.strength,
      dosage_form: m.dosageForm,
      package_description: m.containerSize,
      ndc: m.ndc && ndc10Candidates(m.ndc).length ? m.ndc : ndc10 ?? undefined,
      gtin,
      manufacturer: m.manufacturer,
    });
  }
  return receive(ctx, {
    site_id: input.site_id,
    partner_id: input.partner_id,
    transaction_date: s.eventTime.slice(0, 10) || todayIso(),
    shipment_date: s.eventTime.slice(0, 10) || null,
    po_number: s.po,
    invoice_number: s.invoice,
    ts_affirmed: s.tsAffirmed,
    source: parsed.format === 'xml' ? 'epcis_xml' : 'epcis_json',
    raw_document: input.content,
    storage_location: input.storage_location,
    items: s.items.map((i) => ({ gtin: i.gtin, serial: i.serial, lot: i.lot, expiry: i.expiry, quantity: i.quantity })),
  });
}

// ------------------------------------------------------------------ scanning ----------------
export interface ScanOverrides {
  lot?: string | null;
  expiry?: string | null;
}

/**
 * Resolve a scanned item to a package record at a site.
 *  - Serialized (GTIN + serial): must match a package received with TI (DSCSA), otherwise rejected.
 *  - Non-serialized (lot level, typical for supplements/OTC): picks an in-stock unit of the same
 *    product and lot, or records an ad-hoc unit for products outside DSCSA.
 */
export function resolveScan(ctx: Ctx, siteId: number, raw: string, ov: ScanOverrides = {}): { parsed: ParsedBarcode; product: Row; pkg: Row; created: boolean } {
  const { db } = ctx;
  const parsed = parseBarcode(raw);
  if (!['gs1', 'upc', 'ean13', 'gtin', 'ndc'].includes(parsed.kind)) {
    throw new ScanError('not_a_product', parsed.kind === 'slot_label' ? 'That is a slot label. Scan the medication first.' : 'Barcode not recognized as a drug or supplement');
  }
  const product = findProduct(ctx, { gtin: parsed.gtin, ndc10: parsed.ndc10, upc: parsed.upc });
  if (!product) throw new ScanError('unknown_product', `Product ${parsed.ndc10 ? 'NDC ' + parsed.ndc10 : 'GTIN ' + parsed.gtin} is not in the catalog`, { parsed });
  const lot = parsed.lot ?? ov.lot?.trim() ?? null;
  const expiry = parsed.expiry ?? ov.expiry ?? null;
  if (parsed.lot && ov.lot && ov.lot.trim() !== parsed.lot) throw new ScanError('lot_mismatch', 'Entered lot does not match the barcode');

  if (parsed.serial) {
    const pkg = db.get('SELECT * FROM packages WHERE gtin = ? AND serial = ?', parsed.gtin, parsed.serial);
    if (!pkg) {
      if (product.dscsa_covered) {
        throw new ScanError('no_transaction_record', 'No DSCSA transaction information on file for this serialized package. Receive it first, or open a suspect-product investigation.', { parsed });
      }
    } else {
      if (pkg.site_id !== siteId) throw new ScanError('wrong_site', 'This package is recorded at a different site');
      if ((pkg.lot && lot && pkg.lot !== lot) || (pkg.expiry && expiry && pkg.expiry !== expiry)) {
        throw new ScanError('identifier_mismatch', 'Lot or expiry on the package does not match the transaction record. Treat as suspect product.', { parsed, recorded: { lot: pkg.lot, expiry: pkg.expiry } });
      }
      return { parsed, product, pkg, created: false };
    }
  }
  if (!lot || !expiry) throw new ScanError('needs_lot_expiry', 'This barcode does not carry lot and expiry. Enter them from the package label.', { parsed, product });
  if (!parsed.serial) {
    const pkg = db.get(
      "SELECT * FROM packages WHERE site_id = ? AND product_id = ? AND lot = ? AND serial IS NULL AND status = 'in_stock' AND hold_reason IS NULL ORDER BY id LIMIT 1",
      siteId, product.id, lot,
    );
    if (pkg) {
      if (pkg.expiry !== expiry) throw new ScanError('identifier_mismatch', `Expiry entered (${expiry}) differs from the received lot record (${pkg.expiry})`);
      return { parsed, product, pkg, created: false };
    }
    if (product.dscsa_covered) {
      const received = db.get(
        'SELECT tl.id FROM transaction_lines tl JOIN transactions t ON t.id = tl.transaction_id WHERE t.site_id = ? AND tl.product_id = ? AND tl.lot = ?',
        siteId, product.id, lot,
      );
      if (!received) throw new ScanError('no_transaction_record', `No transaction information on file for lot ${lot}. Receive the product first.`, { parsed });
      throw new ScanError('no_stock', `All received units of lot ${lot} are already placed or used`);
    }
  }
  // Ad-hoc intake for non-DSCSA products (OTC, supplements).
  const now = nowIso();
  const id = db.insert('packages', {
    site_id: siteId,
    product_id: product.id,
    gtin: parsed.gtin ?? product.gtin,
    ndc10: product.ndc10,
    serial: parsed.serial ?? null,
    lot,
    expiry,
    status: 'in_stock',
    storage_location: 'Ad-hoc intake (scan)',
    received_at: now,
    created_by: ctx.user.id,
    created_at: now,
    updated_at: now,
  });
  log(ctx, 'inventory.adhoc_intake', 'package', id, siteId, { product: product.name, lot, expiry, serial: parsed.serial });
  checkPackageAgainstRecalls(db, id, actorOf(ctx));
  return { parsed, product, pkg: db.get('SELECT * FROM packages WHERE id = ?', id)!, created: true };
}
