# Compliance mapping

This document lists each requirement MediSave supports, how it supports it, where the code is, and the evidence: an automated test (`npm test`) and a screenshot. The last section lists what stays with the organization.

The citations are a working map for validation, not legal advice. Confirm the current text of each rule, and your state's rules, with your compliance team.

**Tests:** the test names below are the exact names in `server/test/`. All 33 pass (`npm test`).
**Screenshots:** paths are relative to `docs/screenshots/`. D3 = `deliverable-3/`, D4 = `deliverable-4/`, D5 = `deliverable-5/`.

---

## 1. DSCSA: dispenser requirements (FD&C Act §582(d))

| Requirement | How MediSave meets it | Where | Evidence |
|---|---|---|---|
| Accept ownership only with transaction information (TI) and a transaction statement (TS), §582(d)(1)(A) | Every receipt records the TI (product, NDC, lot, expiry, quantity, serial, seller, date, PO or invoice). A prescription drug cannot be received unless the TS is affirmed or comes with the EPCIS file. | `services/inventory.ts` `receive`, `receiveEpcis` | Test: *DSCSA receiving: unauthorized partner blocked, TS required, duplicate serial detected*. D4/02 |
| Interoperable electronic exchange (§582(g); FDA guidance on interoperability) | Imports EPCIS 1.2 XML and 2.0 JSON-LD shipping events, including SSCC aggregation, ILMD lot and expiry, and GS1 Digital Link identifiers. The file's SHA-256 is kept with the transaction. Exports EPCIS 2.0. | `lib/epcis.ts`, `services/inventory.ts` `previewEpcis` | Tests: *EPCIS import: preview then receive*; *EPCIS 1.2 XML: expands SSCC aggregation, applies ILMD, reads TI/TS*; *EPCIS 2.0 JSON-LD with Digital Link identifiers*; *rejects files without a shipping event*; *export produces EPCIS 2.0 ObjectEvents*. D4/01 |
| Product identifier: GTIN or NDC, serial, lot, expiry (§582(a)(9), §582(e)) | Reads the GS1 DataMatrix (AI 01, 21, 10, 17), with or without the symbology identifier and group separators. Also reads linear UPC, GS1 Digital Link and EPC URNs. Converts NDC to GTIN and back. Duplicate serials are refused. | `lib/gs1.ts` `parseBarcode`, `gtinFromNdc10`, `ndc10FromGtin` | Tests: *parses a DSCSA DataMatrix element string with GS separators*; *accepts symbology identifier, <GS> placeholders and human-readable form*; *serial-first order works too*; *linear UPC-A carries NDC; supplement UPC does not*; *NDC 11-digit billing format maps back to 10-digit*; *GS1 dates*; *EPC URNs and GS1 Digital Link*; *garbage is rejected* |
| Keep TI and TS records for at least 6 years, §582(d)(1)(A)(iii) | Database triggers block deleting transactions, transaction lines and packages. A backup command copies the live database and verifies the copy. | `db.ts` triggers `transactions_no_delete`, `transaction_lines_no_delete`, `packages_no_delete`; `backup.ts` | Test: *DSCSA records cannot be deleted*. Deliverable 5 container tests |
| Respond to FDA, state or trading partner requests within 2 business days, §582(d)(1)(C) | Each request has a 2-business-day deadline. MediSave compiles TI, TS and custody for every matching unit, produces EPCIS 2.0 and a full package, and records a signed response with a fingerprint of what was sent. | `services/compliance.ts` `createInfoRequest`, `compileTracingPackage`, `respondInfoRequest` | Test: *regulator request: compile TI/TS + EPCIS and respond with signature*. D4/14–16 |
| Authorized trading partners only, §582(d)(3) | Partners have license data (state license, or FDA registration for manufacturers). An administrator authorizes a partner with an e-signature recording how the license was checked. Editing license data removes the authorization. Receipts from unauthorized or expired partners are blocked. | `services/inventory.ts` `partnerAuthorizationProblem`; Admin → Trading partners | Test: *DSCSA receiving: …unauthorized partner blocked…*. D4/03, D4/28–29 |
| Verification: quarantine and investigate suspect product, §582(d)(4)(A) | **Verify a product** checks the identifier, catalog, transaction record, expiry and recalls, and uses the manufacturer through a Verification Router Service when configured. A failed check marks the unit suspect. Quarantine blocks it from kits. | `services/compliance.ts` `verifyProduct`, `openInvestigation` | Tests: *package verification: received package verifies; unknown serial is suspect*; *investigation of a unit not in inventory identifies the product by GTIN for Form 3911*. D4/06–07 |
| Illegitimate product: notify FDA and immediate trading partners within 24 hours, §582(d)(4)(B) | A signed "illegitimate" determination starts a 24-hour clock and prepares the FDA Form 3911 data. MediSave tracks FDA notification (incident number), partner notification and disposition. The case cannot close until all three are recorded. | `services/compliance.ts` `decideInvestigation`, `updateIllegitimate` | Test: *suspect -> illegitimate investigation sets a 24-hour FDA notification deadline*. D4/08–10 |
| Records of investigations, §582(d)(4) | Investigations, determinations, notifications and dispositions are kept with signatures and audit entries, and cannot be deleted. | `services/compliance.ts`; `db.ts` triggers | D4/10, D4/24 |

