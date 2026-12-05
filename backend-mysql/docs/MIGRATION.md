# Legacy data migration tooling (Phase 5A)

MongoDB `contacts` → MySQL `enquiries`, following design §10.3, §10.4, AS1 and AS13.

**Phase 5A status:** this tooling is built and tested against **synthetic records and the
disposable `*_test` database only**. It contains **no MongoDB adapter and no MongoDB driver**:
it cannot connect to MongoDB. Measuring and loading the real data is Phase 5B and needs S1
(rotated credentials), E8 (where the scripts run), E13 (field-length measurement) and separate
authorization.

| Script | npm | Purpose |
|---|---|---|
| `scripts/migrate-from-mongo.js` | `npm run data:migrate --` | Validate, dry-run, load, reconcile |
| `scripts/export-enquiries-since.js` | `npm run data:export-since --` | Rollback hand-off CSV (§10.3) |
| `scripts/measure-field-lengths.js` | `npm run data:measure --` | Aggregate field lengths (AS1 / E13) |

The code lives in `src/migration/`. Exit codes: `0` success, `2` blocked or not reconciled,
`1` error. Errors print a code and a message written by this code, never a database driver
message (those can quote record values).

## migrate-from-mongo

```bash
npm run data:migrate -- --source synthetic --count 1200            # dry run (default)
npm run data:migrate -- --source synthetic --count 1200 --write    # load into *_test
npm run data:migrate -- --source synthetic --since 2026-12-05T10:00:00Z --write
```

Options: `--source synthetic` (only value in 5A; `mongo` is refused), `--count`, `--seed`,
`--since ISO` (zone required), `--write`, `--dry-run`, `--decisions FILE`, `--report FILE`
(new file, mode 0600, never overwritten), `--batch-size N` (1–500, default 500).
With the synthetic source the CLI refuses any database whose name does not end in `_test`.

### What a run does

1. **Validation pass (read only).** Every record in the window is mapped and checked:
   * `_id` → `legacy_mongo_id` (24 hex); `name` → `full_name` (required, no control
     characters); `mobile` exactly `^[0-9]{10}$`, not trimmed (D4); `email` optional, browser
     `type=email` rule (AS2); `subject`, `message` optional; `createdAt` → `created_at` (UTC),
     `updatedAt` → `updated_at` (else `createdAt`).
   * `interest`: trimmed, exact case-sensitive match to an active business; empty or absent →
     Unassigned (§1.9). An unknown value is **not** rejected silently and **not** mapped to
     Unassigned automatically: the record fails until it has a decision.
   * Lengths use the shared provisional limits (`src/config/limits.js`: name 100, subject 150,
     message 2000; email 254), counted in code points like MySQL. **Nothing is truncated.**
   * Normalization (reported in `normalization`, never silent): surrounding whitespace is
     trimmed, as the API does; empty or blank optional values become NULL.
   * Every migrated row gets status `new` (D2). **No SMS row is created and no SMS is sent.**
2. **Blocking (AS13).** Any failed record without a decision, or any duplicated legacy id,
   sets `status: "blocked"`. A `--write` run then writes **nothing**.
3. **Dry run:** classifies each valid record against MySQL as insert / update / unchanged
   (read-only queries) and stops.
4. **Write run:** takes a named MySQL lock (one writing run at a time), re-reads the window
   and upserts in batches of 500, one transaction per batch:
   * new `legacy_mongo_id` → INSERT with a new `public_id`;
   * existing and identical → nothing;
   * existing and different → UPDATE of the source columns only (`business_id`, `full_name`,
     `mobile`, `email`, `subject`, `message`, `created_at`). Status, assignee, notes, SMS rows
     and soft delete are never touched. A re-run is therefore idempotent.
   * Records that appear between the two passes are left for the next `--since` run; a record
     that becomes invalid stops the run (`SOURCE_CHANGED`).
5. **Reconciliation** (§10.4, C11):
   * `source = loaded + excluded` (failed and duplicates are 0 in a completed run);
   * every loaded record is re-read from MySQL and its source columns compared by hash
     (`verified.matched` must equal the loaded count; `missing` / `mismatched` list ids);
   * counts per business plus Unassigned, and min/max `created_at`, expected vs actual;
   * full runs (no `--since`) also require that MySQL holds no legacy rows the source does
     not explain (`legacyRowsNotInSource = 0`).
   Only a reconciled write run ends with `status: "completed"` and a `nextSince` watermark.

### Watermark and `--since`

A record is in the window when `updatedAt` (else `createdAt`) is **at or after** `--since`.
Records with no valid timestamp are always included, so they are reported rather than skipped.
`nextSince` = run start − 5 minutes; re-reading the overlap is harmless because the upsert is
idempotent. Use it for the delta load at cutover (§10.2 step 5), then run once more.

### The report (masked, no customer data)

The JSON report (stdout, and `--report FILE`) contains counts, legacy ids, positions, field
names, problem codes and lengths only. It never contains names, mobiles, e-mail addresses,
subjects, messages or interest values. Unknown interests are grouped by a keyed hash whose
key exists only for that run. Main sections:

| Section | Content |
|---|---|
| `totals` | source, valid, failed, excluded, duplicateOccurrences, inserted, updated, unchanged, arrivedDuringRun |
| `failedRecords` | `{ legacyId, position, problems: [{ field, code }] }` |
| `oversized` | AS1 section: `{ legacyId, field, length, limit, provisional }` |
| `unknownInterests` | `{ key, count }` |
| `duplicates` | `legacyIds` (blocking), `probable` (same mobile, name, message and interest; informational, all records are kept) |
| `decisions` | supplied, applied, notNeeded, insufficient, unused |
| `reconciliation` | see above |

Problem codes: `_id:invalid_id`, `name:missing|not_text|control_chars|too_long`,
`mobile:missing|invalid`, `email:not_text|invalid|too_long`, `subject|message:not_text|too_long`,
`interest:not_text|unknown`, `createdAt:invalid`.

Reports are retention category R14 (P1 pending): keep them securely.

### Decisions file (AS13)

```json
{ "version": 1, "decisions": [
  { "legacyId": "65a1…", "action": "keep_unassigned" },
  { "legacyId": "65a2…", "action": "map_business", "business": "loans" },
  { "legacyId": "65a3…", "action": "exclude", "reference": "ticket-123" } ] }
```

`keep_unassigned` and `map_business` resolve an unknown interest only; `exclude` leaves a record
out and counts it as an explicit exclusion in the reconciliation. A decision never edits a
value: over-length or invalid values can only be excluded, or loaded after AS1 is finalised.
Never put customer data in this file.

## export-enquiries-since (rollback preparation)

```bash
npm run data:export-since -- --since 2026-12-05T10:00:00Z --out /secure/path/rollback.csv
```

Writes every non-deleted enquiry created at or after `--since`, oldest first, with the AS12
columns (including business, status and latest SMS status), as UTF-8 CSV with a BOM and
formula-injection protection. One read-only snapshot; an `enquiry.rollback_exported` audit
row (since, row count, soft-deleted count; no customer data) is written before any data. The
file is created with mode 0600, never overwrites an existing file, and is removed if the
export fails. **The file contains PII:** encrypt it, deliver it through the agreed channel,
never commit it (§10.3, R12).

## measure-field-lengths (AS1 / E13)

```bash
npm run data:measure -- --source synthetic --count 5000 --candidate message=3000 --candidate name=120
```

Aggregates only: per field (name, email, interest, subject, message) present / missing / blank
/ not-text counts, max, p50/p90/p95/p99/p99.9 and how many values exceed each candidate limit
(the provisional limits are always included), plus mobile valid / invalid / missing counts.
No record ids, values or per-record output. Lengths are code points of the trimmed value.
**In Phase 5A it runs on synthetic records only. Running it on the real data is E13.**

## Source adapters

A source is a plain object (contract in `src/migration/source.js`):

```js
{
  name: 'synthetic',
  batches({ since, batchSize }) /* AsyncIterable<Doc[]> */,
  close() /* Promise<void> */,
}
```

`batches` yields at most `batchSize` documents per array, ordered by (changedAt, `_id`)
ascending, with exactly the documents whose changedAt (`updatedAt`, else `createdAt`) is at or
after `since`, plus any document without a valid timestamp. A document is one `contacts`
document as stored (`_id` as a 24-character lowercase hex string; all other values unchanged).
The migration reads the window twice (validation pass, then write pass).

### Adding the MongoDB adapter later (Phase 5B, NOT implemented)

Do this only after S1 (rotated credentials), E8 (where it runs) and explicit authorization:

1. Add `src/migration/sources/mongo.js` exporting `createMongoSource({ uri, dbName })` that
   returns the contract above. Add the official `mongodb` driver as a **script-only**
   dependency; the running app must never load it (§10.5).
2. Read-only by construction: use a database user with the `read` role only, `readPreference`
   `secondaryPreferred`, and only `find` with a projection of the §1.5 fields. Never call any
   write, index or admin command.
3. Query: `{ $or: [ { updatedAt: { $gte: since } }, { updatedAt: { $exists: false }, createdAt: { $gte: since } }, { createdAt: { $exists: false } } ] }`
   (no filter without `since`), sorted by `{ updatedAt: 1, createdAt: 1, _id: 1 }`, batched with
   a cursor `batchSize`; convert `_id` with `toHexString()` and pass every other value through
   unchanged. Close the client in `close()`.
4. Credentials from the environment only (`MONGO_URI`), never printed, never in reports or logs.
5. Wire it into `createSource` in `src/migration/cli.js` for `--source mongo`, remove the
   `_test` database guard for that source only, and keep the guard for `synthetic`.
6. Test it against a disposable local MongoDB with synthetic documents only, including a test
   that no write command is ever sent.
7. Run order for real data, each step separately authorized: E13 measurement → AS1 decision and
   column-size migration if needed → dry run → decisions for every failed record → write run on
   staging → write run on production → delta `--since` at cutover.
