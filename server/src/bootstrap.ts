/**
 * First start of a production install (SEED_DEMO=0): create the first administrator from
 * MEDISAVE_ADMIN_USERNAME / MEDISAVE_ADMIN_PASSWORD. The password is temporary: the server
 * forces a change at first sign-in, so the person who deployed the container never knows
 * the administrator's working password (21 CFR 11.300(b)).
 */
import type { Db } from './db.ts';
import { hashPassword, passwordProblems } from './lib/security.ts';
import { audit, SYSTEM_ACTOR } from './lib/audit.ts';
import { nowIso } from './lib/util.ts';

export function bootstrapAdmin(db: Db, env: NodeJS.ProcessEnv = process.env): 'exists' | 'created' {
  if (db.get<{ n: number }>('SELECT COUNT(*) AS n FROM users')!.n > 0) return 'exists';
  const username = (env.MEDISAVE_ADMIN_USERNAME ?? 'admin').trim();
  const password = env.MEDISAVE_ADMIN_PASSWORD ?? '';
  if (!/^[a-z0-9._-]{3,40}$/i.test(username)) throw new Error('MEDISAVE_ADMIN_USERNAME: 3-40 letters, digits, dot, dash or underscore');
  if (!password) throw new Error('The database has no users. Set MEDISAVE_ADMIN_PASSWORD (and optionally MEDISAVE_ADMIN_USERNAME) to create the first administrator, or SEED_DEMO=1 for demo data.');
  const problems = passwordProblems(password, username);
  if (problems.length) throw new Error(`MEDISAVE_ADMIN_PASSWORD must contain: ${problems.join(', ')}`);
  const now = nowIso();
  const id = db.insert('users', {
    username, role: 'admin', full_name: env.MEDISAVE_ADMIN_NAME?.trim() || 'Administrator',
    password_hash: hashPassword(password), password_changed_at: now, must_change_password: 1, created_at: now,
  });
  audit(db, SYSTEM_ACTOR, { action: 'user.created', entityType: 'user', entityId: id, details: { username, role: 'admin', bootstrap: true } });
  return 'created';
}
