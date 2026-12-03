# Statistics access and historical cleanup

## Separate request recording from maintenance

The API recorder only inserts into `stats_api_requests`. Its runtime account
does not need `UPDATE`, `DELETE`, `ALTER` or `DROP` on this table. Collection
aggregation reads the statistics and updates `collections` using the pipeline
account; it must not gain statistics-write privileges. Keep existing unrelated
application privileges unchanged.

The disposable TiDB test account now has `SELECT, INSERT` on the statistics
table. Integration tests exercise the real recorder and collection SQL under
that restriction and verify that changing/deleting rows or altering/dropping
the table fails. Changing test grants does **not** change a live deployment.

For an existing deployment, an authorized database administrator must:

1. Identify every recorder connection's actual `CURRENT_USER()` and database.
   Inspect direct grants, active/default roles and inherited database/global
   grants. Account labels in configuration are not sufficient. Identify other
   consumers of a shared credential before revoking anything.
2. Save the original grants in a private operations record. Confirm maintenance
   jobs use their own appropriate account. Keep their credentials outside the
   public API environment. Do not copy production grants or principals into a
   public issue.
3. When the excess privileges are direct table grants, apply the following
   **template**, after replacing both account components with the verified
   principal. This is not an automatic migration or a retention job:

   ```sql
   REVOKE UPDATE, DELETE ON gharchive_dev.stats_api_requests
     FROM 'verified_runtime_user'@'verified_runtime_host';
   ```

   A table-level revoke cannot cancel broader or role-derived grants. Resolve
   those separately after inventorying their consumers; do not revoke a whole
   database's privileges to work around this.
4. Open fresh runtime connections. Verify a synthetic minimized record is
   persisted, the ordinary collection task succeeds, and these zero-row
   statements are denied (they must not need real record contents):

   ```sql
   UPDATE gharchive_dev.stats_api_requests SET error=error WHERE 1=0;
   DELETE FROM gharchive_dev.stats_api_requests WHERE 1=0;
   ```

   Remove the synthetic record with the maintenance account. Test destructive
   DDL denials only in a disposable database. Recheck grants after the change;
   do not blindly replay old grants if an unrelated consumer breaks.

