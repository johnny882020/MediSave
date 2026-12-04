import type { Db, Row } from '../db.ts';
import type { Actor } from '../lib/audit.ts';
import { audit } from '../lib/audit.ts';
import type { SessionUser, Permission } from '../lib/security.ts';
import { can } from '../lib/security.ts';
import { HttpError, notFound } from '../lib/util.ts';

/** Everything a service call needs: the database and who is acting. */
export interface Ctx {
  db: Db;
  user: SessionUser;
  ip: string | null;
}

export const actorOf = (ctx: Ctx): Actor => ({ id: ctx.user.id, username: ctx.user.username, ip: ctx.ip });

export function log(ctx: Ctx, action: string, entityType: string, entityId: number | string | null, siteId: number | null, details: Record<string, unknown> = {}): void {
  audit(ctx.db, actorOf(ctx), { action, entityType, entityId, siteId, details });
}

export function requirePerm(ctx: Ctx, perm: Permission): void {
  if (!can(ctx.user.role, perm)) throw new HttpError(403, `Your role (${ctx.user.role}) is not permitted to perform this action (${perm})`);
}

export function requireSite(ctx: Ctx, siteId: number | null | undefined): number {
  if (!siteId) throw new HttpError(400, 'site_id is required');
  if (!ctx.user.site_ids.includes(Number(siteId))) throw new HttpError(403, 'You do not have access to this site');
  return Number(siteId);
}

export function siteFilter(ctx: Ctx, siteId: unknown, column = 'site_id'): { sql: string; params: number[] } {
  if (siteId) {
    requireSite(ctx, Number(siteId));
    return { sql: `${column} = ?`, params: [Number(siteId)] };
  }
  if (!ctx.user.site_ids.length) return { sql: '0', params: [] };
  return { sql: `${column} IN (${ctx.user.site_ids.map(() => '?').join(',')})`, params: ctx.user.site_ids };
}

export function mustGet(db: Db, table: string, id: number, what: string): Row {
  const r = db.get(`SELECT * FROM ${table} WHERE id = ?`, id);
  if (!r) throw notFound(what);
  return r;
}
