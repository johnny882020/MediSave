/**
 * GS1 barcode parsing for DSCSA product identifiers.
 *
 * DSCSA §582(a)(9) requires a "product identifier" on each package: the standardized numerical
 * identifier (NDC embedded in a GTIN), serial number, lot number and expiration date, encoded in a
 * 2D DataMatrix. This module turns raw scanner output (camera, keyboard-wedge or typed) into those
 * four data elements. It also handles linear UPC-A / EAN-13 codes used on OTC drugs and dietary
 * supplements, which carry only the product code.
 */

export interface ParsedBarcode {
  kind: 'gs1' | 'upc' | 'ean13' | 'gtin' | 'ndc' | 'kit_label' | 'slot_label' | 'unknown';
  raw: string;
  gtin?: string;
  ndc10?: string;
  serial?: string;
  lot?: string;
  expiry?: string; // YYYY-MM-DD
  sscc?: string;
  upc?: string;
  kitCode?: string;
  templateId?: number;
  slotCode?: string;
  ais?: Record<string, string>;
  warnings: string[];
}

const GS = '\u001d';

/** Fixed-length AIs (length of the data portion). Others are variable-length, FNC1-terminated. */
const FIXED: Record<string, number> = {
  '00': 18, '01': 14, '02': 14, '11': 6, '12': 6, '13': 6, '15': 6, '16': 6, '17': 6, '20': 2,
};
const VARIABLE_MAX: Record<string, number> = {
  '10': 20, '21': 20, '22': 20, '30': 8, '37': 8, '240': 30, '241': 30, '250': 30, '400': 30, '710': 20, '711': 20, '712': 20, '713': 20, '714': 20,
};
const KNOWN_AIS = [...Object.keys(FIXED), ...Object.keys(VARIABLE_MAX)];

export function gs1CheckDigit(digitsWithoutCheck: string): number {
  let sum = 0;
  const n = digitsWithoutCheck.length;
  for (let i = 0; i < n; i++) {
    const d = digitsWithoutCheck.charCodeAt(n - 1 - i) - 48;
    sum += i % 2 === 0 ? d * 3 : d;
  }
  return (10 - (sum % 10)) % 10;
}

export function isValidGtin(gtin: string): boolean {
  if (!/^\d{8}$|^\d{12,14}$/.test(gtin)) return false;
  return gs1CheckDigit(gtin.slice(0, -1)) === Number(gtin.at(-1));
}

/** Normalize GTIN-8/12/13 to GTIN-14. */
export function toGtin14(code: string): string {
  return code.padStart(14, '0');
}

/**
 * NDC-based GTIN-14 = indicator(1) + "03" + NDC10 + check digit.
 * Returns the 10-digit NDC when the GTIN carries the US NDC prefix "03".
 */
export function ndc10FromGtin(gtin14: string): string | undefined {
  if (gtin14.length !== 14) return undefined;
  if (gtin14.slice(1, 3) !== '03') return undefined;
  return gtin14.slice(3, 13);
}

export function gtinFromNdc10(ndc10: string, indicator = '0'): string {
  const body = indicator + '03' + ndc10;
  return body + gs1CheckDigit(body);
}

/** UPC-A for drugs = "3" + NDC10 + check digit. */
export function ndc10FromUpc(upc12: string): string | undefined {
  if (upc12.length !== 12 || upc12[0] !== '3') return undefined;
  return upc12.slice(1, 11);
}

/** Strip punctuation from an NDC. Returns the digit string (10 or 11 digits). */
export function ndcDigits(ndc: string): string {
  return ndc.replace(/[^0-9]/g, '');
}

/**
 * All 10-digit NDC candidates for an NDC string in any common form:
 *  - hyphenated 10-digit (4-4-2, 5-3-2, 5-4-1) -> the digits
 *  - 11-digit billing format (5-4-2, possibly hyphenated) -> drop the zero-padding of one segment
 */
export function ndc10Candidates(ndc: string): string[] {
  const trimmed = ndc.trim();
  const digits = ndcDigits(trimmed);
  if (digits.length === 10) return [digits];
  if (digits.length !== 11) return [];
  // 11-digit NDCs are always the 5-4-2 billing layout.
  const seg = [digits.slice(0, 5), digits.slice(5, 9), digits.slice(9)];
  const out: string[] = [];
  if (seg[0][0] === '0') out.push(seg[0].slice(1) + seg[1] + seg[2]); // 4-4-2
  if (seg[1][0] === '0') out.push(seg[0] + seg[1].slice(1) + seg[2]); // 5-3-2
  if (seg[2][0] === '0') out.push(seg[0] + seg[1] + seg[2].slice(1)); // 5-4-1
  return uniq(out);
}

