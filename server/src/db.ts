import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type Row = Record<string, any>;
export type Param = SQLInputValue | boolean | undefined;

const SCHEMA = String.raw`
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sites (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  address TEXT, city TEXT, state TEXT, zip TEXT, phone TEXT,
  gln TEXT,
  state_license TEXT,
  dea_number TEXT,
  require_pharmacist_verification INTEGER NOT NULL DEFAULT 1,
  min_days_to_expiry INTEGER NOT NULL DEFAULT 30,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name TEXT NOT NULL,
  email TEXT,
  role TEXT NOT NULL CHECK (role IN ('admin','pharmacist','technician','auditor')),
  credentials TEXT,
  license_number TEXT,
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  password_changed_at TEXT,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  last_login_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_sites (
  user_id INTEGER NOT NULL REFERENCES users(id),
  site_id INTEGER NOT NULL REFERENCES sites(id),
  PRIMARY KEY (user_id, site_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY,
  category TEXT NOT NULL CHECK (category IN ('rx','otc','supplement')),
  name TEXT NOT NULL,
  generic_name TEXT,
  strength TEXT,
  dosage_form TEXT,
  route TEXT,
  package_description TEXT,
  ndc TEXT,
  ndc10 TEXT,
  gtin TEXT,
  upc TEXT,
  manufacturer TEXT,
  dscsa_covered INTEGER NOT NULL DEFAULT 0,
  controlled_schedule TEXT,
  storage TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS products_gtin_uq ON products(gtin) WHERE gtin IS NOT NULL;
CREATE INDEX IF NOT EXISTS products_ndc10_ix ON products(ndc10);
CREATE INDEX IF NOT EXISTS products_upc_ix ON products(upc);

CREATE TABLE IF NOT EXISTS trading_partners (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  partner_type TEXT NOT NULL CHECK (partner_type IN ('manufacturer','wholesale_distributor','repackager','dispenser','3pl','reverse_distributor','supplement_supplier')),
  address TEXT,
  gln TEXT,
  license_number TEXT,
  license_state TEXT,
  license_expires TEXT,
  fda_registration TEXT,
  authorized INTEGER NOT NULL DEFAULT 0,
  authorization_verified_at TEXT,
  authorization_verified_by INTEGER REFERENCES users(id),
  contact_email TEXT,
  contact_phone TEXT,
  notes TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  direction TEXT NOT NULL CHECK (direction IN ('inbound','outbound_return','outbound_transfer','disposal')),
  partner_id INTEGER REFERENCES trading_partners(id),
  transaction_date TEXT NOT NULL,
  shipment_date TEXT,
  po_number TEXT,
  invoice_number TEXT,
  ts_affirmed INTEGER NOT NULL DEFAULT 0,
  ts_text TEXT,
  source TEXT NOT NULL CHECK (source IN ('manual','epcis_json','epcis_xml','system')),
  raw_document TEXT,
  raw_document_sha256 TEXT,
  notes TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS transaction_lines (
  id INTEGER PRIMARY KEY,
  transaction_id INTEGER NOT NULL REFERENCES transactions(id),
  product_id INTEGER REFERENCES products(id),
  product_name TEXT,
  strength TEXT,
  dosage_form TEXT,
  container_size TEXT,
  ndc TEXT,
  gtin TEXT,
  lot TEXT,
  expiry TEXT,
  quantity INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tl_tx_ix ON transaction_lines(transaction_id);

CREATE TABLE IF NOT EXISTS kit_templates (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  kit_type TEXT,
  description TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS template_slots (
  id INTEGER PRIMARY KEY,
  template_id INTEGER NOT NULL REFERENCES kit_templates(id),
  slot_code TEXT NOT NULL,
  label TEXT NOT NULL,
  allowed_product_ids TEXT NOT NULL DEFAULT '[]',
  par_quantity INTEGER NOT NULL DEFAULT 1,
  critical INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE (template_id, slot_code)
);

CREATE TABLE IF NOT EXISTS kits (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  template_id INTEGER NOT NULL REFERENCES kit_templates(id),
  code TEXT NOT NULL UNIQUE,
  location TEXT,
  status TEXT NOT NULL CHECK (status IN ('empty','in_progress','pending_verification','ready','needs_restock','action_required','retired')),
  seal_number TEXT,
  expires_at TEXT,
  last_verified_at TEXT,
  last_verified_by INTEGER REFERENCES users(id),
  opened_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS packages (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  product_id INTEGER REFERENCES products(id),
  gtin TEXT,
  ndc10 TEXT,
  serial TEXT,
  lot TEXT,
  expiry TEXT,
  status TEXT NOT NULL CHECK (status IN ('in_stock','in_kit','dispensed','quarantined','returned','destroyed','transferred')),
  hold_reason TEXT,
  transaction_id INTEGER REFERENCES transactions(id),
  transaction_line_id INTEGER REFERENCES transaction_lines(id),
  kit_id INTEGER REFERENCES kits(id),
  slot_id INTEGER REFERENCES template_slots(id),
  storage_location TEXT,
  received_at TEXT,
  verification_status TEXT,
  verified_at TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS packages_sgtin_uq ON packages(gtin, serial) WHERE serial IS NOT NULL AND gtin IS NOT NULL;
CREATE INDEX IF NOT EXISTS packages_kit_ix ON packages(kit_id);
CREATE INDEX IF NOT EXISTS packages_lot_ix ON packages(ndc10, lot);
CREATE INDEX IF NOT EXISTS packages_status_ix ON packages(site_id, status);

CREATE TABLE IF NOT EXISTS kit_fills (
  id INTEGER PRIMARY KEY,
  kit_id INTEGER NOT NULL REFERENCES kits(id),
  status TEXT NOT NULL CHECK (status IN ('in_progress','pending_verification','approved','rejected','cancelled')),
  started_by INTEGER NOT NULL REFERENCES users(id),
  started_at TEXT NOT NULL,
  submitted_at TEXT,
  seal_number TEXT,
  notes TEXT,
  reviewed_by INTEGER REFERENCES users(id),
  review_started_at TEXT,
  reviewed_at TEXT,
  rejection_reason TEXT,
  signature_id INTEGER REFERENCES signatures(id),
  auto_verified INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS kit_fills_kit_ix ON kit_fills(kit_id);

CREATE TABLE IF NOT EXISTS fill_scans (
  id INTEGER PRIMARY KEY,
  fill_id INTEGER NOT NULL REFERENCES kit_fills(id),
  ts TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  action TEXT NOT NULL CHECK (action IN ('add','remove','reject')),
  slot_id INTEGER REFERENCES template_slots(id),
  package_id INTEGER REFERENCES packages(id),
  raw TEXT,
  result TEXT NOT NULL,
  message TEXT
);
CREATE INDEX IF NOT EXISTS fill_scans_fill_ix ON fill_scans(fill_id);

CREATE TABLE IF NOT EXISTS recalls (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('openfda_drug','openfda_food','manual')),
  recall_number TEXT NOT NULL UNIQUE,
  product_type TEXT NOT NULL CHECK (product_type IN ('drug','supplement')),
  classification TEXT,
  status TEXT,
  recalling_firm TEXT,
  product_description TEXT,
  reason TEXT,
  code_info TEXT,
  ndc10_list TEXT NOT NULL DEFAULT '[]',
  lots TEXT NOT NULL DEFAULT '[]',
  gtins TEXT NOT NULL DEFAULT '[]',
  recall_initiation_date TEXT,
  report_date TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS recall_matches (
  id INTEGER PRIMARY KEY,
  recall_id INTEGER NOT NULL REFERENCES recalls(id),
  package_id INTEGER NOT NULL REFERENCES packages(id),
  site_id INTEGER NOT NULL REFERENCES sites(id),
  kit_id INTEGER REFERENCES kits(id),
  slot_id INTEGER REFERENCES template_slots(id),
  match_basis TEXT NOT NULL CHECK (match_basis IN ('ndc_lot','ndc_all_lots','gtin_lot','manual')),
  status TEXT NOT NULL CHECK (status IN ('open','removed','not_affected')),
  created_at TEXT NOT NULL,
  resolved_by INTEGER REFERENCES users(id),
  resolved_at TEXT,
  resolution_note TEXT,
  UNIQUE (recall_id, package_id)
);

CREATE TABLE IF NOT EXISTS verifications (
  id INTEGER PRIMARY KEY,
  site_id INTEGER REFERENCES sites(id),
  package_id INTEGER REFERENCES packages(id),
  gtin TEXT, serial TEXT, lot TEXT, expiry TEXT,
  result TEXT NOT NULL CHECK (result IN ('verified','not_verified')),
  reasons TEXT NOT NULL DEFAULT '[]',
  responder TEXT NOT NULL,
  requested_by INTEGER REFERENCES users(id),
  requested_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS investigations (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  package_id INTEGER REFERENCES packages(id),
  product_id INTEGER REFERENCES products(id),
  gtin TEXT, serial TEXT, lot TEXT, expiry TEXT,
  quantity INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL CHECK (source IN ('verification_failure','manual','trading_partner_notice','fda_notice')),
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('suspect','cleared','illegitimate','closed')),
  opened_by INTEGER NOT NULL REFERENCES users(id),
  opened_at TEXT NOT NULL,
  determination_by INTEGER REFERENCES users(id),
  determination_at TEXT,
  determination_note TEXT,
  illegitimate_type TEXT,
  fda_notification_due TEXT,
  fda_notified_at TEXT,
  fda_incident_number TEXT,
  partners_notified_at TEXT,
  disposition TEXT,
  closed_at TEXT
);

CREATE TABLE IF NOT EXISTS info_requests (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  requester_type TEXT NOT NULL CHECK (requester_type IN ('fda','state','trading_partner')),
  requester_name TEXT NOT NULL,
  requester_contact TEXT,
  reason TEXT NOT NULL CHECK (reason IN ('recall','suspect_product','illegitimate_product','other')),
  gtin TEXT, serial TEXT, lot TEXT, ndc10 TEXT,
  received_at TEXT NOT NULL,
  due_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','responded')),
  responded_at TEXT,
  responded_by INTEGER REFERENCES users(id),
  signature_id INTEGER REFERENCES signatures(id),
  response_sha256 TEXT,
  notes TEXT,
  created_by INTEGER REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS adverse_events (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  product_id INTEGER REFERENCES products(id),
  package_id INTEGER REFERENCES packages(id),
  lot TEXT,
  expiry TEXT,
  event_date TEXT NOT NULL,
  description TEXT NOT NULL,
  serious INTEGER NOT NULL DEFAULT 0,
  seriousness TEXT NOT NULL DEFAULT '[]',
  outcome TEXT,
  patient_age TEXT,
  patient_sex TEXT,
  reporter_name TEXT,
  status TEXT NOT NULL CHECK (status IN ('draft','submitted')),
  submitted_at TEXT,
  fda_report_number TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS signatures (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  signer_name TEXT NOT NULL,
  signer_username TEXT NOT NULL,
  signer_role TEXT NOT NULL,
  meaning TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id INTEGER NOT NULL,
  record_sha256 TEXT NOT NULL,
  signed_at TEXT NOT NULL,
  signature_sha256 TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  ts TEXT NOT NULL,
  user_id INTEGER,
  username TEXT,
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  site_id INTEGER,
  details TEXT NOT NULL DEFAULT '{}',
  ip TEXT,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_entity_ix ON audit_log(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS audit_ts_ix ON audit_log(ts);

-- Every barcode a user scans or types on a scanning screen, with what MediSave did with it.
-- Append-only: the scan record is part of the electronic record (21 CFR 11.10(e)).
CREATE TABLE IF NOT EXISTS scan_events (
  id INTEGER PRIMARY KEY,
  ts TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  site_id INTEGER REFERENCES sites(id),
  context TEXT NOT NULL CHECK (context IN ('lookup','receiving','fill_item','fill_slot','verify')),
  input_method TEXT CHECK (input_method IN ('camera','scanner','manual')),
  raw TEXT NOT NULL,
  kind TEXT,
  gtin TEXT, serial TEXT, lot TEXT, expiry TEXT, ndc10 TEXT, upc TEXT, kit_code TEXT, slot_code TEXT,
  result TEXT NOT NULL CHECK (result IN ('ok','rejected','not_found','unreadable','suspect','needs_input')),
  code TEXT,
  message TEXT,
  product_id INTEGER REFERENCES products(id),
  package_id INTEGER REFERENCES packages(id),
  kit_id INTEGER REFERENCES kits(id),
  fill_id INTEGER REFERENCES kit_fills(id)
);
CREATE INDEX IF NOT EXISTS scan_events_ts_ix ON scan_events(ts);
CREATE INDEX IF NOT EXISTS scan_events_site_ix ON scan_events(site_id, ts);
CREATE TRIGGER IF NOT EXISTS scan_events_no_update BEFORE UPDATE ON scan_events
BEGIN SELECT RAISE(ABORT, 'scan_events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS scan_events_no_delete BEFORE DELETE ON scan_events
BEGIN SELECT RAISE(ABORT, 'scan_events is append-only'); END;

-- 21 CFR Part 11 §11.10(e): audit trails and signatures must not obscure previously recorded information.
CREATE TRIGGER IF NOT EXISTS audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS signatures_no_update BEFORE UPDATE ON signatures
BEGIN SELECT RAISE(ABORT, 'signatures are immutable'); END;
CREATE TRIGGER IF NOT EXISTS signatures_no_delete BEFORE DELETE ON signatures
BEGIN SELECT RAISE(ABORT, 'signatures are immutable'); END;
-- DSCSA §582(d)(1)(A)(iii): dispensers retain transaction information/statements for not less than 6 years.
CREATE TRIGGER IF NOT EXISTS transactions_no_delete BEFORE DELETE ON transactions
BEGIN SELECT RAISE(ABORT, 'DSCSA records must be retained for 6 years'); END;
CREATE TRIGGER IF NOT EXISTS transaction_lines_no_delete BEFORE DELETE ON transaction_lines
BEGIN SELECT RAISE(ABORT, 'DSCSA records must be retained for 6 years'); END;
CREATE TRIGGER IF NOT EXISTS packages_no_delete BEFORE DELETE ON packages
BEGIN SELECT RAISE(ABORT, 'package records must be retained'); END;
`;

