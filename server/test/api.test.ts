/**
 * End-to-end API tests: a real HTTP server over an in-memory database loaded with the test fixtures.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { loadFixtures, TEST_PASSWORD } from './fixtures.ts';
import { buildGs1 } from '../src/lib/gs1.ts';
import { addDays, todayIso } from '../src/lib/util.ts';

let db: Db;
let server: Server;
let base: string;

class Client {
  cookie = '';
  async req(method: string, path: string, body?: unknown) {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(this.cookie ? { cookie: this.cookie } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    const text = await res.text();
    let data: any = text;
    try { data = JSON.parse(text); } catch { /* csv */ }
    return { status: res.status, data };
  }
  get = (p: string) => this.req('GET', p);
  post = (p: string, b: unknown = {}) => this.req('POST', p, b);
}

async function loginAs(username: string) {
  const c = new Client();
  const r = await c.post('/api/auth/login', { username, password: TEST_PASSWORD });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return c;
}

before(async () => {
  db = new Db(':memory:');
  loadFixtures(db);
  server = createApp(db).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.close();
  db.close();
});

const siteId = (name: string) => db.get('SELECT id FROM sites WHERE name = ?', name)!.id as number;
const product = (name: string) => db.get('SELECT * FROM products WHERE name = ?', name)!;

test('authentication: bad password, protected routes, lockout', async () => {
  const anon = new Client();
  assert.equal((await anon.get('/api/kits')).status, 401);
  assert.equal((await anon.post('/api/auth/login', { username: 'tech.patel', password: 'nope' })).status, 401);
  for (let i = 0; i < 4; i++) await anon.post('/api/auth/login', { username: 'tech.patel', password: 'nope' });
  const locked = await anon.post('/api/auth/login', { username: 'tech.patel', password: TEST_PASSWORD });
  assert.equal(locked.status, 423, 'locked after 5 failures');
  db.run("UPDATE users SET locked_until = NULL, failed_attempts = 0 WHERE username = 'tech.patel'");
});

test('role-based access: technicians cannot verify kits or manage users', async () => {
  const tech = await loginAs('tech.garcia');
  assert.equal((await tech.get('/api/verifications/pending')).status, 403);
  assert.equal((await tech.get('/api/users')).status, 403);
  const auditor = await loginAs('surveyor');
  assert.equal((await auditor.post('/api/kits/1/fills')).status, 403);
  assert.equal((await auditor.get('/api/audit')).status, 200);
});

test('site isolation: a technician cannot see another site', async () => {
  const tech = await loginAs('tech.garcia');
  const other = siteId('Northgate Outpatient Clinic');
  assert.equal((await tech.get(`/api/kits?site_id=${other}`)).status, 403);
  const kits = (await tech.get('/api/kits')).data;
  assert.ok(kits.every((k: any) => k.site_name === 'Lakeside Surgery Center'));
});

