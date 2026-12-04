/**
 * Demo data. Builds a realistic state by running the real workflows (receiving, kit fills,
 * pharmacist e-signatures, a recall), so the demo also exercises the business rules.
 * All NDCs, GTINs, lots and organizations here are fictitious.
 */
import { pathToFileURL } from 'node:url';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db, Row } from './db.ts';
import { Db as DbClass } from './db.ts';
import { hashPassword, loadSessionUser } from './lib/security.ts';
import { audit, SYSTEM_ACTOR } from './lib/audit.ts';
import { buildGs1 } from './lib/gs1.ts';
import { addDays, nowIso, todayIso } from './lib/util.ts';
import type { Ctx } from './services/context.ts';
import * as inv from './services/inventory.ts';
import * as kits from './services/kits.ts';
import * as rc from './services/recalls.ts';
import * as comp from './services/compliance.ts';

export const DEMO_PASSWORD = 'MediSave!2026';

const PRODUCTS: (inv.ProductInput & { key: string })[] = [
  { key: 'epi_syr', category: 'rx', name: 'Epinephrine Injection (Abboject)', generic_name: 'epinephrine', strength: '1 mg/10 mL (0.1 mg/mL)', dosage_form: 'Injection, solution, prefilled syringe', route: 'Intravenous', package_description: '1 syringe, 10 mL', ndc: '0999-1101-10', manufacturer: 'Apex Generics Inc.' },
  { key: 'epi_vial', category: 'rx', name: 'Epinephrine Injection', generic_name: 'epinephrine', strength: '1 mg/mL', dosage_form: 'Injection, solution', route: 'Intramuscular', package_description: '1 vial, 1 mL', ndc: '0999-1102-01', manufacturer: 'Apex Generics Inc.' },
  { key: 'atropine', category: 'rx', name: 'Atropine Sulfate Injection', generic_name: 'atropine sulfate', strength: '1 mg/10 mL', dosage_form: 'Injection, solution, prefilled syringe', route: 'Intravenous', package_description: '1 syringe, 10 mL', ndc: '0999-1103-10', manufacturer: 'Apex Generics Inc.' },
  { key: 'amio', category: 'rx', name: 'Amiodarone HCl Injection', generic_name: 'amiodarone', strength: '150 mg/3 mL', dosage_form: 'Injection, solution', route: 'Intravenous', package_description: '1 vial, 3 mL', ndc: '0999-1104-03', manufacturer: 'Apex Generics Inc.' },
  { key: 'adenosine', category: 'rx', name: 'Adenosine Injection', generic_name: 'adenosine', strength: '6 mg/2 mL', dosage_form: 'Injection, solution', route: 'Intravenous', package_description: '1 vial, 2 mL', ndc: '0999-1105-02', manufacturer: 'Apex Generics Inc.' },
  { key: 'bicarb', category: 'rx', name: 'Sodium Bicarbonate 8.4% Injection', generic_name: 'sodium bicarbonate', strength: '50 mEq/50 mL', dosage_form: 'Injection, solution, prefilled syringe', route: 'Intravenous', package_description: '1 syringe, 50 mL', ndc: '0999-1106-50', manufacturer: 'Apex Generics Inc.' },
  { key: 'd50', category: 'rx', name: 'Dextrose 50% Injection', generic_name: 'dextrose', strength: '25 g/50 mL', dosage_form: 'Injection, solution, prefilled syringe', route: 'Intravenous', package_description: '1 syringe, 50 mL', ndc: '0999-1107-50', manufacturer: 'Apex Generics Inc.' },
  { key: 'naloxone', category: 'rx', name: 'Naloxone HCl Injection', generic_name: 'naloxone', strength: '0.4 mg/mL', dosage_form: 'Injection, solution', route: 'Intravenous', package_description: '1 vial, 1 mL', ndc: '0999-1108-01', manufacturer: 'Apex Generics Inc.' },
  { key: 'diphen', category: 'rx', name: 'Diphenhydramine HCl Injection', generic_name: 'diphenhydramine', strength: '50 mg/mL', dosage_form: 'Injection, solution', route: 'Intravenous', package_description: '1 vial, 1 mL', ndc: '0999-1109-01', manufacturer: 'Apex Generics Inc.' },
  { key: 'methylpred', category: 'rx', name: 'Methylprednisolone Sodium Succinate', generic_name: 'methylprednisolone', strength: '125 mg', dosage_form: 'Injection, powder, for solution', route: 'Intravenous', package_description: '1 vial (Act-O-Vial)', ndc: '0999-1110-01', manufacturer: 'Apex Generics Inc.' },
  { key: 'dantrolene', category: 'rx', name: 'Dantrolene Sodium for Injection', generic_name: 'dantrolene', strength: '20 mg', dosage_form: 'Injection, powder, lyophilized', route: 'Intravenous', package_description: '1 vial', ndc: '0999-1111-01', manufacturer: 'Apex Generics Inc.', storage: 'Room temperature' },
  { key: 'succ', category: 'rx', name: 'Succinylcholine Chloride Injection', generic_name: 'succinylcholine', strength: '200 mg/10 mL', dosage_form: 'Injection, solution', route: 'Intravenous', package_description: '1 vial, 10 mL', ndc: '0999-1112-10', manufacturer: 'Apex Generics Inc.', storage: 'Refrigerated 2-8 C' },
  { key: 'aspirin', category: 'otc', name: 'Aspirin Chewable', generic_name: 'aspirin', strength: '81 mg', dosage_form: 'Tablet, chewable', route: 'Oral', package_description: 'Bottle of 36', ndc: '0999-2201-36', manufacturer: 'Apex Generics Inc.' },
  { key: 'glucose', category: 'otc', name: 'Glucose Gel', generic_name: 'dextrose', strength: '15 g', dosage_form: 'Gel', route: 'Oral', package_description: '1 tube', ndc: '0999-2202-01', manufacturer: 'Apex Generics Inc.' },
  { key: 'vitd', category: 'supplement', name: 'Vitamin D3 Softgels', generic_name: 'cholecalciferol', strength: '2000 IU', dosage_form: 'Softgel', route: 'Oral', package_description: 'Bottle of 90', upc: '099900300013', manufacturer: 'NutriSource Supplements' },
  { key: 'magox', category: 'supplement', name: 'Magnesium Oxide', generic_name: 'magnesium', strength: '400 mg', dosage_form: 'Tablet', route: 'Oral', package_description: 'Bottle of 100', upc: '099900300020', manufacturer: 'NutriSource Supplements' },
];

