import type { Express, Request, Response } from 'express';
import type { Db, Row } from './db.ts';
import type { Handler } from './app.ts';
import { clientIp } from './app.ts';
import type { Permission } from './lib/security.ts';
import {
  login, logout, SESSION_COOKIE, IDLE_TIMEOUT_MIN, ABSOLUTE_TIMEOUT_HOURS, checkPassword, hashPassword, assertStrongPassword,
  PERMISSIONS, SIGNATURE_MEANINGS, applySignature,
} from './lib/security.ts';
import { verifyAuditChain, diff } from './lib/audit.ts';
import { parseBarcode, ndc10Candidates } from './lib/gs1.ts';
import { HttpError, badRequest, int, isoDate, nowIso, oneOf, parseJson, str, toCsv, todayIso, addDays } from './lib/util.ts';
import { log, mustGet, requireSite, siteFilter, type Ctx } from './services/context.ts';
import * as inv from './services/inventory.ts';
import * as kits from './services/kits.ts';
import * as rc from './services/recalls.ts';
import * as comp from './services/compliance.ts';
import * as ins from './services/insights.ts';
import * as scans from './services/scanlog.ts';

type MakeHandler = (perm: Permission | null, fn: Handler) => (req: Request, res: Response) => Promise<void>;

const id = (req: Request) => {
  const n = Number(req.params.id);
  if (!Number.isInteger(n) || n <= 0) throw badRequest('Invalid id');
  return n;
};
const b = (req: Request): Row => (req.body && typeof req.body === 'object' ? req.body : {});

function sendCsv(res: Response, name: string, rows: Row[], columns?: string[]) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}-${todayIso()}.csv"`);
  res.send(toCsv(rows, columns));
}

const COOKIE_OPTS = (secure: boolean) => ({ httpOnly: true, sameSite: 'strict' as const, secure, path: '/', maxAge: ABSOLUTE_TIMEOUT_HOURS * 3600_000 });

