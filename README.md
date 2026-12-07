# EventOS — Events Made Simple

**EventOS: A Smart Event Management and Analytics Platform**

A final-year undergraduate IT project at the United States International University-Africa (USIU-Africa), by Brandon Waiyaki.

> **Status: planning complete. Implementation has not started.** The features below are *planned*. None of them is implemented yet.

---

## Overview

EventOS is a responsive web application for independent event organisers in Nairobi, Kenya. It brings the main parts of running a ticketed event into one place:
- event and ticket management
- M-Pesa payments
- QR-code ticketing and check-in
- attendance analytics

It needs no native mobile app; organisers, gate staff and attendees all use it in a browser.

## The problem

Small organisers usually know only **how many tickets they've sold**. They can't easily tell:
- how many ticket holders will actually turn up
- when people will arrive
- where the entrance will get congested
- how each ticket type is performing

Existing tools stop at ticket sales and, at most, QR check-in. Staff coordination, attendance tracking and analysis across events are still done by hand with spreadsheets, WhatsApp groups and printed door lists.

EventOS links ticket sales, payments and actual check-ins in one database. It then gives organisers **decision support**: estimates of attendance, no-shows, peak arrival periods and entrance load. These are estimates that help with planning, not guarantees.

## Intended users

| Role | What they do in EventOS |
|---|---|
| **Organiser** | Creates and manages their own events and ticket types, invites gate staff, watches live attendance, and reviews analytics and post-event reports. |
| **Gate Staff** | Invited by an organiser for specific events. Scans attendees' QR tickets on a phone browser and gets a clear accept or reject result. |
| **Attendee** | Browses published events without an account, registers to buy, pays with M-Pesa, and keeps their QR tickets in **My Tickets**. |

## Planned core features

- **Events and tickets:** a draft → published → ongoing → completed lifecycle (or cancelled), and ticket types with prices and limited quantities.
- **M-Pesa payments:** Safaricom Daraja STK Push, with secure, verified payment confirmation. Tickets are issued only after payment is confirmed.
- **QR tickets:** each ticket gets a unique, secure QR code that contains no personal data.
- **Gate check-in:** in-browser scanning that rejects invalid and already-used tickets and records every check-in time.
- **Live dashboard:** tickets sold against tickets checked in, updated every few seconds.
- **Analytics:**
  - before the event: predicted attendance
  - during the event: check-in rate, peak arrival period, entrance load
  - after the event: final attendance, no-show rate, revenue, forecast vs. actual
- **Post-event report:** viewable on screen and printable.
- **Role-based access:** organisers see only their own events, and gate staff only the events they're assigned to.

## Technology stack

| Layer | Technology |
|---|---|
| Frontend | React, Tailwind CSS v4, shadcn/ui, TanStack Query, React Hook Form + Zod, Recharts (JavaScript) |
| Backend | Node.js 26, Express, Knex.js |
| Database | PostgreSQL 18 |
| Analytics | Python 3.14, FastAPI, pandas, scikit-learn |
| Payments | Safaricom M-Pesa Daraja API (STK Push) |
| QR | `qrcode` (generation), `qr-scanner` (scanning) |
| Security | Server-side sessions with HTTP-only cookies, Argon2id, CSRF protection |
| Testing | Vitest, React Testing Library, Playwright, Supertest, pytest, k6, axe-core |
| Hosting (planned) | Vercel (frontend), Render (API, database, analytics), subject to verification |

All development tools are free or open source.

## Repository structure

```
frontend/     React + Vite web app (organiser, gate staff, attendee and admin screens)
backend/      Express API, Knex migrations and seeds, service layer and tests
analytics/    FastAPI analytics service: attendance forecasting (pandas, scikit-learn)
```

## Project status

