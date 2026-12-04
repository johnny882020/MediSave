// Usage: npm run fixture-server (in-memory test data on port 3100), then: node scripts/ui-walkthrough.cjs <output-dir>
// Requires Playwright (preinstalled in the dev container).
// Drives the real UI through the Deliverable 3 flow and captures screenshots.
const { chromium, devices } = require('playwright');
const path = require('path');
const fs = require('fs');

const BASE = 'http://localhost:3100';
const OUT = process.argv[2];
fs.mkdirSync(OUT, { recursive: true });
const GS = '\u001d';
const PW = 'MediSave!2026';
const gs1 = (gtin, serial, lot, yymmdd) => `01${gtin}${serial ? `21${serial}${GS}` : ''}10${lot}${GS}17${yymmdd}`;
const EPI = '00309991101100', ATR = '00309991103104', AMI = '00309991104033', ADE = '00309991105023', BIC = '00309991106501', DEX = '00309991107508', NAL = '00309991108017', ASA = '00309992201366';
const log = (...a) => console.log(...a);

async function login(page, user) {
  await page.goto(BASE + '/');
  await page.getByLabel('Username').fill(user);
  await page.getByLabel('Password').fill(PW);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForSelector('.content');
  await page.waitForLoadState('networkidle');
}
async function shot(page, name, full = true) {
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(250);
  if (full) await page.addStyleTag({ content: '.topbar,.sidebar,.sticky-actions{position:static!important}' });
  await page.waitForTimeout(100);
  await page.screenshot({ path: path.join(OUT, name), fullPage: full });
  log('shot', name);
}
async function scan(page, text) {
  const input = page.locator('input.scan-input');
  await input.fill(text);
  await input.press('Enter');
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(150);
}
async function feedback(page) {
  return (await page.locator('.feedback').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
}

(async () => {
  const browser = await chromium.launch();
  const desk = await browser.newContext({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: 2 });
  let page = await desk.newPage();
  page.on('pageerror', (e) => log('PAGE ERROR', e.message));

  // 1. Login
  await page.goto(BASE + '/');
  await page.waitForSelector('input[autocomplete="username"]');
  await shot(page, '01-login.png', false);

  // 2. Technician dashboard + kits
  await login(page, 'tech.garcia');
  await shot(page, '02-dashboard-technician.png');
  await page.goto(BASE + '/kits');
  await shot(page, '03-kits.png');

  // 3. Kit CB-002 (empty) -> labels -> fill
  await page.locator('.card', { hasText: 'CB-002' }).first().click();
  await page.waitForURL(/\/kits\/\d+$/);
  const kitUrl = page.url();
  await shot(page, '04-kit-empty.png');
  await page.goto(kitUrl + '/labels');
  await page.waitForSelector('.barcode svg');
  await shot(page, '05-labels.png');
  await page.goto(kitUrl);
  await page.getByRole('button', { name: /Fill kit/ }).click();
  await page.waitForURL(/\/fills\/\d+/);
  const fillUrl = page.url();

  // step 1 only: show the target slot highlighted
  await scan(page, gs1(EPI, 'S100003', 'EP24A17', '280128'));
  log('after item:', await feedback(page));
  await shot(page, '06-fill-step2-target-slot.png');
  await scan(page, 'MSS:1:A1');
  log('place:', await feedback(page));
  await shot(page, '07-fill-placed-ok.png');

  // wrong slot: atropine into A1
  await scan(page, gs1(ATR, 'S100008', 'AT2405', '271219'));
  await scan(page, 'MSS:1:A1');
  log('wrong slot:', await feedback(page));
  await shot(page, '08-fill-rejected-wrong-slot.png');

  // expired naloxone
  await scan(page, gs1(NAL, 'S100048', 'NX2209', '261114'));
  await scan(page, 'MSS:1:C1');
  log('expired:', await feedback(page));
  await shot(page, '09-fill-rejected-expired.png');

  // complete the kit
  const plan = [
    [gs1(EPI, 'S100004', 'EP24A17', '280128'), 'A1'], [gs1(EPI, 'S100005', 'EP24A17', '280128'), 'A1'],
    [gs1(ATR, 'S100008', 'AT2405', '271219'), 'A2'], [gs1(ATR, 'S100009', 'AT2405', '271219'), 'A2'],
    [gs1(AMI, 'S100014', 'AM2402', '280417'), 'A3'], [gs1(AMI, 'S100015', 'AM2402', '280417'), 'A3'],
    [gs1(ADE, 'S100018', 'AD2401', '270930'), 'B1'], [gs1(ADE, 'S100019', 'AD2401', '270930'), 'B1'],
    [gs1(BIC, 'S100022', 'SB2404', '270821'), 'B2'], [gs1(DEX, 'S100026', 'DX2403', '271030'), 'B3'],
    [gs1(NAL, 'S100030', 'NX2402', '280805'), 'C1'], [gs1(NAL, 'S100031', 'NX2402', '280805'), 'C1'],
    [gs1(ASA, null, 'ASA2410', '281103'), 'C2'],
  ];
  for (const [item, slot] of plan) {
    await scan(page, item);
    await scan(page, `MSS:1:${slot}`);
    const fb = await feedback(page);
    if (!fb.includes('placed')) log('UNEXPECTED', slot, fb);
  }
  await page.getByLabel('Tamper seal number').fill('S-104233');
  await shot(page, '10-fill-complete.png');

  // mobile view of the fill screen (reopen same session is not possible after submit, so capture now)
  const phone = await browser.newContext({ ...devices['iPhone 13'] });
  await phone.addCookies(await desk.cookies());
  const m = await phone.newPage();
  await m.goto(fillUrl);
  await m.waitForSelector('input.scan-input');
  await m.locator('input.scan-input').fill(gs1(EPI, 'S100003', 'EP24A17', '280128'));
  await m.locator('input.scan-input').press('Enter'); // already in kit -> shows target guidance first
  await m.waitForTimeout(500);
  await m.screenshot({ path: path.join(OUT, '11-mobile-fill.png'), fullPage: false });
  log('shot 11-mobile-fill.png');
  await m.goto(BASE + '/');
  await m.waitForSelector('.kpi');
  await m.waitForLoadState('networkidle');
  await m.screenshot({ path: path.join(OUT, '12-mobile-dashboard.png'), fullPage: false });
  log('shot 12-mobile-dashboard.png');
  await phone.close();

  await page.getByRole('button', { name: /Submit for verification/ }).click();
  await page.waitForURL(/\/kits\/\d+$/);
  await shot(page, '13-kit-awaiting-pharmacist.png');
  await page.locator('button[title="Sign out"]').click();

  // 4. Pharmacist: queue -> review -> sign
  await login(page, 'rph.miller');
  await page.goto(BASE + '/verify');
  await shot(page, '14-verify-queue.png');
  await page.locator('.card', { hasText: 'CB-002' }).first().click();
  await page.waitForURL(/\/verify\/\d+/);
  await page.waitForSelector('table.t');
  await shot(page, '15-review.png');
  await page.getByRole('button', { name: /Approve & sign/ }).click();
  await page.getByLabel('Re-enter your password to sign').fill(PW);
  await shot(page, '16-signature-dialog.png', false);
  await page.locator('.modal-foot').getByRole('button', { name: /Approve & sign/ }).click();
  await page.waitForURL(/\/verify$/);
  await page.goto(kitUrl);
  await shot(page, '17-kit-verified.png');
  await page.goto(BASE + '/');
  await shot(page, '18-dashboard-pharmacist.png');

  // pharmacist mobile review of the other pending kit (CB-101)
  const phone2 = await browser.newContext({ ...devices['iPhone 13'] });
  await phone2.addCookies(await desk.cookies());
  const m2 = await phone2.newPage();
  await m2.goto(BASE + '/verify');
  await m2.waitForSelector('.card');
  await m2.waitForLoadState('networkidle');
  await m2.screenshot({ path: path.join(OUT, '19-mobile-verify-queue.png') });
  log('shot 19-mobile-verify-queue.png');
  await phone2.close();

  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
