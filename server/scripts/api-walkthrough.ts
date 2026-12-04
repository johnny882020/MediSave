/**
 * Narrated API walkthrough: runs an in-memory database with the test fixtures and drives the real HTTP API through the
 * Scan -> Verify -> Stay ready flow. Prints Markdown (used for the Deliverable 2 report).
 *   node scripts/demo-flow.ts > ../docs/deliverable-2-api-demo.md
 */
import type { AddressInfo } from 'node:net';
import { Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { loadFixtures, TEST_PASSWORD } from '../test/fixtures.ts';
import { buildGs1 } from '../src/lib/gs1.ts';
import { addDays, todayIso } from '../src/lib/util.ts';

const db = new Db(':memory:');
loadFixtures(db);
const server = createApp(db).listen(0);
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const out: string[] = [];
const p = (s = '') => out.push(s);
const show = (o: unknown) => p('```json\n' + JSON.stringify(o, null, 2) + '\n```');

async function login(username: string) {
  const res = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: TEST_PASSWORD }) });
  const cookie = res.headers.get('set-cookie')!.split(';')[0];
  return async (method: string, path: string, body?: unknown) => {
    const b = body ?? (method === 'GET' ? undefined : {});
    const r = await fetch(base + path, { method, headers: { cookie, ...(b ? { 'content-type': 'application/json' } : {}) }, body: b ? JSON.stringify(b) : undefined });
    return { status: r.status, data: (await r.json()) as any };
  };
}

const tech = await login('tech.garcia');
const rph = await login('rph.chen');

p('# Deliverable 2: Working server, demo of a full flow through the API');
p();
p(`Run date: ${todayIso()}. Every call below is a real HTTP request to the server, against fresh demo data.`);
p();
p('## Step 0: Dashboard (pharmacist)');
const dash = (await rph('GET', '/api/dashboard')).data;
show({ kits: dash.kits, pending_verifications: dash.pending_verifications, open_recall_matches: dash.open_recall_matches, open_investigations: dash.open_investigations, audit_chain: { ok: dash.audit_chain.ok, entries: dash.audit_chain.entries } });
p('Top risks (AI readiness score):');
show(dash.top_risks.map((k: any) => ({ kit: k.code, status: k.status, score: k.risk.score, reasons: k.risk.reasons })));
p('FEFO recommendations:');
show(dash.suggestions.slice(0, 2).map((s: any) => s.action));

const kit = db.get("SELECT * FROM kits WHERE code = 'CB-002'")!;
p();
p('## Step 1: The technician starts filling kit CB-002 (Code Blue)');
const fillRes = await tech("POST", `/api/kits/${kit.id}/fills`);
if (fillRes.status !== 200) throw new Error(JSON.stringify(fillRes));
const fill = fillRes.data;
p(`Fill session #${fill.id}, status: \`${fill.status}\`, ${fill.kit.slots.length} slots.`);

const stock = (name: string, n: number) => db.all("SELECT pk.* FROM packages pk JOIN products pr ON pr.id = pk.product_id WHERE pk.site_id = ? AND pr.name = ? AND pk.status = 'in_stock' AND pk.hold_reason IS NULL AND pk.expiry >= ? ORDER BY pk.expiry DESC LIMIT ?", kit.site_id, name, addDays(todayIso(), 30), n);
const scan = (x: any) => buildGs1({ gtin: x.gtin, expiry: x.expiry, lot: x.lot, serial: x.serial ?? undefined });
const slot = (c: string) => `MSS:${kit.template_id}:${c}`;

p();
p('## Step 2: Dual scanning (medication DataMatrix + slot label). Examples of automatic blocks');
const epi = stock('Epinephrine Injection (Abboject)', 3);
p(`Scanned DataMatrix: \`${JSON.stringify(scan(epi[0]))}\``);
let r = await tech('POST', `/api/fills/${fill.id}/place`, { item: scan(epi[0]), slot: slot('B1') });
p(`**a. Wrong slot** (epinephrine into the adenosine slot), HTTP ${r.status}:`);
show(r.data);
const expired = db.get("SELECT * FROM packages WHERE site_id = ? AND expiry < ? AND status = 'in_stock'", kit.site_id, todayIso())!;
r = await tech('POST', `/api/fills/${fill.id}/place`, { item: scan(expired), slot: slot('C1') });
p(`**b. Expired drug**, HTTP ${r.status}:`);
show(r.data);
r = await tech('POST', `/api/fills/${fill.id}/place`, { item: buildGs1({ gtin: epi[0].gtin, expiry: '2028-01-31', lot: 'X1', serial: 'UNKNOWN77' }), slot: slot('A1') });
p(`**c. Serial number with no DSCSA receiving record**, HTTP ${r.status}:`);
show(r.data);

