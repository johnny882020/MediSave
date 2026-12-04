# Deliverable 2 of 5: Working server (API) + tests

> Status: **awaiting approval**

## Summary

| Area | What was built | Status |
|---|---|---|
| Server | Node.js 22 + TypeScript + Express, SQLite database, ~70 API endpoints | ✓ |
| Security / Part 11 | Login, 4 roles, site isolation, lockout after 5 failures, 15 min idle timeout, electronic signature with password re-entry, hash-chained audit trail | ✓ |
| DSCSA | Receiving with TI/TS from an authorized partner only, EPCIS 1.2 XML / 2.0 JSON import, package verification, investigation + 24-hour countdown + Form 3911 data, regulator requests (2 business days) + EPCIS export, 6-year retention | ✓ |
| Kits | Templates and slots, dual scanning with 10 automatic checks, submit, independent pharmacist verification, tech-check mode | ✓ |
| Recalls | **Live openFDA sync** (verified now: 922 recalls from the past year, incl. 47 supplements), manual entry, matching down to kit+slot, signed resolution | ✓ |
| Stay Ready | Risk score per kit, FEFO recommendations, 6-month expiry forecast, reports (expiry, productivity and error rate, verification log for an inspector), CSV export | ✓ |
| Supplements / adverse events | Lot/expiry tracking without DSCSA, MedWatch 3500 report data | ✓ |
| Tests | **29/29 passing**: barcodes, EPCIS, and 15 end-to-end scenarios (permissions, full kit flow, recall, receiving blocks, investigation, regulator request, tamper detection in the audit trail) | ✓ |

## Demo data (fictitious)

2 sites (Lakeside Surgery Center, Northgate Clinic) · 6 users (password: `MediSave!2026`) · 16 products (12 Rx, 2 OTC, 2 supplements) · 3 kit types (Code Blue, Anaphylaxis, Malignant Hyperthermia) · 6 kits in different states.

## Points for your attention / decision

1. **Medications nearing expiry**: by default, the system blocks placing into a kit any medication that expires within **30 days** (configurable per site). Is 30 days right for you?
2. **Tech-check** (approval without a pharmacist when there are zero exceptions) is **off** by default, and is switched on per site only where the state board approves it.
3. **VRS** (manufacturer verification): the interface is ready (`VRS_ENDPOINT`), but connecting to a real VRS service requires a commercial provider agreement.
4. **FDA Form 3911 / MedWatch**: the system prepares all the data, but submission itself is done on the FDA website (there is no public API for submitting).

---


Run date: 2026-12-04. Every call below is a real HTTP request to the server, against fresh demo data.

## Step 0: Dashboard (pharmacist)
```json
{
  "kits": {
    "total": 6,
    "by_status": {
      "ready": 2,
      "action_required": 1,
      "empty": 1,
      "pending_verification": 1,
      "needs_restock": 1
    },
    "expired": 0,
    "expiring_30": 1,
    "readiness_pct": 33
  },
  "pending_verifications": 1,
  "open_recall_matches": 1,
  "open_investigations": 1,
  "audit_chain": {
    "ok": true,
    "entries": 110
  }
}
```
Top risks (AI readiness score):
```json
[
  {
    "kit": "ANA-101",
    "status": "action_required",
    "score": 95,
    "reasons": [
      "Recalled or held item inside the kit"
    ]
  },
  {
    "kit": "CB-001",
    "status": "ready",
    "score": 70,
    "reasons": [
      "Earliest item expires in 12 days"
    ]
  },
  {
    "kit": "MH-001",
    "status": "needs_restock",
    "score": 60,
    "reasons": [
      "Kit used or incomplete: restock and verify"
    ]
  },
  {
    "kit": "CB-002",
    "status": "empty",
    "score": 50,
    "reasons": [
      "Kit has never been filled"
    ]
  }
]
```
FEFO recommendations:
```json
[
  "Exchange Atropine Sulfate Injection lot AT2311 (exp 2026-12-16) in CB-001/A2 with lot AT2405 (exp 2027-12-19) from Pharmacy stock",
  "Exchange Atropine Sulfate Injection lot AT2311 (exp 2026-12-16) in CB-001/A2 with lot AT2405 (exp 2027-12-19) from Pharmacy stock"
]
```

## Step 1: The technician starts filling kit CB-002 (Code Blue)
Fill session #6, status: `in_progress`, 8 slots.

