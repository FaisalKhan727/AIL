# Operations

How Vigilo runs in production, what each part needs, and what to do when an
alert fires. Setup steps for a first deploy are in [DEPLOY.md](DEPLOY.md);
measured performance is in [LOAD_TEST.md](LOAD_TEST.md).

## 1. Moving parts

| Part | What it is | Where it runs |
| --- | --- | --- |
| Web app and API | Next.js (`next start`, or Vercel functions) | Always |
| Postgres | All data, the background job queue (`Job`), scheduled-task history (`CronRun`) | Managed Postgres (Neon, Supabase, RDS…) |
| Scheduled tasks | `/api/cron/*`, called with `Authorization: Bearer $CRON_SECRET` | Vercel Cron (`vercel.json`) or any scheduler |
| Background jobs | Bulk SMS (roster publish and reminders, shift offers) and push fan-out for site channels and announcements | `/api/cron/jobs` every minute, `node scripts/worker.mjs`, and in-process on long-running servers |
| Messaging live stream | Server-sent events at `/api/messaging/stream` | Long-running server only; clients fall back to 15-second polling |
| SMS (Twilio), push (FCM), email, Xero | Outside services | — |

There's no Redis: the queue, rate limits and caches that must be shared live
in Postgres.

### Scheduled tasks

| Path | Schedule (`vercel.json`) | Does |
| --- | --- | --- |
| `/api/cron/jobs` | every minute | Runs due background jobs for up to ~45 s, puts back jobs whose worker died, deletes finished jobs after 7 days (failed after 30) |
| `/api/cron/attendance` | every 5 minutes | Late/missed clock-in and clock-out alerts |
| `/api/cron/safety` | every minute | Lone worker welfare checks: reminds the worker when a check-in is overdue, then texts safety contacts and pushes console users (once per check). Without it, missed checks are not escalated. |
| `/api/cron/licence-alerts` | daily 22:00 UTC | Licence expiry reminders |
| `/api/cron/hr-reminders` | daily 22:10 UTC | Visa and employee-document expiry reminders (queued as `sms.send` jobs) |
| `/api/cron/labour-hire` | weekly | Re-checks subcontractors' labour hire licences |
| `/api/cron/client-timesheets` | hourly at :20 | Client timesheet approvals: puts approvals whose worked times changed back to waiting (audited), and with `client_timesheet_auto_approve_days` set, approves shifts a client didn't action within that many days of the week ending (company timezone) |

Each run is recorded in `CronRun` (start, finish, ok, duration, summary) and
shown by `/api/health`. All of them refuse requests without the right
`CRON_SECRET` (compared in constant time) and answer `503` when it isn't set.

### Background jobs

`lib/jobs.ts`. A job is a row in `Job` (`kind`, `payload`, `runAt`,
`attempts`/`maxAttempts`, `status` QUEUED → RUNNING → DONE or FAILED,
`lockedAt`/`lockedBy`, `lastError`). Workers claim due jobs with
`SELECT … FOR UPDATE SKIP LOCKED`, so any number of workers (cron, worker
processes, several app instances) can run at once without taking the same
job. A failure is retried after 30 s, 1 min, 2 min, 4 min… (capped at an hour)
until `maxAttempts` (default 5), then the job is FAILED. A job still RUNNING
five minutes after it was claimed is assumed abandoned (the process died) and
put back. Handlers (`lib/job-handlers.ts`) are written to be safe to run twice.

| Kind | Queued by | Notes |
| --- | --- | --- |
| `sms.roster` | Roster publish and "resend to everyone who hasn't replied" | One job per employee. The job reads the employee's pending shifts when it runs and marks them sent only after the text goes, so a duplicate or late job sends nothing twice. |
| `sms.send` | Offering an open shift | One text per offered employee. |
| `push.send` | A message in a conversation with more than 25 other members (site channels, announcements) | Batches of 200 recipients. Smaller conversations are pushed straight away. |

Sign-in codes, single "you've been given a shift" texts, attendance and
licence alerts are still sent straight away: they're urgent and one at a time.

