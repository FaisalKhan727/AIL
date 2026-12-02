# Launch checklist

How to put Vigilo into production and what the app now checks for you.

## 1. Things only you can provide

| What | Where it goes | Notes |
| --- | --- | --- |
| Domain, e.g. `roster.yourcompany.com.au` | Your DNS + the host (Vercel → Domains) | Must be HTTPS. Set `NEXTAUTH_URL` and `PUBLIC_BASE_URL` to it. |
| Postgres database | `DATABASE_URL` | Managed Postgres in Sydney (Neon, Supabase, RDS…), `sslmode=require`. Turn on daily backups and point-in-time recovery, and test a restore once before launch. |
| `NEXTAUTH_SECRET` | env | `openssl rand -base64 32`. The server won't start in production with a short one. |
| `INTEGRATIONS_KEY` | env | `openssl rand -base64 32`. Encrypts Xero tokens. Store a copy in your password manager. |
| `CRON_SECRET` | env | Any long random string. Turns on the daily licence reminders. |
| Twilio account SID, auth token, sending number | `TWILIO_*` | Needed for roster texts and guard sign-in codes. Point the number's incoming-message webhook at `https://<domain>/api/sms/webhook`. |
| Firebase project id and service account key (optional) | `FCM_PROJECT_ID`, `FCM_SERVICE_ACCOUNT_JSON` | Push notifications to the iOS/Android staff apps (see docs/mobile-api.md). Without them pushes are only logged. Messaging's live stream (`/api/messaging/stream`) needs a long-running server; on serverless hosts the apps fall back to polling. |
| Xero app (optional) | `XERO_CLIENT_ID`, `XERO_CLIENT_SECRET` | Web app at developer.xero.com with redirect URI `https://<domain>/api/integrations/xero/callback`. |
| First admin passwords | `SEED_AUSWIDE_PASSWORD`, `SEED_ACS_PASSWORD` | Only for the first `npm run db:seed`; 12+ characters. Remove afterwards. |

Never set `SMS_MODE=mock` in production: the server refuses to start with it on a real domain.

## 2. Deploy

**Vercel** (the default): import the repository, add the env vars above for Production, add the domain. `npm run build` runs `prisma migrate deploy`, so migrations apply on every deploy. `vercel.json` schedules the licence reminder job.

**Docker** (any other host):

```sh
docker build -t vigilo .
docker run -p 3000:3000 --env-file .env.production vigilo
```

The container applies pending migrations, then starts the server. Put it behind a proxy that terminates TLS and sets `X-Forwarded-For`. Schedule every task in `vercel.json` with header `Authorization: Bearer $CRON_SECRET`:

| Task | When |
| --- | --- |
| `/api/cron/jobs` (background job queue; or run `node scripts/worker.mjs`) | every minute |
| `/api/cron/safety` (lone worker check-ins, panic escalation) | every minute |
| `/api/cron/webhooks` (webhook deliveries and retries) | every minute |
| `/api/cron/attendance` (late / missed clock-in alerts) | every 5 minutes |
| `/api/cron/patrols` (tour generation, late and missed checkpoint alerts) | every 5 minutes |
| `/api/cron/client-timesheets` (client auto-approval) | hourly |
| `/api/cron/licence-alerts`, `/api/cron/hr-reminders`, `/api/cron/billing-seats` | daily |
| `/api/cron/labour-hire` | weekly |

On Vercel, schedules more frequent than daily need a paid plan. See [OPERATIONS.md](OPERATIONS.md) for topologies, monitoring and runbooks.

Then seed once with the production database URL:

```sh
NODE_ENV=production SEED_AUSWIDE_PASSWORD=… SEED_ACS_PASSWORD=… DATABASE_URL=… npm run db:seed
```

In production the seed creates the companies, admin accounts and settings only, with no sample guards or sites. If the database was seeded earlier with the development passwords (`Auswide@2016`, `Allied@2026`, which are in the repository history), change both passwords before launch.

## 3. What the app does for you

- **Config check at start-up** (`lib/env.ts`, `instrumentation.ts`). On a real domain the server refuses to boot without a database URL, a 32+ character `NEXTAUTH_SECRET`, an https `NEXTAUTH_URL` and a working SMS setup, and it lists every problem. On localhost it only warns.
- **Health check**: `GET /api/health` returns `200` with `status` `ok` or `degraded` (database latency, background jobs, scheduled task runs) when the database answers and `503` when it doesn't. Point an uptime monitor at it (Better Stack, UptimeRobot…); load balancers use `GET /api/health/ready`. Errors go to Sentry when `SENTRY_DSN` is set.
- **Security headers** on every response: Content-Security-Policy (same-origin only, no framing), HSTS, `X-Frame-Options: DENY`, `nosniff`, a strict referrer policy, and a Permissions-Policy that allows only location and camera for the guard app.
- **Sign-in rate limits**: 10 password attempts per account and 30 per IP address every 15 minutes, 10 guard code requests per IP address an hour (plus the database limit of 5 per number), and 20 code checks per IP address every 15 minutes. The IP limits are kept in memory per server instance.
- **Error pages**: a 404 page, a page-level error screen with a reference number that matches the server log, and a last-resort error page.
- **Kept out of search engines**: `robots.txt` disallows everything.
- **CI**: `.github/workflows/ci.yml` runs migrations, type check, lint, unit tests and a production build on every push.

## 4. Before you announce it

1. Sign in as each owner and change the password if it was ever a development one.
2. Add your real guards and sites, and send a test roster to your own phone.
3. Sign in to the guard app (`/m`) on a phone with a real code, clock in and out, and check the location was saved.
4. Add the public holidays for the states you work in (Payroll → Public holidays) and check the pay rules against the current pay guide.
5. Connect Xero (if used), send one test invoice, then void it in Xero.
6. Check `/api/health` from outside your network and set up the uptime alert.
7. Confirm a database backup exists and you know how to restore it.

## 5. Known limits

- Next.js stays on 14.2.35, the newest 14.x release. Some advisories are fixed only in Next 15/16 (mostly the image optimiser, Server Actions, rewrites and Windows hosting). The app uses none of those, and the image optimiser is turned off. Plan an upgrade to Next 15.
- `xlsx` (SheetJS) has advisories with no npm fix. Vigilo only writes spreadsheets in the browser and never parses uploaded ones, so the affected code isn't reachable.
- The in-memory rate limits reset when an instance restarts and aren't shared between instances. For a large deployment, move them to Redis (e.g. Upstash).
