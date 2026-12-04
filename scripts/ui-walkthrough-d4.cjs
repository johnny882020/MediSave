// Drives the real UI through the Deliverable 4 (DSCSA & compliance) flows and captures screenshots.
// Usage: node scripts/ui-walkthrough-d4.cjs <out-dir>   (npm run fixture-server first: in-memory test data on http://localhost:3100)
const { chromium, devices } = require('playwright');
const path = require('path');
const fs = require('fs');

const BASE = process.env.BASE ?? 'http://localhost:3100';
const OUT = process.argv[2] ?? 'docs/screenshots/deliverable-4';
const SAMPLES = path.join(__dirname, '..', 'samples');
fs.mkdirSync(OUT, { recursive: true });
const GS = '\u001d';
const PW = 'MediSave!2026';
const EPI = '00309991101100';
const gs1 = (gtin, serial, lot, yymmdd) => `01${gtin}21${serial}${GS}10${lot}${GS}17${yymmdd}`;
const log = (...a) => console.log(...a);

async function login(page, user) {
  await page.goto(BASE + '/');
  await page.getByLabel('Username').fill(user);
  await page.getByLabel('Password').fill(PW);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForSelector('.content');
  await page.waitForLoadState('networkidle');
}
async function logout(page) {
  await page.locator('button[title="Sign out"]').click();
  await page.waitForSelector('input[autocomplete="username"]');
}
async function shot(page, name, full = true) {
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(300);
  if (full) await page.addStyleTag({ content: '.topbar,.sidebar,.sticky-actions{position:static!important}' });
  await page.waitForTimeout(100);
  await page.screenshot({ path: path.join(OUT, name), fullPage: full });
  log('shot', name);
}
async function site(page, label) {
  await page.locator('select.site-select').selectOption({ label });
  await page.waitForLoadState('networkidle');
}
async function scan(page, text) {
  const input = page.locator('input.scan-input');
  await input.fill(text);
  await input.press('Enter');
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(200);
}
async function sign(page) {
  await page.locator('.modal input[type="password"]').fill(PW);
  await page.locator('.modal input[type="password"]').press('Enter');
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(300);
}
async function step(name, fn) {
  try {
    await fn();
  } catch (e) {
    log('STEP FAILED', name, e.message.split('\n')[0]);
  }
}

