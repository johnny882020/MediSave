# Human factors and usability review

This review checks the MediSave user interface against the FDA guidance *Applying Human Factors and Usability Engineering to Medical Devices* (final guidance, revised August 3, 2026). It records the users, use environments, critical tasks, use-related risk analysis, the design measures taken, and the validation testing that remains to be done.

## Regulatory status and what this review is

MediSave is inventory, traceability and record-keeping software for medications in emergency kits. It does not diagnose, treat or drive a device, and it is most likely not a medical device. The guidance therefore does not formally apply. We apply it voluntarily because a use error in MediSave can lead indirectly to patient harm: a kit with an expired, recalled or wrong drug, or a missing drug in an emergency.

This document covers the manufacturer-side work: user and environment analysis, task analysis, use-related risk analysis, design controls, and formative evaluation (expert review and automated checks). **Human factors validation testing with representative users is not included.** Section 8 sets out the plan. The organization that deploys MediSave, or a manufacturer that distributes it as a product, carries it out.

## 1. Intended users

| User group | Role in MediSave | Characteristics relevant to use |
|---|---|---|
| Pharmacy technicians | Receive stock, fill and restock kits, remove items | Frequent, fast use; often on a phone; gloves; interruptions; varied technology experience |
| Pharmacists | Verify filled kits, decide on suspect product, handle recalls, e-sign | Remote review from a desktop or phone; responsible for the independent check |
| Administrators | Users, sites, catalog, kit templates, partners | Occasional use; desktop |
| Auditors / surveyors | Read-only review of records, audit trail and scan log | Occasional use; desktop; not trained in daily workflow |

The product UI is in US English. Users may have reduced vision, colour-vision deficiency or high-frequency hearing loss. The design must not rely on colour or sound alone.

## 2. Use environments

- Pharmacy workroom or anesthesia workroom: good light, moderate noise, interruptions.
- Operating room or procedure area (restocking at the crash cart): bright overhead light, alarms and conversation, gloves, time pressure.
- Remote verification: pharmacist on a phone or a desktop, possibly away from the site.
- Devices: phone camera, Bluetooth/USB handheld scanner (keyboard input), desktop browser. Screens from 360 px wide.

## 3. User interface overview

- Scanning: one scan field that accepts the phone camera, a handheld scanner or typing, and records which was used.
- Kit fill: dual-barcode method (AJHP 2018): scan the medication, then the slot label. Each slot shows its target product, quantity and status.
- Feedback for each scan: a large coloured panel with the result in words, a distinct tone and, on phones, a vibration.
- Electronic signatures (21 CFR Part 11) for verification, disposal, determinations and recall actions, with the meaning of the signature shown.
- Dashboard and kit list sorted by risk (expired, expiring, recalled, incomplete).

## 4. Critical tasks

A critical task is one where a use error, or a failure to perform it, could cause serious harm (guidance §6.1).

| # | Critical task | Potential harm if done wrong |
|---|---|---|
| CT-1 | Place the correct medication in the correct kit slot | Wrong drug or strength given in an emergency |
| CT-2 | Keep expired, too-close-to-expiry and recalled product out of kits | Ineffective or unsafe drug given |
| CT-3 | Complete the kit (all slots at par) before it is marked ready | Drug missing during an emergency |
| CT-4 | Independent pharmacist verification of a filled kit | Errors in CT-1 to CT-3 not caught |
| CT-5 | Remove recalled units from kits and stock | Recalled drug given |
| CT-6 | Quarantine suspect product and decide illegitimacy (DSCSA) | Counterfeit or diverted product used |
| CT-7 | Enter lot and expiry by hand when the barcode lacks them | Wrong expiry recorded, so expired drug stays in kit |

## 5. Use-related risk analysis (URRA)

Severity: S = serious harm possible; M = minor/indirect. Risk controls follow the guidance's order of priority: (1) design, (2) protective measures and alerts, (3) information and training.

| Task | Use error | Sev. | Risk controls (type) | Where |
|---|---|---|---|---|
| CT-1 | Product scanned into a slot that does not allow it | S | (1) Server refuses the placement (`wrong_slot`); nothing is recorded in the kit. (2) Red panel with the product and slot named, low triple-buzz tone and long vibration. The refusal is stored in the scan log. | `server/src/services/kits.ts` `placeItem`; `web/src/pages/Fill.tsx`; `web/src/components/Scanner.tsx` `beep` |
| CT-1 | Steps swapped (slot label first, or kit label scanned as the item) | M | (1) Server checks that each scan is the right kind; the screen refuses it before sending. (2) Message says which label to scan next; the refusal is logged (`wrong_step`). | `Fill.tsx` `logRefused`; `kits.ts` `not_a_slot_label` |
| CT-1 | Slot label from another kit type | S | (1) Refused (`wrong_kit_type`). | `kits.ts` |
| CT-2 | Expired or short-dated product placed | S | (1) Refused (`expired`, `expires_too_soon`, site policy in days). (2) Expiry badges on every item; dashboard sorted by risk. | `kits.ts`; `web/src/ui.tsx` `ExpiryBadge` |
| CT-2 / CT-5 | Recalled lot placed or left in a kit | S | (1) Placement refused (`recalled`); new recalls are matched to kits, slots and stock automatically. (2) Recall alerts name the kit and slot. | `server/src/services/recalls.ts`; `Recalls.tsx` |
| CT-3 | Kit submitted incomplete | S | (1) Submission is refused while any slot is below par and the short slots are listed (`incomplete`); the pharmacist cannot approve while items are missing. (2) Progress bar and per-slot counts. | `kits.ts` `submitFill`; `Fill.tsx`; `Review.tsx` |
| CT-4 | Technician verifies own work | S | (1) Server refuses (`Independent check required`). (2) The verify button is disabled for one's own fill, with the reason shown. | `kits.ts` `verifyFill`; `Review.tsx` |
| CT-4 | Pharmacist approves without reading | S | (2) Review shows every slot with product, lot, expiry and exceptions before the signature; the signature states its meaning. (3) User guide. | `Review.tsx`; `ui.tsx` `SignatureDialog` |
| CT-6 | Suspect product not quarantined | S | (1) Failed verification offers "Quarantine & open investigation" in place; quarantine removes the unit from its kit at once. | `VerifyProduct.tsx`; `compliance.ts` |
| CT-7 | Wrong lot or expiry typed | S | (1) Entered lot must match the barcode and the transaction record; expiry must match the record (`lot_mismatch`, `identifier_mismatch`). (2) Date picker (no day/month ambiguity) and the date read back as "Mar 31, 2027". Required fields named if blank. | `inventory.ts` `resolveScan`; `Fill.tsx` |
| All | Session times out mid-task and work is lost by surprise | M | (2) Warning 2 minutes before automatic sign-out with "Stay signed in"; after sign-out, a message says the session timed out and unsaved entries were not kept. No message on a first visit (no false alarm). | `web/src/auth.tsx`; `web/src/App.tsx` `IdleWarning` |
| All | Action taken under another person's account | S | (1) Personal accounts, password rules, lockout after 5 failures, idle timeout, signature re-authentication. | `server/src/lib/security.ts` |
| All | Required entry left blank; button does nothing | M | (2) Required fields marked with \*; the blocked button says what is still needed. | `ui.tsx` `Field`, `Missing` |

