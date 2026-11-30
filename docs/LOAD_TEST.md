# Load tests: 100, 1,000 and 10,000 employees

Phase 6. Measured on a production build (`next start`) against local
Postgres, before and after the scale work on branch `p6-scale`.

## Setup

- **Machine**: 4 × Intel Xeon @ 2.10 GHz (cloud VM), 17 GB RAM, Node
  22.23, PostgreSQL 16.15 on the same machine. One `next start` process
  (Node runs request handlers on one thread, so parallel requests that are
  CPU-bound queue behind each other; see "Concurrency" below).
- **Data** (`npx tsx scripts/loadtest/seed.ts 100 1000 10000`): one
  isolated company per size, "Load test <size>" (`co_load_<size>`),
  deterministic (seeded PRNG), dates relative to the current week:

  | | 100 | 1,000 | 10,000 |
  |---|--:|--:|--:|
  | Clients / locations | 3 / 10 | 20 / 100 | 200 / 1,000 |
  | Licences | 148 | 1,395 | 14,038 |
  | Shifts (8 weekly rosters: 5 past, this week, 2 ahead) | 3,468 | 34,980 | 348,903 |
  | Open shifts (ahead) | 63 | 624 | 6,317 |
  | Incidents / messages | 20 / 60 | 200 / 350 | 2,000 / 1,250 |

  4–5 shifts per employee per week at a home location (day, evening,
  night or 10-hour shapes); past shifts clocked in and out, ≥97% approved
  up to two weeks ago and about half of last week; this week partly under
  way with clock-ins; future weeks published (the last one a draft) with
  ~5% open, 1% released for cover and 0.3% declined. Plus availability
  (30% of staff), leave (4%), public holidays for VIC/NSW/QLD, invoices,
  SMS log, site channels and direct conversations, a client portal user
  and a staff-app bearer token. Seeding 10,000 employees takes ~95 s.
  Remove with `npx tsx scripts/loadtest/cleanup.ts all`.
- **Runner** (`node scripts/loadtest/run.mjs --size N`): signs in as the
  company's admin and client user (NextAuth credentials) and uses the
  staff-app bearer token. Per endpoint: one warm-up, N sequential requests
  (10 at 100 and 1,000, 5 at 10,000; the 10,000 "before" run used 1 because
  of how slow it was), then C parallel requests twice (10 at 100 and
  1,000, 5 at 10,000). Database queries per request come from
  `/api/health/queries` (server started with `QUERY_STATS=1`).
  `node scripts/loadtest/report.mjs` prints these tables.

Endpoints: overview dashboard (`/api/overview`), navigation badges
(`/api/dashboard`), this week's schedule grid (`/api/schedule/:roster`, all
shifts with conflicts and award costs), last week's timesheets, building a
pay run for an approved week (then deleting it), profitability for four
weeks, suggestions for next week's open shifts (up to 1,000), the cover
list, live and live map, employee list (whole list and a 100-row page),
licences, incidents, invoices, SMS log, analytics (30 days), search,
messaging unread count, the client portal overview, and the staff app's
shifts, profile and open shifts.

## Results

Targets: p95 under 800 ms for interactive pages at 1,000 employees and
under 2.5 s at 10,000. All times in milliseconds, sequential p95 unless
stated.

### 100 employees

