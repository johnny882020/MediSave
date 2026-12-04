# Deliverable 3: Mobile-first interface for the core kit workflow

**Status:** submitted for approval

## What was built

| Screen | Who | What it does |
|---|---|---|
| Sign-in | everyone | Personal accounts; idle sign-out after 15 minutes (mirrors the server session policy). Demo accounts are listed only when demo data is on. |
| Dashboard | everyone | Kit readiness %, kits needing action, verification queue, expiring kits, recall matches, suspect-product investigations, highest-risk kits with reasons, 6-month expiry forecast, stock summary, AI first-expire-first-out (FEFO) replacement suggestions, live audit-chain integrity check. |
| Kits | everyone | Kits sorted by risk score, with quick filters (needs action, expiring, awaiting pharmacist, ready) and search. Admins can create kits. |
| Kit detail | everyone | Completeness, kit expiry, last verification, tamper seal, contents per slot (lot, serial, days left, recall flag), full fill and signature history. |
| Labels | technician, admin | DataMatrix kit label plus one location label per slot, ready to print (AJHP 2018 dual-barcode method). |
| Kit fill | technician, pharmacist | Two-step scan: (1) the medication, then (2) the slot label. Works with the phone camera, a Bluetooth/USB handheld scanner, or typing. The system highlights the correct slot, and the server checks wrong slot, expired, too close to expiry, recalled, on hold, no DSCSA transaction record, duplicate and slot full. Rejected scans are blocked, logged, and reported to the pharmacist. Supports removal with a reason (used, expired, recalled, damaged, FEFO exchange) and submission with a tamper-seal number. |
| Verification queue | pharmacist | Submitted kits, oldest first, with wait time and exception count. A pharmacist cannot verify a kit they filled (independent check). |
| Remote review | pharmacist | Four automatic checks (completeness, expiry, recalls, scan exceptions), every unit with lot, serial and expiry, and every rejected scan or removal. Approve or reject with a 21 CFR Part 11 electronic signature: printed name, credentials, meaning of the signature, password re-entry, and a server timestamp linked to a SHA-256 fingerprint of the record. |
| Scan (lookup) | everyone | Scanning a kit label opens the kit. Scanning a medication shows where that exact unit is (stock, kit and slot) and its receiving history, or warns when a serialized unit has no transaction record (suspect product under DSCSA). |

The tech-check option (no pharmacist needed when every scan is clean) appears automatically only at sites where an administrator has enabled it. It is off at both demo sites.

## Verified end to end

The screenshots were produced by `scripts/ui-walkthrough.cjs`, which drives the real application in a browser:

1. Technician `tech.garcia` opens empty kit CB-002, prints its labels and starts a fill.
2. Scans epinephrine. Slot A1 is highlighted and the scan into A1 is accepted.
3. Scans atropine into A1: **rejected** (wrong slot).
4. Scans an expired naloxone unit: **rejected** (expired 2026-11-14).
5. Fills the other 13 units, enters seal S-104233 and submits.
6. Pharmacist `rph.miller` sees the kit in the queue, reviews it (both rejected scans are shown), signs, and the kit becomes Ready.

The camera was tested with a simulated camera feed showing a GS1 DataMatrix: it decoded in about 0.3 s and found the unit in kit CB-002, slot A1 (screenshot 20).

The 29 server tests pass. The main web bundle is 100 KB gzipped; the camera decoder and label generator load only when they are used.

## Screenshots (`docs/screenshots/deliverable-3/`)

01 sign-in · 02 technician dashboard · 03 kits · 04 empty kit · 05 labels · 06 item scanned, target slot highlighted · 07 item placed · 08 wrong slot rejected · 09 expired item rejected · 10 kit complete · 11 mobile fill · 12 mobile dashboard · 13 kit awaiting pharmacist · 14 verification queue · 15 remote review · 16 electronic signature · 17 kit verified · 18 pharmacist dashboard · 19 mobile verification queue · 20 mobile camera scan

## Not in this deliverable (planned for Deliverable 4)

Screens for receiving (manual and EPCIS), inventory, recalls and openFDA sync, suspect-product investigations, information requests, adverse events, reports, audit trail and administration. They appear in the menu, marked as coming next; their server API is already built and tested.