export class Db {
  raw: DatabaseSync;
  private txDepth = 0;

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.raw = new DatabaseSync(file);
    this.raw.exec('PRAGMA foreign_keys = ON;');
    if (file !== ':memory:') this.raw.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.raw.exec(SCHEMA);
  }

  private norm(params: Param[]): SQLInputValue[] {
    return params.map((p) => (p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p));
  }

  all<T = Row>(sql: string, ...params: Param[]): T[] {
    return this.raw.prepare(sql).all(...this.norm(params)) as T[];
  }

  get<T = Row>(sql: string, ...params: Param[]): T | undefined {
    return this.raw.prepare(sql).get(...this.norm(params)) as T | undefined;
  }

  run(sql: string, ...params: Param[]): { changes: number; lastId: number } {
    const r = this.raw.prepare(sql).run(...this.norm(params));
    return { changes: Number(r.changes), lastId: Number(r.lastInsertRowid) };
  }

  /** Insert a row from an object; returns new id. */
  insert(table: string, data: Record<string, Param>): number {
    const keys = Object.keys(data).filter((k) => data[k] !== undefined);
    const sql = `INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`;
    return this.run(sql, ...keys.map((k) => data[k])).lastId;
  }

  update(table: string, id: number, data: Record<string, Param>): void {
    const keys = Object.keys(data).filter((k) => data[k] !== undefined);
    if (!keys.length) return;
    this.run(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => data[k]), id);
  }

  /** Run fn in a transaction (nested calls use savepoints). */
  tx<T>(fn: () => T): T {
    const sp = `sp${this.txDepth}`;
    this.raw.exec(this.txDepth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
    this.txDepth++;
    try {
      const out = fn();
      this.txDepth--;
      this.raw.exec(this.txDepth === 0 ? 'COMMIT' : `RELEASE ${sp}`);
      return out;
    } catch (e) {
      this.txDepth--;
      this.raw.exec(this.txDepth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
      throw e;
    }
  }

  getSetting(key: string): string | undefined {
    return this.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key)?.value;
  }

  setSetting(key: string, value: string): void {
    this.run('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
  }

  close(): void {
    this.raw.close();
  }
}
