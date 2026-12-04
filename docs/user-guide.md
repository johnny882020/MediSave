# MediSave user guide

MediSave runs in a web browser on a phone, tablet or computer. Sign in with your own account. Never share accounts: every action and signature is recorded under your name.

- **Scanning:** tap **Camera** to scan with the phone, or click into a scan box and use a USB or Bluetooth handheld scanner. You can also type the code.
- **Signing:** when MediSave asks for a signature, it shows your name, your credentials and what the signature means. Re-enter your password to sign. A signature is permanent and is linked to the exact record you signed.
- **Sign-out:** MediSave signs you out after 15 minutes without activity (your administrator may set another time). Two minutes before, it asks **Are you still there?**: choose **Stay signed in** to keep working. After an automatic sign-out, anything you had not saved was not kept: check your last step when you sign in again. Five wrong passwords lock the account for 15 minutes.
- **Required entries** are marked with \*. If a button is greyed out, the line next to it says what is still needed.
- **Scan sounds:** a short rising chirp means accepted; three low buzzes mean rejected. The screen always shows the result in words as well. Every scan is recorded with its result.
- **Site:** if you work at more than one site, choose one at the top of the screen, or **All my sites**.
- **Password:** to change it, tap your name at the top (on a phone: **More → Change my password**).

Contents: [Technician](#technician) · [Pharmacist](#pharmacist) · [Administrator](#administrator) · [Auditor](#auditor) · [If something goes wrong](#if-something-goes-wrong)

---

## Technician

### Fill or restock a kit

1. **Kits** → open the kit → **Fill / restock**. Kits most at risk (expired, recalled, used, near expiry) are listed first.
2. **Scan the medication** (its 2D DataMatrix barcode). MediSave shows the product and highlights the slot it belongs in.
3. **Scan the slot label** in the kit. If it is the right slot, the item is placed.
4. Repeat for each item. MediSave refuses a scan, and records why, when the item:
   - belongs in another slot
   - is expired or too close to expiry for this site
   - is recalled or on hold
   - has no receiving record (possible suspect product)
   - was already scanned
   - would put the slot over its par level
5. To take something out, tap the item and choose a reason: used, expired, recalled, damaged or FEFO exchange.
6. When the kit is complete, enter the **tamper-seal number** and tap **Submit for verification**.

Screens: `docs/screenshots/deliverable-3/06` to `11`.

The kit then waits for a pharmacist, unless your site uses tech-check-tech and every scan was clean.

### Print labels

Kit → **Labels**. Print the kit label and one label per slot, and stick each slot label where that slot is. Reprint them if a template changes.

### Find a unit

**Scan** → scan anything. A kit label opens the kit. A medication shows where that exact unit is (stock, or kit and slot) and where it came from.

### Receive a delivery

**Receiving**:
- **Scan / manual entry:**
  1. Choose the seller.
  2. Scan every package. Products without a barcode can be picked from the list.
  3. Confirm the lot, serial, expiry and quantity.
  4. For prescription drugs, tick that the seller provided the transaction statement.
  5. Tap **Accept ownership & receive**.
- **EPCIS file:** upload the file the wholesaler sent. Check the preview (seller, PO, units, transaction statement), then tap **Receive**.

MediSave refuses a receipt from a seller that is not an authorized trading partner, an Rx receipt without a transaction statement, and a serial number that is already in stock. **Do not put refused product on the shelf.** Set it aside and tell the pharmacist.

### Something looks wrong with a package

**Verify a product** → scan it. If a check fails (for example, no receiving record for that serial number), MediSave marks it **suspect**. Tap **Quarantine & open investigation**, physically move it to quarantine, and tell the pharmacist.

### Report an adverse event

**Adverse events** → **Report an event**. Enter the product, lot, the date of the event and what happened. Include the patient's age and sex only: **no names or record numbers**. The pharmacist completes the FDA report.

---

## Pharmacist

### Verify kits remotely

**Verify** shows submitted kits, oldest first. Open one to see four automatic checks:
- complete
- in date
- no recalls
- scan exceptions

Below the checks are every unit (lot, serial, expiry) and every refused scan or removal. **Approve** or **Reject** (with a reason) and sign. You cannot verify a kit you filled yourself. Screens: `deliverable-3/14` to `17`.

### Recalls

**Recalls** → **Sync with openFDA** downloads FDA enforcement reports for drugs and dietary supplements and matches them to your stock. Each affected unit is shown with its kit and slot. Remove it (or have the technician remove it during a restock with the reason **Recalled**), then **Resolve** and sign. If the lot or serial is outside the recall, choose **Not affected** and explain why. A recall heard about elsewhere can be entered with **Manual recall**. Screens: `deliverable-4/11` to `13`.

### Suspect and illegitimate product (DSCSA)

1. **Suspect product** lists every open investigation. The unit stays quarantined and cannot be placed in a kit.
2. Investigate: contact the seller and the manufacturer, and compare the package with a known good one.
3. Sign a determination:
   - **Clear (legitimate):** the unit returns to stock.
   - **Determine illegitimate:** choose the type (counterfeit, diverted, stolen, and so on).
4. After an illegitimate determination you have **24 hours** to notify FDA and your immediate trading partners. MediSave shows the time left and fills in the FDA Form 3911 data: tap **Copy**, then **Open FDA portal**.
5. Record the FDA incident number, mark partners notified, and record the disposition (returned, destroyed). Then **Close investigation**.

Screens: `deliverable-4/06` to `10`.

### Information requests from FDA, a state or a trading partner

You have **2 business days** to respond.

1. **Info requests** → **Log a request**. Enter who asked, the reason, and the identifiers they gave (NDC or GTIN, lot, serial).
2. Open the request. MediSave compiles the transaction information and statements for every matching unit, and its custody history.
3. Download the **EPCIS 2.0 file** and the **full package**, and send them to the requester.
4. Tap **Sign & mark responded**. The response is recorded with a fingerprint of exactly what was sent.

Screens: `deliverable-4/14` to `16`.

### Adverse events

Open a draft from **Adverse events**, review it (edit if needed), enter the data in FDA MedWatch (**Open MedWatch**), then **Mark submitted to FDA** with the report number. A serious adverse event from a dietary supplement must reach FDA within 15 business days if you are the responsible person.

### Inventory and disposal

**Inventory** filters by status, category and expiry. To return or destroy units: tick them, then **Dispose / return**, choose the method and partner, and sign.

---

## Administrator

Start with **Getting started** on the dashboard: it lists the setup steps in order and ticks them off.

| Task | Where | Notes |
|---|---|---|
| Sites | Administration → Sites | GLN (used in EPCIS), state license, DEA. **Kit verification:** pharmacist, or tech-check-tech only where your state allows it. **Minimum days to expiry** when filling. |
| People | Administration → Users | One account per person, with role and sites. The password you set is temporary: the person must change it at first sign-in. **Deactivate** people who leave; accounts are never deleted or reused. Credentials and license number appear on signatures. |
| Trading partners | Administration → Trading partners | Record the license (or FDA registration for manufacturers), verify it with the state board or FDA, then **Authorize** and sign with how you verified it. Changing license data removes the authorization until it is checked again. |
| Products | Administration → Products | **Look up in openFDA** by NDC to fill in drug details. Add supplements by UPC. Deactivate products you no longer stock. |
| Kit templates | Administration → Kit templates | Slots, allowed products (several if interchangeable), par level, critical or not. To change a template that kits already use, create a new version. |
| Kits | Kits → New kit | Choose site, template, code and location; then print the labels. |
| Backups | Server | `docker compose exec medisave npm run backup`. Copy the backups off the server. See the README. |

---

## Auditor

Auditors can read everything and change nothing.
- **Audit trail:** filter by person, action, record type and dates. Open an entry for details and its hash. **Verify integrity** re-checks the whole hash chain. Any change to past entries shows as a broken chain.
- **Scan log** (Audit trail → Scan log): every scan anyone entered, with who, when, which screen, how it was entered (camera, handheld scanner or typed), the code, what it identified, and the result. Filter by text, screen, result and dates; **Download CSV**. Entries cannot be changed or deleted.
- **Electronic signatures:** every signature, with name, role, meaning, time and fingerprints of the record and the signature.
- **Reports:** expiry, productivity, the kit verification log (with signatures), and the expiry forecast. Use **Download CSV** for survey evidence.

---

## If something goes wrong

| Message or situation | What to do |
|---|---|
| "Wrong slot" / "Expired" / "Recalled" when filling | Do not place the item. Take the correct item, or set the item aside for the pharmacist. |
| "Not an authorized trading partner" when receiving | Do not accept the product. An administrator must verify and authorize the seller first. |
| "No receiving record for this identifier" | Treat it as suspect: quarantine it and open an investigation. |
| Account locked | Wait 15 minutes, or ask an administrator to reset your password. |
| The camera does not start | Allow camera access in the browser. The site must use HTTPS. You can use a handheld scanner instead. |
| "Chain broken" in the audit trail | Stop and contact your administrator and IT immediately. Restore from the last backup that verifies. |