test('full kit workflow: dual scan, rejections, submit, independent pharmacist e-signature', async () => {
  const tech = await loginAs('tech.garcia');
  const rph = await loginAs('rph.chen');
  const kit = db.get("SELECT * FROM kits WHERE code = 'CB-002'")!;
  const fill = (await tech.post(`/api/kits/${kit.id}/fills`)).data;
  assert.equal(fill.status, 'in_progress');
  const slot = (code: string) => `MSS:${kit.template_id}:${code}`;
  const stock = (name: string, n: number) => db.all("SELECT * FROM packages WHERE site_id = ? AND product_id = ? AND status = 'in_stock' AND hold_reason IS NULL AND expiry >= ? ORDER BY expiry DESC LIMIT ?", kit.site_id, product(name).id, addDays(todayIso(), 30), n);
  const scan = (p: any) => buildGs1({ gtin: p.gtin, expiry: p.expiry, lot: p.lot, serial: p.serial ?? undefined });

  // Wrong slot is rejected and logged.
  const epi = stock('Epinephrine Injection (Abboject)', 3);
  let r = await tech.post(`/api/fills/${fill.id}/place`, { item: scan(epi[0]), slot: slot('A2') });
  assert.equal(r.status, 422);
  assert.equal(r.data.code, 'wrong_slot');
  // Item barcode in the slot position is rejected.
  r = await tech.post(`/api/fills/${fill.id}/place`, { item: scan(epi[0]), slot: scan(epi[1]) });
  assert.equal(r.data.code, 'not_a_slot_label');
  // Unknown serial (no TI on file) is rejected.
  r = await tech.post(`/api/fills/${fill.id}/place`, { item: buildGs1({ gtin: epi[0].gtin, expiry: '2028-01-31', lot: 'FAKE1', serial: 'NOPE999' }), slot: slot('A1') });
  assert.equal(r.data.code, 'no_transaction_record');
  // Expired package is rejected.
  const expired = db.get("SELECT * FROM packages WHERE site_id = ? AND expiry < ? AND status = 'in_stock'", kit.site_id, todayIso())!;
  r = await tech.post(`/api/fills/${fill.id}/place`, { item: scan(expired), slot: slot('C1') });
  assert.equal(r.data.code, 'expired');

  // Correct placements.
  const plan: [string, string, number][] = [['A1', 'Epinephrine Injection (Abboject)', 3], ['A2', 'Atropine Sulfate Injection', 2], ['A3', 'Amiodarone HCl Injection', 2], ['B1', 'Adenosine Injection', 2], ['B2', 'Sodium Bicarbonate 8.4% Injection', 1], ['B3', 'Dextrose 50% Injection', 1], ['C1', 'Naloxone HCl Injection', 2]];
  for (const [s, name, n] of plan) {
    for (const p of stock(name, n)) {
      r = await tech.post(`/api/fills/${fill.id}/place`, { item: scan(p), slot: slot(s) });
      assert.equal(r.status, 200, `${s} ${name}: ${JSON.stringify(r.data)}`);
    }
  }
  // Incomplete kit cannot be submitted (aspirin slot C2 empty).
  r = await tech.post(`/api/fills/${fill.id}/submit`, {});
  assert.equal(r.data.code, 'incomplete');
  // Non-serialized OTC: UPC-less GS1 without serial -> picks in-stock lot unit.
  const asa = db.get("SELECT * FROM packages WHERE site_id = ? AND product_id = ? AND status = 'in_stock'", kit.site_id, product('Aspirin Chewable').id)!;
  r = await tech.post(`/api/fills/${fill.id}/place`, { item: `01${asa.gtin}17${asa.expiry.slice(2).replace(/-/g, '')}10${asa.lot}`, slot: slot('C2') });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await tech.post(`/api/fills/${fill.id}/submit`, { seal_number: 'SEAL-T1' });
  assert.equal(r.data.status, 'pending_verification');

  // The filler cannot verify; wrong password is rejected; the other pharmacist signs.
  const filler = await loginAs('rph.miller');
  r = await rph.post(`/api/fills/${fill.id}/verify`, { decision: 'approve', password: 'wrong-password' });
  assert.equal(r.status, 401);
  r = await rph.post(`/api/fills/${fill.id}/verify`, { decision: 'approve', password: TEST_PASSWORD });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.status, 'approved');
  assert.equal(r.data.kit.status, 'ready');
  assert.ok(r.data.kit.expires_at);
  const sig = db.get('SELECT * FROM signatures WHERE id = ?', r.data.signature_id)!;
  assert.equal(sig.signer_name, 'David Chen, RPh');
  assert.match(sig.record_sha256, /^[0-9a-f]{64}$/);
  void filler;
});

test('a pharmacist cannot verify a kit they filled', async () => {
  const rph = await loginAs('rph.miller');
  const kit = db.get("SELECT * FROM kits WHERE code = 'MH-001'")!;
  const fill = (await rph.post(`/api/kits/${kit.id}/fills`)).data;
  const pkg = db.get("SELECT * FROM packages WHERE kit_id = ? AND status = 'in_kit' LIMIT 1", kit.id)!;
  await rph.post(`/api/fills/${fill.id}/remove`, { package_id: pkg.id, reason: 'administered' });
  const repl = db.get("SELECT * FROM packages WHERE site_id = ? AND product_id = ? AND status = 'in_stock' AND hold_reason IS NULL", kit.site_id, pkg.product_id)!;
  let r = await rph.post(`/api/fills/${fill.id}/place`, { item: buildGs1({ gtin: repl.gtin, expiry: repl.expiry, lot: repl.lot, serial: repl.serial }), slot: `MSS:${kit.template_id}:${db.get('SELECT slot_code FROM template_slots WHERE id = ?', pkg.slot_id)!.slot_code}` });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await rph.post(`/api/fills/${fill.id}/submit`, {});
  r = await rph.post(`/api/fills/${fill.id}/verify`, { decision: 'approve', password: TEST_PASSWORD });
  assert.equal(r.status, 403);
});