export function registerRoutes(app: Express, db: Db, h: MakeHandler) {
  // ---------------------------------------------------------------- auth -------------------
  app.post('/api/auth/login', (req, res) => {
    const username = str(b(req).username, 'username', { required: true, max: 64 })!;
    const password = str(b(req).password, 'password', { required: true, max: 256 })!;
    const { token, user } = login(db, username, password, clientIp(req), req.get('user-agent') ?? null);
    res.cookie(SESSION_COOKIE, token, COOKIE_OPTS(req.secure || process.env.COOKIE_SECURE === '1'));
    res.json({ user, idle_timeout_minutes: IDLE_TIMEOUT_MIN });
  });
  app.post('/api/auth/logout', (req, res) => {
    logout(db, req.sessionToken, { id: req.user?.id ?? null, username: req.user?.username ?? null, ip: clientIp(req) });
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.json({ ok: true });
  });
  app.get('/api/auth/me', (req, res) => {
    if (!req.user) throw new HttpError(401, 'Not signed in');
    const sites = req.user.site_ids.length ? db.all(`SELECT * FROM sites WHERE id IN (${req.user.site_ids.map(() => '?').join(',')}) ORDER BY name`, ...req.user.site_ids) : [];
    res.json({ user: req.user, sites, idle_timeout_minutes: IDLE_TIMEOUT_MIN });
  });
  app.post('/api/auth/change-password', h(null, (ctx, req) => {
    const u = db.get('SELECT * FROM users WHERE id = ?', ctx.user.id)!;
    if (!checkPassword(String(b(req).current ?? ''), u.password_hash)) throw new HttpError(401, 'Current password is incorrect');
    const next = String(b(req).next ?? '');
    assertStrongPassword(next, u.username);
    if (checkPassword(next, u.password_hash)) throw badRequest('New password must differ from the current one');
    db.update('users', u.id, { password_hash: hashPassword(next), password_changed_at: nowIso(), must_change_password: 0 });
    log(ctx, 'auth.password_changed', 'user', u.id, null);
    return { ok: true };
  }));

  app.get('/api/meta', h(null, () => ({
    permissions: PERMISSIONS,
    signature_meanings: SIGNATURE_MEANINGS,
    removal_reasons: Object.keys(kits.REMOVAL_REASONS),
    illegitimate_types: comp.ILLEGITIMATE_TYPES,
    seriousness: comp.SERIOUSNESS,
    default_ts: inv.DEFAULT_TS,
    today: todayIso(),
  })));

  // ---------------------------------------------------------------- sites & users ----------
  app.get('/api/sites', h(null, (ctx) => (ctx.user.site_ids.length ? db.all(`SELECT * FROM sites WHERE id IN (${ctx.user.site_ids.map(() => '?').join(',')}) ORDER BY name`, ...ctx.user.site_ids) : [])));
  const siteFields = (x: Row) => ({
    name: str(x.name, 'name', { max: 120 }) ?? undefined,
    address: str(x.address, 'address', { max: 200 }) ?? undefined,
    city: str(x.city, 'city', { max: 80 }) ?? undefined,
    state: str(x.state, 'state', { max: 2 }) ?? undefined,
    zip: str(x.zip, 'zip', { max: 10 }) ?? undefined,
    phone: str(x.phone, 'phone', { max: 30 }) ?? undefined,
    gln: str(x.gln, 'gln', { max: 13 }) ?? undefined,
    state_license: str(x.state_license, 'state_license', { max: 40 }) ?? undefined,
    dea_number: str(x.dea_number, 'dea_number', { max: 12 }) ?? undefined,
    require_pharmacist_verification: x.require_pharmacist_verification === undefined ? undefined : x.require_pharmacist_verification ? 1 : 0,
    min_days_to_expiry: int(x.min_days_to_expiry, 'min_days_to_expiry', { min: 0, max: 365 }) ?? undefined,
  });
  app.post('/api/sites', h('sites.manage', (ctx, req) => {
    const data = siteFields(b(req));
    if (!data.name) throw badRequest('name is required');
    const sid = db.insert('sites', { ...data, created_at: nowIso() });
    log(ctx, 'site.created', 'site', sid, sid, data);
    return db.get('SELECT * FROM sites WHERE id = ?', sid);
  }));
  app.patch('/api/sites/:id', h('sites.manage', (ctx, req) => {
    const before = mustGet(db, 'sites', id(req), 'Site');
    const data = siteFields(b(req));
    db.update('sites', before.id, data);
    log(ctx, 'site.updated', 'site', before.id, before.id, diff(before, data));
    return db.get('SELECT * FROM sites WHERE id = ?', before.id);
  }));

  const publicUser = (u: Row) => {
    const { password_hash: _ph, ...rest } = u;
    return { ...rest, site_ids: db.all<{ site_id: number }>('SELECT site_id FROM user_sites WHERE user_id = ?', u.id).map((r) => r.site_id) };
  };
  app.get('/api/users', h('users.manage', () => db.all('SELECT * FROM users ORDER BY full_name').map(publicUser)));
  app.post('/api/users', h('users.manage', (ctx, req) => {
    const x = b(req);
    const username = str(x.username, 'username', { required: true, max: 40 })!;
    if (!/^[a-z0-9._-]{3,40}$/i.test(username)) throw badRequest('username: 3-40 letters, digits, dot, dash, underscore');
    if (db.get('SELECT id FROM users WHERE username = ?', username)) throw new HttpError(409, 'Username already exists. User IDs are never reused (21 CFR 11.300(a)).');
    const role = oneOf(x.role, 'role', ['admin', 'pharmacist', 'technician', 'auditor'] as const, { required: true })!;
    const password = String(x.password ?? '');
    assertStrongPassword(password, username);
    const uid = db.insert('users', {
      username, role,
      full_name: str(x.full_name, 'full_name', { required: true, max: 100 }),
      email: str(x.email, 'email', { max: 120 }),
      credentials: str(x.credentials, 'credentials', { max: 40 }),
      license_number: str(x.license_number, 'license_number', { max: 40 }),
      password_hash: hashPassword(password),
      password_changed_at: nowIso(),
      must_change_password: 1,
      created_at: nowIso(),
    });
    for (const s of (Array.isArray(x.site_ids) ? x.site_ids : [])) db.run('INSERT OR IGNORE INTO user_sites (user_id, site_id) VALUES (?, ?)', uid, Number(s));
    log(ctx, 'user.created', 'user', uid, null, { username, role, site_ids: x.site_ids });
    return publicUser(db.get('SELECT * FROM users WHERE id = ?', uid)!);
  }));
  app.patch('/api/users/:id', h('users.manage', (ctx, req) => {
    const before = mustGet(db, 'users', id(req), 'User');
    const x = b(req);
    const data: Row = {
      full_name: str(x.full_name, 'full_name', { max: 100 }) ?? undefined,
      email: str(x.email, 'email', { max: 120 }) ?? undefined,
      credentials: str(x.credentials, 'credentials', { max: 40 }) ?? undefined,
      license_number: str(x.license_number, 'license_number', { max: 40 }) ?? undefined,
      role: oneOf(x.role, 'role', ['admin', 'pharmacist', 'technician', 'auditor'] as const) ?? undefined,
      active: x.active === undefined ? undefined : x.active ? 1 : 0,
    };
    if (before.id === ctx.user.id && (data.active === 0 || (data.role && data.role !== 'admin'))) throw badRequest('You cannot deactivate or demote yourself');
    if (x.password) {
      assertStrongPassword(String(x.password), before.username);
      Object.assign(data, { password_hash: hashPassword(String(x.password)), password_changed_at: nowIso(), must_change_password: 1, failed_attempts: 0, locked_until: null });
    }
    db.tx(() => {
      db.update('users', before.id, data);
      if (Array.isArray(x.site_ids)) {
        db.run('DELETE FROM user_sites WHERE user_id = ?', before.id);
        for (const s of x.site_ids) db.run('INSERT OR IGNORE INTO user_sites (user_id, site_id) VALUES (?, ?)', before.id, Number(s));
      }
      if (data.active === 0) db.run('DELETE FROM sessions WHERE user_id = ?', before.id);
      const { password_hash: _a, ...auditable } = data;
      log(ctx, 'user.updated', 'user', before.id, null, { ...diff(before, auditable), ...(x.password ? { password: 'reset' } : {}), ...(Array.isArray(x.site_ids) ? { site_ids: x.site_ids } : {}) });
    });
    return publicUser(db.get('SELECT * FROM users WHERE id = ?', before.id)!);
  }));

  // ---------------------------------------------------------------- catalog ----------------
  app.get('/api/products', h(null, (_ctx, req) => {
    const where = ['1'];
    const params: string[] = [];
    if (req.query.search) {
      const s = `%${req.query.search}%`;
      where.push('(name LIKE ? OR generic_name LIKE ? OR ndc LIKE ? OR ndc10 LIKE ? OR gtin LIKE ? OR upc LIKE ?)');
      params.push(s, s, s, s, s, s);
    }
    if (req.query.category) (where.push('category = ?'), params.push(String(req.query.category)));
    if (req.query.active !== 'all') where.push('active = 1');
    return db.all(`SELECT * FROM products WHERE ${where.join(' AND ')} ORDER BY name LIMIT 500`, ...params);
  }));
  const productInput = (x: Row): inv.ProductInput => ({
    category: oneOf(x.category, 'category', ['rx', 'otc', 'supplement'] as const, { required: true })!,
    name: str(x.name, 'name', { required: true, max: 160 })!,
    generic_name: str(x.generic_name, 'generic_name', { max: 160 }),
    strength: str(x.strength, 'strength', { max: 120 }),
    dosage_form: str(x.dosage_form, 'dosage_form', { max: 80 }),
    route: str(x.route, 'route', { max: 80 }),
    package_description: str(x.package_description, 'package_description', { max: 200 }),
    ndc: str(x.ndc, 'ndc', { max: 14 }),
    gtin: str(x.gtin, 'gtin', { max: 14 }),
    upc: str(x.upc, 'upc', { max: 14 }),
    manufacturer: str(x.manufacturer, 'manufacturer', { max: 160 }),
    controlled_schedule: str(x.controlled_schedule, 'controlled_schedule', { max: 4 }),
    storage: str(x.storage, 'storage', { max: 80 }),
  });
  app.post('/api/products', h('catalog.manage', (ctx, req) => inv.createProduct(ctx, productInput(b(req)))));
  app.patch('/api/products/:id', h('catalog.manage', (ctx, req) => {
    const before = mustGet(db, 'products', id(req), 'Product');
    const x = b(req);
    const data = inv.normalizeProduct(productInput({ ...before, ...x }));
    delete data.id;
    delete data.created_at;
    if (x.active !== undefined) data.active = x.active ? 1 : 0;
    if (data.gtin && db.get('SELECT id FROM products WHERE gtin = ? AND id != ?', data.gtin, before.id)) throw new HttpError(409, 'Another product has this GTIN');
    db.update('products', before.id, data);
    log(ctx, 'product.updated', 'product', before.id, null, diff(before, data));
    return db.get('SELECT * FROM products WHERE id = ?', before.id);
  }));
  app.get('/api/products/lookup', h(null, async (_ctx, req) => {
    const ndc = str(req.query.ndc, 'ndc', { required: true, max: 14 })!;
    if (!ndc10Candidates(ndc).length) throw badRequest('Enter a 10- or 11-digit NDC');
    try {
      return { result: await inv.lookupNdc(ndc) };
    } catch {
      return { result: null, error: 'openFDA is unreachable' };
    }
  }));

  // ---------------------------------------------------------------- trading partners -------
  app.get('/api/partners', h(null, () => db.all('SELECT * FROM trading_partners ORDER BY name').map((p) => ({ ...p, authorization_problem: inv.partnerAuthorizationProblem(p) }))));
  const partnerFields = (x: Row) => ({
    name: str(x.name, 'name', { max: 160 }) ?? undefined,
    partner_type: oneOf(x.partner_type, 'partner_type', ['manufacturer', 'wholesale_distributor', 'repackager', 'dispenser', '3pl', 'reverse_distributor', 'supplement_supplier'] as const) ?? undefined,
    address: str(x.address, 'address', { max: 250 }) ?? undefined,
    gln: str(x.gln, 'gln', { max: 13 }) ?? undefined,
    license_number: str(x.license_number, 'license_number', { max: 60 }) ?? undefined,
    license_state: str(x.license_state, 'license_state', { max: 2 }) ?? undefined,
    license_expires: isoDate(x.license_expires, 'license_expires') ?? undefined,
    fda_registration: str(x.fda_registration, 'fda_registration', { max: 30 }) ?? undefined,
    contact_email: str(x.contact_email, 'contact_email', { max: 120 }) ?? undefined,
    contact_phone: str(x.contact_phone, 'contact_phone', { max: 30 }) ?? undefined,
    notes: str(x.notes, 'notes', { max: 1000 }) ?? undefined,
  });
  app.post('/api/partners', h('partners.manage', (ctx, req) => {
    const data = partnerFields(b(req));
    if (!data.name || !data.partner_type) throw badRequest('name and partner_type are required');
    const pid = db.insert('trading_partners', { ...data, authorized: 0, created_at: nowIso() });
    log(ctx, 'partner.created', 'trading_partner', pid, null, data);
    return db.get('SELECT * FROM trading_partners WHERE id = ?', pid);
  }));
  app.patch('/api/partners/:id', h('partners.manage', (ctx, req) => {
    const before = mustGet(db, 'trading_partners', id(req), 'Partner');
    const data: Row = partnerFields(b(req));
    // Changing licensing data voids the previous authorization check.
    if (['license_number', 'license_expires', 'license_state', 'fda_registration'].some((k) => data[k] !== undefined && data[k] !== before[k])) data.authorized = 0;
    db.update('trading_partners', before.id, data);
    log(ctx, 'partner.updated', 'trading_partner', before.id, null, diff(before, data));
    return db.get('SELECT * FROM trading_partners WHERE id = ?', before.id);
  }));
  app.post('/api/partners/:id/authorize', h('partners.manage', (ctx, req) => {
    const p = mustGet(db, 'trading_partners', id(req), 'Partner');
    const authorized = b(req).authorized !== false;
    if (authorized && !p.license_number && !p.fda_registration) throw badRequest('Record the license or FDA registration you verified before authorizing');
    if (authorized && p.license_expires && p.license_expires < todayIso()) throw badRequest('License is expired');
    const sig = applySignature(db, ctx.user, b(req).password, 'partner_authorization', 'trading_partner', p.id, { ...p, authorized }, ctx.ip);
    db.update('trading_partners', p.id, { authorized: authorized ? 1 : 0, authorization_verified_at: nowIso(), authorization_verified_by: ctx.user.id });
    log(ctx, authorized ? 'partner.authorized' : 'partner.deauthorized', 'trading_partner', p.id, null, { signature_id: sig.id, evidence: b(req).evidence });
    return db.get('SELECT * FROM trading_partners WHERE id = ?', p.id);
  }));

  // ---------------------------------------------------------------- inventory --------------
  app.get('/api/packages', h(null, (ctx, req) => {
    const f = siteFilter(ctx, req.query.site_id, 'p.site_id');
    const where = [f.sql];
    const params: (string | number)[] = [...f.params];
    if (req.query.status) (where.push('p.status = ?'), params.push(String(req.query.status)));
    else if (req.query.active !== 'all') where.push("p.status IN ('in_stock','in_kit','quarantined')");
    if (req.query.category) (where.push('pr.category = ?'), params.push(String(req.query.category)));
    if (req.query.hold) where.push('p.hold_reason IS NOT NULL');
    if (req.query.expiring_days) (where.push('p.expiry <= ?'), params.push(addDays(todayIso(), Number(req.query.expiring_days))));
    if (req.query.search) {
      const s = `%${req.query.search}%`;
      where.push('(pr.name LIKE ? OR p.lot LIKE ? OR p.serial LIKE ? OR p.gtin LIKE ? OR pr.ndc LIKE ? OR k.code LIKE ?)');
      params.push(s, s, s, s, s, s);
    }
    const rows = db.all(`${inv.PACKAGE_SELECT} WHERE ${where.join(' AND ')} ORDER BY p.expiry, p.id LIMIT 1000`, ...params);
    if (req.query.format === 'csv') {
      sendCsv(_res(req), 'inventory', rows, ['id', 'product_name', 'strength', 'product_ndc', 'gtin', 'serial', 'lot', 'expiry', 'status', 'hold_reason', 'kit_code', 'slot_code', 'storage_location', 'partner_name', 'transaction_date']);
      return;
    }
    return rows;
  }));
  app.get('/api/packages/:id', h(null, (ctx, req) => {
    const p = db.get(`${inv.PACKAGE_SELECT} WHERE p.id = ?`, id(req));
    if (!p) throw new HttpError(404, 'Package not found');
    requireSite(ctx, p.site_id);
    const pid = String(p.id);
    const history = db.all("SELECT id, ts, username, action, details FROM audit_log WHERE (entity_type = 'package' AND entity_id = ?) OR details LIKE ? OR details LIKE ? ORDER BY id", pid, `%"package_id":${pid},%`, `%"package_id":${pid}}%`).map((x) => ({ ...x, details: parseJson(x.details, {}) }));
    const recalls = db.all('SELECT m.*, r.recall_number, r.classification, r.reason FROM recall_matches m JOIN recalls r ON r.id = m.recall_id WHERE m.package_id = ?', p.id);
    const verifications = db.all('SELECT * FROM verifications WHERE package_id = ? ORDER BY id DESC', p.id);
    return { ...p, history, recalls, verifications };
  }));
  app.post('/api/scan/parse', h(null, (ctx, req) => {
    const x = b(req);
    const raw = str(x.raw, 'raw', { required: true, max: 500 })!;
    const context = oneOf(x.context, 'context', ['lookup', 'receiving', 'fill_item'] as const) ?? 'lookup';
    const fillId = int(x.fill_id, 'fill_id');
    let siteId = int(x.site_id, 'site_id');
    if (fillId) siteId = db.get<{ site_id: number }>('SELECT k.site_id FROM kit_fills f JOIN kits k ON k.id = f.kit_id WHERE f.id = ?', fillId)?.site_id ?? siteId;
    if (siteId && !ctx.user.site_ids.includes(siteId)) siteId = null;
    const parsed = parseBarcode(raw);
    const product = parsed.gtin || parsed.ndc10 || parsed.upc ? inv.findProduct(ctx, { gtin: parsed.gtin, ndc10: parsed.ndc10, upc: parsed.upc }) : undefined;
    let pkg = parsed.gtin && parsed.serial ? db.get(`${inv.PACKAGE_SELECT} WHERE p.gtin = ? AND p.serial = ?`, parsed.gtin, parsed.serial) : undefined;
    let kit = parsed.kind === 'kit_label' ? db.get('SELECT id, code, site_id FROM kits WHERE code = ?', parsed.kitCode) : undefined;
    if (pkg && !ctx.user.site_ids.includes(pkg.site_id)) pkg = undefined;
    if (kit && !ctx.user.site_ids.includes(kit.site_id)) kit = undefined;
    const found = !!(product || pkg || kit || parsed.kind === 'slot_label');
    scans.recordScan(ctx, {
      context, raw, parsed, input_method: scans.inputMethod(x.input_method), fill_id: fillId,
      site_id: siteId ?? pkg?.site_id ?? kit?.site_id ?? null,
      result: parsed.kind === 'unknown' ? 'unreadable' : found ? 'ok' : 'not_found',
      message: parsed.kind === 'unknown' ? parsed.warnings[0] : found ? null : 'Not in the catalog or inventory',
      product_id: product?.id ?? pkg?.product_id ?? null, package_id: pkg?.id ?? null, kit_id: kit?.id ?? null,
    });
    return { parsed, product: product ?? null, package: pkg ?? null, kit: kit ?? null };
  }));
  // Scans the screen refused before calling the server (e.g. a slot label scanned at the item step).
  app.post('/api/scans', h(null, (ctx, req) => {
    const x = b(req);
    const fillId = int(x.fill_id, 'fill_id');
    const fill = fillId ? db.get<{ kit_id: number; site_id: number }>('SELECT f.kit_id, k.site_id FROM kit_fills f JOIN kits k ON k.id = f.kit_id WHERE f.id = ?', fillId) : undefined;
    if (fill) requireSite(ctx, fill.site_id);
    scans.recordScan(ctx, {
      context: oneOf(x.context, 'context', scans.SCAN_CONTEXTS, { required: true })!,
      raw: str(x.raw, 'raw', { required: true, max: 500 })!,
      input_method: scans.inputMethod(x.input_method), result: 'rejected', code: 'wrong_step',
      message: str(x.message, 'message', { max: 300 }), fill_id: fill ? fillId : null, kit_id: fill?.kit_id ?? null, site_id: fill?.site_id ?? null,
    });
    return { ok: true };
  }));
  app.get('/api/scans', h('audit.read', (ctx, req, res) => {
    const q = req.query;
    const rows = scans.listScans(ctx, {
      site_id: q.site_id, user_id: q.user_id ? Number(q.user_id) : undefined,
      context: q.context ? String(q.context) : undefined, result: q.result ? String(q.result) : undefined,
      q: q.q ? String(q.q).slice(0, 60) : undefined, from: q.from ? String(q.from) : undefined, to: q.to ? String(q.to) : undefined,
      limit: q.format === 'csv' ? 5000 : 500,
    });
    if (q.format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="scan-log-${todayIso()}.csv"`);
      res.send(scans.scansCsv(rows));
      return undefined;
    }
    return rows;
  }));

  const receiveItems = (items: unknown): inv.ReceiveItem[] => {
    if (!Array.isArray(items)) throw badRequest('items must be an array');
    if (items.length > 2000) throw badRequest('Too many items');
    return items.map((it: Row, i) => ({
      product_id: int(it.product_id, `items[${i}].product_id`) ?? undefined,
      gtin: str(it.gtin, `items[${i}].gtin`, { max: 14 }) ?? undefined,
      ndc: str(it.ndc, `items[${i}].ndc`, { max: 14 }) ?? undefined,
      serial: str(it.serial, `items[${i}].serial`, { max: 20 }),
      lot: str(it.lot, `items[${i}].lot`, { max: 20 }),
      expiry: isoDate(it.expiry, `items[${i}].expiry`),
      quantity: int(it.quantity, `items[${i}].quantity`, { min: 1, max: 5000 }) ?? 1,
    }));
  };
  app.post('/api/receive', h('inventory.receive', (ctx, req) => {
    const x = b(req);
    return inv.receive(ctx, {
      site_id: int(x.site_id, 'site_id', { required: true })!,
      partner_id: int(x.partner_id, 'partner_id', { required: true })!,
      transaction_date: isoDate(x.transaction_date, 'transaction_date', { required: true })!,
      shipment_date: isoDate(x.shipment_date, 'shipment_date'),
      po_number: str(x.po_number, 'po_number', { max: 40 }),
      invoice_number: str(x.invoice_number, 'invoice_number', { max: 40 }),
      ts_affirmed: x.ts_affirmed === true,
      ts_text: str(x.ts_text, 'ts_text', { max: 2000 }),
      notes: str(x.notes, 'notes', { max: 1000 }),
      storage_location: str(x.storage_location, 'storage_location', { max: 80 }),
      items: receiveItems(x.items),
    });
  }));
  app.post('/api/receive/epcis/preview', h('inventory.receive', (ctx, req) => inv.previewEpcis(ctx, String(b(req).content ?? ''))));
  app.post('/api/receive/epcis', h('inventory.receive', (ctx, req) => {
    const x = b(req);
    try {
      return inv.receiveEpcis(ctx, {
        site_id: int(x.site_id, 'site_id', { required: true })!,
        partner_id: int(x.partner_id, 'partner_id', { required: true })!,
        content: String(x.content ?? ''),
        shipment_index: int(x.shipment_index, 'shipment_index', { min: 0 }) ?? 0,
        storage_location: str(x.storage_location, 'storage_location', { max: 80 }),
      });
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw badRequest(`EPCIS file could not be received: ${(e as Error).message}`);
    }
  }));
  app.get('/api/transactions', h(null, (ctx, req) => {
    const f = siteFilter(ctx, req.query.site_id, 't.site_id');
    return db.all(
      `SELECT t.id, t.site_id, t.direction, t.transaction_date, t.shipment_date, t.po_number, t.invoice_number, t.ts_affirmed, t.source, t.created_at,
              tp.name AS partner_name, u.full_name AS created_by_name,
              (SELECT SUM(quantity) FROM transaction_lines l WHERE l.transaction_id = t.id) AS units
         FROM transactions t LEFT JOIN trading_partners tp ON tp.id = t.partner_id LEFT JOIN users u ON u.id = t.created_by
        WHERE ${f.sql} ORDER BY t.id DESC LIMIT 500`,
      ...f.params,
    );
  }));
  app.get('/api/transactions/:id', h(null, (ctx, req) => {
    const t = db.get('SELECT t.*, tp.name AS partner_name, tp.address AS partner_address, tp.gln AS partner_gln, tp.license_number AS partner_license FROM transactions t LEFT JOIN trading_partners tp ON tp.id = t.partner_id WHERE t.id = ?', id(req));
    if (!t) throw new HttpError(404, 'Transaction not found');
    requireSite(ctx, t.site_id);
    const { raw_document, ...rest } = t;
    return { ...rest, has_raw_document: !!raw_document, lines: db.all('SELECT * FROM transaction_lines WHERE transaction_id = ?', t.id), packages: db.all(`${inv.PACKAGE_SELECT} WHERE p.transaction_id = ?`, t.id) };
  }));
  app.post('/api/packages/dispose', h('inventory.dispose', (ctx, req) => {
    const x = b(req);
    return comp.disposePackages(ctx, {
      site_id: int(x.site_id, 'site_id', { required: true })!,
      package_ids: (Array.isArray(x.package_ids) ? x.package_ids : []).map(Number),
      method: oneOf(x.method, 'method', ['destroyed', 'returned'] as const, { required: true })!,
      partner_id: int(x.partner_id, 'partner_id'),
      note: str(x.note, 'note', { max: 500 }) ?? undefined,
      password: String(x.password ?? ''),
    });
  }));

  // ---------------------------------------------------------------- templates & kits -------
  app.get('/api/templates', h(null, () => db.all("SELECT t.*, (SELECT COUNT(*) FROM template_slots s WHERE s.template_id = t.id) AS slot_count, (SELECT COUNT(*) FROM kits k WHERE k.template_id = t.id AND k.status != 'retired') AS kit_count FROM kit_templates t WHERE active = 1 ORDER BY name")));
  app.get('/api/templates/:id', h(null, (ctx, req) => kits.templateDetail(ctx, id(req))));
  app.post('/api/templates', h('templates.manage', (ctx, req) => {
    const x = b(req);
    return kits.createTemplate(ctx, {
      name: str(x.name, 'name', { required: true, max: 120 })!,
      kit_type: str(x.kit_type, 'kit_type', { max: 60 }),
      description: str(x.description, 'description', { max: 500 }),
      slots: (Array.isArray(x.slots) ? x.slots : []).map((s: Row, i: number) => ({
        slot_code: str(s.slot_code, `slots[${i}].slot_code`, { required: true, max: 12 })!,
        label: str(s.label, `slots[${i}].label`, { required: true, max: 120 })!,
        allowed_product_ids: (Array.isArray(s.allowed_product_ids) ? s.allowed_product_ids : []).map(Number),
        par_quantity: int(s.par_quantity, `slots[${i}].par_quantity`, { min: 1, max: 50 }) ?? 1,
        critical: s.critical !== false,
      })),
    });
  }));

  app.get('/api/kits', h(null, (ctx, req) => ins.listKits(ctx, req.query)));
  app.post('/api/kits', h('kits.manage', (ctx, req) => {
    const x = b(req);
    return kits.createKit(ctx, { site_id: int(x.site_id, 'site_id', { required: true })!, template_id: int(x.template_id, 'template_id', { required: true })!, code: str(x.code, 'code', { required: true, max: 24 })!, location: str(x.location, 'location', { max: 120 }) });
  }));
  app.get('/api/kits/:id', h(null, (ctx, req) => kits.kitDetail(ctx, id(req))));
  app.patch('/api/kits/:id', h('kits.manage', (ctx, req) => {
    const k = kits.getKit(ctx, id(req));
    const x = b(req);
    const data: Row = { location: str(x.location, 'location', { max: 120 }) ?? undefined };
    if (x.retire === true) {
      if (db.get("SELECT 1 FROM packages WHERE kit_id = ? AND status = 'in_kit'", k.id)) throw badRequest('Empty the kit before retiring it');
      data.status = 'retired';
    }
    db.update('kits', k.id, { ...data, updated_at: nowIso() });
    log(ctx, 'kit.updated', 'kit', k.id, k.site_id, diff(k, data));
    return kits.kitDetail(ctx, k.id);
  }));
  app.post('/api/kits/:id/opened', h('kits.fill', (ctx, req) => kits.markKitOpened(ctx, id(req), str(b(req).note, 'note', { max: 300 }))));
  app.post('/api/kits/:id/fills', h('kits.fill', (ctx, req) => kits.startFill(ctx, id(req))));
  app.get('/api/fills/:id', h(null, (ctx, req) => kits.fillDetail(ctx, id(req))));
  app.post('/api/fills/:id/place', h('kits.fill', (ctx, req) => {
    const x = b(req);
    const fillId = id(req);
    const slotRaw = String(x.slot ?? '');
    const fill = db.get<{ kit_id: number; site_id: number }>('SELECT f.kit_id, k.site_id FROM kit_fills f JOIN kits k ON k.id = f.kit_id WHERE f.id = ?', fillId);
    const rec = { context: 'fill_slot' as const, raw: slotRaw, fill_id: fill ? fillId : null, kit_id: fill?.kit_id ?? null, site_id: fill?.site_id ?? null, input_method: scans.inputMethod(x.input_method) };
    try {
      const r = kits.placeItem(ctx, fillId, { item: String(x.item ?? ''), slot: slotRaw, lot: str(x.lot, 'lot', { max: 20 }), expiry: isoDate(x.expiry, 'expiry') });
      const placed = db.get<{ id: number; product_id: number }>('SELECT id, product_id FROM packages WHERE id = (SELECT package_id FROM fill_scans WHERE fill_id = ? AND action = \'add\' ORDER BY id DESC LIMIT 1)', fillId);
      scans.recordScan(ctx, { ...rec, result: 'ok', message: `Item placed (${String(x.item ?? '').slice(0, 60)})`, package_id: placed?.id ?? null, product_id: placed?.product_id ?? null });
      return r;
    } catch (e) {
      const d = (e as HttpError & { details?: { code?: string } }).details;
      const code = d?.code ?? null;
      scans.recordScan(ctx, { ...rec, result: code === 'needs_lot_expiry' ? 'needs_input' : 'rejected', code, message: (e as Error).message });
      throw e;
    }
  }));
  app.post('/api/fills/:id/remove', h('kits.fill', (ctx, req) => kits.removeItem(ctx, id(req), int(b(req).package_id, 'package_id', { required: true })!, String(b(req).reason) as kits.RemovalReason)));
  app.post('/api/fills/:id/submit', h('kits.fill', (ctx, req) => kits.submitFill(ctx, id(req), { seal_number: str(b(req).seal_number, 'seal_number', { max: 40 }), notes: str(b(req).notes, 'notes', { max: 500 }), password: b(req).password ? String(b(req).password) : undefined })));
  app.post('/api/fills/:id/cancel', h('kits.fill', (ctx, req) => kits.cancelFill(ctx, id(req))));
  app.get('/api/verifications/pending', h('kits.verify', (ctx) => kits.pendingVerifications(ctx)));
  app.post('/api/fills/:id/review', h('kits.verify', (ctx, req) => kits.openReview(ctx, id(req))));
  app.post('/api/fills/:id/verify', h('kits.verify', (ctx, req) => kits.verifyFill(ctx, id(req), { decision: b(req).decision, password: String(b(req).password ?? ''), reason: str(b(req).reason, 'reason', { max: 500 }) })));

  // ---------------------------------------------------------------- recalls ----------------
  app.get('/api/recalls', h(null, (ctx, req) => {
    const where = ['1'];
    const params: string[] = [];
    if (req.query.scope !== 'all') {
      const f = siteFilter(ctx, req.query.site_id, 'm.site_id');
      where.push(`(r.source = 'manual' OR EXISTS (SELECT 1 FROM recall_matches m WHERE m.recall_id = r.id AND ${f.sql}))`);
      params.push(...f.params.map(String));
    }
    if (req.query.search) {
      const s = `%${req.query.search}%`;
      where.push('(r.recall_number LIKE ? OR r.product_description LIKE ? OR r.recalling_firm LIKE ?)');
      params.push(s, s, s);
    }
    return db.all(
      `SELECT r.id, r.source, r.recall_number, r.product_type, r.classification, r.status, r.recalling_firm, r.product_description, r.reason, r.report_date,
              (SELECT COUNT(*) FROM recall_matches m WHERE m.recall_id = r.id) AS matches,
              (SELECT COUNT(*) FROM recall_matches m WHERE m.recall_id = r.id AND m.status = 'open') AS open_matches
         FROM recalls r WHERE ${where.join(' AND ')} ORDER BY open_matches DESC, r.report_date DESC LIMIT 300`,
      ...params,
    );
  }));
  app.get('/api/recalls/:id', h(null, (ctx, req) => {
    const r = mustGet(db, 'recalls', id(req), 'Recall');
    const f = siteFilter(ctx, null, 'm.site_id');
    const matches = db.all(
      `SELECT m.*, p.lot, p.serial, p.expiry, p.status AS package_status, pr.name AS product_name, k.code AS kit_code, k.location AS kit_location, s.slot_code, st.name AS site_name, u.full_name AS resolved_by_name
         FROM recall_matches m JOIN packages p ON p.id = m.package_id JOIN products pr ON pr.id = p.product_id JOIN sites st ON st.id = m.site_id
         LEFT JOIN kits k ON k.id = m.kit_id LEFT JOIN template_slots s ON s.id = m.slot_id LEFT JOIN users u ON u.id = m.resolved_by
        WHERE m.recall_id = ? AND ${f.sql} ORDER BY m.status, k.code`,
      r.id, ...f.params,
    );
    return { ...r, ndc10_list: parseJson(r.ndc10_list, []), lots: parseJson(r.lots, []), gtins: parseJson(r.gtins, []), matches };
  }));
  app.post('/api/recalls', h('recalls.manage', (ctx, req) => {
    const x = b(req);
    const ndcs = (Array.isArray(x.ndcs) ? x.ndcs : String(x.ndcs ?? '').split(/[\s,;]+/)).filter(Boolean).flatMap((n: string) => ndc10Candidates(n));
    const gtins = (Array.isArray(x.gtins) ? x.gtins : String(x.gtins ?? '').split(/[\s,;]+/)).filter(Boolean).map((g: string) => g.replace(/\D/g, '').padStart(14, '0'));
    if (!ndcs.length && !gtins.length) throw badRequest('Provide at least one NDC or GTIN/UPC');
    const lots = (Array.isArray(x.lots) ? x.lots : String(x.lots ?? '').split(/[\s,;]+/)).filter(Boolean).map(String);
    const recallNumber = str(x.recall_number, 'recall_number', { max: 40 }) ?? `MAN-${Date.now()}`;
    const r = rc.upsertRecall(db, {
      source: 'manual', recall_number: recallNumber,
      product_type: oneOf(x.product_type, 'product_type', ['drug', 'supplement'] as const) ?? 'drug',
      classification: str(x.classification, 'classification', { max: 20 }),
      status: 'Ongoing',
      recalling_firm: str(x.recalling_firm, 'recalling_firm', { max: 160 }),
      product_description: str(x.product_description, 'product_description', { required: true, max: 1000 }),
      reason: str(x.reason, 'reason', { max: 1000 }),
      code_info: lots.length ? `Lots: ${lots.join(', ')}` : 'All lots',
      ndc10_list: ndcs, lots, gtins,
      recall_initiation_date: isoDate(x.recall_initiation_date, 'recall_initiation_date'),
      report_date: todayIso(),
    }, { id: ctx.user.id, username: ctx.user.username, ip: ctx.ip });
    const matched = rc.matchRecall(db, r.id, { id: ctx.user.id, username: ctx.user.username, ip: ctx.ip });
    return { id: r.id, new_matches: matched };
  }));
  app.post('/api/recalls/sync', h('recalls.manage', async (ctx, req) => {
    try {
      return await rc.syncOpenFda(db, { id: ctx.user.id, username: ctx.user.username, ip: ctx.ip }, int(b(req).days, 'days', { min: 1, max: 1825 }) ?? 365);
    } catch (e) {
      throw new HttpError(502, `openFDA sync failed: ${(e as Error).message}`);
    }
  }));
  app.get('/api/recall-matches', h(null, (ctx, req) => {
    const f = siteFilter(ctx, req.query.site_id, 'm.site_id');
    return db.all(
      `SELECT m.*, r.recall_number, r.classification, r.reason, r.product_type, p.lot, p.expiry, p.serial, pr.name AS product_name, k.code AS kit_code, k.location AS kit_location, s.slot_code
         FROM recall_matches m JOIN recalls r ON r.id = m.recall_id JOIN packages p ON p.id = m.package_id JOIN products pr ON pr.id = p.product_id
         LEFT JOIN kits k ON k.id = m.kit_id LEFT JOIN template_slots s ON s.id = m.slot_id
        WHERE ${f.sql} ${req.query.status ? 'AND m.status = ?' : ''} ORDER BY m.status = 'open' DESC, m.created_at DESC LIMIT 500`,
      ...f.params, ...(req.query.status ? [String(req.query.status)] : []),
    );
  }));
  app.post('/api/recall-matches/:id/resolve', h('recalls.resolve', (ctx, req) => comp.resolveRecallMatch(ctx, id(req), { resolution: oneOf(b(req).resolution, 'resolution', ['removed', 'not_affected'] as const, { required: true })!, note: String(b(req).note ?? ''), password: String(b(req).password ?? '') })));

  // ---------------------------------------------------------------- verification -----------
  app.post('/api/verify', h(null, async (ctx, req) => {
    const x = b(req);
    const input = { site_id: int(x.site_id, 'site_id', { required: true })!, raw: str(x.raw, 'raw', { max: 500 }) ?? undefined, gtin: str(x.gtin, 'gtin', { max: 14 }) ?? undefined, serial: str(x.serial, 'serial', { max: 20 }) ?? undefined, lot: str(x.lot, 'lot', { max: 20 }) ?? undefined, expiry: isoDate(x.expiry, 'expiry') ?? undefined };
    const raw = input.raw ?? [input.gtin && `GTIN ${input.gtin}`, input.serial && `SN ${input.serial}`, input.lot && `LOT ${input.lot}`, input.expiry && `EXP ${input.expiry}`].filter(Boolean).join(' ');
    const rec = { context: 'verify' as const, raw, site_id: ctx.user.site_ids.includes(input.site_id) ? input.site_id : null, input_method: input.raw ? scans.inputMethod(x.input_method) : 'manual' as const };
    try {
      const r = (await comp.verifyProduct(ctx, input)) as Row;
      scans.recordScan(ctx, { ...rec, result: r.result === 'verified' ? 'ok' : 'suspect', code: r.result, message: r.result === 'verified' ? 'Verified' : 'Not verified', product_id: r.product?.id ?? null, package_id: r.package_id ?? r.package?.id ?? null });
      return r;
    } catch (e) {
      scans.recordScan(ctx, { ...rec, result: 'rejected', message: (e as Error).message });
      throw e;
    }
  }));
  app.get('/api/verify/history', h(null, (ctx, req) => {
    const f = siteFilter(ctx, req.query.site_id, 'v.site_id');
    return db.all(`SELECT v.*, u.full_name AS requested_by_name FROM verifications v LEFT JOIN users u ON u.id = v.requested_by WHERE ${f.sql} ORDER BY v.id DESC LIMIT 200`, ...f.params).map((v) => ({ ...v, reasons: parseJson(v.reasons, []) }));
  }));

  // ---------------------------------------------------------------- investigations ---------
  app.get('/api/investigations', h(null, (ctx, req) => {
    const f = siteFilter(ctx, req.query.site_id, 'i.site_id');
    return db.all(`SELECT i.*, pr.name AS product_name, u.full_name AS opened_by_name FROM investigations i LEFT JOIN products pr ON pr.id = i.product_id JOIN users u ON u.id = i.opened_by WHERE ${f.sql} ORDER BY i.status IN ('suspect','illegitimate') DESC, i.id DESC`, ...f.params);
  }));
  app.post('/api/investigations', h('investigations.open', (ctx, req) => {
    const x = b(req);
    return comp.openInvestigation(ctx, {
      site_id: int(x.site_id, 'site_id', { required: true })!,
      package_id: int(x.package_id, 'package_id'),
      gtin: str(x.gtin, 'gtin', { max: 14 }) ?? undefined, serial: str(x.serial, 'serial', { max: 20 }) ?? undefined,
      lot: str(x.lot, 'lot', { max: 20 }) ?? undefined, expiry: isoDate(x.expiry, 'expiry') ?? undefined,
      quantity: int(x.quantity, 'quantity', { min: 1 }) ?? 1,
      source: oneOf(x.source, 'source', ['verification_failure', 'manual', 'trading_partner_notice', 'fda_notice'] as const) ?? 'manual',
      reason: str(x.reason, 'reason', { required: true, max: 1000 })!,
    });
  }));
  app.get('/api/investigations/:id', h(null, (ctx, req) => comp.investigationDetail(ctx, id(req))));
  app.post('/api/investigations/:id/decide', h('investigations.decide', (ctx, req) => comp.decideInvestigation(ctx, id(req), { decision: oneOf(b(req).decision, 'decision', ['cleared', 'illegitimate'] as const, { required: true })!, note: String(b(req).note ?? ''), illegitimate_type: b(req).illegitimate_type, password: String(b(req).password ?? '') })));
  app.post('/api/investigations/:id/update', h('investigations.decide', (ctx, req) => {
    const x = b(req);
    return comp.updateIllegitimate(ctx, id(req), { fda_notified: x.fda_notified === true, fda_incident_number: str(x.fda_incident_number, 'fda_incident_number', { max: 40 }) ?? undefined, partners_notified: x.partners_notified === true, disposition: str(x.disposition, 'disposition', { max: 200 }) ?? undefined, close: x.close === true });
  }));

  // ---------------------------------------------------------------- info requests ----------
  app.get('/api/info-requests', h(null, (ctx, req) => {
    const f = siteFilter(ctx, req.query.site_id);
    return db.all(`SELECT * FROM info_requests WHERE ${f.sql} ORDER BY status = 'open' DESC, due_at`, ...f.params).map((r) => ({ ...r, overdue: r.status === 'open' && r.due_at < nowIso() }));
  }));
  app.post('/api/info-requests', h('requests.manage', (ctx, req) => {
    const x = b(req);
    const parsed = x.raw ? parseBarcode(String(x.raw)) : null;
    return comp.createInfoRequest(ctx, {
      site_id: int(x.site_id, 'site_id', { required: true }),
      requester_type: oneOf(x.requester_type, 'requester_type', ['fda', 'state', 'trading_partner'] as const, { required: true }),
      requester_name: str(x.requester_name, 'requester_name', { required: true, max: 160 }),
      requester_contact: str(x.requester_contact, 'requester_contact', { max: 160 }),
      reason: oneOf(x.reason, 'reason', ['recall', 'suspect_product', 'illegitimate_product', 'other'] as const, { required: true }),
      gtin: parsed?.gtin ?? str(x.gtin, 'gtin', { max: 14 }),
      serial: parsed?.serial ?? str(x.serial, 'serial', { max: 20 }),
      lot: parsed?.lot ?? str(x.lot, 'lot', { max: 20 }),
      ndc10: x.ndc ? ndc10Candidates(String(x.ndc))[0] ?? null : parsed?.ndc10 && !parsed.gtin ? parsed.ndc10 : null,
      notes: str(x.notes, 'notes', { max: 1000 }),
    });
  }));
  app.get('/api/info-requests/:id', h(null, (ctx, req) => {
    const r = comp.infoRequestDetail(ctx, id(req));
    return { ...r, preview: comp.compileTracingPackage(ctx, r) };
  }));
  app.post('/api/info-requests/:id/respond', h('requests.manage', (ctx, req) => comp.respondInfoRequest(ctx, id(req), String(b(req).password ?? ''))));
  app.get('/api/info-requests/:id/download', h(null, (ctx, req, res) => {
    const r = comp.infoRequestDetail(ctx, id(req));
    const bundle = comp.compileTracingPackage(ctx, r);
    log(ctx, 'dscsa.tracing_package_exported', 'info_request', r.id, r.site_id, { packages: bundle.package_count });
    const kind = req.query.kind === 'epcis' ? 'epcis' : 'bundle';
    res.setHeader('Content-Disposition', `attachment; filename="medisave-request-${r.id}-${kind}.json"`);
    res.setHeader('Content-Type', kind === 'epcis' ? 'application/ld+json' : 'application/json');
    res.send(JSON.stringify(kind === 'epcis' ? bundle.epcis : { request: r, ...bundle }, null, 2));
  }));

  // ---------------------------------------------------------------- adverse events ---------
  app.get('/api/adverse-events', h(null, (ctx, req) => {
    const f = siteFilter(ctx, req.query.site_id, 'a.site_id');
    return db.all(`SELECT a.*, p.name AS product_name, p.category FROM adverse_events a LEFT JOIN products p ON p.id = a.product_id WHERE ${f.sql} ORDER BY a.id DESC`, ...f.params).map((a) => ({ ...a, seriousness: parseJson(a.seriousness, []) }));
  }));
  app.post('/api/adverse-events', h('adverse_events.manage', (ctx, req) => comp.saveAdverseEvent(ctx, null, b(req))));
  app.get('/api/adverse-events/:id', h(null, (ctx, req) => comp.adverseEventDetail(ctx, id(req))));
  app.put('/api/adverse-events/:id', h('adverse_events.manage', (ctx, req) => comp.saveAdverseEvent(ctx, id(req), b(req))));
  app.post('/api/adverse-events/:id/submit', h('adverse_events.manage', (ctx, req) => comp.submitAdverseEvent(ctx, id(req), { fda_report_number: str(b(req).fda_report_number, 'fda_report_number', { max: 40 }) ?? undefined })));

  // ---------------------------------------------------------------- insights & reports -----
  app.get('/api/dashboard', h(null, (ctx, req) => ins.dashboard(ctx, req.query.site_id)));
  app.get('/api/insights/suggestions', h(null, (ctx, req) => ins.fefoSuggestions(ctx, req.query.site_id, Number(req.query.days ?? 60))));
  app.get('/api/reports/expiry', h('reports.read', (ctx, req, res) => {
    const rows = ins.expiryReport(ctx, req.query.site_id, Number(req.query.days ?? 30));
    if (req.query.format === 'csv') return sendCsv(res, 'expiry-report', rows);
    return rows;
  }));
  app.get('/api/reports/productivity', h('reports.read', (ctx, req) => ins.productivityReport(ctx, req.query.site_id, String(req.query.from ?? addDays(todayIso(), -30)), String(req.query.to ?? todayIso()))));
  app.get('/api/reports/verifications', h('reports.read', (ctx, req, res) => {
    const rows = ins.verificationLog(ctx, req.query.site_id, String(req.query.from ?? addDays(todayIso(), -90)), String(req.query.to ?? todayIso()));
    if (req.query.format === 'csv') return sendCsv(res, 'kit-verification-log', rows);
    return rows;
  }));
  app.get('/api/reports/forecast', h('reports.read', (ctx, req) => ins.expiryForecast(ctx, req.query.site_id, Number(req.query.months ?? 6))));

  // ---------------------------------------------------------------- audit ------------------
  app.get('/api/audit', h('audit.read', (ctx, req, res) => {
    const where = ['1'];
    const params: (string | number)[] = [];
    if (ctx.user.role !== 'admin' && ctx.user.role !== 'auditor') {
      where.push(`(site_id IS NULL OR site_id IN (${ctx.user.site_ids.map(() => '?').join(',') || 'NULL'}))`);
      params.push(...ctx.user.site_ids);
    }
    if (req.query.entity_type) (where.push('entity_type = ?'), params.push(String(req.query.entity_type)));
    if (req.query.entity_id) (where.push('entity_id = ?'), params.push(String(req.query.entity_id)));
    if (req.query.username) (where.push('username = ?'), params.push(String(req.query.username)));
    if (req.query.action) (where.push('action LIKE ?'), params.push(`${req.query.action}%`));
    if (req.query.from) (where.push('ts >= ?'), params.push(String(req.query.from)));
    if (req.query.to) (where.push('ts <= ?'), params.push(String(req.query.to) + 'T23:59:59.999Z'));
    const limit = req.query.format === 'csv' ? 100000 : 200;
    const offset = Math.max(0, Number(req.query.offset ?? 0));
    const rows = db.all(`SELECT * FROM audit_log WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ? OFFSET ?`, ...params, limit, offset);
    if (req.query.format === 'csv') {
      log(ctx, 'audit.exported', 'audit_log', null, null, { rows: rows.length });
      return sendCsv(res, 'audit-trail', rows, ['id', 'ts', 'username', 'action', 'entity_type', 'entity_id', 'site_id', 'details', 'ip', 'prev_hash', 'hash']);
    }
    const total = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM audit_log WHERE ${where.join(' AND ')}`, ...params)!.n;
    return { total, rows: rows.map((r) => ({ ...r, details: parseJson(r.details, {}) })) };
  }));
  app.get('/api/audit/verify', h('audit.read', (ctx) => {
    const r = verifyAuditChain(db);
    log(ctx, 'audit.chain_verified', 'audit_log', null, null, { ok: r.ok, entries: r.entries });
    return r;
  }));
  app.get('/api/signatures', h('audit.read', (_ctx, req) => {
    const where = ['1'];
    const params: (string | number)[] = [];
    if (req.query.entity_type) (where.push('entity_type = ?'), params.push(String(req.query.entity_type)));
    if (req.query.entity_id) (where.push('entity_id = ?'), params.push(Number(req.query.entity_id)));
    return db.all(`SELECT * FROM signatures WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 500`, ...params);
  }));
}

// Express passes `res` as the third handler arg; this helper is only used where a handler
// received (ctx, req) and needs the response for CSV output.
function _res(req: Request): Response {
  return req.res as Response;
}

export type { Ctx };
