// Deliverable 5: first sign-in on a production install (container started with SEED_DEMO=0
// and MEDISAVE_ADMIN_PASSWORD). Usage: BASE=http://localhost:3200 node scripts/ui-walkthrough-d5.cjs <out-dir>
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const BASE = process.env.BASE ?? 'http://localhost:3200';
const OUT = process.argv[2] ?? 'docs/screenshots/deliverable-5';
const TEMP = process.env.TEMP_PASSWORD ?? 'Temp-Passw0rd!x';
const NEW = 'Clinic-Owned-Secret-9';
fs.mkdirSync(OUT, { recursive: true });
const shot = async (page, name) => {
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, name) });
  console.log('shot', name);
};

(async () => {
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 2 })).newPage();
  page.on('pageerror', (e) => console.log('PAGE ERROR', e.message));
  await page.goto(BASE + '/');
  await page.getByLabel('Username').fill('it.admin');
  await page.getByLabel('Password').fill(TEMP);
  await shot(page, '01-production-sign-in.png');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForSelector('text=Choose a new password');
  await page.getByLabel('Current password').fill(TEMP);
  await page.getByLabel('New password', { exact: true }).fill(NEW);
  await page.getByLabel('Confirm new password').fill(NEW.slice(0, -1));
  await shot(page, '02-forced-password-change.png');
  await page.getByLabel('Confirm new password').fill(NEW);
  await page.getByRole('button', { name: 'Change password' }).click();
  await page.waitForSelector('.content');
  await shot(page, '03-empty-install-dashboard.png');
  await page.goto(BASE + '/admin');
  await page.getByRole('tab', { name: 'Sites' }).click();
  await page.getByRole('button', { name: '+ Add site' }).click();
  await page.getByLabel('Name').fill('Riverside Ambulatory Surgery');
  await page.getByLabel('City').fill('Columbus');
  await page.getByRole('textbox', { name: 'State 2 letters' }).fill('OH');
  await page.getByLabel('GLN').fill('0999000000031');
  await shot(page, '04-first-site.png');
  await page.locator('.modal').getByRole('button', { name: 'Save' }).click();
  await page.waitForLoadState('networkidle');
  await page.goto(BASE + '/account');
  await shot(page, '05-my-account.png');
  await browser.close();
})();
