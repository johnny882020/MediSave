/**
 * EPCIS support. FDA's DSCSA interoperability guidance (Sept 2023, §VIII) recommends that trading
 * partners use the GS1 EPCIS standard to provide and maintain transaction information (TI) and
 * transaction statements (TS). MediSave:
 *   - imports inbound shipment files in EPCIS 1.2 XML (the format most US partners exchange today,
 *     per the GS1 US Healthcare implementation guideline) and EPCIS 2.0 JSON/JSON-LD;
 *   - exports its own events (receiving, dispensing, destroying, return shipping) as EPCIS 2.0
 *     JSON-LD for regulators and trading partners.
 */
import { XMLParser } from 'fast-xml-parser';
import { digitalLink, parseEpc } from './gs1.ts';

export interface NormalizedEvent {
  type: string;
  eventTime: string;
  action?: string;
  bizStep?: string;
  disposition?: string;
  epcs: string[];
  parentID?: string;
  childEPCs: string[];
  quantities: { epcClass: string; quantity: number }[];
  ilmd: { lot?: string; expiry?: string };
  bizTransactions: { type: string; value: string }[];
  sources: { type: string; id: string }[];
  destinations: { type: string; id: string }[];
  tsAffirmed?: boolean;
}

export interface MasterData {
  classes: Record<string, Record<string, string>>; // keyed by GTIN
  locations: Record<string, Record<string, string>>; // keyed by location id (SGLN / URI)
}

export interface ParsedShipment {
  eventTime: string;
  seller: { id?: string; name?: string; address?: string };
  buyer: { id?: string; name?: string; address?: string };
  po?: string;
  invoice?: string;
  despatchAdvice?: string;
  tsAffirmed: boolean;
  items: { gtin: string; serial?: string; lot?: string; expiry?: string; quantity: number }[];
  products: Record<string, { name?: string; ndc?: string; strength?: string; dosageForm?: string; containerSize?: string; manufacturer?: string }>;
  warnings: string[];
}

const shortVocab = (v: string | undefined) => (v ? v.replace(/^urn:epcglobal:cbv:(bizstep|disp|btt|sdt|bt):/, '').replace(/^https:\/\/ref\.gs1\.org\/cbv\/(BizStep|Disp|BTT|SDT)-/, '') : v);
const attrKey = (id: string) => id.replace(/^urn:epcglobal:cbv:mda[#:]/, '').replace(/^cbvmda:/, '').replace(/^https:\/\/gs1\.org\/voc\//, '');
const arr = <T>(v: T | T[] | undefined | null): T[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const text = (v: unknown): string | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return o['#text'] !== undefined ? String(o['#text']).trim() : undefined;
  }
  return String(v).trim();
};

// ---------------------------------------------------------------- XML (EPCIS 1.2) -----------
const ARRAY_TAGS = new Set(['epc', 'ObjectEvent', 'AggregationEvent', 'TransactionEvent', 'TransformationEvent', 'Vocabulary', 'VocabularyElement', 'attribute', 'bizTransaction', 'source', 'destination', 'quantityElement']);

function parseXml(xml: string): { events: NormalizedEvent[]; master: MasterData } {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    removeNSPrefix: true,
    parseTagValue: false,
    trimValues: true,
    isArray: (name) => ARRAY_TAGS.has(name),
    processEntities: true,
  });
  const doc = parser.parse(xml);
  const root = doc.EPCISDocument ?? doc.EPCISQueryDocument;
  if (!root) throw new Error('Not an EPCIS document (missing EPCISDocument root)');

  const master: MasterData = { classes: {}, locations: {} };
  const vocabs = arr(root.EPCISHeader?.extension?.EPCISMasterData?.VocabularyList?.Vocabulary ?? root.EPCISHeader?.EPCISMasterData?.VocabularyList?.Vocabulary);
  for (const v of vocabs) {
    const type = String(v['@_type'] ?? '');
    for (const el of arr(v.VocabularyElementList?.VocabularyElement)) {
      const attrs: Record<string, string> = {};
      for (const a of arr(el.attribute)) attrs[attrKey(String(a['@_id']))] = text(a) ?? '';
      addMaster(master, type, String(el['@_id']), attrs);
    }
  }

  const eventList = root.EPCISBody?.EventList ?? {};
  const events: NormalizedEvent[] = [];
  for (const type of ['ObjectEvent', 'AggregationEvent', 'TransactionEvent']) {
    for (const e of arr(eventList[type])) {
      const ext = e.extension ?? {};
      const ilmd = ext.ilmd ?? e.ilmd ?? {};
      const tsNode = ext.dscsaTransactionStatement ?? e.dscsaTransactionStatement;
      events.push({
        type,
        eventTime: text(e.eventTime) ?? '',
        action: text(e.action),
        bizStep: shortVocab(text(e.bizStep)),
        disposition: shortVocab(text(e.disposition)),
        epcs: arr(e.epcList?.epc).map((x) => text(x)!).filter(Boolean),
        parentID: text(e.parentID),
        childEPCs: arr(e.childEPCs?.epc).map((x) => text(x)!).filter(Boolean),
        quantities: arr(ext.quantityList?.quantityElement ?? e.quantityList?.quantityElement).map((q: any) => ({ epcClass: text(q.epcClass)!, quantity: Number(text(q.quantity) ?? 0) })),
        ilmd: { lot: text(ilmd.lotNumber), expiry: text(ilmd.itemExpirationDate) },
        bizTransactions: arr(e.bizTransactionList?.bizTransaction).map((b: any) => ({ type: shortVocab(String(b['@_type'] ?? ''))!, value: text(b) ?? '' })),
        sources: arr(ext.sourceList?.source ?? e.sourceList?.source).map((s: any) => ({ type: shortVocab(String(s['@_type'] ?? ''))!, id: text(s) ?? '' })),
        destinations: arr(ext.destinationList?.destination ?? e.destinationList?.destination).map((s: any) => ({ type: shortVocab(String(s['@_type'] ?? ''))!, id: text(s) ?? '' })),
        tsAffirmed: tsNode ? /true/i.test(String(text(tsNode.affirmTransactionStatement) ?? text(tsNode) ?? '')) : undefined,
      });
    }
  }
  return { events, master };
}