## 2. 21 CFR Part 11: electronic records and electronic signatures

| Section | How MediSave meets it | Where | Evidence |
|---|---|---|---|
| §11.10(a) Validation | Automated tests for the rules; Playwright scripts that drive the real interface. Validation for your intended use remains yours (section 6). | `server/test/`, `scripts/ui-walkthrough*.cjs` | 32 tests; screenshots of Deliverables 3–5 |
| §11.10(b) Accurate and complete copies for inspection | CSV export of inventory, reports, the audit trail and signatures; EPCIS 2.0 export; tracing packages for requests. | Reports, Audit, Info requests | D4/15, D4/19–24 |
| §11.10(c) Protection of records through the retention period | Deletion of DSCSA records, audit entries and signatures is blocked in the database. Verified backups. | `db.ts` triggers; `backup.ts` | Test: *DSCSA records cannot be deleted* |
| §11.10(d) Access limited to authorized individuals | Personal accounts, server-side sessions, and access by site. Users are deactivated, never deleted. The first administrator must replace the temporary password before using anything. | `lib/security.ts` `login`, `resolveSession`; `services/context.ts` `requireSite`; `bootstrap.ts` | Tests: *authentication: bad password, protected routes, lockout*; *site isolation: a technician cannot see another site*; *first admin is created once, audited, and must change the temporary password*. D5/01–02 |
| §11.10(e) Secure, computer-generated, time-stamped audit trail | Every change is recorded with who, when (server time, UTC), what, and before and after values. Each entry includes the hash of the previous one, so a change anywhere breaks the chain. Triggers block updating or deleting entries. **Verify integrity** re-checks the chain on demand, and every backup checks it too. | `lib/audit.ts` `audit`, `verifyAuditChain`; `db.ts` `audit_log_no_update`, `audit_log_no_delete` | Test: *audit trail: hash chain verifies and detects tampering*. D4/23 |
| Scan log: every scan a user enters | Each scan on the lookup, receiving, kit-fill, slot and verification screens is stored with who, when (UTC), site, screen, input method (camera, handheld scanner, typed), the exact code, what it identified, and the result (accepted, rejected with reason, not found, unreadable, suspect). Append-only: database triggers block changes and deletion. Pharmacists, administrators and auditors see it under **Audit trail → Scan log**, with CSV export. | `services/scanlog.ts`; `db.ts` `scan_events_no_update`, `scan_events_no_delete`; `routes.ts` `/api/scans` | Test: *scan log: every scan a user enters is stored with its result, and cannot be altered* |
| §11.10(f) Operational checks: steps in the right order | Kit workflow: fill → submit → verify. Investigations must reach a determination before notifications, and all steps before closing. Requests are compiled before the response. | `services/kits.ts`, `services/compliance.ts` | Test: *full kit workflow: dual scan, rejections, submit, independent pharmacist e-signature* |
| §11.10(g) Authority checks | Each action requires a role permission, checked on the server. The menu shows only what the role allows. | `lib/security.ts` `PERMISSIONS`, `can`; `services/context.ts` `requirePerm` | Test: *role-based access: technicians cannot verify kits or manage users* |
| §11.10(h) Device checks: valid input source | Scans must parse as a GS1 element string, UPC, Digital Link or a MediSave kit or slot label. The slot label scanned must be the expected slot. | `lib/gs1.ts`; `services/kits.ts` `placeItem` | Tests: *MediSave kit and slot labels*; *garbage is rejected*. D3/08 |
| §11.10(i), (j), (k) Training, written policies, documentation control | Not done by software; see section 6. MediSave supports them with the user guide, role descriptions, and credentials shown on each signature. | `docs/user-guide.md` | |
| §11.50 Signature manifestation | Each signature shows the signer's printed name and credentials, role, date and time, and meaning, as a full statement (for example "I verified the contents, lot numbers, expiration dates and slot placement of this kit"). These appear wherever the signed record is shown. | `lib/security.ts` `applySignature`; Audit → Electronic signatures | D3/16–17, D4/24 |
| §11.70 Signature/record linking | The signature stores the SHA-256 of the canonical signed record, plus a hash over signer, meaning, record and time. Signatures cannot be edited or deleted. | `lib/security.ts` `applySignature`; `db.ts` `signatures_no_update`, `signatures_no_delete` | Test: *full kit workflow: …independent pharmacist e-signature* |
| §11.100 Signatures unique to one individual | One account per person. Usernames are never reused or reassigned. The verifier must differ from the person who filled the kit. | `lib/security.ts`; `services/kits.ts` `verifyFill` | Test: *a pharmacist cannot verify a kit they filled* |
| §11.200(a) Two components (ID and password); password re-entered for each signing | Signing always asks for the password again. A wrong password is refused and recorded as `esig.failed`. | `lib/security.ts` `applySignature` | D3/16 |
| §11.300 Controls for identification codes and passwords | Passwords: at least 12 characters, with upper and lower case, a digit and a symbol. Hashed with scrypt and a salt for each password. Lockout after 5 failures for 15 minutes. Automatic sign-out after 15 idle minutes (configurable). Temporary passwords must be changed at first sign-in. | `lib/security.ts` `passwordProblems`, `hashPassword`, `login`, `IDLE_TIMEOUT_MIN`; `ChangePassword.tsx` | Tests: *authentication: bad password, protected routes, lockout*; *first admin is created once, audited, and must change the temporary password*. D5/02, D5/05 |

