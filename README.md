# JobCarder

Job cards, dispatch and reliable two-way sync for **LAN Link Networking** and **Go Connect Communications**.

The office creates a job card and sends it to a technician's phone. The office can always see whether the card has
actually reached the phone, and every update the technician makes (even with no signal) reaches the office, with the
time it really happened.

## What is in this repository

| Part | What it is |
| --- | --- |
| `server/` | Node.js + TypeScript API (Fastify) on PostgreSQL. Holds the job cards and runs the sync engine. |
| `web/` | React web app. The office app, the workshop bench, and the technicians' phone app (`web/src/phone/`). |
| `docker-compose.yml` | Everything needed to run it on your own Linux server: app, database, HTTPS, nightly backups. |
| `docs/SYNC.md` | How sync works and why cards can't go missing. |
| `docs/SELF-HOSTING.md` | Installing and running it on your own server. |

## People, permissions and the audit log

- **Roles:** Administrator (everything), Office (a tick list of what they may change), Technician (phone app only),
  Driver (phone app, only deliveries and collections).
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

## Technician phone app

Technicians open the same address in Chrome on their phone and sign in; there is nothing to install. They see their
jobs, start them, add notes and photos (stamped with job number, time and name), mark them done and let the customer
sign on the phone.

- The bar at the top always says whether everything has reached the office, how many updates are still on the phone, or
  that the office can't be reached. Tapping it lists every waiting update, and any the office refused and why.
- Work is saved on the phone before it is sent, and survives closing the browser or signing out.
- It works over plain `http` on the office network. If the connection drops while the app is open, work carries on.
  *Opening* the app with no connection needs https and is the next step.
- Workshop jobs show up for notes and photos; their status is changed at the bench.

**Quick test:** put an Android phone on the same Wi-Fi as the server, open `http://<server-ip>:8080` in Chrome and sign
in as a technician. Send that technician a job from the office and watch both screens. Then switch the phone to flight
mode with the job open, add a note and a photo, and switch it back.

## Suppliers, deliveries and collections

- **Suppliers** (Contacts & parts > Suppliers) hold the address, telephone number and contact person. A new one typed
  while sending an item out is saved there. The address has its own boxes for street number, street, unit, suburb, town and
  postal code. With a Google key on the server ([how to](docs/SELF-HOSTING.md#looking-up-addresses-on-google-optional)) it
  can be looked up while typing.
- **Sending an item out** makes a delivery note to print (`LL-1042-D1`): supplier, who asked for it, driver, equipment,
  fault, accessories, warranty, existing damage and condition photos, with lines to sign. The QR code is the job number.
- **On the phone:** a delivery given to a driver or technician shows up between their jobs. They take photos, and the
  receiver signs on the phone; name, signature, time and photos show on the workshop job. **Arrange collection** does the
  same for fetching it (`LL-1042-C1`). **Go with Waze** and **Go with Google Maps** open the address in that app, on jobs too. The office still marks the item "Back from supplier" when it arrives.
- **Without a phone:** leave it on paper and use "Paper note is signed" when the signed copy comes back.
- Cancelling a delivery that has not left puts the item back to its previous workshop status.

## Keeping customers and suppliers up to date

- **Customer:** a workshop job shows a ready-written message when the item is booked in, sent to a supplier, back, or ready.
  Check it, press **WhatsApp** or **Email**, and press send there. **I phoned them** records a call. The message never names
  the supplier. The history shows that a message was opened, not that it was delivered.
- **Supplier:** when sending an item out, fill in when it should be back and when to ask again (3 working days if left
  alone). **Record what the supplier said** keeps their answer, the new date and a note.
- **Chase today** (Jobs menu) lists suppliers to ask and customers to update. After asking, an item comes back on the list the
  next working day until an answer is recorded.
- A workshop job turns amber when the supplier is late or must be asked, when the item is ready but the customer has not been
  told, and when the customer has not heard from you for 3 working days (change it per company in Settings). Working days are
  Monday to Friday, without South African public holidays.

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

## Stock and the storeroom

LAN Link and Go Connect share one storeroom. Each item taken out is marked for one of the two companies.

1. **Storeroom computer:** open `http://<server>/#/storeroom` on it and sign in once with an admin account. Give everyone who
   takes stock a **PIN** on the Team page. A PIN sign-in there only opens the stock screens.
2. **Who may count and receive:** tick "Count, receive and correct stock, print barcodes" for the person in charge
   (Team page; the "Storeroom" preset has only that). Admins can always do it. Everyone with a PIN can take out and bring back.
3. **Count in**, shelf by shelf: scan an item, fill in how many, save. The maker's barcode is used where there is one. Items
   without one get a `JC` barcode to print on the label printer. Cable and small parts only need a label on the shelf. Items
   marked for serial numbers are scanned one by one.
4. **Receive**, on a phone or at the storeroom computer (Stock menu): photograph the supplier's invoice, fill in the supplier,
   number and date, then scan what came on it. Each item gets its warranty and special notes. What was filled in stays on the
   phone until it is saved. **Read the invoice for me** fills it in from the photos to be checked, when that is
   [switched on](docs/SELF-HOSTING.md#reading-supplier-invoices-automatically-optional). An item it doesn't know is chosen once; the next invoice from
   that supplier is then matched by itself.
5. **Take out:** scan the items, then choose a job, a sale (customer and a quote or file number), a technician's vehicle or
   office use. Items for a job go onto its job card and costing, so don't add them there again by hand.
6. **Bring back:** scan the item or search. Items for a job come off the job card again.
7. **Sales not invoiced** (Stock menu) lists sales until accounts fill in the Omnibooks invoice number or everything came
   back. Amber after 3 days, red after 7.
8. **Sales without a POD** (Stock menu) lists sales nobody has signed for. **Make delivery note** there sends it to a driver's or
   technician's phone, where the customer signs, or prints it for signing on paper (also when the customer fetches the goods).
   The signed note, with signature, name, time and photos, opens from the sale and can be printed or saved as PDF. When goods
   come back before anyone signed, they come off the note.
9. **Find an item** (Stock menu, the storeroom computer, and the technicians' phones): scan a barcode or serial number to see its
   supplier invoice, warranty, notes, and where it went. **Supplier invoices** lists everything received, and is where mistakes are
   corrected. Invoice photos show what was paid, so only people with a stock or accounts permission see them.
10. **Warranty check when booking in:** scan or type the serial number first. JobCarder shows whether we supplied the item, to whom,
    and whether the supplier's warranty still runs, and fills in the item and warranty fields to be checked.

A hand scanner that types like a keyboard (USB or Bluetooth) works without setup. A phone or tablet reads barcodes with its
camera: live over HTTPS, or by taking a photo of the barcode on a test install without HTTPS. Taking more than the books show is allowed,
and the item then shows under "Needs a count". Parts added by hand on a job card or at the bench do not change the stock.

## Build plan

1. **Stage 1 (this stage):** server, database, sync engine with tests, office web app, self-hosting package.
2. **Stage 2:** technician app. Done: jobs, status, notes, photos, signing on the phone. To do: opening without signal
   (needs https), adding parts and job kits on the phone, signing by link.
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