(async () => {
  const browser = await chromium.launch();
  const desk = await browser.newContext({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: 2, acceptDownloads: true });
  const page = await desk.newPage();
  page.on('pageerror', (e) => log('PAGE ERROR', e.message));
  page.on('console', (m) => m.type() === 'error' && log('CONSOLE', m.text()));

  await login(page, 'rph.miller');
  await site(page, 'Lakeside Surgery Center');

  // --- Receiving: EPCIS 2.0 shipment from an authorized wholesaler
  await step('epcis', async () => {
    await page.goto(BASE + '/receiving');
    await page.getByRole('tab', { name: /EPCIS file/ }).click();
    await page.locator('input[type="file"]').setInputFiles(path.join(SAMPLES, 'inbound-shipment-epcis20.json'));
    await page.waitForSelector('text=Matched partner');
    await shot(page, '01-receiving-epcis-preview.png');
    await page.getByRole('button', { name: /^Receive \d+ unit/ }).click();
    await page.waitForURL(/\/transactions\/\d+/);
    await shot(page, '02-transaction-ti-ts.png');
  });

  // --- Receiving: unauthorized trading partner is blocked
  await step('blocked', async () => {
    await page.goto(BASE + '/receiving');
    await scan(page, gs1(EPI, 'E990001', 'EP25C09', '280531'));
    await page.getByLabel('Seller (trading partner)').selectOption({ label: 'Bargain Med Supply Co. (not authorized)' });
    await page.locator('input[type="checkbox"]').last().check();
    await page.getByRole('button', { name: /Accept ownership/ }).click();
    await page.waitForSelector('.alert.red');
    await shot(page, '03-receiving-blocked-unauthorized.png');
  });

  // --- Inventory and a package's custody record
  await step('inventory', async () => {
    await page.goto(BASE + '/inventory');
    await shot(page, '04-inventory.png');
    await page.locator('table.t tbody tr.click').first().click();
    await page.waitForURL(/\/packages\/\d+/);
    await shot(page, '05-package-custody.png');
  });

  // --- Product verification: unknown serial -> suspect -> quarantine -> illegitimate determination
  await step('verify', async () => {
    await page.goto(BASE + '/verify-product');
    await scan(page, gs1(EPI, 'X7731904', 'EP25C09', '280531'));
    await page.waitForSelector('text=This is suspect product');
    await shot(page, '06-verify-product-suspect.png');
    await page.getByRole('button', { name: 'Quarantine & open investigation' }).click();
    await page.waitForURL(/\/investigations\/\d+/);
    await shot(page, '07-investigation-suspect.png');
    await page.getByRole('button', { name: 'Determine illegitimate' }).click();
    await page.locator('.modal textarea').fill('Serial not in any transaction record; manufacturer (Apex Generics) confirmed by phone it never commissioned this serial. Carton print differs from reference.');
    await sign(page);
    await page.waitForSelector('.countdown');
    await shot(page, '08-investigation-illegitimate-24h.png');
    await page.getByPlaceholder('FDA incident number').fill('FDA-3911-2026-01482');
    await page.getByRole('button', { name: 'Mark FDA notified' }).click();
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: 'Mark partners notified' }).click();
    await page.waitForLoadState('networkidle');
    await shot(page, '09-investigation-notified.png');
    await page.goto(BASE + '/investigations');
    await shot(page, '10-investigations-list.png');
  });

  // --- Recalls: unit pinpointed to kit and slot; resolve with e-signature
  await step('recalls', async () => {
    await site(page, 'Northgate Outpatient Clinic');
    await page.goto(BASE + '/recalls');
    await shot(page, '11-recalls-affected-units.png');
    await page.getByRole('button', { name: 'Resolve' }).first().click();
    await page.getByPlaceholder('What you checked or did').fill('Removed vial from ANA-101 slot during restock; quarantined in recall bin R-3.');
    await sign(page);
    await shot(page, '12-recall-resolved.png');
    await page.getByRole('button', { name: 'Sync with openFDA' }).click();
    await page.getByRole('button', { name: 'Sync with openFDA' }).waitFor({ timeout: 120000 });
    await page.waitForSelector('.toast >> text=openFDA');
    await page.getByRole('tab', { name: 'Recall list' }).click();
    await page.locator('select').filter({ hasText: 'Affecting my sites' }).selectOption({ index: 1 });
    await page.waitForLoadState('networkidle');
    await shot(page, '13-recall-list-openfda.png', false);
  });

  // --- Information request from the state board: tracing package + signed response
  await step('requests', async () => {
    await page.goto(BASE + '/requests');
    await shot(page, '14-info-requests.png');
    await page.locator('table.t tbody tr.click').first().click();
    await page.waitForURL(/\/requests\/\d+/);
    await shot(page, '15-info-request-tracing.png');
    await page.getByRole('button', { name: /Sign & mark responded/ }).click();
    await sign(page);
    await page.waitForSelector('.alert.green');
    await shot(page, '16-info-request-responded.png', false);
  });

  // --- Adverse events (MedWatch 3500)
  await step('ae', async () => {
    await site(page, 'Lakeside Surgery Center');
    await page.goto(BASE + '/adverse-events');
    await shot(page, '17-adverse-events.png');
    await page.locator('table.t tbody tr.click').first().click();
    await page.waitForURL(/\/adverse-events\/\d+/);
    await shot(page, '18-adverse-event-medwatch.png');
  });

  // --- Reports
  await step('reports', async () => {
    await page.goto(BASE + '/reports');
    await shot(page, '19-report-expiry.png');
    await page.getByRole('tab', { name: 'Productivity' }).click();
    await shot(page, '20-report-productivity.png');
    await page.getByRole('tab', { name: 'Kit verification log' }).click();
    await shot(page, '21-report-verification-log.png');
    await page.getByRole('tab', { name: 'Expiry forecast' }).click();
    await shot(page, '22-report-forecast.png');
  });

  // --- Audit trail and chain verification
  await step('audit', async () => {
    await page.goto(BASE + '/audit');
    await page.getByRole('button', { name: /Verify integrity/ }).click();
    await page.waitForSelector('text=Chain intact');
    await page.locator('table.t tbody tr.click').nth(1).click();
    await shot(page, '23-audit-trail.png', false);
    await page.getByRole('tab', { name: 'Electronic signatures' }).click();
    await shot(page, '24-e-signatures.png');
  });

  // --- Administration (admin)
  await step('admin', async () => {
    await logout(page);
    await login(page, 'admin');
    await page.goto(BASE + '/admin');
    await shot(page, '25-admin-users.png');
    await page.getByRole('tab', { name: 'Sites' }).click();
    await page.getByRole('button', { name: 'Edit' }).first().click();
    await shot(page, '26-admin-site-settings.png', false);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('tab', { name: 'Products' }).click();
    await shot(page, '27-admin-products.png');
    await page.getByRole('tab', { name: 'Trading partners' }).click();
    const row = page.locator('tr', { hasText: 'Bargain Med Supply' });
    await row.getByRole('button', { name: 'Edit' }).click();
    await page.getByLabel('License number').fill('OH-WD-77104');
    await page.getByLabel('License state').fill('OH');
    await page.getByLabel('License expires').fill('2027-09-30');
    await page.locator('.modal').getByRole('button', { name: 'Save' }).click();
    await page.waitForLoadState('networkidle');
    await row.getByRole('button', { name: 'Authorize' }).click();
    await page.getByLabel('How you verified it').fill('Ohio Board of Pharmacy eLicense lookup, 2026-12-04');
    await shot(page, '28-admin-authorize-partner.png', false);
    await sign(page);
    await shot(page, '29-admin-partners.png');
    await page.getByRole('tab', { name: 'Kit templates' }).click();
    await page.locator('table.t tbody tr.click').first().click();
    await shot(page, '30-admin-templates.png');
  });

  // --- Mobile: technician
  await step('mobile', async () => {
    const mob = await browser.newContext({ ...devices['iPhone 13'] });
    const m = await mob.newPage();
    m.on('pageerror', (e) => log('PAGE ERROR (mobile)', e.message));
    await login(m, 'tech.garcia');
    await m.goto(BASE + '/more');
    await shot(m, '31-mobile-more.png', false);
    await m.goto(BASE + '/inventory');
    await shot(m, '32-mobile-inventory.png', false);
    await m.goto(BASE + '/verify-product');
    await scan(m, gs1(EPI, 'E900101', 'EP25C09', '280531'));
    await shot(m, '33-mobile-verify-ok.png', false);
    await mob.close();
  });

  await browser.close();
})();
