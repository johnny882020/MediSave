# Deliverable 4: DSCSA and compliance interface

**Status:** submitted for approval

## What was built

| Screen | Who | What it does | Requirement |
|---|---|---|---|
| Receiving: scan / manual | technician, pharmacist | Scan each package's DataMatrix (or pick a product with no barcode), record transaction information, and affirm the transaction statement. Receipts from unauthorized trading partners, without a statement for Rx, or with a duplicate serial are blocked. Receipts are checked against open recalls. | DSCSA §582(d)(1), (d)(3) |
| Receiving: EPCIS file | technician, pharmacist | Upload the seller's EPCIS 1.2 XML or 2.0 JSON-LD. Preview shows seller and buyer GLNs, PO and invoice, the transaction statement, and every unit; the seller is matched to a trading partner by GLN. The file's SHA-256 is kept with the transaction. | FDA interoperability guidance; GS1 EPCIS/CBV |
| Transaction | everyone | Transaction information, transaction statement and the packages received. Records are kept 6 years. | §582(d)(1)(A)(ii) |
| Inventory | everyone | Every unit by status (in stock, in kit, quarantined, disposed), category, expiry window and hold. CSV export. Multi-select dispose or return with an electronic signature. | |
| Package | everyone | Identifiers, where it came from, and the chain of custody from the audit trail. Verify, or quarantine as suspect. | |
| Verify a product | everyone | Scan a package: product identifier format, catalog, complete identifier, transaction record, expiry and recall checks. A failed check marks it suspect and offers "Quarantine & open investigation". Manufacturer verification (VRS) is used when an endpoint is configured. | §582(d)(4)(A) |
| Suspect product | pharmacist decides | Quarantined units, investigation, signed determination (cleared or illegitimate, with type). An illegitimate determination starts a 24-hour countdown, tracks FDA and trading-partner notification and disposition, and prepares the FDA Form 3911 data. The case cannot close until all steps are done. | §582(d)(4)(B) |
| Recalls | everyone; pharmacist resolves | One-click sync of FDA drug and food (supplement) enforcement reports from openFDA, or manual entry. Matches are pinpointed to the unit, kit and slot. Resolve each match with an electronic signature. | One-Pager: recalls to kit and slot |
| Information requests | pharmacist | Log a request from FDA, a state or a trading partner. A 2-business-day deadline is shown. The system compiles the transaction information, statements and custody of every matching unit, provides EPCIS 2.0 and full-package downloads, and records a signed response with a fingerprint. | §582(d)(1)(C) |
| Adverse events | everyone | Drug and dietary supplement events with the minimum patient data (age, sex) and seriousness. Prepares FDA MedWatch 3500 data and records the FDA report number. | FD&C Act §761 (supplements), MedWatch |
| Reports | pharmacist, admin, auditor | Expiry (30–180 days), productivity (fills, items, rejected scans, error rate, review times), kit verification log with signatures, and a 12-month expiry forecast. CSV export. | Survey readiness |
| Audit trail | pharmacist, admin, auditor | Filter by user, action, record type and date. Expand an entry for details and hashes. One-click hash-chain integrity check. Electronic signature register. CSV export. | 21 CFR 11.10(e), 11.50, 11.70 |
| Administration | admin | Users (roles, sites, credentials, license, password reset, deactivate; IDs never reused). Sites (GLN, license, DEA, pharmacist-verification or tech-check, minimum days to expiry). Products (with openFDA NDC lookup). Trading partners (license data; authorize or revoke with a signature). Kit templates (slots, allowed products, par, critical). | 21 CFR 11.300; DSCSA §582(d)(3) |

The menu shows each person only what their role permits. Compliance screens load on first use, so the main bundle stays at about 100 KB gzipped.

## Verified end to end

`scripts/ui-walkthrough-d4.cjs` drives the real application on fresh demo data and produced every screenshot:

1. **EPCIS receipt.** Pharmacist `rph.miller` uploads `samples/inbound-shipment-epcis20.json`. It is matched to Midwest Pharma by GLN, and 2 serialized epinephrine units are received (screens 01–02).
2. **Blocked receipt.** A unit from Bargain Med Supply (not authorized) is refused with the §582(d)(3) message (03).
3. **Suspect product.** Verifying an epinephrine serial that was never received fails the transaction-record check (06). The unit is quarantined and investigated, then determined counterfeit with a signature. The 24-hour clock starts and Form 3911 is filled from the record (07–08). FDA and partners are then marked notified (09).
4. **Recall.** Recall D-0412-2026 shows the affected methylprednisolone in kit ANA-101, slot A3 (11), resolved with a signature (12). A live openFDA sync then checked 922 real FDA enforcement reports (13).
5. **State board request.** The Ohio Board of Pharmacy request shows TI, TS and custody for lot MP2311 (15), and is answered with a signature (16).
6. **Admin.** Bargain Med's license is recorded and the partner is authorized with a signature (28–29).
7. **Mobile.** Technician `tech.garcia` verifies the unit just received on an iPhone-sized screen (33).

The hash-chain integrity check reported the audit chain intact (23). The 30 server tests pass, including a new one for the investigation of a unit that is not in inventory.

## Screenshots (`docs/screenshots/deliverable-4/`)

01 EPCIS preview · 02 transaction TI/TS · 03 unauthorized partner blocked · 04 inventory · 05 package custody · 06 suspect verification · 07 investigation (suspect) · 08 illegitimate, 24-hour clock and Form 3911 · 09 notifications recorded · 10 investigations · 11 recall to kit and slot · 12 recall resolved · 13 openFDA recall list · 14 information requests · 15 tracing package · 16 signed response · 17 adverse events · 18 MedWatch 3500 · 19 expiry report · 20 productivity · 21 verification log · 22 expiry forecast · 23 audit trail and chain check · 24 e-signature register · 25 users · 26 site settings · 27 products · 28 authorize partner · 29 trading partners · 30 kit templates · 31 mobile menu · 32 mobile inventory · 33 mobile verification

## Next: Deliverable 5

Docker packaging, demo data switch, user guide, README, and a regulation-by-regulation compliance mapping document.