## Step 2: Dual scanning (medication DataMatrix + slot label). Examples of automatic blocks
Scanned DataMatrix: `"01003099911011001728012810EP24A17\u001d21S100003"`
**a. Wrong slot** (epinephrine into the adenosine slot), HTTP 422:
```json
{
  "error": "Epinephrine Injection (Abboject) does not belong in slot B1 (Adenosine 6 mg/2 mL)",
  "code": "wrong_slot"
}
```
**b. Expired drug**, HTTP 422:
```json
{
  "error": "EXPIRED on 2026-11-14",
  "code": "expired"
}
```
**c. Serial number with no DSCSA receiving record**, HTTP 422:
```json
{
  "error": "No DSCSA transaction information on file for this serialized package. Receive it first, or open a suspect-product investigation.",
  "code": "no_transaction_record"
}
```

**d. Correct scan:**
```json
{
  "ok": true,
  "slot": "A1",
  "product": "Epinephrine Injection (Abboject)",
  "lot": "EP24A17",
  "expiry": "2028-01-28",
  "serial": "S100003",
  "days_to_expiry": 420
}
```
...14 items placed in total.

## Step 3: Submit for remote verification
Status: `pending_verification`, rejected scans in this session: **3** (feeds the error-rate report).

## Step 4: The remote pharmacist reviews and signs electronically
```json
[
  {
    "kit": "CB-101",
    "site": "Northgate Outpatient Clinic",
    "filled_by": "Arjun Patel",
    "items_added": 14,
    "rejected_scans": 0,
    "submitted_at": "2026-12-04T09:32:29.163Z"
  },
  {
    "kit": "CB-002",
    "site": "Lakeside Surgery Center",
    "filled_by": "Maria Garcia",
    "items_added": 14,
    "rejected_scans": 3,
    "submitted_at": "2026-12-04T09:32:29.457Z"
  }
]
```
Attempt with a wrong password, HTTP 401: `Signature rejected: password is incorrect`
Signature recorded (Part 11 §11.50/§11.70):
```json
{
  "signer": "David Chen, RPh",
  "role": "pharmacist",
  "meaning": "I verified the contents, lot numbers, expiration dates and slot placement of this kit",
  "signed_at": "2026-12-04T09:32:29.539Z",
  "record_sha256": "22a32e44eca1ff3e99cd6707b17d161dcb266a54625f9f0b75594a10d07814ad"
}
```
Kit status after signing: `ready`, kit expiry: **2027-08-21**

## Step 5: Recall pinpointed to the exact kit and slot
```json
[
  {
    "recall": "D-0412-2026",
    "class": "Class II",
    "product": "Methylprednisolone Sodium Succinate",
    "lot": "MP2311",
    "kit": "ANA-101",
    "slot": "A3",
    "kit_location": "Infusion bay",
    "reason": "Presence of particulate matter: visible particles observed in reconstituted vials"
  }
]
```

## Step 6: Audit trail (last 5 entries) and chain integrity check
```json
[
  {
    "ts": "2026-12-04T09:32:29.581Z",
    "user": "admin",
    "action": "auth.login",
    "entity": "user#1",
    "hash": "0b145a5811fc2dbb…"
  },
  {
    "ts": "2026-12-04T09:32:29.539Z",
    "user": "rph.chen",
    "action": "kit.verified",
    "entity": "kit#4",
    "hash": "3b69233c7823ebfe…"
  },
  {
    "ts": "2026-12-04T09:32:29.539Z",
    "user": "rph.chen",
    "action": "esig.applied",
    "entity": "kit_fill#6",
    "hash": "8bde77ac3fc92aec…"
  },
  {
    "ts": "2026-12-04T09:32:29.500Z",
    "user": "rph.chen",
    "action": "esig.failed",
    "entity": "kit_fill#6",
    "hash": "f5cbe9eaa6015b07…"
  },
  {
    "ts": "2026-12-04T09:32:29.457Z",
    "user": "tech.garcia",
    "action": "kit.fill_submitted",
    "entity": "kit#4",
    "hash": "d690be9397e42b58…"
  }
]
```
```json
{
  "ok": true,
  "entries": 130,
  "headHash": "0b145a5811fc2dbba2a772e72818e70bacaf38287c3055d9c351ab18e69fde98"
}
```