/** Format NDC10 digits as a likely hyphenated form (5-3-2 default) when the real layout is unknown. */
export function formatNdc10(ndc10: string, layout: '4-4-2' | '5-3-2' | '5-4-1' = '5-3-2'): string {
  const [a, b] = layout.split('-').map(Number);
  return `${ndc10.slice(0, a)}-${ndc10.slice(a, a + b)}-${ndc10.slice(a + b)}`;
}

/** Convert a hyphenated 10-digit NDC to 11-digit 5-4-2 billing form. */
export function ndc11(ndc: string): string | undefined {
  const parts = ndc.split('-');
  if (parts.length !== 3) return undefined;
  const out = parts[0].padStart(5, '0') + parts[1].padStart(4, '0') + parts[2].padStart(2, '0');
  return out.length === 11 ? out : undefined;
}

/**
 * GS1 YYMMDD -> YYYY-MM-DD. DD = "00" means the last day of the month (GS1 General Specifications 7.12).
 * Century per GS1 7.12: pick the year within -49/+50 of the current year.
 */
export function gs1Date(yymmdd: string, now = new Date()): string | undefined {
  if (!/^\d{6}$/.test(yymmdd)) return undefined;
  const yy = Number(yymmdd.slice(0, 2));
  const mm = Number(yymmdd.slice(2, 4));
  let dd = Number(yymmdd.slice(4, 6));
  if (mm < 1 || mm > 12) return undefined;
  const cur = now.getUTCFullYear();
  const curCentury = Math.floor(cur / 100) * 100;
  let year = curCentury + yy;
  if (year - cur > 50) year -= 100;
  else if (cur - year > 49) year += 100;
  const lastDay = new Date(Date.UTC(year, mm, 0)).getUTCDate();
  if (dd === 0) dd = lastDay;
  if (dd > lastDay) return undefined;
  return `${year}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

function uniq<T>(a: T[]): T[] {
  return [...new Set(a)];
}

/** Normalize the different ways scanners and people represent the FNC1 / GS separator. */
function normalizeRaw(input: string): string {
  let s = input.replace(/\r|\n/g, '');
  // Symbology identifiers: ]d2 (DataMatrix GS1), ]C1 (GS1-128), ]Q3 (QR GS1), ]e0 (DataBar)
  s = s.replace(/^\](d2|C1|Q3|e0|d1)/, '');
  s = s.replace(/<GS>|\{GS\}|\[GS\]|\\x1d|\\u001d|<FNC1>|\^\]/gi, GS);
  if (s.startsWith(GS)) s = s.slice(1);
  return s;
}

function parseParenthesized(s: string): Record<string, string> | undefined {
  if (!/^\(\d{2,4}\)/.test(s)) return undefined;
  const out: Record<string, string> = {};
  const re = /\((\d{2,4})\)([^(]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) out[m[1]] = m[2].replace(new RegExp(GS, 'g'), '').trim();
  return out;
}

function parseElementString(s: string, warnings: string[]): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  let i = 0;
  while (i < s.length) {
    if (s[i] === GS) {
      i++;
      continue;
    }
    const ai = KNOWN_AIS.filter((a) => s.startsWith(a, i)).sort((a, b) => b.length - a.length)[0];
    if (!ai) {
      if (Object.keys(out).length === 0) return undefined;
      warnings.push(`Unrecognized data after position ${i}`);
      break;
    }
    i += ai.length;
    if (FIXED[ai]) {
      const v = s.slice(i, i + FIXED[ai]);
      if (v.length !== FIXED[ai]) return Object.keys(out).length ? (warnings.push(`AI (${ai}) truncated`), out) : undefined;
      out[ai] = v;
      i += FIXED[ai];
    } else {
      let end = s.indexOf(GS, i);
      if (end === -1) end = s.length;
      const v = s.slice(i, end);
      const max = VARIABLE_MAX[ai];
      if (v.length > max) {
        warnings.push(`AI (${ai}) exceeds ${max} characters; the separator (GS/FNC1) may have been dropped by the scanner`);
      }
      out[ai] = v;
      i = end;
    }
  }
  return out;
}

/** Parse anything a user might scan into MediSave. */
export function parseBarcode(input: string, now = new Date()): ParsedBarcode {
  const raw = input;
  const warnings: string[] = [];
  const s = normalizeRaw(input.trim());

  // MediSave's own location labels (dual-barcode workflow, AJHP 2018).
  let m = /^MSK:([A-Za-z0-9-]+)$/.exec(s);
  if (m) return { kind: 'kit_label', raw, kitCode: m[1], warnings };
  m = /^MSS:(\d+):([A-Za-z0-9-]+)$/.exec(s);
  if (m) return { kind: 'slot_label', raw, templateId: Number(m[1]), slotCode: m[2], warnings };

  // Hyphenated NDC typed by hand.
  if (/^\d{4,5}-\d{3,4}-\d{1,2}$/.test(s)) {
    const cands = ndc10Candidates(s);
    return { kind: 'ndc', raw, ndc10: cands[0], gtin: cands[0] ? gtinFromNdc10(cands[0]) : undefined, warnings };
  }

  // Plain numeric linear codes (an AI-01 element string is at least 16 digits, so these are unambiguous).
  if (/^\d+$/.test(s) && [8, 10, 11, 12, 13, 14].includes(s.length)) {
    if (s.length === 10 || s.length === 11) {
      const cands = ndc10Candidates(s);
      return { kind: 'ndc', raw, ndc10: cands[0], gtin: cands[0] ? gtinFromNdc10(cands[0]) : undefined, warnings };
    }
    if (!isValidGtin(s)) warnings.push('Check digit is invalid');
    const gtin = toGtin14(s);
    const upc = s.length === 12 ? s : undefined;
    const ndc10 = upc ? ndc10FromUpc(upc) : ndc10FromGtin(gtin);
    return { kind: upc ? 'upc' : s.length === 13 ? 'ean13' : 'gtin', raw, gtin, upc, ndc10, warnings };
  }

  const ais = parseParenthesized(s) ?? parseElementString(s, warnings);
  if (!ais || Object.keys(ais).length === 0) return { kind: 'unknown', raw, warnings: ['Not a recognized GS1 or MediSave barcode'] };

  const out: ParsedBarcode = { kind: 'gs1', raw, ais, warnings };
  const gtin = ais['01'] ?? ais['02'];
  if (gtin) {
    out.gtin = gtin;
    if (!isValidGtin(gtin)) warnings.push('GTIN check digit is invalid');
    out.ndc10 = ndc10FromGtin(gtin);
  }
  if (ais['21']) out.serial = ais['21'];
  if (ais['10']) out.lot = ais['10'];
  if (ais['00']) out.sscc = ais['00'];
  if (ais['17']) {
    out.expiry = gs1Date(ais['17'], now);
    if (!out.expiry) warnings.push(`Invalid expiration date "${ais['17']}"`);
  }
  if (out.gtin && out.ndc10 === undefined) warnings.push('GTIN does not embed a US NDC (not an "03" prefix); product may be OTC, a supplement or non-US');
  return out;
}

/** Build a GS1 element string (with GS separators) for label printing and tests. */
export function buildGs1(fields: { gtin: string; expiry?: string; lot?: string; serial?: string }): string {
  let s = '01' + fields.gtin;
  if (fields.expiry) s += '17' + fields.expiry.slice(2, 4) + fields.expiry.slice(5, 7) + fields.expiry.slice(8, 10);
  if (fields.lot) s += '10' + fields.lot + (fields.serial ? GS : '');
  if (fields.serial) s += '21' + fields.serial;
  return s;
}

/** Parse an EPC URN or GS1 Digital Link URI into GTIN/serial/lot/SSCC. */
export function parseEpc(id: string): { gtin?: string; serial?: string; lot?: string; sscc?: string } | undefined {
  let m = /^urn:epc:id:sgtin:(\d+)\.(\d+)\.(.+)$/.exec(id);
  if (m) return { gtin: sgtinToGtin(m[1], m[2]), serial: decodeURIComponent(m[3]) };
  m = /^urn:epc:class:lgtin:(\d+)\.(\d+)\.(.+)$/.exec(id);
  if (m) return { gtin: sgtinToGtin(m[1], m[2]), lot: decodeURIComponent(m[3]) };
  m = /^urn:epc:idpat:sgtin:(\d+)\.(\d+)\.\*$/.exec(id);
  if (m) return { gtin: sgtinToGtin(m[1], m[2]) };
  m = /^urn:epc:id:sscc:(\d+)\.(\d+)$/.exec(id);
  if (m) {
    const ext = m[2][0];
    const body = ext + m[1] + m[2].slice(1);
    return { sscc: body + gs1CheckDigit(body) };
  }
  m = /\/01\/(\d{14})(?:\/21\/([^/?#]+))?(?:\/10\/([^/?#]+))?/.exec(id);
  if (m) return { gtin: m[1], serial: m[2] ? decodeURIComponent(m[2]) : undefined, lot: m[3] ? decodeURIComponent(m[3]) : undefined };
  m = /\/00\/(\d{18})/.exec(id);
  if (m) return { sscc: m[1] };
  return undefined;
}

function sgtinToGtin(companyPrefix: string, itemRef: string): string {
  const body = itemRef[0] + companyPrefix + itemRef.slice(1);
  return body + gs1CheckDigit(body);
}

export function digitalLink(gtin: string, serial?: string | null, lot?: string | null): string {
  let s = `https://id.gs1.org/01/${gtin}`;
  if (serial) s += `/21/${encodeURIComponent(serial)}`;
  else if (lot) s += `/10/${encodeURIComponent(lot)}`;
  return s;
}