| Endpoint | before p95 | p50 | p95 | max | ×10 p95 | queries (before → after) | response |
|---|--:|--:|--:|--:|--:|--:|--:|
| dashboard (overview) | 463 | 42 | 61 | 61 | 264 | 28 → 28 | 2 kB |
| nav badges (dashboard) | 247 | 13 | 14 | 14 | 74 | 16 → 16 | 1 kB |
| schedule week | 189 | 37 | 39 | 39 | 225 | 20 → 20 | 170 kB |
| timesheets (pay period) | 144 | 26 | 29 | 29 | 167 | 106 → 8 | 318 kB |
| pay run build | 346 | 113 | 130 | 130 | – | 119 → 23 | 1 kB |
| profitability (4 weeks) | 714 | 52 | 53 | 53 | 340 | 13 → 13 | 49 kB |
| recommend (open shifts) | 176 | 30 | 33 | 33 | 205 | 15 → 15 | 13 kB |
| cover list | 790 | 33 | 39 | 39 | 222 | 18 → 18 | 16 kB |
| live | 133 | 11 | 12 | 12 | 44 | 5 → 5 | 11 kB |
| live map | 119 | 9 | 10 | 10 | 46 | 7 → 7 | 8 kB |
| employee list | 20 | 12 | 13 | 13 | 56 | 2 → 2 | 76 kB |
| employee list (page) | 15 ‡ | 11 | 12 | 12 | 55 | 2 → 3 | 76 kB |
| licences | 21 | 15 | 16 | 16 | 71 | 4 → 4 | 81 kB |
| incidents | 10 | 7 | 9 | 9 | 42 | 6 → 6 | 17 kB |
| invoices | 15 | 7 | 8 | 8 | 41 | 4 → 4 | 6 kB |
| sms log | 20 | 12 | 15 | 15 | 50 | 2 → 2 | 88 kB |
| analytics (30 days) | 129 | 15 | 22 | 22 | 113 | 9 → 9 | 12 kB |
| search | 11 | 6 | 7 | 7 | 35 | 3 → 3 | 1 kB |
| messaging unread | 12 | 6 | 9 | 9 | 31 | 3 → 3 | 1 kB |
| client portal overview | 106 | 16 | 69 | 69 | 119 | 10 → 10 | 1 kB |
| staff app: shifts | 20 | 9 | 10 | 10 | 38 | 6 → 6 | 21 kB |
| staff app: me | 13 | 11 | 12 | 12 | 72 | 13 → 13 | 2 kB |
| staff app: open shifts | 146 | 15 | 19 | 19 | 71 | 16 → 16 | 8 kB |

10 sequential requests per endpoint after one warm-up, then 10 in parallel twice. 4 × Intel(R) Xeon(R) Processor @ 2.10GHz, 17 GB RAM, Node v22.23.4.

The "before" run at 100 used 5 sequential requests per endpoint. ‡ Before
pagination `limit` was ignored, so the "page" request returned the whole
list.

### 1,000 employees

| Endpoint | before p95 | p50 | p95 | max | ×10 p95 | queries (before → after) | response |
|---|--:|--:|--:|--:|--:|--:|--:|
| dashboard (overview) | 1,714 | 166 | 196 | 196 | 938 | 29 → 28 | 3 kB |
| nav badges (dashboard) | 204 | 27 | 34 | 34 | 138 | 16 → 16 | 1 kB |
| schedule week | 4,553 | 281 | 297 | 297 | 1,781 | 21 → 20 | 1.7 MB |
| timesheets (pay period) | 1,011 | 165 | 198 | 198 | 1,185 | 976 → 8 | 3.2 MB |
| pay run build | 2,832 | 870 | 941 | 941 | – | 996 → 25 | 1 kB |
| profitability (4 weeks) | 6,350 | 382 | 424 | 424 | 3,039 | 14 → 13 | 462 kB |
| recommend (open shifts) | 1,172 | 176 | 514 | 514 | 1,401 | 15 → 15 | 112 kB |
| cover list | 13,080 | 245 | 309 | 309 | 2,054 | 22 → 18 | 40 kB |
| live | 154 | 33 | 36 | 36 | 137 | 5 → 5 | 98 kB |
| live map | 117 | 20 | 23 | 23 | 84 | 8 → 7 | 69 kB |
| employee list | 75 | 54 | 59 | 59 | 252 | 2 → 2 | 763 kB |
| employee list (page) | 72 ‡ | 13 | 15 | 15 | 63 | 2 → 3 | 76 kB |
| licences | 88 | 64 | 94 | 94 | 333 | 4 → 4 | 778 kB |
| incidents | 24 | 15 | 17 | 17 | 89 | 6 → 6 | 172 kB |
| invoices | 19 | 10 | 11 | 11 | 47 | 4 → 4 | 54 kB |
| sms log | 35 | 13 | 22 | 22 | 48 | 2 → 2 | 89 kB |
| analytics (30 days) | 423 | 116 | 156 | 156 | 783 | 9 → 9 | 94 kB |
| search | 24 | 7 | 9 | 9 | 37 | 3 → 3 | 1 kB |
| messaging unread | 9 | 7 | 8 | 8 | 33 | 3 → 3 | 1 kB |
| client portal overview | 113 | 18 | 20 | 20 | 102 | 10 → 10 | 1 kB |
| staff app: shifts | 20 | 8 | 10 | 10 | 41 | 6 → 6 | 25 kB |
| staff app: me | 16 | 9 | 11 | 11 | 46 | 13 → 13 | 2 kB |
| staff app: open shifts | 202 | 20 | 23 | 23 | 88 | 16 → 16 | 19 kB |

