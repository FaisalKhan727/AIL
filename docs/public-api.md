# Vigilo public API v1 (integrations)

For a security company's own systems and integration partners: payroll,
accounting, BI, client systems. The machine-readable version is
[`openapi-v1.json`](./openapi-v1.json) (OpenAPI 3.0). Code: `app/api/v1/*`,
`lib/server/api-v1*.ts`, `lib/platform/api-keys.ts`, `lib/server/webhooks.ts`.

- Base URL: the deployment's origin, e.g. `https://app.vigilo.com.au`; paths start with `/api/v1`.
- Bodies are JSON. Times are ISO 8601 in UTC (`2026-12-03T21:00:00.000Z`). IDs are opaque strings.
- v1 is stable: fields may be added, never renamed or removed. Breaking changes go to `/api/v2`.

## Contents

1. [Authentication and API keys](#authentication-and-api-keys)
2. [Scopes](#scopes)
3. [Errors](#errors)
4. [Pagination](#pagination)
5. [Rate limits](#rate-limits)
6. [Endpoints](#endpoints)
7. [Webhooks](#webhooks)
8. [Security notes for operators](#security-notes-for-operators)

## Authentication and API keys

An owner creates keys in the console under **Administration → Developers**.
A key looks like

```
vg_live_k3m9q2x7ab_Q8sV1nB4cZ0yT6rW2pL9mK3hJ7fD5gS1aE0uX4iO
```

`vg_live_` + a 10-character prefix + `_` + a 40-character secret. The full key
is shown **once**, when it is created; the server keeps only its SHA-256 hash
and the prefix (shown in the console so keys can be told apart). Send it on
every request:

```
Authorization: Bearer vg_live_…
```

Every call is scoped to the company the key belongs to: there is no way to
name another company, and another company's ids answer `404`. Keys can have an
expiry date and can be revoked at any time; a revoked or expired key gets
`401` straight away. Creating and revoking keys is recorded in the audit log
(`api_key.created`, `api_key.revoked`).

## Scopes

| Scope | Allows |
|---|---|
| `employees:read` | `GET /employees`, `GET /employees/{id}` |
| `shifts:read` | `GET /shifts`, `GET /shifts/{id}`, `GET /rosters` |
| `shifts:write` | `POST /shifts`, `PATCH /shifts/{id}` (also grants `shifts:read`) |
| `timesheets:read` | `GET /timesheets` |
| `sites:read` | `GET /sites`, `GET /sites/{id}` |
| `clients:read` | `GET /clients`, `GET /clients/{id}` |
| `invoices:read` | `GET /invoices`, `GET /invoices/{id}` |
| `patrols:read` | `GET /patrols`, `GET /patrol-jobs`, `GET /patrol-jobs/{id}` |
| `webhooks:manage` | `GET/POST /webhooks`, `PATCH/DELETE /webhooks/{id}` |

A call without the scope it needs gets `403` with code `forbidden`.

## Errors

Every error has the same shape:

```json
{ "error": { "code": "not_found", "message": "Shift not found." } }
```

| Status | `code` | When |
|---|---|---|
| 400 | `invalid_request` | Bad body, filter, `limit` or `cursor` |
| 401 | `unauthorized` | No key, malformed key, unknown, revoked or expired key |
| 403 | `forbidden` | The key lacks the scope |
| 404 | `not_found` | No such id in the key's company |
| 409 | `conflict` | The shift breaks a rostering rule (double booking, leave, licence, rest) — `conflicts` lists them |
| 409 | `licence_override_required` | Only licence problems block it: resend with `complianceOverride` (a reason, recorded on the shift) |
| 409 | `locked` | The shift is in a pay run or on an invoice |
| 422 | `no_roster` | `POST /shifts` without `rosterId` and no roster covers the date |
| 429 | `rate_limited` | Too many requests; see `retry-after` |
| 500 | `internal` | Our fault; retry later |

## Pagination

List endpoints take `?limit=` (1–200, default 50) and `?cursor=`. The
response is

```json
{ "data": [ … ], "nextCursor": "WyIyMDI2LTEyLTAxVDAwOjAwOjAwLjAwMFoiLCJjbX…" }
```

Pass `nextCursor` back as `cursor` for the next page; `null` means the last
page. Cursors are opaque (keyset pagination, so pages don't skip or repeat
rows when data changes in between). Shifts and timesheets are ordered by
`startAt` then `id`; everything else by `id`.

## Rate limits

600 requests per minute per key, shared across all servers. Every response
carries `x-ratelimit-limit`, `x-ratelimit-remaining` and `x-ratelimit-reset`
(seconds until the window resets). Over the limit: `429` with `retry-after`.

## Endpoints

### Employees — `employees:read`

`GET /api/v1/employees?active=true|false` · `GET /api/v1/employees/{id}`

```json
{ "id": "…", "object": "employee", "firstName": "Sam", "lastName": "Lee", "email": "sam@example.com",
  "phone": "+61412345678", "active": true, "employmentType": "CASUAL", "payrollRef": "E102",
  "externalId": null, "licenceNumber": "123456", "licenceExpiry": "2027-05-01T00:00:00.000Z",
  "createdAt": "…" }
```

### Locations — `sites:read`

`GET /api/v1/sites?active=&clientId=` · `GET /api/v1/sites/{id}`

Fields: `id, object: "site", name, address, state, clientId, active, latitude, longitude, geofenceMetres, defaultHeadcount, requiredLicences[]`.

### Clients — `clients:read`

`GET /api/v1/clients?active=` · `GET /api/v1/clients/{id}`

Fields: `id, object: "client", name, abn, contactName, contactEmail, contactPhone, billingEmail, address, paymentTermsDays, active, externalId, createdAt`.

### Rosters — `shifts:read`

`GET /api/v1/rosters` — `id, object: "roster", name, startDate, endDate, status, publishedAt`.

### Shifts

`GET /api/v1/shifts?from=&to=&siteId=&employeeId=&status=` (`shifts:read`;
`from`/`to` filter on `startAt`, `from` inclusive, `to` exclusive; `guardId`
is accepted as an alias of `employeeId`) · `GET /api/v1/shifts/{id}`

```json
{ "id": "…", "object": "shift", "rosterId": "…", "siteId": "…", "employeeId": "…",
  "startAt": "2026-12-03T21:00:00.000Z", "endAt": "2026-12-04T05:00:00.000Z",
  "role": null, "notes": null, "status": "PENDING", "published": false,
  "confirmedAt": null, "clockInAt": null, "clockOutAt": null,
  "timesheetStatus": "PENDING", "createdAt": "…", "updatedAt": "…" }
```

`employeeId: null` is an open shift. `status` is one of `PENDING, CONFIRMED,
REJECTED, WORKED, NO_SHOW, CANCELLED`.

`POST /api/v1/shifts` (`shifts:write`):

```json
{ "siteId": "…", "employeeId": "…", "startAt": "2026-12-03T21:00:00+11:00", "endAt": "2026-12-04T05:00:00+11:00",
  "rosterId": "…", "role": "Concierge", "notes": "Gate 2", "complianceOverride": "Licence renewal sighted" }
```

Only `siteId`, `startAt` and `endAt` are required. Without `rosterId` the
roster covering `startAt` is used. The shift goes through the same checks as
the console (double booking, leave, location licence requirements, rest
breaks, hours) — blocks are `409`, warnings come back in `warnings[]`. New
shifts are unpublished drafts; staff are told when the roster is published in
the console. Returns `201 { "data": shift, "warnings": [] }`.

`PATCH /api/v1/shifts/{id}` (`shifts:write`) with any of `siteId, employeeId
(null = open shift), startAt, endAt, role, notes, status: "CANCELLED",
complianceOverride`. Reassigning sends the shift back to awaiting
confirmation. Paid or invoiced shifts are `409 locked`. Changes appear in the
shift's history in the console as made by "API key <name>".

### Timesheets — `timesheets:read`

`GET /api/v1/timesheets?from=&to=&employeeId=&siteId=` — approved timesheets
only (one per worked shift):

```json
{ "id": "…", "object": "timesheet", "shiftId": "…", "employeeId": "…", "siteId": "…",
  "scheduledStart": "…", "scheduledEnd": "…", "workedStart": "…", "workedEnd": "…",
  "breakMinutes": 30, "workedHours": 7.5, "status": "APPROVED", "approvedAt": "…", "approvedBy": "Alex Admin",
  "clientApproval": { "status": "APPROVED", "approvedAt": "…" } }
```

`clientApproval` is the client's own sign-off in the client portal,
separate from the company's approval (`status`): `PENDING`, `APPROVED`,
`APPROVED_AUTO` (approved automatically after the company's
auto-approval period) or `QUERIED` (the client asked for the hours to be
adjusted). An approval is back to `PENDING` once the worked times change.
The same object is in `timesheet.approved` webhook payloads.

`workedStart`/`workedEnd` are the approved times (corrected, else clock
times, else rostered). `workedHours` = worked time minus unpaid break, to 2
decimals. Pay calculation (penalties, allowances) stays in Vigilo's pay runs.

### Invoices — `invoices:read`

`GET /api/v1/invoices?status=SENT|PAID|VOID&clientId=` · `GET /api/v1/invoices/{id}`
— issued invoices only (drafts are not exposed):

```json
{ "id": "…", "object": "invoice", "number": "INV-1042", "clientId": "…", "status": "SENT",
  "periodStart": "…", "periodEnd": "…", "issuedAt": "…", "dueAt": "…", "paidAt": null,
  "subtotal": 4120.5, "gst": 412.05, "total": 4532.55, "currency": "AUD", "createdAt": "…" }
```

### Patrols — `patrols:read`

`GET /api/v1/patrols?clientId=` — patrols with their schedule, sites and
checkpoint route. `GET /api/v1/patrol-jobs?from=&to=&status=&clientId=` ·
`GET /api/v1/patrol-jobs/{id}` — patrol jobs (one tour of a patrol on a date)
with every checkpoint scan. `404` with code `not_found` when the company has
switched security operations off. Checkpoint QR tokens and NFC tag ids are
never returned.

```json
{ "id": "…", "object": "patrol_job", "patrolId": "…", "patrolCode": "P01", "patrolName": "Westgate night patrol",
  "clientId": "…", "date": "2026-12-04", "tour": 1, "employeeId": "…", "status": "PARTIAL",
  "windowStart": "…", "windowEnd": "…", "startedAt": "…", "completedAt": "…", "invoiceId": null,
  "checkpoints": 6, "scanned": 5, "missed": 1,
  "scans": [{ "checkpointId": "…", "checkpointName": "Loading dock", "siteName": "Westgate DC", "zoneName": "Building A",
              "status": "SCANNED", "method": "NFC", "at": "…", "latitude": -37.81, "longitude": 144.96,
              "accuracyMetres": 8, "flags": [], "note": null }] }
```

`flags` on a scan: `OUT_OF_ORDER`, `TOO_FAST`, `SHORT_DWELL`, `MANUAL`,
`OFF_SITE`, `OFFLINE`, `AUTO_MISSED` (not scanned by the end of the tour).

## Webhooks

Endpoints are managed in the console (Developers) or with `webhooks:manage`:

- `GET /api/v1/webhooks`
- `POST /api/v1/webhooks` `{ "url": "https://…", "events": ["shift.created"], "description": "…" }` → `201` with the endpoint and its **`secret`** (shown once)
- `PATCH /api/v1/webhooks/{id}` — any of `url, events, description, active`
- `DELETE /api/v1/webhooks/{id}`

Events: `shift.created`, `shift.updated`, `shift.deleted`,
`timesheet.approved`, `invoice.issued`, `incident.created` (plus
`webhook.test` from the console's *Send test*). They fire from the console,
the staff app and this API. Each event is a POST:

```
POST /your/hook
content-type: application/json
user-agent: Vigilo-Webhooks/1
vigilo-event: shift.created
vigilo-event-id: evt_Jx9…
vigilo-delivery: cm…
vigilo-signature: t=1764547200,v1=5f1c…

{ "id": "evt_Jx9…", "type": "shift.created", "apiVersion": "v1", "createdAt": "…", "data": { …shift… } }
```

`data` is the same object the API returns (`shift.deleted` carries the
shift's last ids and times with `deleted: true`; `timesheet.approved` a
timesheet; `invoice.issued` an invoice; `incident.created`
`{ id, object: "incident", ref, siteId, employeeId, type, severity, status, occurredAt, createdAt }`).

**Verify the signature** before trusting a request: compute
`HMAC-SHA256(secret, "<t>.<raw body>")` as hex, compare with `v1` in constant
time, and reject `t` more than 5 minutes from now.

```js
const [t, v1] = header.split(",").map((p) => p.split("=")[1]);
const ok = crypto.timingSafeEqual(Buffer.from(v1, "hex"),
  crypto.createHmac("sha256", secret).update(`${t}.${rawBody}`).digest()) && Math.abs(Date.now() / 1000 - t) < 300;
```

**Delivery.** Answer with any 2xx within 10 seconds. Redirects aren't
followed. Anything else is retried with exponential backoff — after 30 s, 2 min,
8 min, 32 min and about 2 h (6 attempts in all) — then marked failed. Retries
keep the same `id`, so dedupe on it; order isn't guaranteed. The console shows
each endpoint's recent deliveries with status codes and errors.

URLs must be `https` and resolve to public addresses: loopback, private,
link-local (including cloud metadata at 169.254.169.254), carrier-grade NAT,
multicast and reserved ranges are refused when the endpoint is saved and again
for the address the hostname resolves to at delivery time.

## Security notes for operators

- **Cron.** `GET /api/cron/webhooks` (every minute, `vercel.json`) sends due
  deliveries and retries; it needs `Authorization: Bearer $CRON_SECRET`. New
  events are also attempted straight after they happen.
- **Env.** `WEBHOOK_ALLOW_PRIVATE=true` lets webhooks reach private addresses
  and plain http (development, tests, a private staging network). Outside
  production this is the default.
- **Rate limits** are counted in Postgres (`RateLimit`), shared by every
  server. Per-IP limits use the caller's address only from a trusted proxy:
  set `TRUST_PROXY=true` (and `TRUST_PROXY_HEADER` if it isn't
  `x-forwarded-for`) when the proxy in front of the app overwrites that
  header; Vercel is detected automatically. Without it per-IP limits are
  skipped and the per-account limits (sign-in per email, codes per user,
  calls per API key) still apply. Callers can't escape per-account limits by
  forging headers. `lib/rate-limit.ts` exports `limit(key, max, windowSec)`
  for new call sites.
- **Audit log.** API-key writes to webhooks are recorded with actor type
  `API_KEY`; shift changes through the API appear in each shift's history.
  The audit log (`AuditEvent`) is append-only: nothing in the app updates or
  deletes events, and there's no API to do so. Owners read and export it in
  **Administration → Audit log**.
- **Two-step sign-in.** Admins (and optionally client portal users) can turn
  on TOTP with recovery codes; an owner can require it for every admin
  (`require_mfa`). See `lib/server/mfa.ts`.