| Area | Status |
|---|---|
| Requirements and design (Chapters 1–4) | Complete |
| Planning, architecture and decision register | Complete (see the final project report) |
| Workspace foundation | Scaffolded: frontend, backend and analytics run locally with health checks |
| Database | PostgreSQL schema and migrations 001–012 (users, events, staff assignments, ticket types, orders, payments, tickets, check-ins, analytics views, sessions, setup codes, M-Pesa callback inbox, report integrity, account recovery codes) |
| Authentication and authorisation (backend) | Implemented: registration, login, sessions, CSRF, password change, gate-staff setup, organiser script, role and event-level guards. Screens for sign-in, attendee registration and gate-staff setup. |
| Organiser event management | Implemented: sign-in, events dashboard, create, view, edit, publish and the Draft → Published → Ongoing → Completed / Cancelled lifecycle |
| Ticket type management | Implemented: paid and free, public and private ticket types with descriptions; quantities kept within event capacity; remaining availability (total − issued − reserved) shown per type |
| Attendee experience | Implemented: public event browsing (no sign-in), attendee registration, free ticket claims (one per attendee per type), paid checkout (below), My Tickets with QR codes; tickets for a cancelled event show "Event cancelled" instead of a QR code. |
| M-Pesa checkout (sandbox only) | Implemented: paid tickets via Daraja STK Push with 5-minute reservations, STK-Query-verified outcomes, retries, reconciliation, late/duplicate payment handling and an organiser refund list. See "M-Pesa sandbox testing" below. |
| Gate staff and QR check-in | Implemented (Stage 11): organisers manage each event's gate team; gate staff set up their account, then scan tickets with the phone camera and get a full-screen Admit or rejection. See "Gate staff and check-in" below. |
| Attendance analytics | Implemented (Stage 12): measured sales, revenue, attendance, arrivals, peak and entrance load per event, with charts, plus an organiser overview with a date filter; on screen and printable. See "Event analytics" below. |
| Attendance forecasting | Implemented (Stage 13): expected attendance before an event (historical average, Ridge regression when it proves better, or a labelled simulated-data fallback), forecast versus actual after it, and forecast accuracy on the overview. See "Attendance forecasts" below. |
| Complimentary tickets, account recovery, cancellations | Implemented (Stage 14): organiser-issued complimentary tickets; one-time recovery codes (organiser for their own gate staff, operator CLI for everyone else); cancellation impact summary, attendee notices and a manual refund list (no automatic refunds). See the sections below. |
| Deployment | Staging deployed on Vercel (frontend) and Render (API, analytics, database): `vercel.json`, `render.yaml`, hosted database role script, environment checklist, runbook and event-day fallback procedure. See "Deployment" below. |
| Payments | Daraja **sandbox** only. Live M-Pesa is not approved or configured; the pilot plan uses free and complimentary tickets only. |
| Pilot event and date | **TBD** |

## Setup

### Prerequisites

- **Node.js 26.13.1** (see `.nvmrc`) and npm
- **Python 3.14.2** (see `analytics/.python-version`)
- **PostgreSQL 18**, with a development and a test database created by [`backend/db/setup/dev-database-setup.sql`](backend/db/setup/dev-database-setup.sql)

The commands below are for Windows PowerShell, which is why they use `npm.cmd`. On macOS or Linux, use `npm`, and `.venv/bin/python` instead of `.venv\Scripts\python.exe`.

### 1. Install dependencies

From the repository root:

```powershell
# JavaScript workspaces (frontend + backend) and lint/format tools
npm.cmd install

# Analytics service: its own virtual environment
cd analytics
py -3.14 -m venv .venv
.\.venv\Scripts\python.exe -m pip install --no-deps --only-binary :all: -r requirements-dev.txt
cd ..
```

### 2. Environment files

- **Server-side settings:** copy `.env.example` to `.env` in the repository root. It's read by the backend and gitignored. The backend **refuses to start** unless these are valid:
  - `SESSION_SECRET`: at least 32 random characters (the file shows how to generate one). Keep it stable: changing it invalidates outstanding gate-staff setup codes and CSRF tokens.
  - `FRONTEND_ORIGIN`: the exact frontend origin, e.g. `http://localhost:5173` (no trailing slash).
  - `DATABASE_URL` (development database) and `TEST_DATABASE_URL` (test database, name ending in `_test`).
  - `TRUST_PROXY`: `0` locally; the exact number of proxies in production.