function addMaster(master: MasterData, type: string, id: string, attrs: Record<string, string>) {
  if (/EPCClass/i.test(type)) {
    const p = parseEpc(id);
    if (p?.gtin) master.classes[p.gtin] = { ...(master.classes[p.gtin] ?? {}), ...attrs };
  } else if (/Location/i.test(type)) {
    master.locations[id] = attrs;
  }
}

// ---------------------------------------------------------------- JSON (EPCIS 2.0) ----------
function parseJsonDoc(json: any): { events: NormalizedEvent[]; master: MasterData } {
  if (json?.type !== 'EPCISDocument' && !json?.epcisBody) throw new Error('Not an EPCIS 2.0 document (type must be "EPCISDocument")');
  const master: MasterData = { classes: {}, locations: {} };
  for (const v of arr(json.epcisHeader?.epcisMasterData?.vocabularyList)) {
    for (const el of arr(v.vocabularyElementList)) {
      const attrs: Record<string, string> = {};
      for (const a of arr(el.attributes)) attrs[attrKey(String(a.id))] = typeof a.attribute === 'object' ? JSON.stringify(a.attribute) : String(a.attribute ?? '');
      addMaster(master, String(v.type ?? ''), String(el.id), attrs);
    }
  }
  const events: NormalizedEvent[] = arr(json.epcisBody?.eventList).map((e: any) => {
    const ilmd = e.ilmd ?? {};
    const ts = e['gs1ushc:dscsaTransactionStatement'];
    return {
      type: e.type,
      eventTime: e.eventTime ?? '',
      action: e.action,
      bizStep: shortVocab(e.bizStep),
      disposition: shortVocab(e.disposition),
      epcs: arr(e.epcList),
      parentID: e.parentID,
      childEPCs: arr(e.childEPCs),
      quantities: [...arr(e.quantityList), ...arr(e.childQuantityList)].map((q: any) => ({ epcClass: q.epcClass, quantity: Number(q.quantity ?? 0) })),
      ilmd: { lot: ilmd['cbvmda:lotNumber'] ?? ilmd.lotNumber, expiry: ilmd['cbvmda:itemExpirationDate'] ?? ilmd.itemExpirationDate },
      bizTransactions: arr(e.bizTransactionList).map((b: any) => ({ type: shortVocab(b.type) ?? '', value: b.bizTransaction })),
      sources: arr(e.sourceList).map((s: any) => ({ type: shortVocab(s.type) ?? '', id: s.source })),
      destinations: arr(e.destinationList).map((s: any) => ({ type: shortVocab(s.type) ?? '', id: s.destination })),
      tsAffirmed: ts ? ts['gs1ushc:affirmTransactionStatement'] === true || ts['gs1ushc:affirmTransactionStatement'] === 'true' : undefined,
    } as NormalizedEvent;
  });
  return { events, master };
}

