import { createHash } from 'node:crypto';

export class HttpError extends Error {
  status: number;
  details?: unknown;
  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const badRequest = (msg: string, details?: unknown) => new HttpError(400, msg, details);
export const forbidden = (msg = 'Forbidden') => new HttpError(403, msg);
export const notFound = (what = 'Resource') => new HttpError(404, `${what} not found`);
export const conflict = (msg: string, details?: unknown) => new HttpError(409, msg, details);

/** Current timestamp, ISO-8601 UTC. Overridable for tests via MEDISAVE_NOW. */
export function nowIso(): string {
  return process.env.MEDISAVE_NOW ? new Date(process.env.MEDISAVE_NOW).toISOString() : new Date().toISOString();
}

export function todayIso(): string {
  return nowIso().slice(0, 10);
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(isoDate.length === 10 ? isoDate + 'T00:00:00Z' : isoDate);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (dates as YYYY-MM-DD). Negative when `to` is in the past. */
export function daysBetween(from: string, to: string): number {
  const a = Date.parse(from.slice(0, 10) + 'T00:00:00Z');
  const b = Date.parse(to.slice(0, 10) + 'T00:00:00Z');
  return Math.round((b - a) / 86_400_000);
}

/** Add N business days (Mon-Fri) to an ISO timestamp. Used for regulatory response deadlines. */
export function addBusinessDays(iso: string, n: number): string {
  const d = new Date(iso);
  let added = 0;
  while (added < n) {
    d.setUTCDate(d.getUTCDate() + 1);
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) added++;
  }
  return d.toISOString();
}

export function sha256(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Deterministic JSON (sorted keys) so hashes are reproducible. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      const val = (v as Record<string, unknown>)[k];
      if (val !== undefined) out[k] = sortKeys(val);
    }
    return out;
  }
  return v;
}

export function parseJson<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

export function str(v: unknown, field: string, opts: { required?: boolean; max?: number } = {}): string | null {
  if (v === undefined || v === null || v === '') {
    if (opts.required) throw badRequest(`${field} is required`);
    return null;
  }
  if (typeof v !== 'string' && typeof v !== 'number') throw badRequest(`${field} must be a string`);
  const s = String(v).trim();
  if (opts.required && !s) throw badRequest(`${field} is required`);
  if (opts.max && s.length > opts.max) throw badRequest(`${field} is too long (max ${opts.max})`);
  return s || null;
}

export function int(v: unknown, field: string, opts: { required?: boolean; min?: number; max?: number } = {}): number | null {
  if (v === undefined || v === null || v === '') {
    if (opts.required) throw badRequest(`${field} is required`);
    return null;
  }
  const n = Number(v);
  if (!Number.isInteger(n)) throw badRequest(`${field} must be an integer`);
  if (opts.min !== undefined && n < opts.min) throw badRequest(`${field} must be >= ${opts.min}`);
  if (opts.max !== undefined && n > opts.max) throw badRequest(`${field} must be <= ${opts.max}`);
  return n;
}

export function isoDate(v: unknown, field: string, opts: { required?: boolean } = {}): string | null {
  const s = str(v, field, opts);
  if (s === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) throw badRequest(`${field} must be a date (YYYY-MM-DD)`);
  return s;
}

export function oneOf<T extends string>(v: unknown, field: string, allowed: readonly T[], opts: { required?: boolean } = {}): T | null {
  const s = str(v, field, opts);
  if (s === null) return null;
  if (!allowed.includes(s as T)) throw badRequest(`${field} must be one of: ${allowed.join(', ')}`);
  return s as T;
}

export function toCsv(rows: Record<string, unknown>[], columns?: string[]): string {
  const cols = columns ?? (rows[0] ? Object.keys(rows[0]) : []);
  const esc = (v: unknown) => {
    if (v === null || v === undefined) return '';
    let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    // Neutralize spreadsheet formula injection.
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\r\n') + '\r\n';
}
