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
| [Design](docs/DESIGN.md) | Architecture, roles and decisions |
| Deliverables [2](docs/deliverable-2-api-demo.md) · [3](docs/deliverable-3-mobile-ui.md) · [4](docs/deliverable-4-compliance-ui.md) · [5](docs/deliverable-5-packaging.md) | What was built at each stage, with screenshots |

## Try it with demo data

Live demo: **https://medisave-demo.onrender.com**. Demo data only, reset whenever the service restarts; see [Deliverable 5](docs/deliverable-5-packaging.md#live-demo-on-render).

Or run it yourself:

```bash
docker compose build
SEED_DEMO=1 docker compose up
```

Open http://localhost:3000. Every demo account uses the password `MediSave!2026`:

| Username | Role |
|---|---|
| `tech.garcia` | Pharmacy technician at Lakeside (fills kits) |
| `rph.miller` | Pharmacist at both sites (verifies, decides, signs) |
| `admin` | Administrator |
| `surveyor` | Auditor (read-only) |

Demo data loads only into an empty database. To start over: `docker compose down -v`.

Without Docker (Node.js 22.18 or later):

```bash
npm ci
npm run build      # web app
npm start          # http://localhost:3000, demo data on by default
```

## Install for real use

1. Copy `.env.example` to `.env`. Set `MEDISAVE_ADMIN_PASSWORD` to a temporary password with at least 12 characters, upper and lower case, a digit and a symbol. Keep `SEED_DEMO=0`.
2. `docker compose up -d`. On first start with an empty database, MediSave creates that administrator. Without a password it refuses to start and says why.
3. Put it behind HTTPS (nginx, Caddy or a cloud load balancer). Phones need HTTPS to use the camera, and with `COOKIE_SECURE=1` the session cookie is only sent over HTTPS.
4. Sign in as the administrator. MediSave asks for a new password before anything else. Then follow **Getting started** on the dashboard: sites → people → trading partners → products → kit templates and kits → receive stock.
5. Remove `MEDISAVE_ADMIN_PASSWORD` from `.env`. It is ignored once users exist.

### Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port inside the container |
| `DATABASE_FILE` | `/data/medisave.db` (Docker) | SQLite database; keep `/data` on a persistent volume |
| `SEED_DEMO` | `0` in Docker, `1` with `npm start` | `1` loads demo data into an empty database |
| `MEDISAVE_ADMIN_USERNAME` / `_PASSWORD` / `_NAME` | `admin` / — / `Administrator` | First administrator on an empty production database |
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
npm run dev        # API on :3000 (restarts on change) and Vite on :5173
npm test           # 32 API and unit tests (in-memory database)
npm run typecheck
```

- `server/`: Node.js 22 (native TypeScript), Express 5, built-in `node:sqlite`. Business rules are in `server/src/services/`, GS1 and EPCIS parsing in `server/src/lib/`.
- `web/`: React 19 and Vite, a mobile-first PWA. The camera decoder (ZXing) and the label generator (bwip-js) load only when used.
- `samples/`: EPCIS 1.2 XML and 2.0 JSON-LD shipments for trying receiving.
- `scripts/ui-walkthrough*.cjs`: Playwright scripts that drive the real app and produce the screenshots in `docs/screenshots/`.

## Important

MediSave supports compliance but does not by itself make an organization compliant. FDA does not certify software. Before using it for regulated records, each organization must validate it for its intended use (installation, operational and performance qualification), write its own procedures (account management, signature training, backups, incident handling), and confirm state rules. Examples are tech-check-tech, which is off by default, and controlled substances, which this version does not cover beyond recording the schedule. The [compliance mapping](docs/compliance-mapping.md) lists what the software does and what stays with the organization.
