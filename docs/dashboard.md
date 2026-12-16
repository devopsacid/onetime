# Dashboard data collector

`node tools/dashboard-data.mjs [--days N] [--out file] [--introspect]` (`pnpm stats:dashboard`) writes one JSON
snapshot of usage, operational and info-site marketing numbers. It is a private, local tool of the owner: not shipped
in any dist, nothing added to the app or the info site. Logic: `tools/dashboard-core.mjs` (pure, tested in
`test/node/dashboard.test.ts` with fixture replies); the entry point is a thin wrapper. Status: written against the
documentation and fixtures; the Cloudflare datasets and fields were checked against the real account on 2026-12-16 (see "Verified and not verified").

## Sources

Each source is optional. A missing variable or a failed request gives `{ "available": false, "reason": "..." }` for that
section; the rest still works.

| Section | API | Environment |
|---|---|---|
| `usage` | Workers Analytics Engine SQL API, dataset `onetime_usage` (via `stats-core.mjs`) | `ONETIME_STATS_ACCOUNT_ID`, `ONETIME_STATS_TOKEN` |
| `cloudflare.functions` | GraphQL Analytics API `pagesFunctionsInvocationsAdaptiveGroups`, fallback `workersInvocationsAdaptive` (script names `pages-worker--...`) | same |
| `cloudflare.d1` | GraphQL `d1AnalyticsAdaptiveGroups` (rows read and written, queries) and `d1StorageAdaptiveGroups` (size), database `onetime` | same |
| `cloudflare.analyticsEngine` | GraphQL `workersAnalyticsEngineAdaptiveGroups` (`count` per `date`, filter `dataset: "onetime_usage"`): data points written per day, against the free 100,000 per day | same |
| `ga` | GA4 Data API `runReport` for the info site | `ONETIME_GA_PROPERTY_ID` (digits), `ONETIME_GA_KEY_FILE` (path) |

Fixed hosts only: `api.cloudflare.com`, `oauth2.googleapis.com`, `analyticsdata.googleapis.com`. Redirects are refused,
every reply is capped at 1 MiB, errors never contain a token, header, key or reply body. Arguments that look like
tokens are refused (exit 2). `--out` writes a fresh file with mode 0600 and renames it over the target, so an existing file ends up 0600 too.

## Create the Cloudflare token

One custom API token (not the deploy token), the same one the usage viewer `tools/stats.mjs` uses:

- Dashboard, My Profile, API Tokens, Create Token, Create Custom Token.
- Permission: **Account > Account Analytics > Read**. Account resources: Include, the one account.
- **No D1 permission is needed.** D1 and Pages Functions metrics come from the GraphQL Analytics API, which the Account
  Analytics permission covers (`wrangler d1 insights` documents the same). Do not add D1 Read, Pages Read or any Edit
  permission. If the D1 section reports an authorization error, say so before widening the token.
- Export `ONETIME_STATS_ACCOUNT_ID` (32 hex characters) and `ONETIME_STATS_TOKEN`. Keep them out of argv and the repo.

## Create the Google Analytics access

1. In Google Cloud, create (or pick) a project and enable the **Google Analytics Data API**.
2. IAM and admin, Service accounts, create one (no project roles needed). Keys, Add key, JSON; download it.
3. `chmod 600 <key file>`. The tool refuses a key that is group- or world-accessible, a symbolic link, or a file
   that is not a service-account key.
4. In GA4, Admin, Property access management, add the service account's email as **Viewer**.
5. Property id: GA4 Admin, Property details (digits only, not `G-...`).
6. Export `ONETIME_GA_PROPERTY_ID` and `ONETIME_GA_KEY_FILE=/path/to/key.json`. The key's `token_uri` is ignored; the
   token host is fixed.

The service account sees GA data (IP-derived country, device, sources). Only aggregates reach the output: per-day
totals and the top 10 of page path (query and fragment stripped), source / medium, country and device category.

## Output (short form)

```
meta      { generatedAt, days, sources: { usage, functions, d1, analyticsEngine, ga } }
usage     { available, days: [{ day, views, created|revealed|gone: { text, text-pass, file, file-pass, unknown } }] }
cloudflare.functions  { available, dataset, days: [{ day, requests, errors, subrequests, cpuP50Us, cpuP99Us, statuses }] }
cloudflare.d1         { available, databaseId, days: [{ day, readQueries, writeQueries, rowsRead, rowsWritten }],
                        storage: { available, latestBytes, days: [{ day, bytes }] } }
cloudflare.analyticsEngine  { available: false, reason }
ga        { available, days: [{ day, activeUsers, sessions, pageViews }],
            pages|sources|countries|devices: [{ key, activeUsers, sessions, pageViews }] }
derived   { usage: { totals, revealRate, goneShare, mix: { text, file, passphrase }, perDay },
            quota: { functionsRequests | d1RowsRead | d1RowsWritten: { limit, perDay: [{ day, used, limit, share }], maxShare } },
            errors: { requests, errors, rate, perDay }, peaks: { <metric>: { day, n } | null },
            weekOverWeek: { <metric>: { current, previous, change } | null } }
```

Days are UTC, from `days` days ago to today (today is partial), zeros where nothing was counted. Money is not involved.
Ratios are 0 to 1, rounded to 6 digits, `null` when the denominator is 0. `cpuP50Us` is the request-weighted mean of
hourly p50 values and `cpuP99Us` the largest hourly p99 (CPU time is in microseconds in the GraphQL schema), not exact
quantiles over the day. `reveal rate` = reveals / creates, `goneShare` = gone / (reveals + gone), `mix` is the share of
creates (kind `unknown` is in no share). Quotas are the free plan: 100,000 Functions requests, 5,000,000 D1 rows read
and 100,000 rows written per day. `weekOverWeek` is the last 7 entries against the 7 before (including today's partial
day), `null` below 14 entries (`--days 13` or more).

## Verified and not verified

Verified against the real account on 2026-12-16: the datasets `pagesFunctionsInvocationsAdaptiveGroups` (sum
`requests errors subrequests ...`, quantiles `cpuTimeP50 ... P99`, dimensions `date datetime* scriptName status
usageModel`), `d1AnalyticsAdaptiveGroups`, `d1StorageAdaptiveGroups` (`max { databaseSizeBytes }`),
`workersAnalyticsEngineAdaptiveGroups` (`count`, `confidence`, dimensions `dataset date datetime*`) and
`workersInvocationsAdaptive`. CPU time is in microseconds. `--introspect` prints dataset and field names only, if the
schema changes.

- GA4 days follow the property's time zone, not UTC, so GA rows can shift by one day at the edges against the other
  sources.
- "Last 7 days" in `weekOverWeek` includes today, which is partial, so the latest week reads low until the day ends.
- The Analytics Engine `count` is taken as the number of data points written; it is not cross-checked against the
  quota page.
- GA `runReport` on a property with little data (rows are missing for quiet days; the tool fills zeros).
