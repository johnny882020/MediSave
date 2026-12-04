/**
 * Tamper-evident audit trail (21 CFR Part 11 §11.10(e)).
 *
 * Every create/modify/delete of an electronic record writes an entry with the operator, a
 * timestamp and the before/after values. Entries form a SHA-256 hash chain: each entry's hash
 * covers its own content and the previous entry's hash, so any edit, deletion or re-ordering of
 * history is detectable by verifyAuditChain(). The table is also protected by append-only
 * triggers at the database level.
 */
import type { Db } from '../db.ts';
import { canonicalJson, nowIso, sha256 } from './util.ts';

export const GENESIS = '0'.repeat(64);

export interface Actor {
  id: number | null;
  username: string | null;
  ip?: string | null;
}

export const SYSTEM_ACTOR: Actor = { id: null, username: 'system' };

export interface AuditInput {
  action: string;
  entityType?: string;
  entityId?: number | string | null;
  siteId?: number | null;
  details?: Record<string, unknown>;
}

function entryHash(e: {
  ts: string;
  user_id: number | null;
  username: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  site_id: number | null;
  details: string;
  ip: string | null;
  prev_hash: string;
}): string {
  return sha256(
    canonicalJson({
      ts: e.ts,
      user_id: e.user_id,
      username: e.username,
      action: e.action,
      entity_type: e.entity_type,
      entity_id: e.entity_id,
      site_id: e.site_id,
      details: e.details,
      ip: e.ip,
      prev_hash: e.prev_hash,
    }),
  );
}

export function audit(db: Db, actor: Actor, input: AuditInput): void {
  db.tx(() => {
    const prev = db.get<{ hash: string }>('SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1')?.hash ?? GENESIS;
    const e = {
      ts: nowIso(),
      user_id: actor.id,
      username: actor.username,
      action: input.action,
      entity_type: input.entityType ?? null,
      entity_id: input.entityId === undefined || input.entityId === null ? null : String(input.entityId),
      site_id: input.siteId ?? null,
      details: canonicalJson(input.details ?? {}),
      ip: actor.ip ?? null,
      prev_hash: prev,
    };
    db.insert('audit_log', { ...e, hash: entryHash(e) });
  });
}

/** Field-level diff for update audit entries. */
export function diff(before: Record<string, unknown>, after: Record<string, unknown>): Record<string, { from: unknown; to: unknown }> {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const k of Object.keys(after)) {
    if (after[k] === undefined) continue;
    const a = before[k] ?? null;
    const b = after[k] ?? null;
    if (String(a) !== String(b)) out[k] = { from: a, to: b };
  }
  return out;
}

export interface ChainReport {
  ok: boolean;
  entries: number;
  firstBrokenId?: number;
  problem?: string;
  headHash: string;
}

export function verifyAuditChain(db: Db): ChainReport {
  let prev = GENESIS;
  let n = 0;
  for (const row of db.raw.prepare('SELECT * FROM audit_log ORDER BY id').iterate() as Iterable<any>) {
    n++;
    if (row.prev_hash !== prev) return { ok: false, entries: n, firstBrokenId: row.id, problem: 'Chain link broken (entry removed or re-ordered)', headHash: prev };
    const h = entryHash(row);
    if (h !== row.hash) return { ok: false, entries: n, firstBrokenId: row.id, problem: 'Entry content altered after recording', headHash: prev };
    prev = row.hash;
  }
  return { ok: true, entries: n, headHash: prev };
}