- **Browser-visible settings:** copy `frontend/.env.example` to `frontend/.env.local`. Use this for public values only. Anything prefixed `VITE_` is bundled into browser code, so never put secrets there.

### 3. Run the services

Run each in its own terminal from the repository root:

| Service | Command | URL |
|---|---|---|
| Backend (Express) | `npm.cmd run dev:backend` | http://127.0.0.1:3000/api/health (the auth endpoints also need all migrations applied: `npm.cmd run db:migrate`) |
| Frontend (Vite) | `npm.cmd run dev:frontend` | http://localhost:5173 |
| Analytics (FastAPI) | `npm.cmd run dev:analytics` | http://127.0.0.1:8000/health |

The frontend forwards `/api/*` requests to the backend, as Vercel will in production, so http://localhost:5173/api/health also reaches the backend. The `dev:analytics` script uses Windows paths. On macOS or Linux, run `cd analytics && .venv/bin/python -m uvicorn app.main:create_app --factory --reload --port 8000` instead. The analytics service refuses to start until `ANALYTICS_SERVICE_TOKEN` (at least 32 random characters, the same for the backend) and `ANALYTICS_DATABASE_URL` (the read-only role) are set in `.env`; without it the rest of EventOS runs and forecasts show as unavailable.

### 4. Build and check