export function seedIfEmpty(db: Db): void {
  if (db.get<{ n: number }>('SELECT COUNT(*) AS n FROM users')!.n > 0) return;
  console.log('Seeding demo data...');
  seed(db);
  console.log(`Demo data ready. Sign in as admin / rph.miller / tech.garcia with password ${DEMO_PASSWORD}`);
}

export function seed(db: Db): void {
  const now = nowIso();
  const today = todayIso();
  const d = (n: number) => addDays(today, n);

  const site1 = db.insert('sites', { name: 'Lakeside Surgery Center', address: '1200 Lakeside Ave', city: 'Columbus', state: 'OH', zip: '43215', phone: '614-555-0100', gln: '0999000000017', state_license: 'OH-TDDD-021775', dea_number: 'FL1234563', require_pharmacist_verification: 1, min_days_to_expiry: 0, created_at: now });
  const site2 = db.insert('sites', { name: 'Northgate Outpatient Clinic', address: '88 Northgate Blvd', city: 'Dublin', state: 'OH', zip: '43017', phone: '614-555-0188', gln: '0999000000024', state_license: 'OH-TDDD-030912', require_pharmacist_verification: 1, min_days_to_expiry: 30, created_at: now });

  const pw = hashPassword(DEMO_PASSWORD);
  const user = (username: string, full_name: string, role: string, credentials: string | null, sites: number[]) => {
    const uid = db.insert('users', { username, full_name, role, credentials, password_hash: pw, password_changed_at: now, created_at: now, email: `${username}@example.org` });
    for (const s of sites) db.run('INSERT INTO user_sites (user_id, site_id) VALUES (?, ?)', uid, s);
    audit(db, SYSTEM_ACTOR, { action: 'user.created', entityType: 'user', entityId: uid, details: { username, role, seed: true } });
    return uid;
  };
  const admin = user('admin', 'Dana Admin', 'admin', null, []);
  const rphMiller = user('rph.miller', 'Sarah Miller', 'pharmacist', 'PharmD, RPh', [site1, site2]);
  const rphChen = user('rph.chen', 'David Chen', 'pharmacist', 'RPh', [site1, site2]);
  const techGarcia = user('tech.garcia', 'Maria Garcia', 'technician', 'CPhT', [site1]);
  const techPatel = user('tech.patel', 'Arjun Patel', 'technician', 'CPhT', [site2]);
  user('surveyor', 'Joint Commission Surveyor (read-only)', 'auditor', null, []);

  const ctxOf = (uid: number): Ctx => ({ db, user: loadSessionUser(db, uid)!, ip: '127.0.0.1' });
  const cAdmin = ctxOf(admin);
  const cMiller = ctxOf(rphMiller);
  const cChen = ctxOf(rphChen);
  const cGarcia = ctxOf(techGarcia);
  const cPatel = ctxOf(techPatel);

  const partner = (data: Row) => db.insert('trading_partners', { ...data, created_at: now });
  const midwest = partner({ name: 'Midwest Pharma Distribution LLC', partner_type: 'wholesale_distributor', address: '400 Commerce Pkwy, Indianapolis, IN 46204', gln: '0999000000116', license_number: 'IN-WD-55120', license_state: 'IN', license_expires: d(400), authorized: 1, authorization_verified_at: now, authorization_verified_by: rphMiller, contact_email: 'dscsa@midwest-pharma.example' });
  partner({ name: 'Apex Generics Inc.', partner_type: 'manufacturer', address: '1 Apex Way, Newark, NJ 07102', gln: '0999000000123', fda_registration: 'FEI-3009991234', authorized: 1, authorization_verified_at: now, authorization_verified_by: rphMiller });
  partner({ name: 'Summit Returns Services', partner_type: 'reverse_distributor', address: '77 Summit Rd, Columbus, OH 43219', license_number: 'OH-RD-1120', license_state: 'OH', license_expires: d(300), authorized: 1, authorization_verified_at: now, authorization_verified_by: rphMiller });
  partner({ name: 'Bargain Med Supply Co.', partner_type: 'wholesale_distributor', address: 'PO Box 19, Unknown', notes: 'License could not be verified on the state board site', authorized: 0 });
  const nutri = partner({ name: 'NutriSource Supplements', partner_type: 'supplement_supplier', address: '9 Wellness Ct, Austin, TX 78701', authorized: 1, authorization_verified_at: now, authorization_verified_by: rphMiller });

  const P: Record<string, Row> = {};
  for (const { key, ...p } of PRODUCTS) P[key] = inv.createProduct(cAdmin, p);

  const tpl = (name: string, kit_type: string, description: string, slots: [string, string, string[], number][]) =>
    kits.createTemplate(cAdmin, { name, kit_type, description, slots: slots.map(([slot_code, label, keys, par]) => ({ slot_code, label, allowed_product_ids: keys.map((k) => P[k].id), par_quantity: par })) });
  const tCode = tpl('Code Blue / ACLS Kit', 'code_blue', 'Cardiopulmonary arrest medications for the crash cart', [
    ['A1', 'Epinephrine 1 mg/10 mL syringe', ['epi_syr'], 3],
    ['A2', 'Atropine 1 mg/10 mL syringe', ['atropine'], 2],
    ['A3', 'Amiodarone 150 mg/3 mL', ['amio'], 2],
    ['B1', 'Adenosine 6 mg/2 mL', ['adenosine'], 2],
    ['B2', 'Sodium bicarbonate 8.4% 50 mL', ['bicarb'], 1],
    ['B3', 'Dextrose 50% 50 mL', ['d50'], 1],
    ['C1', 'Naloxone 0.4 mg/mL', ['naloxone'], 2],
    ['C2', 'Aspirin 81 mg chewable', ['aspirin'], 1],
  ]);
  const tAna = tpl('Anaphylaxis / Contrast Reaction Kit', 'anaphylaxis', 'For contrast and anaphylactic reactions', [
    ['A1', 'Epinephrine 1 mg/mL vial', ['epi_vial'], 2],
    ['A2', 'Diphenhydramine 50 mg/mL', ['diphen'], 2],
    ['A3', 'Methylprednisolone 125 mg', ['methylpred'], 1],
    ['B1', 'Glucose gel 15 g', ['glucose'], 1],
  ]);
  const tMh = tpl('Malignant Hyperthermia Kit', 'mh', 'Required where triggering anesthetics or succinylcholine are used (demo par levels)', [
    ['A1', 'Dantrolene 20 mg vial', ['dantrolene'], 6],
    ['A2', 'Sodium bicarbonate 8.4% 50 mL', ['bicarb'], 1],
    ['A3', 'Dextrose 50% 50 mL', ['d50'], 1],
  ]);

  // ---- receive inventory (DSCSA: serialized Rx from an authorized wholesaler, with TI/TS)
  let serial = 100000;
  const serialItems = (key: string, lot: string, expiry: string, n: number) =>
    Array.from({ length: n }, () => ({ gtin: P[key].gtin, serial: `S${serial++}`, lot, expiry, quantity: 1 }));
  const shipment = (siteId: number, items: inv.ReceiveItem[], po: string, inv_: string, ctx: Ctx, daysAgo: number) =>
    inv.receive(ctx, { site_id: siteId, partner_id: midwest, transaction_date: d(-daysAgo), shipment_date: d(-daysAgo), po_number: po, invoice_number: inv_, ts_affirmed: true, items });

  shipment(site1, [
    ...serialItems('epi_syr', 'EP24A17', d(420), 6),
    ...serialItems('atropine', 'AT2311', d(12), 2), // will expire soon (inside a verified kit)
    ...serialItems('atropine', 'AT2405', d(380), 4),
    ...serialItems('amio', 'AM2402', d(500), 4),
    ...serialItems('adenosine', 'AD2401', d(300), 4),
    ...serialItems('bicarb', 'SB2404', d(260), 4),
    ...serialItems('d50', 'DX2403', d(330), 4),
    ...serialItems('naloxone', 'NX2402', d(610), 4),
    ...serialItems('epi_vial', 'EV2406', d(450), 3),
    ...serialItems('diphen', 'DP2402', d(540), 3),
    ...serialItems('methylpred', 'MP2405', d(390), 2),
    ...serialItems('dantrolene', 'DT2401', d(700), 8),
    ...serialItems('naloxone', 'NX2209', d(-20), 1), // expired in stock: disposal demo
  ], 'PO-24-1187', 'INV-880231', cGarcia, 40);
  inv.receive(cGarcia, { site_id: site1, partner_id: midwest, transaction_date: d(-40), ts_affirmed: true, po_number: 'PO-24-1188', items: [
    { gtin: P.aspirin.gtin, lot: 'ASA2410', expiry: d(700), quantity: 4 },
    { gtin: P.glucose.gtin, lot: 'GG2403', expiry: d(240), quantity: 3 },
  ] });
  inv.receive(cGarcia, { site_id: site1, partner_id: nutri, transaction_date: d(-15), ts_affirmed: false, po_number: 'PO-24-1201', notes: 'Dietary supplements: outside DSCSA, tracked by lot/expiry', items: [
    { gtin: P.vitd.gtin, lot: 'VD3-2408', expiry: d(520), quantity: 6 },
    { gtin: P.magox.gtin, lot: 'MG-2405', expiry: d(25), quantity: 4 },
  ] });
  shipment(site2, [
    ...serialItems('epi_syr', 'EP24B02', d(410), 4),
    ...serialItems('atropine', 'AT2405', d(380), 2),
    ...serialItems('amio', 'AM2402', d(500), 2),
    ...serialItems('adenosine', 'AD2401', d(300), 2),
    ...serialItems('bicarb', 'SB2404', d(260), 1),
    ...serialItems('d50', 'DX2403', d(330), 1),
    ...serialItems('naloxone', 'NX2402', d(610), 2),
    ...serialItems('epi_vial', 'EV2406', d(450), 2),
    ...serialItems('diphen', 'DP2402', d(540), 2),
    ...serialItems('methylpred', 'MP2311', d(200), 1), // this lot will be recalled
  ], 'PO-24-2044', 'INV-880517', cPatel, 30);
  inv.receive(cPatel, { site_id: site2, partner_id: midwest, transaction_date: d(-30), ts_affirmed: true, items: [{ gtin: P.aspirin.gtin, lot: 'ASA2410', expiry: d(700), quantity: 2 }, { gtin: P.glucose.gtin, lot: 'GG2403', expiry: d(240), quantity: 2 }] });

  // ---- fill kits with the real dual-scan workflow
  const kitOf = (siteId: number, templateId: number, code: string, location: string, ctx: Ctx) => kits.createKit(ctx, { site_id: siteId, template_id: templateId, code, location });
  const fillKit = (kit: Row, ctx: Ctx, plan: [string, string, number][]) => {
    const fill = kits.startFill(ctx, kit.id);
    for (const [slot, key, n] of plan) {
      const pkgs = db.all("SELECT * FROM packages WHERE site_id = ? AND product_id = ? AND status = 'in_stock' AND hold_reason IS NULL AND expiry >= ? ORDER BY expiry LIMIT ?", kit.site_id, P[key].id, today, n);
      for (const p of pkgs) {
        const raw = buildGs1({ gtin: p.gtin, expiry: p.expiry, lot: p.lot, serial: p.serial ?? undefined });
        kits.placeItem(ctx, fill.id, { item: raw, slot: `MSS:${kit.template_id}:${slot}`, lot: p.lot, expiry: p.expiry });
      }
    }
    return fill;
  };
  const codePlan: [string, string, number][] = [['A1', 'epi_syr', 3], ['A2', 'atropine', 2], ['A3', 'amio', 2], ['B1', 'adenosine', 2], ['B2', 'bicarb', 1], ['B3', 'd50', 1], ['C1', 'naloxone', 2], ['C2', 'aspirin', 1]];
  const anaPlan: [string, string, number][] = [['A1', 'epi_vial', 2], ['A2', 'diphen', 2], ['A3', 'methylpred', 1], ['B1', 'glucose', 1]];

  // Lakeside: CB-001 (contains atropine expiring in 12 days), ANA-001, MH-001 (opened after verification), CB-002 empty
  const cb1 = kitOf(site1, tCode.id, 'CB-001', 'OR 1 crash cart', cAdmin);
  let f = fillKit(cb1, cGarcia, codePlan);
  // A failed scan for the error-rate report: wrong slot.
  try {
    kits.placeItem(cGarcia, f.id, { item: buildGs1({ gtin: P.epi_syr.gtin, expiry: d(420), lot: 'EP24A17', serial: 'S100005' }), slot: `MSS:${tCode.id}:B1` });
  } catch { /* expected rejection */ }
  kits.submitFill(cGarcia, f.id, { seal_number: 'SEAL-55001' });
  kits.verifyFill(cMiller, f.id, { decision: 'approve', password: DEMO_PASSWORD });

  const ana1 = kitOf(site1, tAna.id, 'ANA-001', 'CT / Radiology suite', cAdmin);
  f = fillKit(ana1, cGarcia, anaPlan);
  kits.submitFill(cGarcia, f.id, { seal_number: 'SEAL-55002' });
  kits.verifyFill(cChen, f.id, { decision: 'approve', password: DEMO_PASSWORD });

  const mh1 = kitOf(site1, tMh.id, 'MH-001', 'Anesthesia workroom', cAdmin);
  f = fillKit(mh1, cGarcia, [['A1', 'dantrolene', 6], ['A2', 'bicarb', 1], ['A3', 'd50', 1]]);
  kits.submitFill(cGarcia, f.id, { seal_number: 'SEAL-55003' });
  kits.verifyFill(cMiller, f.id, { decision: 'approve', password: DEMO_PASSWORD });
  kits.markKitOpened(cGarcia, mh1.id, 'Opened during MH drill in OR 2; seal broken');

  kitOf(site1, tCode.id, 'CB-002', 'OR 2 crash cart', cAdmin);

  // Northgate: CB-101 awaiting pharmacist verification; ANA-101 verified, then its methylprednisolone lot is recalled
  const cb101 = kitOf(site2, tCode.id, 'CB-101', 'Procedure room crash cart', cAdmin);
  f = fillKit(cb101, cPatel, codePlan);
  kits.submitFill(cPatel, f.id, { seal_number: 'SEAL-71001' });

  const ana101 = kitOf(site2, tAna.id, 'ANA-101', 'Infusion bay', cAdmin);
  f = fillKit(ana101, cPatel, anaPlan);
  kits.submitFill(cPatel, f.id, { seal_number: 'SEAL-71002' });
  kits.verifyFill(cMiller, f.id, { decision: 'approve', password: DEMO_PASSWORD });

  db.run('UPDATE sites SET min_days_to_expiry = 30 WHERE id = ?', site1);

  const recall = rc.upsertRecall(db, {
    source: 'manual', recall_number: 'D-0412-2026', product_type: 'drug', classification: 'Class II', status: 'Ongoing',
    recalling_firm: 'Apex Generics Inc.', product_description: 'Methylprednisolone Sodium Succinate for Injection 125 mg, NDC 0999-1110-01',
    reason: 'Presence of particulate matter: visible particles observed in reconstituted vials', code_info: 'Lot MP2311',
    ndc10_list: [P.methylpred.ndc10], lots: ['MP2311'], gtins: [], recall_initiation_date: d(-3), report_date: d(-1),
  }, { id: rphMiller, username: 'rph.miller' });
  rc.matchRecall(db, recall.id, { id: rphMiller, username: 'rph.miller' });

  // ---- compliance records
  comp.openInvestigation(cGarcia, {
    site_id: site1, gtin: P.epi_syr.gtin, serial: 'X99812', lot: 'EP24Z99', expiry: d(200), source: 'verification_failure',
    reason: 'Package found in OR 3 supply drawer; serial number not on any transaction record and lot unknown to the wholesaler.',
  });
  comp.createInfoRequest(cMiller, { site_id: site2, requester_type: 'state', requester_name: 'Ohio Board of Pharmacy - Compliance Agent R. Hale', requester_contact: 'compliance@pharmacy.ohio.example', reason: 'recall', gtin: P.methylpred.gtin, lot: 'MP2311', notes: 'Request TI/TS for recalled lot MP2311' });
  comp.saveAdverseEvent(cGarcia, null, { site_id: site1, product_id: P.vitd.id, lot: 'VD3-2408', event_date: d(-2), description: 'Patient reported hives and itching 2 hours after starting the supplement; resolved after discontinuation and oral antihistamine.', seriousness: [], outcome: 'Recovered', patient_age: '54', patient_sex: 'F' });
}

// Allow `npm run seed` to (re)create a fresh demo database.
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const here = dirname(fileURLToPath(import.meta.url));
  const file = resolve(process.env.DATABASE_FILE ?? join(here, '../../data/medisave.db'));
  const { existsSync, rmSync } = await import('node:fs');
  if (existsSync(file) && process.argv.includes('--reset')) for (const s of ['', '-wal', '-shm']) rmSync(file + s, { force: true });
  const db = new DbClass(file);
  seedIfEmpty(db);
  db.close();
}