## 3. Kit safety: AJHP 2018 dual-barcode method and the MediSave One-Pager

| Requirement | How MediSave meets it | Where | Evidence |
|---|---|---|---|
| Scan the item, then the kit slot; reject mismatches | A two-step scan places an item only when the scanned slot allows that product. Every rejected scan is recorded with its reason and shown to the verifying pharmacist. | `services/kits.ts` `placeItem` | Test: *full kit workflow: dual scan, rejections…*. D3/06–08 |
| Never place expired or nearly expired product | Refused when the item expires within the site's minimum days. | `services/kits.ts` `placeItem` (`expires_too_soon`) | D3/09 |
| Par levels and completeness | Items over the slot's par level are refused (`slot_full`). Submit shows missing slots; verification shows completeness. | `services/kits.ts`; `services/kitstate.ts` `slotCounts` | D3/10, D3/15 |
| Independent pharmacist verification, remote | Pharmacist review shows automatic checks and every unit, then an e-signature. Self-verification is blocked. Tech-check-tech is a site option, off by default. | `services/kits.ts` `openReview`, `verifyFill` | Tests: *full kit workflow…*; *a pharmacist cannot verify a kit they filled*. D3/14–17 |
| Recalls pinpointed to kit and slot | openFDA drug and food enforcement reports, or manual entry, are matched to units by NDC or UPC, lot and serial. Each match shows its kit and slot. Matched units cannot be placed. Each match is resolved with a signature. | `services/recalls.ts` `syncOpenFda`, `matchRecall`, `recallsBlocking`; `services/compliance.ts` `resolveRecallMatch` | Tests: *recall pinpoints the kit and slot, blocks use, and is resolved with a signature*; *manual recall entered later matches stock already received*. D4/11–13 |
| Near-expiry and FEFO, kit risk, readiness | The dashboard shows a risk score for each kit, FEFO exchange suggestions, and a 12-month expiry forecast. | `services/insights.ts` | Test: *dashboard, FEFO suggestions and reports*. D3/18, D4/22 |
| Human factors (FDA guidance *Applying Human Factors and Usability Engineering to Medical Devices*, 2026) | Critical tasks, use-related risk analysis and design controls; WCAG 2.2 AA accessibility check with 0 violations; validation testing plan. Applied voluntarily: MediSave is most likely not a medical device. | [`docs/human-factors.md`](human-factors.md) | axe-core check; tests listed in that document |
| Productivity and verification reports | Fills, items, rejected scans, error rate, review times, and a verification log with signatures. CSV export. | `services/insights.ts` | Test: *dashboard, FEFO suggestions and reports*. D4/19–21 |