10 sequential requests per endpoint after one warm-up, then 10 in parallel twice. 4 × Intel(R) Xeon(R) Processor @ 2.10GHz, 17 GB RAM, Node v22.23.4.

All interactive endpoints are under 800 ms p95 at 1,000 employees
(slowest: schedule grid ~300 ms, profitability ~420 ms, recommendations
~510 ms on the first run). Building a pay run (a write: ~4,500 timesheets,
award calculation, ~9,000 pay lines) is under a second.

### 10,000 employees

| Endpoint | before p95 | p50 | p95 | max | ×5 p95 | queries (before → after) | response |
|---|--:|--:|--:|--:|--:|--:|--:|
| dashboard (overview) | 15,207 | 1,382 | 1,431 | 1,431 | 4,967 | 37 → 28 | 3 kB |
| nav badges (dashboard) | 167 | 177 | 217 | 217 | 611 | 16 → 16 | 1 kB |
| schedule week | > 300,000 † | 2,982 | 3,076 | 3,076 | 12,449 | 21 | 17.6 MB |
| timesheets (pay period) | HTTP 500 | 2,121 | 2,221 | 2,221 | 6,953 | 18 | 32.3 MB |
| pay run build | HTTP 500 | 10,048 | 10,392 | 10,392 | – | 51 | 1 kB |
| profitability (4 weeks) | 62,264 | 4,197 | 4,526 | 4,526 | 18,438 | 18 → 14 | 4.6 MB |
| recommend (open shifts) | 23,640 | 2,640 | 2,869 | 2,869 | 32,347 | 22 → 16 | 559 kB |
| cover list | 101,676 | 2,577 | 2,613 | 2,613 | 11,345 | 26 → 18 | 41 kB |
| live | 499 | 191 | 212 | 212 | 578 | 5 → 5 | 1.1 MB |
| live map | 167 | 112 | 117 | 117 | 236 | 7 → 7 | 769 kB |
| employee list | 684 | 527 | 618 | 618 | 1,265 | 2 → 2 | 7.7 MB |
| employee list (page) | 600 ‡ | 20 | 26 | 26 | 42 | 2 → 3 | 76 kB |
| licences | 734 | 641 | 714 | 714 | 1,892 | 4 → 4 | 7.9 MB |
| incidents | 94 | 84 | 105 | 105 | 214 | 6 → 6 | 808 kB |
| invoices | 45 | 36 | 38 | 38 | 130 | 4 → 4 | 551 kB |
| sms log | 13 | 26 | 28 | 28 | 48 | 2 → 2 | 90 kB |
| analytics (30 days) | 2,724 | 1,218 | 1,281 | 1,281 | 4,541 | 9 → 9 | 935 kB |
| search | 25 | 26 | 30 | 30 | 50 | 3 → 3 | 2 kB |
| messaging unread | 24 | 8 | 9 | 9 | 24 | 3 → 3 | 1 kB |
| client portal overview | 97 | 23 | 24 | 24 | 64 | 10 → 10 | 1 kB |
| staff app: shifts | 14 | 9 | 9 | 9 | 26 | 6 → 6 | 21 kB |
| staff app: me | 21 | 11 | 12 | 12 | 29 | 13 → 13 | 2 kB |
| staff app: open shifts | 118 | 29 | 33 | 33 | 78 | 16 → 16 | 26 kB |