How jobs get run:

- **Long-running server** (`next start`, Docker): after a request queues jobs,
  the same process runs them a moment later (`JOBS_INLINE`, on by default
  off Vercel), so a queued text normally goes out within a second. Still
  schedule `/api/cron/jobs` (or run the worker) as the safety net for retries
  and anything queued while an instance was restarting.
- **Serverless** (Vercel): functions can be frozen after they respond, so
  jobs run from the every-minute cron. Expect up to a minute between
  publishing a roster and the texts starting.
- **Worker process**: `APP_URL=https://… CRON_SECRET=… node scripts/worker.mjs`
  polls `/api/cron/jobs` every 5 s (`JOB_POLL_MS`) and again at once while
  there's work. Run one or two next to the web server on hosts without a
  scheduler. It stops cleanly on SIGTERM.

## 2. Deploy topologies

**Vercel (serverless).** Everything works except the messaging live stream,
which falls back to polling. Needs: `vercel.json` crons (they're included),
`CRON_SECRET` set (without it no scheduled task or background job runs),
a pooled database URL (Neon/Supabase pooler, `?pgbouncer=true&connection_limit=1`
for Prisma) because every function instance opens its own connections. Long
reports (a month's profitability at 10,000 employees) need the Pro plan's
60 s function limit.

**Long-running server (Docker, VM, Render, Fly).** Run `next start` (the
Dockerfile does) behind a TLS proxy. Needs: something to call the scheduled
tasks (cron on the host, the platform's scheduler, or `scripts/worker.mjs`
for `/api/cron/jobs` plus a host cron for the other three), and `CRON_SECRET`.
SSE works; each open stream polls the database every 2 s, so size the
connection pool for the number of staff with the app open (Prisma's default
pool is `num_cpus * 2 + 1`; set `connection_limit` in `DATABASE_URL`). Several
instances can share one database: jobs and scheduled tasks are safe to run
from more than one place.

**Health checks.** Load balancers and orchestrators: `GET /api/health/ready`
(200 once the database answers and migrations are applied, else 503).
Uptime monitors: `GET /api/health` (below).

## 3. Monitoring

- **Logs** are one JSON object per line (`lib/log.ts`): `ts`, `level`, `msg`,
  `requestId` and `route` where there's a request, then fields. Secrets are
  redacted by key (password, token, secret, authorization, cookie, api key,
  OTP codes…) and by shape (bearer tokens, staff-app tokens, JWTs, Stripe
  keys, passwords in database URLs). Scheduled tasks log `cron.done` /
  `cron.failed`; jobs log `job.failed` (warn while retrying, error when given
  up); queries slower than `SLOW_QUERY_MS` (default 500) log
  `db.slow_query` with the SQL but not the parameters.
- **Errors** logged at error level go to Sentry when `SENTRY_DSN` is set
  (`lib/sentry.ts`: a plain envelope POST, no SDK; context redacted the same
  way; the same error at most once a minute per instance). Tags: `route`,
  `request_id`. `SENTRY_ENVIRONMENT` and `SENTRY_RELEASE` are optional
  (default: `VERCEL_ENV`/`NODE_ENV` and the commit SHA on Vercel).
- **`GET /api/health`** returns `status` `ok`, `degraded` (with `problems`) or
  `down` (HTTP 503), database latency, the job queue (queued, running, failed
  in the last 24 hours, how long the oldest due job has waited) and each
  scheduled task's last run. With the `CRON_SECRET` bearer token it also
  includes each task's last error and summary.

Suggested alerts: `/api/health` not 200 for 2 minutes; `status` degraded for
15 minutes; any `level":"error"` log line rate above normal; Sentry new issue.

## 4. Environment variables (operations)

| Variable | Default | Purpose |
| --- | --- | --- |
| `CRON_SECRET` | — | Required for scheduled tasks, background jobs and the worker. |
| `JOBS_INLINE` | on, except on Vercel | `1`/`0`: run queued jobs in the same process right after queueing. |
| `JOB_POLL_MS` | 5000 | `scripts/worker.mjs` idle poll interval. |
| `APP_URL` | `NEXTAUTH_URL` | Where `scripts/worker.mjs` finds the app. |
| `SENTRY_DSN` | — | Turns on error reporting. |
| `SENTRY_ENVIRONMENT`, `SENTRY_RELEASE` | — | Optional Sentry tags. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. |
| `SLOW_QUERY_MS` | 500 | Log database queries slower than this (0 turns it off). |
| `QUERY_STATS` | off | `1` exposes per-process query counts at `/api/health/queries` (CRON_SECRET bearer), for load tests only. |

## 5. Backups and restores

- Use the provider's daily backups with point-in-time recovery (7 days or
  more). Test a restore into a scratch database every quarter: restore, run
  `npx prisma migrate status` against it, sign in, open a roster.
- Before a risky migration: take a manual snapshot.
- Data that matters most: `Shift` (timesheets), `PayRun`/`PayRunLine`,
  `Invoice*`, `Licence*`, `Incident*`, `Message`. `Job` rows are disposable:
  a restore that loses queued jobs only loses unsent texts, which "Resend" on
  the roster sends again.
- Size: shifts are about 0.9 kB each including their indexes, and they are
  ~90% of the database. A company with 10,000 employees and 8 weeks of
  rosters (~350k shifts) is about 320 MB; plan ~2 GB a year per 10,000
  employees.

## 6. Runbooks

**`/api/health` 503 / `ready` 503 "database".** The app can't reach Postgres.
Check the provider's status page and connection limits (`too many
connections` in the logs means the pool is exhausted: lower
`connection_limit` per instance or use the provider's pooler). Restarting the
app doesn't help while the database is down.

**`ready` 503 "migrations".** The new release's tables aren't there. Run
`npx prisma migrate deploy` with the production `DATABASE_URL` (Vercel's
build does this; Docker does it at start).

**Degraded: "N jobs failed in the last 24 hours".** Look at them:
`SELECT kind, "lastError", count(*) FROM "Job" WHERE status = 'FAILED' AND "doneAt" > now() - interval '1 day' GROUP BY 1, 2;`
Typical causes: Twilio credentials or balance (`sms.*`), an invalid number
(the SMS log shows it). After fixing the cause, requeue:
`UPDATE "Job" SET status = 'QUEUED', attempts = 0, "runAt" = now(), "doneAt" = NULL WHERE status = 'FAILED' AND kind = 'sms.roster' AND "doneAt" > now() - interval '1 day';`
Roster texts can also be resent from the roster page.

**Degraded: "the oldest queued job has waited N min".** Nothing is running
the queue. On Vercel check the cron is enabled and `CRON_SECRET` is set
(`/api/health` shows when `jobs` last ran). Elsewhere check the worker
process or host cron. To drain by hand:
`curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://<domain>/api/cron/jobs`.

**Degraded: "attendance last ran N min ago" (or another task).** The
scheduler stopped calling it, or it's failing: `/api/health` with the bearer
token shows the last error. Run it by hand with the curl above and the task's
path; the response is the run's summary.

**Degraded: "attendance failed on its last run".** Usually the SMS provider.
Alerts for problems already recorded aren't sent twice, so a re-run is safe.

**Slow pages.** Search the logs for `db.slow_query` and the request's
`requestId`. The load-test harness (`scripts/loadtest/`, see LOAD_TEST.md)
reproduces a company of any size locally. Known heavy endpoints at 10,000
employees: the month profitability report and the full-period timesheet list.

**Disk filling up.** Check the biggest tables
(`SELECT relname, pg_size_pretty(pg_total_relation_size(relid)) FROM pg_statio_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 10;`).
`Job` is pruned automatically; `SmsLog`, `ShiftChange` and `Message` grow
with use.

**Load-test data left behind.** Companies named "Load test …" (ids
`co_load_*`) come from `scripts/loadtest/seed.ts` and must never be in
production. Remove with `npx tsx scripts/loadtest/cleanup.ts all`.