p();
p('**d. Correct scan:**');
r = await tech('POST', `/api/fills/${fill.id}/place`, { item: scan(epi[0]), slot: slot('A1') });
show({ ok: r.data.ok, slot: r.data.slot_code, product: r.data.product, lot: r.data.lot, expiry: r.data.expiry, serial: r.data.serial, days_to_expiry: r.data.days_to_expiry });
const plan: [string, string, number][] = [['A1', 'Epinephrine Injection (Abboject)', 2], ['A2', 'Atropine Sulfate Injection', 2], ['A3', 'Amiodarone HCl Injection', 2], ['B1', 'Adenosine Injection', 2], ['B2', 'Sodium Bicarbonate 8.4% Injection', 1], ['B3', 'Dextrose 50% Injection', 1], ['C1', 'Naloxone HCl Injection', 2]];
let n = 1;
for (const [s, name, k] of plan) for (const x of stock(name, k)) {
  const rr = await tech('POST', `/api/fills/${fill.id}/place`, { item: scan(x), slot: slot(s) });
  if (rr.status === 200) n++;
}
const asa = db.get("SELECT pk.* FROM packages pk JOIN products pr ON pr.id = pk.product_id WHERE pk.site_id = ? AND pr.name = 'Aspirin Chewable' AND pk.status = 'in_stock'", kit.site_id)!;
await tech('POST', `/api/fills/${fill.id}/place`, { item: `01${asa.gtin}17${asa.expiry.slice(2).replace(/-/g, '')}10${asa.lot}`, slot: slot('C2') });
n++;
p(`...${n} items placed in total.`);

p();
p('## Step 3: Submit for remote verification');
r = await tech('POST', `/api/fills/${fill.id}/submit`, { seal_number: 'SEAL-90210' });
p(`Status: \`${r.data.status}\`, rejected scans in this session: **${r.data.rejected_scans}** (feeds the error-rate report).`);

p();
p('## Step 4: The remote pharmacist reviews and signs electronically');
const queue = (await rph('GET', '/api/verifications/pending')).data;
show(queue.map((q: any) => ({ kit: q.kit_code, site: q.site_name, filled_by: q.started_by_name, items_added: q.items_added, rejected_scans: q.rejected_scans, submitted_at: q.submitted_at })));
r = await rph('POST', `/api/fills/${fill.id}/verify`, { decision: 'approve', password: 'wrong' });
p(`Attempt with a wrong password, HTTP ${r.status}: \`${r.data.error}\``);
r = await rph('POST', `/api/fills/${fill.id}/verify`, { decision: 'approve', password: TEST_PASSWORD });
const sig = db.get('SELECT * FROM signatures WHERE id = ?', r.data.signature_id)!;
p('Signature recorded (Part 11 §11.50/§11.70):');
show({ signer: sig.signer_name, role: sig.signer_role, meaning: sig.meaning, signed_at: sig.signed_at, record_sha256: sig.record_sha256 });
p(`Kit status after signing: \`${r.data.kit.status}\`, kit expiry: **${r.data.kit.expires_at}**`);

p();
p('## Step 5: Recall pinpointed to the exact kit and slot');
const rm = (await rph('GET', '/api/recall-matches?status=open')).data;
show(rm.map((m: any) => ({ recall: m.recall_number, class: m.classification, product: m.product_name, lot: m.lot, kit: m.kit_code, slot: m.slot_code, kit_location: m.kit_location, reason: m.reason })));

p();
p('## Step 6: Audit trail (last 5 entries) and chain integrity check');
const admin = await login('admin');
const aud = (await admin('GET', '/api/audit')).data;
show(aud.rows.slice(0, 5).map((a: any) => ({ ts: a.ts, user: a.username, action: a.action, entity: `${a.entity_type}#${a.entity_id}`, hash: a.hash.slice(0, 16) + '…' })));
show((await admin('GET', '/api/audit/verify')).data);

console.log(out.join('\n'));
server.close();
db.close();
