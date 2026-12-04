# MediSave

Electronic inventory for emergency medication kits, drugs and dietary supplements in surgery centers and outpatient clinics. Built around the FDA's Drug Supply Chain Security Act (DSCSA) and 21 CFR Part 11.

- **Kits (Scan → Verify → Stay Ready):** technicians fill kits by scanning the item and then the kit slot (AJHP 2018 dual-barcode method), with a phone camera or a handheld scanner. A pharmacist verifies remotely with an electronic signature.
- **DSCSA:** receiving with transaction information and statements (TI/TS), EPCIS 1.2/2.0 import and export, authorized trading partners only, product verification, suspect and illegitimate product with the 24-hour FDA clock, and responses to information requests.
- **Safety:** near-expiry and first-expire-first-out (FEFO) suggestions, kit risk scores, and openFDA recalls pinpointed to kit and slot.
- **Records:** hash-chained audit trail, e-signature register, adverse events (MedWatch 3500), reports with CSV export.

| Document | What it covers |
|---|---|
| [User guide](docs/user-guide.md) | Daily tasks by role: technician, pharmacist, administrator, auditor |
| [Compliance mapping](docs/compliance-mapping.md) | Each DSCSA and Part 11 requirement, where it is implemented, and the test that proves it |
| [Human factors](docs/human-factors.md) | Users, critical tasks, use-related risk analysis and usability measures (FDA human factors guidance), and the validation test plan |
| [Design](docs/DESIGN.md) | Architecture, roles and decisions |
| Deliverables [2](docs/deliverable-2-api-demo.md) · [3](docs/deliverable-3-mobile-ui.md) · [4](docs/deliverable-4-compliance-ui.md) · [5](docs/deliverable-5-packaging.md) | What was built at each stage, with screenshots |

## Data

MediSave contains no sample data. The database starts empty and holds only what your users enter: sites, people, products, kits, receipts, and every barcode scanned. The first administrator is created from environment variables on the very first start, and must choose a new password at first sign-in.

Automated tests and the screenshot scripts use fictitious test fixtures (`server/test/fixtures.ts`) loaded into an in-memory database. Those fixtures never reach a real database.

## Install for real use

1. Copy `.env.example` to `.env`. Set `MEDISAVE_ADMIN_PASSWORD` to a temporary password with at least 12 characters, upper and lower case, a digit and a symbol.
2. `docker compose up -d`. On first start with an empty database, MediSave creates that administrator. Without a password it refuses to start and says why.
3. Put it behind HTTPS (nginx, Caddy or a cloud load balancer). Phones need HTTPS to use the camera, and with `COOKIE_SECURE=1` the session cookie is only sent over HTTPS.
4. Sign in as the administrator. MediSave asks for a new password before anything else. Then follow **Getting started** on the dashboard: sites → people → trading partners → products → kit templates and kits → receive stock.
5. Remove `MEDISAVE_ADMIN_PASSWORD` from `.env`. It is ignored once users exist.

### Deploy on Render (current hosting)

`render.yaml` is a Render Blueprint. It runs one Docker web service (`medisave-91sm`, Starter plan, Frankfurt) at **https://medisave-91sm.onrender.com**. A 1 GB persistent disk is mounted at `/data`, so the database survives deploys and restarts; Render also snapshots the disk daily.

How a change goes live:
1. A commit is pushed to `main`.
2. GitHub Actions (`.github/workflows/ci.yml`) installs, typechecks, runs the tests, builds the web app, then builds the Docker image and checks that it starts and answers `/api/health`.
3. Render deploys `main` only after CI passes (`autoDeployTrigger: checksPass`). Changes to `render.yaml` itself are applied by the Blueprint sync.

`MEDISAVE_ADMIN_PASSWORD` is set in the Render dashboard, never in the repository. It is used only on the very first start. Because the service has a disk, a deploy causes a short interruption: the old instance stops before the new one starts.

### Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port inside the container |
| `DATABASE_FILE` | `/data/medisave.db` (Docker) | SQLite database; keep `/data` on a persistent volume |
| `MEDISAVE_ADMIN_USERNAME` / `_PASSWORD` / `_NAME` | `admin` / — / `Administrator` | First administrator, created only when the database is empty |
| `TRUST_PROXY` | off | `1` behind a reverse proxy, so client IPs in the audit trail are correct |
| `COOKIE_SECURE` | off | `1` to send the session cookie only over HTTPS |
| `SESSION_IDLE_MINUTES` | `15` | Automatic sign-out after inactivity |
| `OPENFDA_API_KEY` | none | Optional; raises the openFDA daily limit |
| `VRS_ENDPOINT` / `VRS_TOKEN` | none | Optional manufacturer verification through a Verification Router Service provider |

### Backups and retention

DSCSA records must be kept for 6 years. MediSave blocks deleting transactions, packages, signatures and audit entries at the database level, but you must still back up the database:

```bash
docker compose exec medisave npm run backup            # writes /data/backups/medisave-<time>.db
npm run backup -- /mnt/offsite/medisave                # without Docker
```

The backup is taken while MediSave is running (SQLite `VACUUM INTO`). The copy is then opened and its audit hash chain is verified. A broken chain exits with code 2. Copy backups off the server, and test a restore: stop the service, replace `medisave.db`, then start it again.

## Development

```bash
npm ci
MEDISAVE_ADMIN_PASSWORD='Temp-Passw0rd!x' npm run dev   # API on :3000 and Vite on :5173; empty database in data/
npm run fixture-server   # or: the app over in-memory test fixtures on :3100 (nothing written to disk)
npm test           # 32 API and unit tests (in-memory database)
npm run typecheck
```

- `server/`: Node.js 22 (native TypeScript), Express 5, built-in `node:sqlite`. Business rules are in `server/src/services/`, GS1 and EPCIS parsing in `server/src/lib/`.
- `web/`: React 19 and Vite, a mobile-first PWA. The camera decoder (ZXing) and the label generator (bwip-js) load only when used.
- `samples/`: EPCIS 1.2 XML and 2.0 JSON-LD shipments for trying receiving.
- `scripts/ui-walkthrough*.cjs`: Playwright scripts that drive the real app and produce the screenshots in `docs/screenshots/`.

## Important

MediSave supports compliance but does not by itself make an organization compliant. FDA does not certify software. Before using it for regulated records, each organization must validate it for its intended use (installation, operational and performance qualification), write its own procedures (account management, signature training, backups, incident handling), and confirm state rules. Examples are tech-check-tech, which is off by default, and controlled substances, which this version does not cover beyond recording the schedule. The [compliance mapping](docs/compliance-mapping.md) lists what the software does and what stays with the organization.
