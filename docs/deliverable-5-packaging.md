# Deliverable 5: packaging, first installation, documentation

**Status:** approved; demo deployed

> **Update, December 2026.** The demo data and the `SEED_DEMO` switch were removed: MediSave now starts with an empty database and keeps only what users enter, including every scan (scan log). The free demo service was retired and replaced by a production deployment on a Starter plan with a persistent disk, deployed from `main` after CI passes. See README, "Deploy on Render". The sections below describe the state when this deliverable was approved.

## What was built

| Item | What it does |
|---|---|
| `Dockerfile` | Two stages: builds the web app, then a runtime image with only production dependencies. Runs as the non-root `node` user, keeps data on the `/data` volume, and has a health check on `/api/health`. Demo data is off by default (`SEED_DEMO=0`). |
| `docker-compose.yml`, `.env.example` | One-command start with a persistent named volume. All settings are documented in `.env.example`. |
| Demo data switch | `SEED_DEMO=1` loads the demo sites, people, kits, stock, recalls and requests into an empty database. The footer shows "Demo data" only when it is on. |
| First administrator (`server/src/bootstrap.ts`) | On an empty production database, MediSave creates the administrator from `MEDISAVE_ADMIN_USERNAME` / `_PASSWORD` / `_NAME`. Without a strong password it refuses to start and explains why. The account is audited and marked "must change password". |
| Forced password change (`web/src/pages/ChangePassword.tsx`) | A user with a temporary password sees only the change-password screen, with a live checklist of the rules, until they choose a new one. The server also refuses every other request (403) until then. |
| My account (`/account`) | Any user can change their password. Reached by tapping their name in the top bar, or **More → Change my password** on a phone. |
| Getting started | On a new installation, the dashboard lists the six setup steps (sites, people, partners, products, templates and kits, receive stock) and ticks off each one as it is done. Readiness shows "—" instead of 100% when there are no kits. |
| Verified backups (`server/src/backup.ts`) | `npm run backup` copies the live database with `VACUUM INTO`, opens the copy and verifies its audit hash chain. A broken chain exits with code 2. |
| `README.md` | Overview, demo start, real installation, configuration, backups, development. |
| [User guide](user-guide.md) | Tasks for each role: technician, pharmacist, administrator, auditor, plus troubleshooting. |
| [Compliance mapping](compliance-mapping.md) | Each DSCSA, Part 11, kit-safety and supplement requirement, with the code that implements it, the test, the screenshot, and what stays with the organization. |

## Verified

**Automated:**
- The 32 server tests pass, including 2 new ones: *no users and no admin password: refuses to start with a clear message* and *first admin is created once, audited, and must change the temporary password*.
- The web typecheck and production build pass.

**Production container** (`SEED_DEMO=0`):
1. Without `MEDISAVE_ADMIN_PASSWORD`, the container exits with code 1 and a clear message.
2. With a temporary password, it creates the administrator. Every API call except change-password returns 403 until the password is changed.
3. The administrator changes the password and creates a site.
4. After a container restart, the site and new password are still there (volume).
5. `npm run backup` inside the container reports "Backup OK" with the audit chain verified.
6. Docker reports the container as `healthy`.

**Demo container** (`docker compose`, `SEED_DEMO=1`): `docker compose config` is valid. `/api/health` reports `demo: true`. Backup through `docker compose exec` works. `docker compose down -v` removes everything.

**Live openFDA:** the recall sync downloaded 922 real enforcement reports.

**Interface:** `scripts/ui-walkthrough-d5.cjs` signs in to the production container as the new administrator. It shows the forced change, including the "passwords do not match" state, then the empty dashboard with Getting started, the first site, and My account.

The Docker build in this development environment had to go through a proxy with its own certificate, so it used a temporary copy of the Dockerfile with that certificate added. The `Dockerfile` in the repository is standard and needs no changes on a normal network.

## Live demo on Render (retired)

**https://medisave-demo.onrender.com**: demo accounts as in the README (password `MediSave!2026`).

| Setting | Value |
|---|---|
| Service | `medisave-demo`, Docker, built from this repository's `Dockerfile` |
| Branch | `claude/exciting-clarke-hi07ke`, deployed automatically on every push |
| Plan, region | Free, Frankfurt |
| Environment | `SEED_DEMO=1`, `TRUST_PROXY=1`, `COOKIE_SECURE=1`, `PORT=10000` |

Checked on the live URL:
- the health check reports `demo: true`
- a pharmacist signs in and the dashboard loads with no browser errors
- the session cookie is `Secure`, `HttpOnly` and `SameSite=Strict`
- the audit chain verifies (109 entries)

**This is a demo, not a production installation.** The free plan has no persistent disk and stops after 15 minutes without traffic. The first visit after that takes about a minute, and the demo data is loaded again from scratch, so changes made by visitors do not last. Anyone with the link can sign in with the public demo accounts. Do not enter real patient or business data.

For real use, choose a paid plan with a persistent disk mounted at `/data`, set `SEED_DEMO=0` and `MEDISAVE_ADMIN_PASSWORD`, and follow "Install for real use" in the README.

## Screenshots (`docs/screenshots/deliverable-5/`)

01 production sign-in (no demo accounts) · 02 forced password change · 03 empty installation with Getting started · 04 first site created · 05 My account · 06 live demo on Render

## Limitations

- **Single server, SQLite.** Suitable for one organization with a few sites. Many sites or high availability would need PostgreSQL, which the design anticipates (all SQL goes through one small data layer).
- **No HTTPS inside the container.** Put it behind a reverse proxy; phones need HTTPS to use the camera.
- **No automatic backup schedule.** Run `npm run backup` from cron or your scheduler, and copy the files off the server.
- **Email and SMS alerts are not included.** Deadlines (24-hour FDA notification, 2-business-day requests, recalls, expiry) appear on the dashboard and lists.