5 sequential requests per endpoint after one warm-up, then 5 in parallel twice. 4 × Intel(R) Xeon(R) Processor @ 2.10GHz, 17 GB RAM, Node v22.23.4.

† The client gave up after 300 s (undici's header timeout); the server was
still computing. The "before" run used one sequential request per endpoint
and no parallel requests; the cover list was measured on its own. ‡ As at
100 employees: the old endpoint ignored `limit`.

Against the 2.5 s target at 10,000 employees:

- **Met**: overview dashboard 1.4 s (was 15 s), timesheets for a pay
  period 2.2 s (was a 500 error; 32 MB of JSON, every timesheet in the
  period), live 0.2 s, live map 0.1 s, analytics 1.3 s (was 2.7 s),
  licences 0.7 s, the paged employee list 26 ms (the whole list 0.6 s),
  search, unread counts, client portal and staff app under 40 ms.
- **Close**: the cover list 2.6 s (was 102 s); suggestions for 1,000 open
  shifts at once 2.9 s (was 24 s); the schedule grid for the whole
  company's week, 45,000 shifts with conflicts and award costs in one
  17.6 MB response, 3.1 s (was > 300 s).
- **Not met**: profitability for four weeks (210,000 shifts through the
  award and billing engines) 4.5 s (was 62 s); building a pay run (45,000
  timesheets, ~100,000 pay lines written, 45,000 shifts linked) 10.4 s
  (was a 500 error). The first is a report, the second a weekly write, but
  both are past the target.

## What was slow, and the fixes

Measured with CPU profiles of the server code paths and the slow-query log.
Every fix keeps the output identical: old and new implementations were run
side by side on the 100 and 1,000 load companies and the real Auswide data
(schedule grids for four rosters, conflict checks for a 3,000-shift batch
with and without peers, prior-shift lookup, pay run lines, suggestions,
cover rankings, four weeks of profitability, live picture, timesheet rows)
and compared field by field (rows that tie on start time can come back in
a different order, nothing else differs). The 406 existing unit tests pass (424 with the new ones).

1. **Time-zone conversion dominated the award, billing and conflict
   engines.** They look at every half hour of every shift, and each look
   went through `Intl` (date-fns-tz `toZonedTime`, ~6 µs). `lib/tz-fast.ts`
   caches the zone's UTC offset per 15-minute bucket and the wall-clock
   parts per instant: identical results (tested against `toZonedTime` across
   2026 and every Australian DST change, including Adelaide and Lord Howe),
   ~40× cheaper. Along the way: date-fns-tz `getTimezoneOffset` returns the
   wrong offset for several hours after the April DST change, so the fast
   path uses `Intl` parts directly. This alone took profitability at 1,000
   employees from 6.3 s to ~1.6 s.
2. **Quadratic loops.** The schedule grid filtered all shifts once per
   employee for costs (10k × 45k); the batch conflict check compared every
   shift with every other shift in the batch twice (45k² — the 10,000
   schedule never finished in the "before" run, the client gave up at
   300 s); the pay run list and detail filtered all lines per employee;
   the recommendation engine built reason strings and fully sorted all
   10,000 people (with `localeCompare`) for each of 1,000 open shifts. Now
   grouped once, indexed by employee, scored on typed arrays and searched
   best-first with a heap (same branch-and-bound, same order and ties).
3. **N+1 queries.** The previous-shift lookup for the short-break check ran
   one query per employee (976 queries for timesheets and 996 for a pay
   run at 1,000 employees). Now one `DISTINCT ON` query.
4. **Prisma row cost.** `findMany` costs ~18 µs a row and ~70 µs with nested
   relations; four weeks at 10,000 employees is 210k shift rows (16 s just
   to read them with their employee and location). The hot paths now read
   shifts with one plain SQL query (~7 µs a row) and load the few thousand
   employees and locations separately (`lib/server/shift-rows.ts`).
5. **Indexes.** Shift tenancy filters joined through `Roster` (`roster: {
   companyId }`), which kept Postgres off the `(companyId, startAt)` index
   and scanned every company's shifts by date; they now use
   `Shift.companyId` (set on every shift since Phase 2; none are null).
   New indexes: `Shift(companyId, endAt)` for "on now" queries,
   `Shift(companyId, tsStatus, startAt)` for timesheet queues,
   `SmsLog(shiftId)` and `SmsLog(guardId, receivedAt)`,
   `Incident(companyId, occurredAt)`.
6. **Failures at 10,000.** Timesheets returned 500: loading breaks and
   corrections for 45k shifts exceeded Postgres' 32,767 bind-variable
   limit. Building a pay run returned 500: the transaction's 5 s default
   timeout. Relations are now loaded in chunks (array parameters), the pay
   run links shifts in chunks with a 120 s transaction limit. The
   attendance alert job read only the first 5,000 shifts of the last 36
   hours across all companies (unordered), so with one large customer
   other companies' late and missed clock-ins could go unreported; it now
   reads them all in batches.
7. **Payload and polling.** Cursor pagination for the unbounded lists
   (employees, licences, incidents, SMS log, invoices, schedule history),
   backwards compatible: without `limit`/`cursor` the response is as
   before (capped), with them a page and `X-Next-Cursor`. The employee list
   page loads 200 at a time with "Load more" instead of 7.7 MB at 10,000.
   The pay run list sums lines in SQL instead of loading every line of 60
   runs. Polling slowed where the payload is large: compliance 20 → 60 s,
   timesheets 30 → 60 s, SMS log 5 → 15 s, schedules with more than 5,000
   shifts 30 → 120 s.

## Concurrency

The parallel columns show the same requests issued at once to one server
process. CPU-bound requests (schedule, profitability, recommendations)
serialise on Node's single thread, so their parallel p95 is roughly
parallelism × the sequential time; database-bound and light requests
overlap well. For a 10,000-employee customer run several app instances
(or Vercel functions, which are separate processes): requests from
different users then run in parallel.

## Not reached, and what would

- **Schedule grid at 10,000**: most of the remaining 3 s is reading
  100,000 shift rows for the conflict context (every employee's shifts a
  week either side) and serialising 45,000 shifts. A company that size
  doesn't plan one grid of 10,000 people; a location or region filter on
  the schedule endpoint (and the board) would cut both by the same factor.
  Polling of such rosters is already slowed to every 2 minutes.
- **Profitability and pay runs at 10,000**: CPU in the award engine
  (~20 µs a shift after the fixes) and, for pay runs, Postgres writes
  (linking 45,000 shifts touches 15 indexes per row: ~3 s; inserting
  100,000 lines: ~3 s). Options: cache report results per period with a
  data fingerprint, run the engine for a large company in worker threads,
  or build pay runs as a background job (lib/jobs.ts) with progress shown
  on the page. On Vercel the Pro plan's 60 s function limit is needed for
  these two at this size.
- **Whole-period timesheets**: 32 MB at 10,000 employees is a lot for a
  browser to hold and re-poll; server-side filters (status, location,
  employee) with paging on the timesheets page would be the next step.
- **Concurrency**: one Node process serialises CPU-bound requests (the
  parallel columns). Run more instances for large customers; the job queue
  and scheduled tasks are safe with several.
- **Recommendation under parallel load**: five simultaneous 1,000-shift
  suggestion runs at 10,000 employees took up to 32 s each (garbage
  collection under memory pressure on one process); one at a time is
  2.9 s.

## Reproduce

```sh
npx tsx scripts/loadtest/seed.ts 100 1000 10000      # ~2 minutes, ~320 MB at 10k
npx next build
QUERY_STATS=1 NEXTAUTH_URL=http://localhost:3900 npx next start -p 3900 &
node scripts/loadtest/run.mjs --size 1000 --label mine
node scripts/loadtest/report.mjs --size 1000 --before before --after mine
npx tsx scripts/loadtest/cleanup.ts all
```
