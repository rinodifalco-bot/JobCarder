# JobCarder

Job cards, dispatch and reliable two-way sync for **LAN Link Networking** and **Go Connect Communications**.

The office creates a job card and sends it to a technician's phone. The office can always see whether the card has
actually reached the phone, and every update the technician makes (even with no signal) reaches the office, with the
time it really happened.

## What is in this repository

| Part | What it is |
| --- | --- |
| `server/` | Node.js + TypeScript API (Fastify) on PostgreSQL. Holds the job cards and runs the sync engine. |
| `web/` | React web app. Today: the office app (job cards, sync history, dashboard, team). Next: the technician app (installable on Android, works offline). |
| `docker-compose.yml` | Everything needed to run it on your own Linux server: app, database, HTTPS, nightly backups. |
| `docs/SYNC.md` | How sync works and why cards can't go missing. |
| `docs/SELF-HOSTING.md` | Installing and running it on your own server. |

## People, permissions and the audit log

- **Roles:** Administrator (everything), Office (a tick list of what they may change), Technician (phone app only).
  Office people start from a preset (Office manager, Capturer, Accounts, View only) and can be adjusted tick by tick
  on the Team page. Changes apply straight away, without signing in again. Everyone in the office can still look at cards.
- **Deleting job cards** hides them from every list and from the technician's phone. Nothing is destroyed: whoever may
  delete can restore it from Audit log > Deleted job cards.
- **Audit log** (Audit log page, for people with "See the audit log"): every change made in the office app, including
  refused attempts and sign-ins, with who, when, the IP address and the wording before and after. The `audit_log` table
  refuses updates and deletes at database level. Work done on technicians' phones is in each card's own history.

## Costing, accounts and the workshop bible

- **Costing:** each finished job gets a costing page with parts (catalogue prices), labour (hours x the person's grade
  from Settings > Labour rates) and other charges, plus VAT. **Send to accounts** puts it on the Accounts page, where
  accounts capture it in Omnibooks by hand and mark it with the invoice number (or send it back).
- **Workshop bible:** search every finished job for a fault and see what was wrong and what fixed it. Marking a
  workshop item ready asks for both. New workshop cards show similar past faults.
- **Dropdown lists** (Settings): the choices offered in the forms, e.g. item types, makes, common jobs, faults and fixes,
  charges, part units. People can still type something that isn't in a list. Models come from items booked in before.

## Workshop bench (no phone needed)

A shared PC or tablet in the workshop where staff work on booked-in items without a phone.

1. On the workshop computer open `http://<server>/#/bench` and sign in once with an admin account. The device is
   remembered as a bench (Settings > Workshop benches lists them; switch one off if it is lost or replaced).
2. On the Team page give each workshop person a **bench PIN** (4 to 8 digits). Five wrong tries locks them out for
   10 minutes. Sign-ins and failed tries are in the audit log.
3. At the bench a person taps their name, types the PIN, then scans the job label (or searches). They can take the
   job, start and stop a timer (or add hours), change the workshop status, add photos, notes and parts, see similar
   past faults, and mark it ready, which asks what was wrong and what fixed it for the workshop bible.
4. Time logged at the bench becomes the labour lines on the costing page (per person, rounded to 15 minutes).

Sending items out for repair and handing them back to the customer stay with the office. A bench signs the person
out after 5 minutes without use; a running timer keeps going until they stop it.

## Build plan

1. **Stage 1 (this stage):** server, database, sync engine with tests, office web app, self-hosting package.
2. **Stage 2:** technician app (Android first, offline), photos, parts and job kits, customer signing on the phone or by link.
3. **Stage 3:** live dashboard with TV mode and alerts, pilot alongside Odyssey.
4. **Later:** workshop booking-in with Zebra labels, contracts register, Omnibooks link. The data model already has room for these.

## Running it for development

You need Node.js 22 and PostgreSQL 16.

```bash
npm install
createdb jobcarder
ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='a-long-password' npm run seed -w server -- --demo
npm run dev:server     # API on http://localhost:8080
npm run dev:web        # web app on http://localhost:5173
```

`--demo` adds made-up technicians and customers (password `demo-password-1`) for trying things out.

## Tests

```bash
npm test          # needs a local PostgreSQL; set TEST_DATABASE_BASE if it isn't postgres:postgres@localhost:5432
npm run typecheck
```

The sync tests drive a simulated phone (`server/test/helpers.ts`, `FakePhone`) through offline work, retries,
reassignment and paging, so the guarantees in `docs/SYNC.md` are checked on every change.
