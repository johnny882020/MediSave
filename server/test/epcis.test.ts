import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseEpcisShipments, buildEpcisDocument } from '../src/lib/epcis.ts';

const xml = readFileSync(new URL('../../samples/inbound-shipment-epcis12.xml', import.meta.url), 'utf8');
const json = readFileSync(new URL('../../samples/inbound-shipment-epcis20.json', import.meta.url), 'utf8');

test('EPCIS 1.2 XML: expands SSCC aggregation, applies ILMD, reads TI/TS', () => {
  const { format, shipments } = parseEpcisShipments(xml);
  assert.equal(format, 'xml');
  assert.equal(shipments.length, 1);
  const s = shipments[0];
  assert.equal(s.items.length, 3);
  assert.ok(s.items.every((i) => i.lot === 'EP25C04' && i.expiry === '2028-03-31' && i.serial));
  assert.equal(s.seller.name, 'Midwest Pharma Distribution LLC');
  assert.equal(s.po, 'PO-26-3310');
  assert.equal(s.invoice, 'INV-991204');
  assert.equal(s.tsAffirmed, true);
  assert.equal(s.products[s.items[0].gtin].name, 'Epinephrine Injection (Abboject)');
  assert.deepEqual(s.warnings, []);
});

test('EPCIS 2.0 JSON-LD with Digital Link identifiers', () => {
  const { format, shipments } = parseEpcisShipments(json);
  assert.equal(format, 'json');
  assert.equal(shipments[0].items.length, 2);
  assert.equal(shipments[0].tsAffirmed, true);
  assert.equal(shipments[0].items[0].lot, 'EP25C09');
});

test('rejects files without a shipping event', () => {
  assert.throws(() => parseEpcisShipments('{"type":"EPCISDocument","epcisBody":{"eventList":[]}}'), /No shipping event/);
  assert.throws(() => parseEpcisShipments('<foo/>'), /Not an EPCIS document/);
});

test('export produces EPCIS 2.0 ObjectEvents', () => {
  const doc = buildEpcisDocument([{ bizStep: 'receiving', disposition: 'in_progress', eventTime: '2026-12-01T00:00:00Z', gtin: '00309991101100', serial: 'S1', lot: 'L1', expiry: '2028-01-31', tsAffirmed: true }], '0999000000017') as any;
  assert.equal(doc.type, 'EPCISDocument');
  assert.equal(doc.epcisBody.eventList[0].epcList[0], 'https://id.gs1.org/01/00309991101100/21/S1');
  assert.equal(doc.epcisBody.eventList[0].bizStep, 'receiving');
});
