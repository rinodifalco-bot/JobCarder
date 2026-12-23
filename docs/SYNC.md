# How sync works

The biggest problem with the old system was sync in both directions: cards that the office could see never reached a
technician's phone, and work the technician did never reached the office. JobCarder is built around fixing that.

## The rules

1. **The server is the single source of truth.** Phones hold copies of their cards and a queue of their own updates.
2. **"Sent" is not "on the phone".** A card is only marked *On phone* when the phone confirms it has stored that card
   (a delivery receipt). If that doesn't happen within 15 minutes the card goes red, and the office sees when the phone
   was last in touch.
3. **Technician work is never lost.** Every action on the phone (open, start, note, part, photo, done, signature) is
   saved on the phone first with the time it happened and a unique id, then uploaded. The phone only forgets an update
   once the server confirms it. A retried upload is recognised by its id and applied once, so nothing is doubled.
4. **Times are honest.** The office sees both when something happened on the phone and when it reached the office, so a
   late update is visible as late, not misleading.
5. **Progress only moves forward.** An update that arrives late can't move a job backwards (a late "started" after
   "done" leaves it done).
6. **Moving a job doesn't throw work away.** If the office reassigns a card, it leaves the old phone and appears on the
   new one. Anything the first technician did offline before the move is still accepted.

Deliveries and collections are cards too (`kind = 'delivery'`, linked to the workshop job by `parent_id`), so every rule
above holds for them. What happens to one is also written in the workshop job's history. A delivery of goods sold from the
storeroom has a `stock_out_id` instead of a `parent_id`, and its signature is the proof of delivery.

## The protocol

A phone makes one request, `POST /api/sync`, every 30 seconds while the app is open, and immediately after the
technician does something or the signal comes back:

```json
{
  "deviceId": "uuid made on the phone",
  "cursor": 1234,
  "ops": [{ "opId": "uuid", "jobId": "uuid", "clientTime": "2026-12-11T14:02:00+02:00", "op": { "kind": "note", "text": "..." } }],
  "receipts": [{ "jobId": "uuid", "version": 7 }]
}
```

The server, in order:

1. **Applies the ops** one by one, each in its own transaction, and answers per op: `applied`, `duplicate` (already
   had it), `retry` (can't apply yet, keep it, e.g. a signature whose image hasn't uploaded) or `rejected` (never will
   apply, e.g. a job that was never assigned to this technician). A rejected op stays visible on the phone, with the
   reason, until the technician clears it. An op the server fails on answers `retry` and doesn't hold up the rest.
2. **Records the receipts.** A receipt means "this phone has stored version N of this card". The first receipt moves
   the card from *Sent* to *On phone*.
3. **Returns everything that changed** for this technician since `cursor`, using the `change_log` table: one row is
   written for every change that a technician should hear about. Cards that are no longer theirs (reassigned, cancelled or deleted in the office) come back in
   `removed`. Updates the phone already queued for such a card are still accepted, so no work is lost. Results are paged (`hasMore`), and the new cursor never skips a change:
   changes for one person are numbered under a lock, so they become visible in order. If the phone's cursor is ahead of
   the server (restored from a backup) the answer has `reset: true` and the phone fetches everything again.

Photos and signatures are uploaded separately with `PUT /api/sync/attachments/:id`, where the id is made on the phone,
so a retried upload is stored once.

On the phone, each round sends signatures first, then ops and receipts, then photos one at a time with a sync between
them, so slow photos never hold up a status change or a new job. Only a proper answer from the server counts as
delivered; a Wi-Fi hotspot's sign-in page doesn't.

## Where it lives in the code

- `server/src/sync.ts`: op validation, `applyOp`, receipts, pull, attachments
- `server/src/jobs.ts`: card creation, sending, editing, reassigning, traffic-light rules
- `server/src/deliveries.ts`: suppliers, making and assigning deliveries, what they write on the workshop job
- `server/migrations/001_init.sql`: tables, with comments on what each is for
- `web/src/phone/store.ts`: what the phone keeps (IndexedDB, one database per person)
- `web/src/phone/engine.ts`: the phone's queue and sync loop
- `server/test/phone-app.test.ts`: the real phone engine against the real server, with failing connections
- `server/test/sync.test.ts`: the rules above, tested with a simulated phone
