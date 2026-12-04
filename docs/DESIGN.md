# MediSave: Design Document (Deliverable 1 of 5, for approval)

> Status: **awaiting approval**. Nothing past the infrastructure stage will be built until you approve or correct this document.

## 1. Sources and what was taken from each

| Source | Key requirement | Implementation in MediSave |
|---|---|---|
| **One-Pager** | Phone scanning, remote pharmacist verification, expiry alerts, recall pinpointing to kit+slot | Scan → Verify → Stay Ready workflow (section 4) |
| **FDA DSCSA Guidance (2023)** | Package-level electronic tracing, verification, TI/TS exchange, prompt response to regulator requests, the EPCIS standard | DSCSA module (section 5) |
| **AJHP 2018 (Cleveland Clinic)** | Dual barcode (medication + slot label), electronic stamp on every scan, 30-day forward report, productivity reports, "technology-check-technician" | Kit filling and verification workflow + reports |
| **21 CFR Part 11** (FDA electronic records requirement) | Tamper-proof audit trail, electronic signatures | Security and audit layer (section 6) |

## 2. Architecture

```
 Phone / tablet (browser, PWA)          Pharmacist (remote)
   ├─ camera scanning (DataMatrix/UPC)    ├─ verification queue
   └─ kit filling screen                  └─ electronic signature
                │                                  │
                └──────────► REST API (Node.js 22 + TypeScript + Express)
                                   ├─ GS1 barcode parsing / NDC
                                   ├─ inventory and DSCSA receiving (EPCIS)
                                   ├─ kits, filling and verification
                                   ├─ recalls (openFDA sync)
                                   ├─ investigations / regulator requests
                                   └─ audit trail + electronic signatures
                                            │
                                   SQLite database (portable to PostgreSQL)
```

- **No dedicated hardware**: the browser camera, or any USB/Bluetooth scanner.
- **A single deployable unit** (Docker), ready to go live the same day, as the One-Pager promises.

## 3. User roles

| Role | Permissions |
|---|---|
| Technician | Receiving, scanning, kit filling, opening a suspect-product investigation |
| Pharmacist | Everything above + remote verification and signing, recall handling, investigation determinations, disposal |
| Admin | Users, sites, kit templates, settings |
| Auditor | Read-only (for an accreditation inspector / regulator) |

Segregation of duties: a pharmacist cannot verify a kit they filled themselves.

## 4. Core workflow: emergency kit (Scan → Verify → Stay Ready)

1. **Scan**: the technician scans the medication's DataMatrix → GTIN/NDC, lot, expiry and serial number are captured automatically. Then scans the **slot label** in the kit (dual barcode, as at Cleveland Clinic).
2. **Automatic checks on every scan** (instant rejection with an explanation):
   wrong product for the slot · expired / expires within N days (configurable, default 30) · under recall · quarantined · already in another kit · slot full · no DSCSA receiving record.
3. **Submit for verification** → a remote pharmacist sees every slot, item and exception, and **signs electronically** (password re-entry) or sends it back for correction.
4. **Tech-check mode** (optional per site, where the state board approves it): when there are zero exceptions, the system approves without the pharmacist.
5. **Stay ready**: kit expiry = the earliest expiry among its items. A risk score per kit, a FEFO recommendation (replace with a stock unit that expires later), and a 30/60/90-day forward report.

## 5. DSCSA module (FDA)

| Requirement in the guidance | Implementation |
|---|---|
| Electronic TI/TS exchange, EPCIS standard | Import of EPCIS 1.2 XML + 2.0 JSON files from the distributor; export in EPCIS 2.0 JSON-LD |
| Transactions with authorized trading partners only | Trading partner registry (license, expiry, approval). Receiving from an unapproved partner is blocked |
| Package-level verification | Product-identifier check (GTIN, serial, lot, expiry) against the receiving records, recalls and status. Interface ready for connecting to a VRS |
| Suspect product → quarantine and investigation | Automatic quarantine, investigation record, determination; illegitimate product → **24-hour** countdown for notifying FDA (Form 3911 data) and trading partners |
| Prompt response to an FDA / state request | "Information requests" screen: search by GTIN/lot/serial → TI+TS+EPCIS package, signing, deadline tracking |
| 6-year retention | Deleting transaction records is blocked at the database level |
| Recalls | Automatic openFDA sync (drugs + supplements) + manual entry → precise matching down to **kit and slot** |

**Dietary supplements**: not "products" under DSCSA (they have no serial number), so they are tracked by lot and expiry, recalls are matched from the openFDA food database, and there is an adverse-event log (MedWatch).

## 6. Security and 21 CFR Part 11

- **Tamper-proof audit trail**: every action is recorded with user, time and before/after values, chained in a SHA-256 hash chain plus triggers that block update or delete. A "chain integrity check" button is included. *(Already built and tested ✓)*
- **Electronic signature**: name + credentials + time + signature meaning, linked to a hash of the signed record, with password re-entry on every signature.
- Passwords: 12+ characters, complexity, lockout after 5 failed attempts, logout after 15 minutes of inactivity.

## 7. Screens (React app, mobile-first)

Dashboard · Kits (list / detail / printed labels) · **Kit filling (scanning)** · Pharmacist verification queue · Inventory and receiving (manual / EPCIS) · Product verification · Product catalog (openFDA lookup) · Trading partners · Recalls · Investigations · Regulator requests · Adverse events · Reports (CSV) · Audit trail · Administration.

## 8. Delivery plan (interim deliverables for approval)

| # | Deliverable | What you will see |
|---|---|---|
| **1** | Design document + infrastructure | **This document** + a demo of the barcode parser and audit chain ✓ |
| 2 | Working server (API) + tests | Test run, and an example of a full kit-filling flow via the API |
| 3 | Interface: core flow | Screenshots of the scanning, verification and dashboard screens |
| 4 | Interface: DSCSA and compliance | Screenshots of receiving, recalls, investigations, audit |
| 5 | Packaging | Docker, demo data, user guide, compliance mapping document |

## 9. Points for your decision

1. **Interface language**: English (US market) / Hebrew / both?
2. **Scope**: is the module list approved, or is something to be added or removed?
3. **Database**: SQLite (simple, a single file) or PostgreSQL (Neon, already connected) from the start?