test('recall pinpoints the kit and slot, blocks use, and is resolved with a signature', async () => {
  const rph = await loginAs('rph.miller');
  const matches = (await rph.get('/api/recall-matches?status=open')).data;
  const m = matches.find((x: any) => x.recall_number === 'D-0412-2026');
  assert.ok(m, 'match exists');
  assert.equal(m.kit_code, 'ANA-101');
  assert.equal(m.slot_code, 'A3');
  assert.equal(db.get('SELECT status FROM kits WHERE code = ?', 'ANA-101')!.status, 'action_required');
  const r = await rph.post(`/api/recall-matches/${m.id}/resolve`, { resolution: 'removed', note: 'Pulled vial, quarantined for return', password: TEST_PASSWORD });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(db.get('SELECT status FROM packages WHERE id = ?', m.package_id)!.status, 'quarantined');
  assert.equal(db.get('SELECT status FROM kits WHERE code = ?', 'ANA-101')!.status, 'needs_restock');
});

test('manual recall entered later matches stock already received', async () => {
  const rph = await loginAs('rph.miller');
  const p = product('Amiodarone HCl Injection');
  const r = await rph.post('/api/recalls', { product_description: 'Amiodarone test recall', ndcs: p.ndc, lots: 'AM2402', classification: 'Class I', reason: 'Test' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.new_matches >= 4);
});

test('DSCSA receiving: unauthorized partner blocked, TS required, duplicate serial detected', async () => {
  const tech = await loginAs('tech.garcia');
  const site = siteId('Lakeside Surgery Center');
  const bad = db.get("SELECT id FROM trading_partners WHERE name LIKE 'Bargain%'")!.id;
  const good = db.get("SELECT id FROM trading_partners WHERE name LIKE 'Midwest%'")!.id;
  const epi = product('Epinephrine Injection (Abboject)');
  const item = { gtin: epi.gtin, serial: 'NEW-1', lot: 'L1', expiry: '2028-01-31' };
  let r = await tech.post('/api/receive', { site_id: site, partner_id: bad, transaction_date: todayIso(), ts_affirmed: true, items: [item] });
  assert.equal(r.data.code, 'partner_not_authorized');
  r = await tech.post('/api/receive', { site_id: site, partner_id: good, transaction_date: todayIso(), ts_affirmed: false, items: [item] });
  assert.equal(r.data.code, 'ts_missing');
  r = await tech.post('/api/receive', { site_id: site, partner_id: good, transaction_date: todayIso(), ts_affirmed: true, items: [item] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await tech.post('/api/receive', { site_id: site, partner_id: good, transaction_date: todayIso(), ts_affirmed: true, items: [item] });
  assert.equal(r.data.code, 'duplicate_serial');
});

test('EPCIS import: preview then receive', async () => {
  const tech = await loginAs('tech.garcia');
  const content = readFileSync(new URL('../../samples/inbound-shipment-epcis12.xml', import.meta.url), 'utf8');
  const pv = await tech.post('/api/receive/epcis/preview', { content });
  assert.equal(pv.status, 200, JSON.stringify(pv.data));
  assert.equal(pv.data.shipments[0].items.length, 3);
  assert.equal(pv.data.shipments[0].matched_partner.name, 'Midwest Pharma Distribution LLC');
  const r = await tech.post('/api/receive/epcis', { site_id: siteId('Lakeside Surgery Center'), partner_id: pv.data.shipments[0].matched_partner.id, content });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.package_count, 3);
  assert.equal(r.data.transaction.source, 'epcis_xml');
  assert.match(r.data.transaction.raw_document_sha256, /^[0-9a-f]{64}$/);
});

test('package verification: received package verifies; unknown serial is suspect', async () => {
  const tech = await loginAs('tech.garcia');
  const site = siteId('Lakeside Surgery Center');
  const p = db.get("SELECT * FROM packages WHERE site_id = ? AND serial IS NOT NULL AND status = 'in_stock' AND hold_reason IS NULL AND expiry > ? LIMIT 1", site, todayIso())!;
  let r = await tech.post('/api/verify', { site_id: site, raw: buildGs1({ gtin: p.gtin, expiry: p.expiry, lot: p.lot, serial: p.serial }) });
  assert.equal(r.data.result, 'verified', JSON.stringify(r.data.checks));
  r = await tech.post('/api/verify', { site_id: site, raw: buildGs1({ gtin: p.gtin, expiry: p.expiry, lot: p.lot, serial: 'GHOST1' }) });
  assert.equal(r.data.result, 'not_verified');
  assert.equal(r.data.suspect, true);
});

test('investigation of a unit not in inventory identifies the product by GTIN for Form 3911', async () => {
  const rph = await loginAs('rph.miller');
  const site = siteId('Lakeside Surgery Center');
  const prod = db.get("SELECT * FROM products WHERE gtin IS NOT NULL AND category = 'rx' LIMIT 1")!;
  const r = await rph.post('/api/investigations', { site_id: site, gtin: prod.gtin, serial: 'GHOST2', lot: 'X1', expiry: '2028-01-31', source: 'verification_failure', reason: 'No receiving record' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.product_name, prod.name);
  assert.equal(r.data.package_id, null);
});

test('suspect -> illegitimate investigation sets a 24-hour FDA notification deadline', async () => {
  const tech = await loginAs('tech.garcia');
  const rph = await loginAs('rph.miller');
  const site = siteId('Lakeside Surgery Center');
  const p = db.get("SELECT * FROM packages WHERE site_id = ? AND status = 'in_stock' AND serial IS NOT NULL AND hold_reason IS NULL LIMIT 1", site)!;
  let r = await tech.post('/api/investigations', { site_id: site, package_id: p.id, reason: 'Seal appears tampered', source: 'manual' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(db.get('SELECT status FROM packages WHERE id = ?', p.id)!.status, 'quarantined');
  r = await rph.post(`/api/investigations/${r.data.id}/decide`, { decision: 'illegitimate', illegitimate_type: 'counterfeit', note: 'Manufacturer confirmed serial never issued', password: TEST_PASSWORD });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.fda_hours_remaining > 23 && r.data.fda_hours_remaining <= 24);
  assert.equal(r.data.form_3911.classification_of_notification, 'counterfeit');
  const close = await rph.post(`/api/investigations/${r.data.id}/update`, { close: true });
  assert.equal(close.status, 400, 'cannot close before notifications');
  r = await rph.post(`/api/investigations/${r.data.id}/update`, { fda_notified: true, fda_incident_number: 'FDA-3911-0001', partners_notified: true, disposition: 'Destroyed by reverse distributor', close: true });
  assert.equal(r.data.status, 'closed');
  assert.equal(db.get('SELECT status FROM packages WHERE id = ?', p.id)!.status, 'destroyed');
});

test('regulator request: compile TI/TS + EPCIS and respond with signature', async () => {
  const rph = await loginAs('rph.miller');
  const req = db.get("SELECT * FROM info_requests WHERE status = 'open' LIMIT 1")!;
  const d = await rph.get(`/api/info-requests/${req.id}`);
  assert.equal(d.data.preview.package_count, 1);
  assert.equal(d.data.preview.transactions[0].transaction_statement.affirmed, true);
  assert.equal(d.data.preview.epcis.type, 'EPCISDocument');
  const r = await rph.post(`/api/info-requests/${req.id}/respond`, { password: TEST_PASSWORD });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.request.status, 'responded');
});

test('dashboard, FEFO suggestions and reports', async () => {
  const rph = await loginAs('rph.miller');
  const d = (await rph.get('/api/dashboard')).data;
  assert.ok(d.kits.total >= 6);
  assert.ok(d.suggestions.some((s: any) => s.kit_code === 'CB-001' && s.replacement), 'atropine near expiry has a FEFO replacement');
  assert.equal(d.audit_chain.ok, true);
  const csv = await rph.get('/api/reports/expiry?days=60&format=csv');
  assert.match(String(csv.data), /^site,kit,location/);
  const prod = (await rph.get('/api/reports/productivity')).data;
  assert.ok(prod.fillers.length > 0);
});

test('audit trail: hash chain verifies and detects tampering', async () => {
  const admin = await loginAs('admin');
  let r = await admin.get('/api/audit/verify');
  assert.equal(r.data.ok, true);
  // Database triggers block edits; simulate an attacker with raw file access by dropping the trigger.
  assert.throws(() => db.run("UPDATE audit_log SET action = 'x' WHERE id = 5"), /append-only/);
  db.raw.exec('DROP TRIGGER audit_log_no_update');
  db.run("UPDATE audit_log SET details = '{\"tampered\":true}' WHERE id = 5");
  r = await admin.get('/api/audit/verify');
  assert.equal(r.data.ok, false);
  assert.equal(r.data.firstBrokenId, 5);
});

test('scan log: every scan a user enters is stored with its result, and cannot be altered', async () => {
  const tech = await loginAs('tech.garcia');
  const site = siteId('Lakeside Surgery Center');
  // Scans from the earlier workflow tests were stored by the server.
  const wrong = db.get("SELECT * FROM scan_events WHERE context = 'fill_slot' AND code = 'wrong_slot'")!;
  assert.equal(wrong.result, 'rejected');
  assert.ok(wrong.fill_id && wrong.kit_id && wrong.site_id);
  assert.ok(db.get("SELECT 1 FROM scan_events WHERE context = 'fill_slot' AND result = 'ok' AND package_id IS NOT NULL"));
  assert.ok(db.get("SELECT 1 FROM scan_events WHERE context = 'verify' AND result = 'suspect' AND serial = 'GHOST1'"));

  // Lookup with the camera, then an unreadable code typed on the receiving screen.
  const p = db.get('SELECT * FROM packages WHERE site_id = ? AND serial IS NOT NULL LIMIT 1', site)!;
  let r = await tech.post('/api/scan/parse', { raw: buildGs1({ gtin: p.gtin, expiry: p.expiry, lot: p.lot, serial: p.serial }), context: 'lookup', site_id: site, input_method: 'camera' });
  assert.equal(r.status, 200);
  r = await tech.post('/api/scan/parse', { raw: 'hello world', context: 'receiving', site_id: site, input_method: 'manual' });
  assert.equal(r.status, 200);
  const [unreadable, found] = db.all('SELECT * FROM scan_events ORDER BY id DESC LIMIT 2');
  assert.equal(unreadable.result, 'unreadable');
  assert.equal(unreadable.context, 'receiving');
  assert.equal(unreadable.input_method, 'manual');
  assert.equal(found.result, 'ok');
  assert.equal(found.input_method, 'camera');
  assert.equal(found.package_id, p.id);
  assert.equal(found.serial, p.serial);
  assert.equal(found.user_id, db.get("SELECT id FROM users WHERE username = 'tech.garcia'")!.id);

  // A scan the screen refused before calling the server is stored too.
  r = await tech.post('/api/scans', { context: 'fill_item', raw: 'MSS:1:A1', input_method: 'scanner', message: 'Slot label scanned before the medication' });
  assert.equal(r.status, 200);
  assert.equal(db.get('SELECT result FROM scan_events ORDER BY id DESC LIMIT 1')!.result, 'rejected');

  // Pharmacists, administrators and auditors can read it; technicians cannot.
  assert.equal((await tech.get('/api/scans')).status, 403);
  const rph = await loginAs('rph.miller');
  r = await rph.get(`/api/scans?site_id=${site}&q=${encodeURIComponent(p.serial)}`);
  assert.equal(r.status, 200);
  assert.ok(r.data.some((x: any) => x.package_id === p.id && x.context === 'lookup'));
  r = await rph.get('/api/scans?format=csv');
  assert.match(r.data, /^time_utc,user,site,screen,input,scanned/);

  // Append-only.
  assert.throws(() => db.run('DELETE FROM scan_events'), /append-only/);
  assert.throws(() => db.run("UPDATE scan_events SET result = 'ok'"), /append-only/);
});

test('DSCSA records cannot be deleted', () => {
  assert.throws(() => db.run('DELETE FROM transactions WHERE id = 1'), /6 years/);
  assert.throws(() => db.run('DELETE FROM signatures WHERE id = 1'), /immutable/);
});
