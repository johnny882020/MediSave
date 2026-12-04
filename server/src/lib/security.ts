/**
 * Authentication, authorization and electronic signatures (21 CFR Part 11 Subparts B & C).
 *
 *  - §11.10(d)  system access limited to authorized individuals (unique accounts, roles, sessions)
 *  - §11.10(g)  authority checks (role permissions per action)
 *  - §11.50     signature manifestation: printed name, date/time, meaning
 *  - §11.70     signature/record linking: signature stores the SHA-256 of the signed record
 *  - §11.100    signatures unique to one individual
 *  - §11.200    non-biometric signatures use two components (user ID + password); MediSave
 *               re-prompts for the password on every signing
 *  - §11.300    password controls: complexity, lockout after failed attempts, idle timeout
 */
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Db, Row } from '../db.ts';
import { HttpError, canonicalJson, nowIso, sha256 } from './util.ts';
import { audit, type Actor } from './audit.ts';

export type Role = 'admin' | 'pharmacist' | 'technician' | 'auditor';

export const PERMISSIONS = {
  'users.manage': ['admin'],
  'sites.manage': ['admin'],
  'settings.manage': ['admin'],
  'catalog.manage': ['admin', 'pharmacist'],
  'partners.manage': ['admin', 'pharmacist'],
  'templates.manage': ['admin', 'pharmacist'],
  'kits.manage': ['admin', 'pharmacist'],
  'kits.fill': ['pharmacist', 'technician'],
  'kits.verify': ['pharmacist'],
  'inventory.receive': ['pharmacist', 'technician'],
  'inventory.adjust': ['pharmacist', 'technician'],
  'inventory.dispose': ['pharmacist'],
  'recalls.manage': ['admin', 'pharmacist'],
  'recalls.resolve': ['pharmacist'],
  'investigations.open': ['pharmacist', 'technician'],
  'investigations.decide': ['pharmacist'],
  'requests.manage': ['admin', 'pharmacist'],
  'adverse_events.manage': ['pharmacist', 'technician'],
  'audit.read': ['admin', 'pharmacist', 'auditor'],
  'reports.read': ['admin', 'pharmacist', 'technician', 'auditor'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export interface SessionUser {
  id: number;
  username: string;
  full_name: string;
  role: Role;
  credentials: string | null;
  site_ids: number[];
  must_change_password: boolean;
}

export const SESSION_COOKIE = 'ms_session';
export const IDLE_TIMEOUT_MIN = Number(process.env.SESSION_IDLE_MINUTES ?? 15);
export const ABSOLUTE_TIMEOUT_HOURS = 12;
const MAX_FAILED = 5;
const LOCK_MINUTES = 15;

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function checkPassword(password: string, stored: string): boolean {
  const [alg, n, saltB64, hashB64] = stored.split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length, { N: Number(n), r: 8, p: 1 });
  return timingSafeEqual(actual, expected);
}

export function passwordProblems(pw: string, username?: string): string[] {
  const p: string[] = [];
  if (pw.length < 12) p.push('at least 12 characters');
  if (!/[a-z]/.test(pw) || !/[A-Z]/.test(pw)) p.push('upper- and lower-case letters');
  if (!/\d/.test(pw)) p.push('a digit');
  if (!/[^A-Za-z0-9]/.test(pw)) p.push('a symbol');
  if (username && pw.toLowerCase().includes(username.toLowerCase())) p.push('must not contain the username');
  return p;
}

export function assertStrongPassword(pw: string, username?: string): void {
  const p = passwordProblems(pw, username);
  if (p.length) throw new HttpError(400, `Password must contain: ${p.join(', ')}`);
}

export function can(role: Role, perm: Permission): boolean {
  return (PERMISSIONS[perm] as readonly Role[]).includes(role);
}

export function loadSessionUser(db: Db, userId: number): SessionUser | undefined {
  const u = db.get('SELECT * FROM users WHERE id = ? AND active = 1', userId);
  if (!u) return undefined;
  const siteIds =
    u.role === 'admin' || u.role === 'auditor'
      ? db.all<{ id: number }>('SELECT id FROM sites').map((r) => r.id)
      : db.all<{ site_id: number }>('SELECT site_id FROM user_sites WHERE user_id = ?', u.id).map((r) => r.site_id);
  return {
    id: u.id,
    username: u.username,
    full_name: u.full_name,
    role: u.role,
    credentials: u.credentials,
    site_ids: siteIds,
    must_change_password: !!u.must_change_password,
  };
}

export function login(db: Db, username: string, password: string, ip: string | null, userAgent: string | null): { token: string; user: SessionUser } {
  const u = db.get('SELECT * FROM users WHERE username = ?', username);
  const now = nowIso();
  const actor: Actor = { id: u?.id ?? null, username, ip };
  if (!u || !u.active) {
    audit(db, actor, { action: 'auth.login_failed', details: { reason: 'unknown or inactive user' } });
    throw new HttpError(401, 'Invalid username or password');
  }
  if (u.locked_until && u.locked_until > now) {
    audit(db, actor, { action: 'auth.login_blocked', entityType: 'user', entityId: u.id, details: { locked_until: u.locked_until } });
    throw new HttpError(423, `Account locked after repeated failed attempts. Try again after ${new Date(u.locked_until).toLocaleTimeString('en-US')}.`);
  }
  if (!checkPassword(password, u.password_hash)) {
    const attempts = u.failed_attempts + 1;
    const locked = attempts >= MAX_FAILED ? new Date(Date.parse(now) + LOCK_MINUTES * 60_000).toISOString() : null;
    db.update('users', u.id, { failed_attempts: locked ? 0 : attempts, locked_until: locked });
    audit(db, actor, { action: locked ? 'auth.account_locked' : 'auth.login_failed', entityType: 'user', entityId: u.id, details: { attempts } });
    throw new HttpError(401, 'Invalid username or password');
  }
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(Date.parse(now) + ABSOLUTE_TIMEOUT_HOURS * 3600_000).toISOString();
  db.insert('sessions', { token_hash: sha256(token), user_id: u.id, created_at: now, last_seen_at: now, expires_at: expires, ip, user_agent: userAgent?.slice(0, 200) });
  db.update('users', u.id, { failed_attempts: 0, locked_until: null, last_login_at: now });
  audit(db, actor, { action: 'auth.login', entityType: 'user', entityId: u.id });
  return { token, user: loadSessionUser(db, u.id)! };
}

export function resolveSession(db: Db, token: string | undefined): SessionUser | undefined {
  if (!token) return undefined;
  const th = sha256(token);
  const s = db.get('SELECT * FROM sessions WHERE token_hash = ?', th);
  if (!s) return undefined;
  const now = nowIso();
  const idleLimit = new Date(Date.parse(s.last_seen_at) + IDLE_TIMEOUT_MIN * 60_000).toISOString();
  if (s.expires_at < now || idleLimit < now) {
    db.run('DELETE FROM sessions WHERE token_hash = ?', th);
    audit(db, { id: s.user_id, username: null }, { action: 'auth.session_expired', entityType: 'user', entityId: s.user_id });
    return undefined;
  }
  db.run('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?', now, th);
  return loadSessionUser(db, s.user_id);
}

export function logout(db: Db, token: string | undefined, actor: Actor): void {
  if (!token) return;
  db.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token));
  audit(db, actor, { action: 'auth.logout', entityType: 'user', entityId: actor.id });
}

