import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBarcode, buildGs1, gtinFromNdc10, ndc10Candidates, gs1Date, isValidGtin, parseEpc, ndc11 } from '../src/lib/gs1.ts';

const GTIN = gtinFromNdc10('0409490134');

test('GTIN built from NDC carries the "03" prefix and a valid check digit', () => {
  assert.equal(GTIN.length, 14);
  assert.equal(GTIN.slice(1, 3), '03');
  assert.ok(isValidGtin(GTIN));
  assert.ok(!isValidGtin(GTIN.slice(0, 13) + ((Number(GTIN[13]) + 1) % 10)));
});

test('parses a DSCSA DataMatrix element string with GS separators', () => {
  const p = parseBarcode(buildGs1({ gtin: GTIN, expiry: '2027-06-30', lot: 'EP24A17', serial: 'SN100045' }));
  assert.equal(p.kind, 'gs1');
  assert.equal(p.gtin, GTIN);
  assert.equal(p.ndc10, '0409490134');
  assert.equal(p.lot, 'EP24A17');
  assert.equal(p.serial, 'SN100045');
  assert.equal(p.expiry, '2027-06-30');
  assert.deepEqual(p.warnings, []);
});

test('accepts symbology identifier, <GS> placeholders and human-readable form', () => {
  const a = parseBarcode(`]d201${GTIN}17270630<GS>10ABC<GS>21XYZ`);
  assert.equal(a.lot, 'ABC');
  assert.equal(a.serial, 'XYZ');
  const b = parseBarcode(`(01)${GTIN}(17)270600(10)ABC(21)XYZ`);
  assert.equal(b.expiry, '2027-06-30', 'day 00 = last day of month');
  assert.equal(b.serial, 'XYZ');
});

test('serial-first order works too', () => {
  const p = parseBarcode(`01${GTIN}21SER1\u001d17280131\u001d10LOT9`);
  assert.equal(p.serial, 'SER1');
  assert.equal(p.expiry, '2028-01-31');
  assert.equal(p.lot, 'LOT9');
});

test('linear UPC-A carries NDC; supplement UPC does not', () => {
  const upc = '3' + '0409490134';
  const full = upc + (() => { let s = 0; for (let i = 0; i < 11; i++) s += Number(upc[10 - i]) * (i % 2 === 0 ? 3 : 1); return (10 - (s % 10)) % 10; })();
  const p = parseBarcode(full);
  assert.equal(p.kind, 'upc');
  assert.equal(p.ndc10, '0409490134');
  const s = parseBarcode('099900300013');
  assert.equal(s.kind, 'upc');
  assert.equal(s.ndc10, undefined);
  assert.equal(s.gtin, '00099900300013');
});

test('NDC 11-digit billing format maps back to 10-digit', () => {
  assert.deepEqual(ndc10Candidates('00409-4901-34'), ['0409490134']);
  assert.deepEqual(ndc10Candidates('0409-4901-34'), ['0409490134']);
  assert.deepEqual(ndc10Candidates('12345-0678-90'), ['1234567890']);
  assert.equal(ndc11('0409-4901-34'), '00409490134');
});

test('GS1 dates', () => {
  assert.equal(gs1Date('270229'), undefined, '2027 is not a leap year');
  assert.equal(gs1Date('280229'), '2028-02-29');
  assert.equal(gs1Date('271300'), undefined);
});

test('MediSave kit and slot labels', () => {
  assert.deepEqual(parseBarcode('MSK:CB-001').kitCode, 'CB-001');
  const s = parseBarcode('MSS:3:A2');
  assert.equal(s.kind, 'slot_label');
  assert.equal(s.templateId, 3);
  assert.equal(s.slotCode, 'A2');
});

test('EPC URNs and GS1 Digital Link', () => {
  const cp = GTIN.slice(1, 8), ref = GTIN[0] + GTIN.slice(8, 13);
  assert.deepEqual(parseEpc(`urn:epc:id:sgtin:${cp}.${ref}.ABC`), { gtin: GTIN, serial: 'ABC' });
  assert.deepEqual(parseEpc(`https://id.gs1.org/01/${GTIN}/21/X1`), { gtin: GTIN, serial: 'X1', lot: undefined });
  assert.equal(parseEpc('urn:epc:id:sscc:0999000.0000012345')?.sscc?.length, 18);
});

test('garbage is rejected', () => {
  assert.equal(parseBarcode('hello world').kind, 'unknown');
});