// ---------------------------------------------------------------- shipments -----------------
function locationInfo(master: MasterData, id?: string) {
  if (!id) return {};
  const a = master.locations[id] ?? {};
  const address = [a.streetAddressOne, a.streetAddressTwo, a.city, a.state, a.postalCode, a.countryCode].filter(Boolean).join(', ');
  return { id, name: a.name, address: address || undefined };
}

/** Parse an EPCIS document (XML or JSON) into inbound shipments with TI/TS. */
export function parseEpcisShipments(content: string): { format: 'xml' | 'json'; shipments: ParsedShipment[] } {
  const trimmed = content.trim();
  const format = trimmed.startsWith('<') ? 'xml' : 'json';
  const { events, master } = format === 'xml' ? parseXml(trimmed) : parseJsonDoc(JSON.parse(trimmed));

  // ILMD (lot/expiry) captured at commissioning, keyed by EPC or class.
  const ilmdByEpc = new Map<string, { lot?: string; expiry?: string }>();
  const children = new Map<string, string[]>();
  for (const e of events) {
    if (e.ilmd.lot || e.ilmd.expiry) {
      for (const epc of e.epcs) ilmdByEpc.set(epc, e.ilmd);
      for (const q of e.quantities) ilmdByEpc.set(q.epcClass, e.ilmd);
    }
    if (e.type === 'AggregationEvent' && e.parentID && e.action !== 'DELETE') {
      children.set(e.parentID, [...(children.get(e.parentID) ?? []), ...e.childEPCs]);
    }
  }
  const expand = (epc: string, depth = 0): string[] => {
    const kids = children.get(epc);
    if (!kids || depth > 10) return [epc];
    return kids.flatMap((k) => expand(k, depth + 1));
  };

  const shipping = events.filter((e) => e.bizStep === 'shipping');
  if (!shipping.length) throw new Error('No shipping event found: an inbound DSCSA file must contain a shipping ObjectEvent');

  const shipments = shipping.map((e): ParsedShipment => {
    const warnings: string[] = [];
    const owningSrc = e.sources.find((s) => s.type === 'owning_party') ?? e.sources[0];
    const owningDst = e.destinations.find((s) => s.type === 'owning_party') ?? e.destinations[0];
    const items: ParsedShipment['items'] = [];
    for (const top of e.epcs) {
      for (const epc of expand(top)) {
        const id = parseEpc(epc);
        if (!id?.gtin) {
          if (id?.sscc) warnings.push(`Container ${epc} has no aggregation data; its contents are unknown`);
          else warnings.push(`Unrecognized EPC ${epc}`);
          continue;
        }
        const ilmd = ilmdByEpc.get(epc) ?? {};
        items.push({ gtin: id.gtin, serial: id.serial, lot: ilmd.lot ?? id.lot, expiry: ilmd.expiry, quantity: 1 });
      }
    }
    for (const q of e.quantities) {
      const id = parseEpc(q.epcClass);
      if (!id?.gtin) continue;
      const ilmd = ilmdByEpc.get(q.epcClass) ?? {};
      items.push({ gtin: id.gtin, lot: id.lot ?? ilmd.lot, expiry: ilmd.expiry, quantity: q.quantity || 1 });
    }
    for (const it of items) {
      if (!it.lot) warnings.push(`No lot number for ${it.gtin}${it.serial ? ' / ' + it.serial : ''}`);
      if (!it.expiry) warnings.push(`No expiration date for ${it.gtin}${it.serial ? ' / ' + it.serial : ''}`);
    }
    const products: ParsedShipment['products'] = {};
    for (const gtin of new Set(items.map((i) => i.gtin))) {
      const c = master.classes[gtin] ?? {};
      products[gtin] = {
        name: c.regulatedProductName ?? c.tradeItemDescription,
        ndc: c.additionalTradeItemIdentification,
        strength: c.strengthDescription,
        dosageForm: c.dosageFormType,
        containerSize: c.netContentDescription,
        manufacturer: c.manufacturerOfTradeItemPartyName,
      };
    }
    const bt = (t: string) => e.bizTransactions.find((b) => b.type === t)?.value?.split(':').pop();
    if (e.tsAffirmed === undefined) warnings.push('No DSCSA transaction statement found in the file; it must be affirmed before receipt');
    return {
      eventTime: e.eventTime,
      seller: locationInfo(master, owningSrc?.id),
      buyer: locationInfo(master, owningDst?.id),
      po: bt('po'),
      invoice: bt('inv'),
      despatchAdvice: bt('desadv'),
      tsAffirmed: e.tsAffirmed === true,
      items,
      products,
      warnings: [...new Set(warnings)],
    };
  });
  return { format, shipments };
}