## 4. Dietary supplements and adverse events

| Requirement | How MediSave meets it | Where | Evidence |
|---|---|---|---|
| Supplements tracked alongside drugs | Products have a category (Rx drug, OTC drug, dietary supplement). Only Rx drugs are DSCSA-covered products. Supplements are identified by UPC and need no TS, but are still tracked for lot, expiry and recalls (openFDA food enforcement). | `services/inventory.ts` `normalizeProduct`; `services/recalls.ts` `extractUpcGtins` | Test: *linear UPC-A carries NDC; supplement UPC does not* |
| Serious adverse events from supplements reported within 15 business days (FD&C Act §761); MedWatch for drugs | Adverse event records use minimum patient data and track seriousness. MediSave prepares the MedWatch 3500 data and records the FDA report number. | `services/compliance.ts` `saveAdverseEvent`, `submitAdverseEvent` | D4/17–18 |

## 5. Security and operations

| Area | How MediSave handles it | Where |
|---|---|---|
| Cross-site request forgery | Changes require JSON and a same-origin header. Cookies are `HttpOnly` and `SameSite=Strict`. With `COOKIE_SECURE=1`, cookies are sent only over HTTPS. | `app.ts` |
| Transport encryption | Designed to run behind an HTTPS reverse proxy (`TRUST_PROXY=1`). | README, `docker-compose.yml` |
| First installation | The first administrator comes from environment variables. MediSave refuses to start without a valid password. It starts with an empty database and never loads sample data: test fixtures exist only under `server/test/`. | `bootstrap.ts`, `index.ts`, `Dockerfile` |
| Container | Runs as a non-root user, with a persistent `/data` volume and a health check. | `Dockerfile` |
| Backup integrity | `npm run backup` uses `VACUUM INTO` while running, then verifies the audit chain in the copy (exit code 2 if broken). | `backup.ts` |

## 6. What stays with the organization

MediSave supports these but cannot do them alone:

1. **Validation (IQ/OQ/PQ)** for your intended use. Use the tests and walkthrough scripts as a starting point, and keep your own evidence.
2. **Written procedures:**
   - account management (requests, role changes, deactivation when staff leave, periodic access review)
   - e-signature training and accountability
   - backups and restore tests, with off-site copies
   - incident response
   - change control for MediSave updates
3. **Part 11 §11.100(c) certification:** a letter to FDA certifying that electronic signatures are the legally binding equivalent of handwritten ones.
4. **Trading partner license checks:** someone must look up each license (state board, FDA registration) before authorizing a partner, and again when it is renewed.
5. **FDA submissions:** MediSave prepares the data and records the reference numbers. Form 3911, MedWatch and responses to requests are sent by a person, through FDA's portals or to the requester.
6. **Manufacturer verification:** to verify a product identifier with the manufacturer, configure a Verification Router Service provider (`VRS_ENDPOINT`, `VRS_TOKEN`).
7. **State rules:**
   - whether tech-check-tech is allowed (off by default)
   - kit and crash-cart inspection intervals
   - pharmacist oversight
   - controlled substances: DEA records, CSOS and biennial inventory are not covered. MediSave records only the schedule.
8. **Infrastructure:** HTTPS certificates, server hardening, operating system patches, a time source (NTP) for accurate time stamps, physical security, and disaster recovery.
9. **Human factors validation testing** with at least 15 representative users per user group, in a simulated use environment, before go-live (plan in [`human-factors.md`](human-factors.md), section 8).
10. **Data retention:** keep backups for at least 6 years (DSCSA), or longer if a state or accreditor requires it.