TiDB documents the required administrator privileges for
[`REVOKE`](https://docs.pingcap.com/tidbcloud/sql-statement-revoke-privileges/)
and the order of [privilege checks](https://docs.pingcap.com/tidb/stable/privilege-management/).

This prevents the ordinary API credential from modifying existing statistics;
it is not an immutable audit store. The writer can still append false events
if compromised, and a database administrator retains maintenance powers.
`SELECT` remains for existing readers. The API emits one structured
`api_request` event per response. It contains the request ID, reviewed
resource and trusted source IP. Fastify's automatic request lifecycle logging
is disabled. The Sentry transport receives warnings and errors and omits the
full log record. Operators should restrict access to the API log sink and
record its retention period and the error tracker's retention period separately
from the statistics tables.

## Establish the historical-data decision before executing it

The code's rolling-month collection counter establishes a minimum dependency,
not a complete retention policy. Record the data owner, exact UTC cutoff or
retention period, external report consumers, investigation/legal holds, and
whether daily aggregate history is needed. Do not infer this table's lifetime
from another product's security-log policy.

Use metadata first: inspect `information_schema.partitions`, indexes and the
actual `SHOW CREATE TABLE` result. Partition `TABLE_ROWS` values are estimates;
they are not a verified count. A partition name does not establish its lower
or upper bound, and an absent month can make the following partition span
multiple months. Do not run an unbounded `COUNT(*)` or export raw request rows
just to estimate the cleanup.

A reviewed cleanup should specify:

- The exact expired partitions derived from ordered range boundaries, keeping
  every partition needed for the rolling-month collection query. Never drop
  `MAXVALUE` or a partition overlapping retained data.
- Whether to preserve per-day counts/outcomes and collection activity before
  removing old detail. Such aggregates must exclude IPs, origins, arbitrary
  paths and unreviewed parameters. Verify the source-to-aggregate totals using
  bounded work in the database, without exporting raw requests.
- A separate bounded rewrite for sensitive fields in retained legacy rows.
  A non-unique timestamp is not a safe pagination cursor. Establish a stable
  per-partition key or another tested, resumable strategy before rewriting;
  do not loop unrestricted updates over the live table.
- A restricted recovery copy, a tested restore, its owner and expiry, and the
  retention/access of existing database backups. Cleaning the live table does
  not remove old copies. A deletion hold applies to relevant backups too.
- One partition or bounded batch at a time, a fixed cutoff for that run,
  progress receipts containing counts rather than personal data, production
  latency/error thresholds and a stop procedure. Partition DDL can commit
  independently and must not be treated as transactionally reversible.
- A recurring approved cleanup and monitoring of failures. Delayed/backfilled
  writes can reintroduce expired records; partition removal alone does not
  prevent that. Check this before enabling a schedule.

## Preview or prune one bounded batch

The maintenance command supports `stats_api_requests.finished_at`,
`stats_query_summary.executed_at` and the legacy `access_logs.requested_at`.
It needs an explicit table, expected schema
and approved UTC date. The operator supplies the cutoff separately for each
table. Verify timestamps are recorded in UTC. The request statistics table must keep
at least the rolling calendar month used by collection counts. The data owner
can require a longer period for any table.

New query summaries contain the catalog name and execution time. The legacy
`digest_text` column receives an empty string, and each query-summary report
returns an empty field for historical rows as well. Before retiring old rows,
check approvals for the live table, reporting extracts and backups. A preview
with `--table stats_query_summary` counts eligible rows without reading SQL text.

Before applying a cutoff, confirm recovery and aggregate/reporting needs,
legal and investigation holds, and backup expiry with the data owner. Skip
a table if a hold covers any row in the proposed range. The command applies
the cutoff to **every** earlier row in that table. It has no per-record hold
list. TiDB 8.5.1 requires table-level `SELECT` for the bounded preview.
Use a dedicated maintenance account with `SELECT` on the reviewed table,
adding `DELETE` only to run the cleanup. This account can read historical data.
Keep its credentials outside the API and analytics services.
Supply the connection URL through the private environment variable
`REQUEST_LOG_MAINTENANCE_URL`. Remote connections require verified TLS.

Build the API workspace and its dependencies, then run this from
`packages/api-server` against the expected schema. For the legacy table
substitute `access_logs` and its separately approved cutoff.

```sh
node dist/cmd/prune-request-logs.js --table stats_api_requests \
  --database "$EXPECTED_SCHEMA" --before "$APPROVED_CUTOFF" --limit 250
```

The preview counts up to the specified limit using only the timestamp range.
An exact cutoff match stays in the table. The command verifies the schema,
database date and presence of a visible leading timestamp index. On large
installations inspect the deployed query plan and check latency and lock waits
before proceeding. Add `--apply` to commit one batch of at most 1,000 rows.
The receipt records the table, cutoff, limit and count. Save each receipt in
the private maintenance record. After an interrupted run, preview the same
cutoff again. Each run selects from the remaining rows, including older rows
inserted after a previous run. Duplicate timestamps need no pagination cursor.

Keep a fixed cutoff while draining a backlog, pace invocations, and stop if
load or lock contention exceeds the deployment's operating limits. A final
empty preview confirms the live table at that instant. Schedule further runs
only under the approved retention policy. The command leaves partitions,
retained legacy fields, aggregates, and backup expiry to their respective
maintenance procedures.

Keep the historical-data issue open until the approved live cleanup, retained
legacy rows, access restrictions and relevant backups have all been verified.
Use the deployed TiDB version's [partition documentation](https://docs.pingcap.com/tidb/stable/partitioned-table/)
when preparing and testing the eventual cleanup.