export const SIGNATURE_MEANINGS = {
  kit_verification: 'I verified the contents, lot numbers, expiration dates and slot placement of this kit',
  kit_rejection: 'I reviewed this kit and rejected it for correction',
  tech_check: 'Technology-assisted check: every item was barcode-verified with no exceptions',
  recall_resolution: 'I reviewed this recall match and attest to the recorded resolution',
  investigation_determination: 'I made the recorded determination for this suspect product investigation',
  info_request_response: 'I attest that the transaction information and transaction statements provided are complete and accurate',
  disposal: 'I authorized the disposal of the listed product',
  partner_authorization: 'I verified this trading partner is authorized under DSCSA (valid license/registration)',
} as const;
export type SignatureMeaning = keyof typeof SIGNATURE_MEANINGS;

/**
 * Apply an electronic signature. Requires the signer's password (re-authentication on every
 * signing) and links the signature to a SHA-256 hash of the signed record's content.
 */
export function applySignature(
  db: Db,
  user: SessionUser,
  password: unknown,
  meaning: SignatureMeaning,
  entityType: string,
  entityId: number,
  record: unknown,
  ip: string | null,
): Row {
  if (typeof password !== 'string' || !password) throw new HttpError(400, 'Password is required to sign');
  const u = db.get('SELECT * FROM users WHERE id = ?', user.id);
  if (!u || !checkPassword(password, u.password_hash)) {
    audit(db, { id: user.id, username: user.username, ip }, { action: 'esig.failed', entityType, entityId, details: { meaning } });
    throw new HttpError(401, 'Signature rejected: password is incorrect');
  }
  const signedAt = nowIso();
  const recordHash = sha256(canonicalJson(record));
  const sigHash = sha256(canonicalJson({ user_id: user.id, meaning, entityType, entityId, recordHash, signedAt }));
  const signerName = u.credentials ? `${u.full_name}, ${u.credentials}` : u.full_name;
  const id = db.insert('signatures', {
    user_id: user.id,
    signer_name: signerName,
    signer_username: u.username,
    signer_role: u.role,
    meaning: SIGNATURE_MEANINGS[meaning],
    entity_type: entityType,
    entity_id: entityId,
    record_sha256: recordHash,
    signed_at: signedAt,
    signature_sha256: sigHash,
  });
  audit(db, { id: user.id, username: user.username, ip }, { action: 'esig.applied', entityType, entityId, details: { signature_id: id, meaning, record_sha256: recordHash } });
  return db.get('SELECT * FROM signatures WHERE id = ?', id)!;
}