## 6. Design measures against the guidance's examples (Appendix B, Table B.1)

| Guidance example | MediSave |
|---|---|
| Alert users when required fields are left blank | Required fields marked; "Still needed: …" next to each blocked button; login says which field is empty. |
| Make units and critical information noticeable; contrast and size | Result panels use large text and wording, not colour alone; slot, product, strength, lot and expiry on every line; text contrast meets WCAG 2.2 AA (4.5:1). |
| Alert users when the system times out and reverts | Warning before sign-out and a plain message afterwards. |
| Audible alerts not reliant on one frequency or on hearing | Accept: rising two-note chirp (880/1760 Hz, then 1175/2350 Hz). Reject: three low square-wave buzzes (220/330/660 Hz). They differ in pitch, rhythm and length; plus vibration and on-screen words. |
| Confirm irreversible actions | Removal, disposal, quarantine decisions, verification and recall actions use a dialog, and most use an electronic signature with the meaning stated. |
| Avoid false alarms | Session-ended message only when a session really ended; scan rejections only for real rule failures; the same camera code is not processed twice within 2.5 s. |
| Physical use: gloves, small targets | Touch targets at least 24 × 24 px (WCAG 2.2), large scan buttons, bottom navigation on phones, handheld scanner support. |
| Keyboard and assistive technology | Every clickable row and card opens with Enter or Space; visible focus outline; dialogs labelled; landmarks and headings on every screen. |

## 7. Formative evaluation done

1. **Expert review** of all screens and critical tasks against the guidance (this document). Findings fixed in this release:
   - no warning before automatic sign-out
   - false "session ended" message on a first visit
   - buttons disabled with no explanation
   - required fields not marked
   - clickable rows and kit cards not reachable from the keyboard
   - low contrast on green buttons and messages (3.4:1)
   - unlabelled filter selects and checkboxes
   - checkboxes too small for gloved use
   - single-tone scan feedback
2. **Automated accessibility check**: axe-core 4 rules for WCAG 2.0/2.1/2.2 A and AA plus best practice. Run on 26 screens and states at 1366 × 900 and 390 × 844:
   - all main pages
   - sign-in, including its error state
   - kit detail
   - fill session
   - scan result
   - scan-log tab
   - idle-timeout warning

   Result after the fixes: **0 violations.**
3. **Automated tests** of the risk controls: `npm test` (33 tests). These cover wrong slot, expired, recalled, self-verification, the suspect serial, scan-log immutability and e-signature checks.

## 8. Human factors validation testing (to be done by the deploying organization)

Per guidance §8:

- **Participants:** at least 15 per distinct user group: technicians, pharmacists, and administrators/auditors if they perform critical tasks. Representative of real users; not the developers.
- **Training:** the same training real users will get (the user guide), with a realistic gap between training and testing.
- **Environment:** a simulated workroom and OR crash cart. Real kits and labels, phones and handheld scanners, gloves, ambient noise and interruptions, bright and dim light.
- **Tasks:** all critical tasks CT-1 to CT-7, including seeded errors:
  - wrong drug for a slot
  - expired and recalled units
  - an incomplete kit
  - a package without lot and expiry in the barcode
  - a suspect serial
  - a timeout during a fill
- **Data:** task success and failure, use errors, close calls and difficulties. Root cause of each, from observation and a debrief interview.
- **Acceptance:** no use error on a critical task that could cause serious harm and that the existing controls do not catch. Any such finding leads to a design change and re-testing.
- **Report:** a human factors engineering report in the structure of guidance Appendix A, kept with the organization's validation records (21 CFR Part 11 §11.10(a)).

## 9. Residual risks and limits

- MediSave controls what it can see. A unit placed physically in the wrong slot without being scanned cannot be detected. The independent pharmacist check and periodic kit inspection remain necessary.
- Barcodes that are damaged or missing require manual entry. This is checked against transaction records, but it depends on the person reading the label correctly.
- The scan tones depend on device volume, and vibration on the phone. The on-screen result is the primary feedback.
- Validation testing (section 8) has not been done.