| Command | Does |
|---|---|
| `npm.cmd run build` | Production build of the frontend (`frontend/dist`). The build fails if React ends up bundled more than once (`frontend/scripts/react-bundle-check.js`). |
| `npm.cmd run preview:frontend` | Serves the production build at http://localhost:4173 |
| `npm.cmd run lint` / `lint:fix` | ESLint (JavaScript) |
| `npm.cmd run format` / `format:check` | Prettier (JavaScript, CSS, JSON, HTML) |
| `npm.cmd run lint:py` / `format:py` | Ruff (Python) |
| `npm.cmd run test:py` | Analytics tests (pytest). Database tests use the read-only role on the test database |
| `npm.cmd run audit:py` | Checks every pinned Python package against the OSV vulnerability database |
| `npm.cmd run check` | All lint and format checks |
| `npm.cmd run test:backend` | Backend unit tests (Vitest) |
| `npm.cmd run test:db` | Backend database tests; run **only** against `TEST_DATABASE_URL` (resets that database's schema) |
| `npm.cmd run test:frontend` | Frontend component tests (Vitest + React Testing Library) |
| `npm.cmd run test:e2e` | End-to-end and axe-core accessibility tests (Playwright, Chromium desktop and mobile). Starts its own backend on port 3100 against `TEST_DATABASE_URL` and Vite on port 5180. First run: `npx.cmd playwright install chromium` in `frontend/`. |
| `npm.cmd run test:e2e:production` | The same suite against a **fresh production build** (`vite build`, which fails on a duplicate React) served by `vite preview`, with `vercel.json`'s security headers and CSP. Run it before any deployment: the dev server doesn't bundle, so only this catches production-only faults. |
| `npm.cmd run db:check` / `db:status` | Connection check and migration status for `DATABASE_URL` (prints no credentials) |
| `npm.cmd run db:migrate` | Applies pending migrations to `DATABASE_URL` |
| `npm.cmd run user:create-organiser` | Creates an organiser account interactively (see below) |
| `npm.cmd run daraja:check-auth` | Checks the Daraja **sandbox** credentials in `.env` can get an OAuth token (prints no secrets) |

## Backend, database and statistics: quick guide

**1. Database.** Install PostgreSQL 18, then run [`backend/db/setup/dev-database-setup.sql`](backend/db/setup/dev-database-setup.sql) as a superuser (psql or pgAdmin). It creates the application role, a **read-only** analytics role, and the development and test databases. Put the connection strings in `.env` (`DATABASE_URL`, `TEST_DATABASE_URL`, `ANALYTICS_DATABASE_URL`).

**2. Tables.** `npm run db:migrate` applies the Knex migrations in `backend/migrations/` (users, events, ticket types, orders, payments, tickets, check-ins, scan attempts, analytics views and more). `npm run db:status` shows what has been applied.

**3. First account.** `npm run user:create-organiser` creates an organiser from the command line.

**4. Backend.** `npm run dev:backend`, then open http://127.0.0.1:3000/api/health.

### How the statistics are retrieved

1. **Raw data.** Every successful gate scan inserts one row into `check_ins` (ticket, event, entrance label, time). A unique constraint on the ticket means a ticket can only be checked in once, even if two phones scan it at the same moment. Rejected scans go to `scan_attempts`.
2. **Read-only views.** Migration `20261113000006_analytics_views_reports.js` defines views such as `analytics_check_ins (id, ticket_id, event_id, entrance_label, checked_in_at)`. They contain no names, emails, phone numbers or payment details.
3. **Queries.** [`backend/src/analytics/analytics.service.js`](backend/src/analytics/analytics.service.js) queries those views with Knex: it counts check-ins for the event, groups them by entrance (entrance load), and groups arrival times into 5/15/30/60-minute intervals in Nairobi time (arrivals and peak hour). Ticket sales and revenue come from the ticket and order views in the same way.
4. **Endpoint.**
   - `GET /api/organiser/events/:eventId/analytics?interval=15` returns the JSON report for one event, e.g. `attendance.checkedIn`. It needs a signed-in organiser (session cookie) who owns the event, or a team member with the analytics permission.
   - `GET /api/organiser/analytics?from=YYYY-MM-DD&to=YYYY-MM-DD` returns the organiser's overview across events.
5. **Dashboard.** The organiser's analytics page calls the endpoint and refreshes every 3 seconds during an event, so the screen shows exactly what is in the database.

To check the numbers yourself (replace the event ID):

```sql
SELECT count(*) AS checked_in
  FROM analytics_check_ins WHERE event_id = '<event-id>';

SELECT entrance_label, count(*) AS check_ins
  FROM analytics_check_ins WHERE event_id = '<event-id>'
 GROUP BY entrance_label ORDER BY check_ins DESC;
```

The totals match `attendance.checkedIn` and the entrance-load figures in the API response and on the dashboard.

## Authentication and authorisation

This is a practical summary of the security and access rules.

**Accounts.** There are three roles and no admin.

| Role | How the account is created |
|---|---|
| Attendee | Public registration, `POST /api/auth/register` (signs the attendee in) |
| Organiser | `npm.cmd run user:create-organiser`, run by whoever sets up the system. It asks for email, name and a password (typed twice, never shown) and writes to `DATABASE_URL`. |
| Gate staff | An organiser calls `POST /api/staff`. The response shows a one-time setup code **once**; the organiser passes it to the staff member, who sets their own password on the **Set up a staff account** screen (`/setup`, linked from sign-in; `POST /api/auth/setup`) within 72 hours. Organisers can also create the account from an event's **Gate team** section. A lost code is replaced with `POST /api/staff/:id/setup-code`. |

**Endpoints.**

| Endpoint | Who |
|---|---|
| `GET /api/auth/session` | Anyone: returns `{ user \| null, csrfToken }` |
| `POST /api/auth/register`, `/login`, `/setup`, `/reset` | Anyone (rate-limited) |
| `POST /api/auth/logout`, `/password` | Signed-in users |
| `POST /api/staff`, `/api/staff/:id/setup-code` | Organisers |
| `GET`/`POST /api/organiser/events/:eventId/staff`, `POST …/staff/:assignmentId/revoke`, `POST …/staff/:assignmentId/recovery-code` | The event's organiser (recovery codes only for staff they created who work only on their events) |
| `GET`/`POST /api/organiser/events/:eventId/complimentary` | The event's organiser (issue 1–5 complimentary tickets to a registered attendee by email) |
| `GET /api/gate/events`, `POST /api/gate/events/:eventId/scans` | Gate staff (scans: only if actively assigned to that event) |
| `GET /api/organiser/events/:eventId/analytics?interval=5\|15\|30\|60` | The event's organiser |
| `GET /api/organiser/analytics?from=YYYY-MM-DD&to=YYYY-MM-DD` | Organisers (their own events only) |
| `GET`/`POST /api/organiser/events/:eventId/forecast` | The event's organiser (POST generates a forecast only if the inputs changed) |

**Calling the API from the frontend.** Requests go to the same origin (`/api/...`), so the session cookie is sent automatically. Call `GET /api/auth/session` first and send its `csrfToken` in an `X-CSRF-Token` header on every POST, PUT, PATCH or DELETE. Login, registration, setup, logout and password change return a **new** `csrfToken`, which replaces the old one. Errors have the shape `{ "error": "<code>" }` (plus `issues` for validation errors).

**Protecting backend routes.** Use the guards in `backend/src/authz/`: `requireAuth`, `requireRole('organiser')`, and for any route with `:eventId`, `...requireEventOrganiser(db)` (owner only) or `...requireEventStaff(db)` (actively assigned gate staff only). They answer 401, 403 or 404, and attach `req.event`. Query the event's resources by `req.event.id` only.

**Operational limits.**
- Login throttling (login, gate-staff setup, account recovery, password change): at most 5 failures per email and IP, 50 per IP, and 20 per email whatever the IP, in 15 minutes. The per-email cap means a known email can be locked out for up to 15 minutes by someone spending its allowance (accepted trade-off). The counters are held in memory: they work only while the backend runs as a **single instance**, and reset on restart.
- Changing `SESSION_SECRET` invalidates outstanding setup codes; organisers then reissue them.
- There is **no password recovery** yet. It must be in place before the pilot.

## Forgotten passwords

There is no email, so a forgotten password is reset with a **one-time recovery code** on the **Reset your password** page (`/reset`, linked from sign-in as "Forgot your password?"). The person enters their email, the code and a new password; they are signed in, and every other session of their account is signed out.

- **Gate staff:** the organiser who created their account gives them a code from the event's Gate team (**New recovery code**), as long as they work only on that organiser's events. It lasts 24 hours. Staff who haven't finished setup get a new setup code instead.
- **Everyone else, or staff working for several organisers:** the EventOS project operator checks who they are, then runs `npm run user:recovery-code` (interactive; refuses test databases). The code is printed once and lasts 1 hour.

Codes work once, a new code replaces the previous one, and only a keyed hash is stored. Every failure shows the same message, and attempts are rate-limited like sign-in.

## Cancelling an event

Event status changes stay manual. Before an organiser confirms **Cancel event**, EventOS shows what it affects: paid, free and complimentary tickets, how much was paid through M-Pesa, and any payments still in progress. Cancelling is permanent.

After cancelling, the event page's **M-Pesa follow-up** shows **Paid tickets to refund**: each paid order's receipt number, amount, masked phone number and reference. The organiser refunds these **themselves through M-Pesa**. EventOS never refunds anyone automatically, never contacts M-Pesa about refunds and doesn't mark refunds as done.

Attendees see **Event cancelled** on their tickets, with a note to contact the organiser about refunds, and no QR code. The gate refuses tickets for a cancelled event.

## Complimentary tickets

On an event's page, **Complimentary tickets** lets the organiser give 1–5 free tickets of any ticket type, including private ones such as a guest list, to someone with an EventOS attendee account, found by their email. The tickets appear at once in that person's My Tickets and work at the gate like any other ticket. They use the same ticket inventory and capacity, are never charged and never count as revenue (analytics show their normal price as "complimentary value"). They can be issued while an event is Draft, Published or Ongoing.

## Gate staff and check-in

**Setting up a gate team (organiser).** Open the event and use its **Gate team** section:
- **Add to gate team** takes the email of an existing gate staff account. Accounts still awaiting setup can be added; they can scan once they've set their password.
- **Create staff account** creates the account and adds it to the event in one step. The one-time setup code is shown **once**; share it privately.
- **Remove access** ends that person's access to the event **and signs them out of EventOS on every device** straight away. They can sign in again for any other events they're on. Past access is kept as history.

Staff can be added while the event is Draft, Published or Ongoing. Scanning works only while it is **Published or Ongoing**.

**Scanning (gate staff).** Gate staff land on **/gate**, which lists their events. **Start scanning** asks which entrance they're at (for example "Main gate"). The label is kept for that browser tab and saved with every scan. They then hold the ticket's QR code inside the frame, and it scans by itself.
- **Admit** shows the ticket type only, never the attendee's name.
- The rejections are:
  - **Already used**, with the first check-in time and entrance;
  - **Cancelled ticket**;
  - **Not a valid ticket**;
  - **Wrong event**;
  - **Check-in isn't open**.
- Every result has its own icon and headline as well as a colour, and the phone vibrates where supported.

**How check-in is protected.**
- The server decides every result inside a database transaction.
- A ticket can be checked in only once, even if two gates scan it at the same instant.
- Every attempt is recorded with a SHA-256 hash of the code, never the code itself.

**Online only.** With no connection the screen says **Not checked**, and nothing is queued or retried. A written event-day fallback procedure is still required before any pilot.

**Phones need HTTPS.** Browsers only allow the camera on `https://` pages, or on `http://localhost` on the same machine. Opening the dev server on a phone through `http://<laptop-ip>:5173` shows "Scanning needs a secure connection". Testing on real phones (iPhone Safari, Android Chrome) needs an HTTPS address for the frontend. It is **not done yet** (Stage 11 D6, deferred).

**Automated tests.** The end-to-end tests run the real scanner library against Chromium's fake camera. Global setup draws each browser project's synthetic test ticket as a QR code into a `.y4m` video file in the OS temp folder; global teardown deletes the files.

## Event analytics

Stage 12 shows **measured** figures only: what was sold, paid for and checked in. Forecasts (expected attendance, forecast versus actual) come in Stage 13 and will always be labelled as estimates.

**Where to find it.** **Analytics** in the organiser menu (`/organiser/analytics`) compares the organiser's events, optionally between two start dates (Nairobi time). Drafts aren't included; cancelled events are listed but left out of averages. Each published event's page has **View analytics** (`/organiser/events/:id/analytics`).

**What each figure means.**
- **Tickets issued** are valid tickets (not cancelled), split into paid, free and complimentary.
- **Gross revenue** is the total of confirmed M-Pesa orders. Free and complimentary tickets are never revenue, and a duplicate charge never counts twice. Refunds due are shown next to it, not subtracted. **Complimentary value** is what complimentary tickets would have cost.
- **Checked in** comes from actual check-ins at the gate. Before an event is marked Completed, the rest are "not checked in yet"; afterwards they are **no-shows**.
- **Arrivals** are check-ins per 5, 15, 30 or 60 minutes in Nairobi time, with the busiest interval and the **peak hour**. **Entrance load** is check-ins per entrance label, plus scans turned away at the gate.

**Charts.** Arrivals and entrance load are drawn with Recharts, which is downloaded only when an analytics page shows a chart. Every chart has a text summary for screen readers and the full figures in a table next to it.

**Live updates.** The page refreshes every 3 seconds for Ongoing events, and for Published events on their event day, while the tab is visible. Other events load once.

**Printing.** **Print report** uses the browser's print dialog. The printout uses the light colours and hides menus and buttons. There is no CSV or PDF export.

**Data access.** Express calculates every figure in PostgreSQL from the read-only `analytics_*` views (no names, emails, phone numbers, tokens or receipts), after checking on the server that the organiser owns the event. Forecasts are separate (see below), so these figures work even when the analytics service is down.

**Synthetic data** is labelled wherever it appears, and its totals are kept apart from real events.

## Attendance forecasts

Stage 13 adds **expected attendance**: an estimate, never a guarantee.

**What the organiser sees.** On a Published event's analytics page, **Expected attendance** shows about how many people will come and how many may not. It also shows the model used, how many past events it learned from and what kind of data those were. A range appears only when there's enough history to calculate one reliably. After the event is marked Completed, **Forecast vs actual** compares the forecast made before the start with the people actually checked in. The overview shows **Forecast accuracy**, keeping real events, synthetic test events and simulated-data estimates apart.

**How it works.**
- The forecast predicts the show-up rate from the organiser's own completed events:
  - **3–19 such events:** their historical average.
  - **20 or more:** a Ridge regression, used only if it beats the average by at least 5% when each past event is predicted from earlier ones.
  - **Fewer than 3:** a model trained on simulated events, labelled "Indicative estimate — based on simulated data, not your event history".
- Past events are measured as they stood when check-in began (the earlier of the start and the first check-in). Price isn't used; capacity only caps the estimate.
- A forecast is made when the organiser opens the page, only if ticket numbers or history changed, and at most one forecast a minute is stored, even when the page is opened twice at once. Ranges are calculated only from real event history, so synthetic test events never show one. It freezes when the event starts or check-in begins.
- Forecast versus actual is stored only when a forecast was made before the start. Nothing is invented for events without one.

**Architecture and security.** Express checks that the organiser owns the event, picks the training events and stores the results. The Python service (FastAPI) receives only event IDs, requires the shared `X-Analytics-Token`, and reads aggregate counts through the read-only database role. It never sees names, emails, phone numbers or payment details. Migration 011 makes stored reports add-only and enforces the freeze and the forecast-vs-actual rules in the database.

**Synthetic data.** The fallback model and its evaluation use simulated events generated in memory from fixed seeds (`analytics/app/synthetic.py`); nothing simulated is written to a database. `python -m app.evaluation` (run from `analytics/`) prints the SYNTHETIC evaluation. Its results describe simulated data, not real-world performance.

## M-Pesa sandbox testing

> **IMPORTANT: Daraja sandbox credentials do not guarantee that payments are simulated. Using a real Safaricom phone number can trigger a genuine STK prompt and debit real money.**
>
> - **What happened in our test (2026-11-13):** a supervised sandbox run that used a real Safaricom number produced a genuine M-Pesa prompt and an **actual KES 1 debit** to the sandbox Paybill **174379** ("Daraja Sandbox"), confirmed by a real M-Pesa SMS. EventOS never receives such money and cannot refund it.
> - **Do not use your personal phone number, or any other real phone number,** for sandbox checkout tests unless you knowingly accept that a real charge may be made.
> - **For routine checkout testing, use the mocked Daraja responses and automated tests** (`npm.cmd run test:db` and `npm.cmd run test:e2e`, which use a fake Daraja and never contact Safaricom).
> - **Any further live-handset testing needs a separately approved, controlled test arrangement**, agreed in advance, covering who may be charged, how much, and how charges are recorded and reconciled.

Checkout uses the Daraja **sandbox** only. Automated tests never contact Safaricom: they use an injected fake (database tests) and a local fake Daraja server (`frontend/e2e/fake-daraja.js`, end-to-end tests). A manual sandbox run is recorded as Chapter 5 evidence.

**How a payment is decided (Stage 10, D1).** A Daraja callback is only a notification. Callbacks with the right secret URL token are stored in the database (`mpesa_callbacks`) before they are acknowledged, then linked to a payment only by an exact match of Safaricom's request ids. The backend then asks Safaricom directly with **STK Query**, and only that answer settles the order and issues tickets (or records a failure). STK Query does not return the receipt number, so the receipt is taken from a linked callback whose amount matches. If Safaricom has no answer yet, the payment stays pending and the backend asks again every 30 seconds (for up to 24 hours). If a callback cannot be stored (database down), Safaricom gets a 503 and the callback is kept in memory until it can be written.

**Unconfirmed prompts.** If M-Pesa does not answer when a prompt is sent (network error, timeout, 5xx or a crash), the prompt *may* still have reached the customer. Such payments stay "initiating": they are never treated as failures, no further prompt can be sent for that order, and the customer is told not to pay again. Callbacks carry no EventOS reference, so they are **never linked to an order by phone and amount**. Instead the organiser sees them under **Payments to check** (with any possible matching M-Pesa receipts) and checks the order's *account reference* in their M-Pesa statement. **Refunds due** lists only payments Safaricom confirmed.

**Manual sandbox run.** Only as part of a separately approved, controlled test arrangement (see the warning above). Keep every secret in your own `.env`; never paste them into chats, tickets or commits. Sandbox only, KES 1.

1. In `.env`, set `DARAJA_CONSUMER_KEY`, `DARAJA_CONSUMER_SECRET`, `DARAJA_SHORTCODE` and `DARAJA_PASSKEY` from your Daraja sandbox app (*Lipa Na M-Pesa Online* test credentials), with `DARAJA_ENV=sandbox`. Check them with `npm.cmd run daraja:check-auth`.
2. Generate a **fresh** callback token for this session and paste it after `DARAJA_CALLBACK_TOKEN=`:
   `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`
3. Start a tunnel **to the backend** (not Vite) on IPv4: `ngrok http 127.0.0.1:3000`. (Plain `ngrok http 3000` forwards to `localhost`, which Windows may resolve to IPv6 `::1` while the backend listens on `127.0.0.1`.) If ngrok reports an outdated agent (ERR_NGROK_121), run `ngrok update` first. Copy the `https://…ngrok-free.app` address. Do not tunnel the frontend.
4. Set `DARAJA_CALLBACK_URL=` to that address exactly (no path, no trailing slash). The backend adds `/api/payments/stk/callback/<token>` itself. **Restart the backend after every `.env` change**; a new ngrok address on each start means updating this value again.
5. Start the backend (`npm.cmd run dev:backend`); it should log `M-Pesa checkout enabled (Daraja sandbox).` If it logs `M-Pesa checkout disabled: …`, the message names the variable to fix (never its value). Start the frontend (`npm.cmd run dev:frontend`).
6. As an organiser, publish an event with a paid public ticket type at **KES 1**. As an attendee, open it, choose **Buy with M-Pesa**, and use the sandbox test phone number from the Daraja portal. **Do not use a personal or other real Safaricom number** unless the approved test arrangement covers it and the person paying knowingly accepts a real charge: in our test a real number was **really debited KES 1**. Report any real deduction immediately.
7. Watch the order page: *Check your phone* → *You’re in!* once Safaricom confirms. The backend log shows only masked phone numbers and error codes.
8. Record evidence: screenshots of the order page and My tickets, and the `payment_attempts` row (status `succeeded`, receipt number) and its `mpesa_callbacks` row from pgAdmin. If you screenshot the ngrok inspector (http://127.0.0.1:4040), **crop or blur the request path**: it contains the secret token. Never capture `.env` or full callback URLs.
9. After the session, **generate a new `DARAJA_CALLBACK_TOKEN`** (the old one has passed through ngrok and Safaricom) and restart the backend.

**Troubleshooting.**
- *No prompt on the phone:* check the order page message, the backend log (`STK push refused` vs `outcome UNCERTAIN`, with an error code), and that the number is a Safaricom number in 07…/01… form.
- *Stuck on "Check your phone":* open the ngrok inspector to see whether Safaricom called back (a 200 or 503 response). Without a callback the backend still asks Safaricom every 30 seconds; the sandbox may answer "still processing" for a while.
- *"We couldn’t confirm your M-Pesa prompt":* M-Pesa did not answer the push request. Do not pay again; the order appears under the organiser's **Payments to check**.
- *Callbacks answered 503:* the database was unavailable; the callback is kept and stored once it is back.

**Limits.** One unpaid order per attendee at a time; at most 3 M-Pesa prompts per order, 5 per attendee and 5 per phone number in 15 minutes; at most KES 250,000 per order. Reconciliation runs inside the single backend process; scaling to several instances needs a shared job runner first.

## Deployment

A staging copy runs on **Vercel** (frontend) and **Render** (API, analytics service and PostgreSQL), with M-Pesa in **sandbox** mode only. The configuration is in [`vercel.json`](vercel.json) (frontend, the `/api/*` rewrite to the API and security headers) and [`render.yaml`](render.yaml) (backend, analytics service and database). [`backend/db/setup/hosted-database-setup.sql`](backend/db/setup/hosted-database-setup.sql) creates the hosted database roles.

## Licence

Academic project (USIU-Africa, APT 4900). All rights reserved.