// ---------------------------------------------------------------- export --------------------
export interface ExportEvent {
  bizStep: 'receiving' | 'dispensing' | 'destroying' | 'shipping' | 'decommissioning';
  disposition: 'in_progress' | 'dispensed' | 'destroyed' | 'returned' | 'inactive' | 'in_transit';
  eventTime: string;
  gtin: string | null;
  serial: string | null;
  lot: string | null;
  expiry: string | null;
  quantity?: number;
  readPoint?: string | null;
  source?: string | null;
  destination?: string | null;
  po?: string | null;
  invoice?: string | null;
  tsAffirmed?: boolean;
}

export function buildEpcisDocument(events: ExportEvent[], senderGln?: string | null): Record<string, unknown> {
  return {
    '@context': ['https://ref.gs1.org/standards/epcis/2.0.0/epcis-context.jsonld', { gs1ushc: 'http://epcis.gs1us.org/hc/ns', cbvmda: 'urn:epcglobal:cbv:mda:' }],
    type: 'EPCISDocument',
    schemaVersion: '2.0',
    creationDate: new Date().toISOString(),
    ...(senderGln ? { sender: `https://id.gs1.org/414/${senderGln}` } : {}),
    epcisBody: {
      eventList: events
        .filter((e) => e.gtin)
        .map((e) => {
          const ev: Record<string, unknown> = {
            type: 'ObjectEvent',
            eventTime: e.eventTime,
            eventTimeZoneOffset: '+00:00',
            action: 'OBSERVE',
            bizStep: e.bizStep,
            disposition: e.disposition,
          };
          if (e.serial) ev.epcList = [digitalLink(e.gtin!, e.serial)];
          else ev.quantityList = [{ epcClass: digitalLink(e.gtin!, null, e.lot), quantity: e.quantity ?? 1, uom: 'EA' }];
          if (e.readPoint) ev.readPoint = { id: `https://id.gs1.org/414/${e.readPoint}` };
          const bt = [];
          if (e.po) bt.push({ type: 'po', bizTransaction: `urn:epcglobal:cbv:bt:${senderGln ?? '0000000000000'}:${e.po}` });
          if (e.invoice) bt.push({ type: 'inv', bizTransaction: `urn:epcglobal:cbv:bt:${senderGln ?? '0000000000000'}:${e.invoice}` });
          if (bt.length) ev.bizTransactionList = bt;
          if (e.source) ev.sourceList = [{ type: 'owning_party', source: e.source }];
          if (e.destination) ev.destinationList = [{ type: 'owning_party', destination: e.destination }];
          // Lot/expiry travel with the product identifier (MediSave records them for every package).
          ev['gs1ushc:productIdentifier'] = { 'cbvmda:lotNumber': e.lot, 'cbvmda:itemExpirationDate': e.expiry };
          if (e.tsAffirmed !== undefined) ev['gs1ushc:dscsaTransactionStatement'] = { 'gs1ushc:affirmTransactionStatement': e.tsAffirmed };
          return ev;
        }),
    },
  };
}
