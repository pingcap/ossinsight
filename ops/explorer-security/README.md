# Web Explorer execution boundary

Web Explorer remains in maintenance mode. The ask route returns the existing
503 response before parsing input, rate-limit storage, model calls or SQL. This
change is a prerequisite for a later feature rollout, not approval to enable it.

## Model budget

The web Explorer model budget uses `EXPLORER_RATE_LIMIT` requests per client per minute. An unset value defaults to three. Set it to zero to disable admissions, or choose a whole number from 1 through 60. An invalid setting makes the quota check return HTTP 503. The maintenance check runs before model admission.

## Web catalog queries

Public query aliases, EXPLAIN and collection lookups use a request-local TiDB HTTP session. The Web server sets and verifies a 30-second statement limit before submitting SQL. The HTTP request has a 35-second deadline and observes client cancellation.

Positive `cacheHours` values enable an in-process cache for up to 60 seconds, 128 responses and 64 KiB per response. Zero requests a fresh result. Queries involving collection visibility or membership are served fresh. Trending continues to use its materialized snapshots and checks current public collection names on each response.

A feed marked `onlyFromCache` reads the prefetch worker's existing table entry using the v3 key. The database identity, query template, catalog configuration, normalized parameters, environment and optional `QUERY_CACHE_KEY_PREFIX` must match the producer. Missing, expired or incompatible data returns HTTP 503. The Web service requires read access to the configured cache table. Only the prefetch worker publishes those entries.

## Generated SQL

`executeGeneratedExplorerPlan` applies `@ossinsight/sql-policy` before opening a
connection. The API server uses the same policy through an adapter that preserves
its existing `BadParamsError` response contract. The policy parses one MySQL
SELECT, checks physical tables and functions through nested queries, CTEs and
UNIONs, rejects non-read operations and serializes the authorized tree. Public
cross-repository analysis remains supported.

The Web result is capped at 101 rows at the outer result level: show 100 and use
the extra row for the existing truncated flag. Literal text containing `limit`,
an inner LIMIT and an oversized requested limit cannot bypass this cap. A small
result does not guarantee a cheap scan or a small cell value.

## Database account and session

Before any future enablement, provision and review these Web server variables:

- `EXPLORER_ANALYTICS_DATABASE_URL`: a separate generated-query account.
- `EXPLORER_ANALYTICS_DATABASE`: the explicit database name.

There is no fallback to `EXPLORER_DATABASE_URL`, which continues to serve trusted
question/history/tag queries. Do not replace those existing credentials with the
analytics account: recommendation and tag queries use other application tables.

The analytics account must have direct SELECT grants on only the public tables
it needs from `github_events`, `github_repos`, `explorer_public_github_users`,
`github_repo_topics`, and `trending_repos`. For profile query plans, grant
`SHOW VIEW` on `explorer_public_github_users`. Broad schema grants, roles,
delegation, private tables and write privileges are rejected. Each generated plan verifies
the actual database and current grants on its own connection before execution.
Operators provision, store and rotate the analytics credentials.

Before switching the web, API and worker, install [the public profile view](public-user-profiles.sql)
in each analytics database with a durable view definer that can read the source
table. Grant the dedicated analytics reader `SELECT` and `SHOW VIEW` on this
view and remove its direct SELECT grant on `github_users`. Deploy with the new reader credentials
when the view and grants are ready. Existing Explorer SQL can still use
`github_users` through the policy's mapping to the view. The projection
preserves the profile fields in the Explorer prompt. Email, address, coordinates
and future base-table columns stay outside this view.

Upgrade every API reader and Explorer worker before resuming traffic. New
results record the profile projection and account policy used for execution.
Saved answers from the previous cache format remain readable when their account
policy matches and their SQL reads only other approved tables. Profile queries
and answers with unverifiable history must be submitted again. The upgrade
does not remove stored rows. Previously downloaded or exported results need a
separate review.


The connection sets and reads back a five-second `max_execution_time` and the
same `STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION` parsing mode as the API server.
If either does not persist, generated SQL is refused. This prevents a server
using different backslash/identifier semantics from reinterpreting authorized
SQL. Model optimizer hints are removed during parse/serialization. The SDK's
session header is carried through metadata checks, setup, query and EXPLAIN.

The overall SDK transport has a 15-second deadline and accepts caller aborts.
Transport cancellation alone is not evidence that the server stopped work.
TiDB's SELECT limit is approximate, and on modern TiDB it does not bound all
statement types or planning work. See [TiDB timeout behavior](https://docs.pingcap.com/tidb/stable/dev-guide-timeouts-in-tidb/)
and [max_execution_time](https://docs.pingcap.com/tidb/stable/system-variables/#max_execution_time).
Existing model budgets, quotas, fleet capacity and deployment verification remain
part of any future enablement review.

## Verification

Build the shared package and run both consumers:

```sh
pnpm --filter @ossinsight/api-server... -r build
pnpm --filter @ossinsight/api-server test:security
pnpm --filter web test:security
pnpm --filter web build
```

Web regressions use the real pinned serverless SDK with a synthetic fetch peer.
They verify the generated wire SQL and session chain, rejection before requests,
independent history behavior, privilege and SQL-mode checks, caller aborts and
deadline cleanup. Maintenance tests verify that ordinary and malformed requests
still return 503 without model, database or Redis work. Existing API SQL/grant
tests exercise the extracted policy; CI additionally runs the existing real
TiDB executor and grant regressions. A synthetic SDK peer is not evidence of a
successful live TiDB Cloud rollout.


## Permission grants

Apply `user-permissions.sql` to the API application database before rolling out the API. Permit the application account to read the table. The analytics query account should have no access to it.

If the grants table or its table-level SELECT permission is missing, all users
receive the standard model quota and curation is denied. Connectivity and other
database failures still surface as errors. Verify SELECT as the API database
user before enabling elevated access, then check each intended grant.

Grant `curate_questions` to reviewers who recommend questions, edit tags, or refresh recommendations. Grant `extended_model_quota` separately to users approved for the higher Explorer and SQL-generation limits. The rows use the internal `sys_users.id`. A person needing both permissions needs two rows.

The migration creates an empty table. Review each legacy `explorer_trusted_users` membership with its owner and grant the specific permissions that are still needed. A missing grant uses the regular model quota or denies the curation operation. Revoking a grant takes effect on the next permission check.
