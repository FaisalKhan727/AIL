# Vigilo staff app API (for the iOS and Android apps)

This is the API the native staff apps use. The web staff app at `/m` uses the
same endpoints with a cookie session, so anything the web app can do, a native
app can do with a bearer token. The machine-readable version is
[`openapi-mobile.json`](./openapi-mobile.json) (OpenAPI 3.0).

- Base URL: the deployment's origin, e.g. `https://app.vigilo.com.au`. All paths below are relative to it.
- Bodies are JSON (`content-type: application/json`) unless stated. Times are ISO 8601 in UTC (`2026-12-03T21:00:00.000Z`); date-only values are `YYYY-MM-DD` in the company's timezone.
- IDs are opaque strings (cuid). Don't parse them.

## Contents

1. [Authentication](#authentication)
2. [Errors](#errors)
3. [Idempotency and offline use](#idempotency-and-offline-use)
4. [Pagination and sync](#pagination-and-sync)
5. [Profile](#profile)
6. [Shifts and attendance](#shifts-and-attendance)
7. [Open shifts, swaps, availability, leave, adjustments](#open-shifts-swaps-availability-leave-adjustments)
8. [Tasks, incidents, licences, training](#tasks-incidents-licences-training)
9. [Patrols and checkpoints](#patrols-and-checkpoints)

9. [Field operations](#field-operations)
10. [Messaging](#messaging)
11. [Real-time updates (SSE)](#real-time-updates-sse)
12. [Push notifications](#push-notifications)
13. [Rate limits](#rate-limits)

## Authentication

Staff sign in with their mobile number and a 6-digit code sent by SMS. The app
exchanges the code for an opaque **bearer token** and sends it on every
request:

```
Authorization: Bearer vgm_q3V0dW1uLWJyb3duLWZveC1qdW1wcy1vdmVyLXRoZS1sYXp5
```

Tokens start with `vgm_` and are 47 characters. Only a SHA-256 hash is stored
on the server. Store the token in the Keychain (iOS) or EncryptedSharedPreferences/Keystore (Android), never in plain preferences or logs.

Sessions last **90 days from last use** (rolling): using the token pushes the
expiry out. A token stops working (HTTP 401) when:

- the person signs out (`POST /api/mobile/v1/auth/logout`),
- an admin signs them out (employee profile, "App sign-ins"),
- the employee is deactivated or removed (all their sessions are revoked and their push devices deleted),
- 90 days pass without use.

On any 401, drop the token and show the sign-in screen.

If a request carries an `Authorization` header, the server uses only it: an
invalid or expired token is refused even if a cookie is also present.

### Request a code

`POST /api/mobile/v1/auth/otp` (no auth)

```json
{ "phone": "0412 345 678" }
```

`200 {"ok": true}`. The answer is the same whether or not the number belongs to a
staff member. Numbers are Australian mobiles in local (`04…`) or `+61` form.
Errors: `400` invalid number, `429` too many codes (5 per number per hour, 10
per IP per hour), `503` SMS unavailable. Codes expire after 10 minutes and lock
after 5 wrong attempts.

### Verify the code

`POST /api/mobile/v1/auth/verify` (no auth)

```json
{
  "phone": "0412 345 678",
  "code": "482913",
  "platform": "IOS",
  "deviceName": "Sam's iPhone",
  "guardId": "optional: which company to sign in to"
}
```

`platform` is `IOS`, `ANDROID`, `WEB` or `OTHER`. `201`:

```json
{
  "token": "vgm_…",
  "tokenType": "Bearer",
  "expiresAt": "2027-03-03T10:00:00.000Z",
  "sessionId": "cmx2ot27y000g4ewx9urn7in5",
  "guard": { "id": "cmx…", "firstName": "Sam", "lastName": "Lee", "phone": "+61412345678", "email": null, "companyId": "co_…" },
  "company": { "id": "co_…", "name": "Auswide Security" },
  "otherCompanies": [{ "guardId": "cmy…", "companyName": "Harbour Guarding" }]
}
```

A mobile number can belong to staff records in more than one company. Without
`guardId` the newest record is used; `otherCompanies` lists the rest. To switch,
sign in again with that `guardId`. Errors: `400`, `401` wrong or expired code,
`429` (20 attempts per IP per 15 minutes).

### Who am I

`GET /api/mobile/v1/me` → `200` with `guard`, `company`, `otherCompanies` and
`session` (`id`, `platform`, `deviceName`, `createdAt`, `expiresAt`). For the
home screen (next shifts, compliance) use `GET /api/m/me`.

### Sign out

`POST /api/mobile/v1/auth/logout` with optional `{"deviceToken": "<FCM token>"}`
to also stop pushes to this device. `200 {"ok": true}`. The token is dead
immediately.

## Errors

Every error is JSON with an `error` message written for the person using the
app (show it as is), and sometimes `details`:

```json
{ "error": "Messages can only be edited for 15 minutes after sending." }
```

| Status | Meaning |
| --- | --- |
| 400 | The request is invalid (validation). |
| 401 | Not signed in, or the token was revoked/expired/the person was deactivated. Sign in again. |
| 403 | Signed in but not allowed (e.g. staff-to-staff messages are off, announcements are read-only). |
| 404 | Not found, or not yours. Other people's and other companies' records always answer 404. |
| 409 | Conflict (e.g. the shift can no longer be changed; a `clientId` reused for a different conversation). |
| 413 | Upload too large. |
| 429 | Rate limited. Respect `retry-after` (seconds) when present. |
| 5xx | Server problem: retry later with backoff. |

## Idempotency and offline use

Two write paths are safe to retry blindly, which is what an offline queue needs:

- **Attendance**: `POST /api/m/attendance/sync` takes ops with a client-generated `id`. An op already applied comes back as `duplicate`, never applied twice.
- **Patrol scans**: every scan takes a client-generated `opId`; `POST /api/m/patrol/sync` replays scans saved offline. A scan already recorded (same `opId`, or the same checkpoint on the same job) comes back as a duplicate. See [Patrols and checkpoints](#patrols-and-checkpoints).
- **Messages**: `POST /api/messaging/conversations/{id}/messages` takes a client-generated `clientId` (8-64 of `A-Z a-z 0-9 - _`; a UUID is ideal). Resending the same `clientId` returns the original message with `200` and `"duplicate": true` instead of `201`. `clientId` is unique per sender.

Generate the id when the user taps the button, store it with the queued item,
and reuse it on every retry. Retry on network errors, `429` and `5xx`; drop the
item (and tell the user) on other `4xx`.

## Pagination and sync

Messages carry a `seq`: an integer that only increases, across the whole
platform. It is the sync cursor.

- `GET …/messages` → the newest page (default 50, max 100 with `limit`), oldest first.
- `GET …/messages?before=<seq>` → older history (pass `oldestSeq`). `hasMore` says if there's more.
- `GET …/messages?after=<seq>` → what's new since you last synced (pass `newestSeq`). If `hasMore` is true, call again with the new `newestSeq`.
- `&changedSince=<serverTime>` → also returns `changed`: messages edited or deleted since that time. Store the `serverTime` from each response and send it next time.

The conversation list is small and returned whole (most recent first, up to 200).

## Profile

| Method and path | What it does |
| --- | --- |
| `GET /api/m/me` | Home screen: `guard`, `companyName`, `otherCompanies`, `compliance`, `pendingCount`, `activeShift`, `upcoming` (next 3). |
| `GET /api/mobile/v1/me` | Token owner and session. |

## Shifts and attendance

`GET /api/m/shifts` → `{ "upcoming": [Shift], "past": [Shift] }` (published
shifts: everything still to come plus the last 5 weeks). A `Shift`:

```json
{
  "id": "cmx…", "startAt": "2026-12-04T09:00:00.000Z", "endAt": "2026-12-04T17:00:00.000Z",
  "status": "PENDING", "role": null, "notes": "Front gate",
  "site": { "id": "…", "name": "Docklands", "address": "1 Harbour Esplanade", "contactName": "Jo", "contactPhone": "+61390000000" },
  "siteChecksLocation": true, "siteHasQr": true,
  "clockInAt": null, "clockOutAt": null, "clockInMethod": null, "clockOutMethod": null,
  "offSite": false, "recordedOffline": false, "workedStart": null, "workedEnd": null,
  "breakMins": 0, "breaks": [], "onShift": false, "onBreak": false,
  "canRespond": true, "canClockIn": false, "canClockOut": false, "canStartBreak": false, "canEndBreak": false,
  "adjustment": null, "canRequestAdjustment": false
}
```

`status`: `PENDING` (needs confirming), `CONFIRMED`, `REJECTED`, `WORKED`, `NO_SHOW`, `CANCELLED`.
Use the `can…` flags to decide which buttons to show.

`POST /api/m/shifts/{id}`:

```json
{ "action": "clock-in", "lat": -37.8165, "lng": 144.9466, "accuracy": 12 }
```

`action`: `confirm`, `decline` (optional `reason`), `clock-in`, `clock-out`,
`break-start`, `break-end`. Location is optional but sites can require it
(`siteChecksLocation`). Returns the updated `Shift` plus `geo` (distance
check result) for attendance actions. `409` when the shift can't be changed.

`POST /api/m/qr` — clock in or out by scanning the site's QR code:
`{ "siteId": "…", "code": "<scanned value>" }`.

### Offline attendance

`POST /api/m/attendance/sync` with up to 50 ops pressed while offline (or `{ "ops": [...] }`):

```json
[
  { "id": "a1b2c3d4e5f6", "op": "clock-in", "shiftId": "cmx…", "at": "2026-12-04T08:58:10.000Z", "lat": -37.81, "lng": 144.94, "accuracy": 20 },
  { "id": "a1b2c3d4e5f7", "op": "break-start", "shiftId": "cmx…", "at": "2026-12-04T12:30:00.000Z" }
]
```

`id` is 8-64 of `A-Z a-z 0-9 - _`. `at` is the device time the button was
pressed (no more than 12 hours ago). Response:

```json
{ "results": [ { "id": "a1b2c3d4e5f6", "status": "applied" }, { "id": "a1b2c3d4e5f7", "status": "duplicate" } ] }
```

`status`: `applied`, `duplicate` (already applied: drop it), `rejected`
(drop it and show `message`), `retry` (keep it and try later). A `400` for the
whole batch means it couldn't be read: drop it.

## Open shifts, swaps, availability, leave, adjustments

| Method and path | Body / query | Response |
| --- | --- | --- |
| `GET /api/m/open-shifts` | | `{ shifts: [...], needsApproval: boolean }` (next 14 days) |
| `POST /api/m/open-shifts/{id}` | `{ "action": "claim" \| "withdraw" }` | `{ status: "claimed" \| "requested", warnings }` or `{ ok: true }` |
| `GET /api/m/swaps` | | swaps I asked for, accepted, or can accept |
| `POST /api/m/swaps` | `{ "shiftId", "toGuardId"?: string \| null, "reason"? }` | created swap |
| `POST /api/m/swaps/{id}` | `{ "action": "accept" \| "decline" \| "cancel" }` | updated swap |
| `GET /api/m/swaps/colleagues?shiftId=` | | colleagues who could take it (names only) |
| `GET /api/m/availability` | | weekly pattern and unavailable dates |
| `PUT /api/m/availability` | `{ "weekly": [{ "dayOfWeek": 0-6, "mode": "any" \| "all" \| "off" \| "hours", "start"?: "07:30", "end"?: "17:00" }], "dates": [{ "date": "2026-12-24", "note"? }] }` | saved availability |
| `GET /api/m/leave` | `?from=YYYY-MM-DD&to=YYYY-MM-DD` for clashes | `{ requests: [...] }` or `{ clashes: [...] }` |
| `POST /api/m/leave` | `{ "type": "ANNUAL" \| "PERSONAL" \| "UNPAID" \| "LONG_SERVICE" \| "OTHER", "startDate", "endDate", "note"? }` | `{ id, status, clashes }` |
| `POST /api/m/leave/{id}` | `{ "action": "cancel" }` | `{ ok: true }` |
| `GET /api/m/adjustments` | | `{ requests: [...] }` |
| `POST /api/m/adjustments` | `{ "shiftId", "proposedStart", "proposedEnd", "proposedBreakMins", "reason" }` | `201 { id, status }` |

## Tasks, incidents, licences, training

| Method and path | Notes |
| --- | --- |
| `GET /api/m/work` | Alarm dispatches, tonight's patrol jobs, training enrolments, sites. |
| `POST /api/m/alarms/{id}` | `{ "action": "en-route" \| "on-scene" }` |
| `GET /api/m/patrol/{id}`, `POST /api/m/patrol/{id}` | Patrol job: `start` (with vehicle check), `scan` a checkpoint, `miss` a checkpoint (with note), `complete`. See [Patrols and checkpoints](#patrols-and-checkpoints). |
| `POST /api/m/incidents` | `{ siteId, type, severity, zone?, narrative, persons?, photo?: { name, dataUrl } }` → `201 { id, ref }` |
| `GET /api/m/licences`, `POST /api/m/licences`, `DELETE /api/m/licences/{id}` | Credentials; uploads start unverified. Document as `{ name, dataUrl }` (JPEG/PNG/WebP/PDF, 2 MB). |
| `GET /api/m/training/{id}`, `POST /api/m/training/{id}` | Course content; submit `{ answers: number[] }`. |

## Patrols and checkpoints

A patrol covers one or more sites. Each site has sub-sites (zones such as
"Building A" or "Car park level 2") and checkpoints. A checkpoint is checked
by one of four methods:

| Method | Proof | Request fields |
| --- | --- | --- |
| `QR` | The label's QR code encodes `https://<origin>/c/{token}`; the 24-character token is the proof. | `qrToken` |
| `NFC` | The tag's serial number (UID), registered to the checkpoint. | `nfcUid`, any common form (`04:a2:3b:4c:5d:6e:80`, `04A23B4C5D6E80`); stored as upper-case hex. |
| `GPS` | The phone is within the checkpoint's radius (its own location, else its sub-site's, else the site's geofence), allowing for reported accuracy up to 100 m. | `checkpointId`, `lat`, `lng`, `accuracy` |
| `MANUAL` | A tap. For a checkpoint set up as manual that's all; overriding a QR, NFC or GPS checkpoint needs a reason in `note` and is flagged `MANUAL`. | `checkpointId`, `note` |

Every label also works for NFC checkpoints, so a phone without NFC can always
scan the QR code. Tokens and UIDs are looked up within the caller's company
only; another company's token is "not found".

**Reading tags in the native apps.** Read the tag's UID (Android
`Tag.getId()`; iOS Core NFC `NFCMiFareTag.identifier` / `NFCISO15693Tag.identifier`)
and send it hex-encoded as `nfcUid`. The web app uses Web NFC
(`NDEFReader.scan()`, `serialNumber`), which only Chrome on Android has;
iPhone browsers have no NFC access, so web users on iPhone scan the QR label.

### Endpoints

| Method and path | Body | Response |
| --- | --- | --- |
| `GET /api/m/patrol/{id}` | | The job: `status`, `tour`, `windowStart`/`windowEnd`, `enforceOrder`, `stops` (checkpoints in this job's order, each with `method`, `siteName`, `zoneName`, `requirePhoto`, `requireNote`, `status` `PENDING`/`SCANNED`/`MISSED`, `flags`), `zones` (sub-site instructions; `accessNotes` such as gate codes only while the job is `ACTIVE`), `sites`. |
| `POST /api/m/patrol/{id}` | `{ "action": "start", "check"?: {...} }` | The job. Vehicle patrols need the vehicle check. |
| `POST /api/m/patrol/{id}` | `{ "action": "scan", "method", "qrToken" \| "nfcUid" \| "checkpointId", "lat"?, "lng"?, "accuracy"?, "note"?, "photo"?, "opId"? }` | The job plus `scan: { duplicate, flags, checkpoint, at }`. |
| `POST /api/m/patrol/{id}` | `{ "action": "miss", "stopId", "note" }` | The job. Records the checkpoint as missed with a reason. |
| `POST /api/m/patrol/{id}` | `{ "action": "complete" }` | The job. Checkpoints with nothing recorded become misses (flag `AUTO_MISSED`) and managers are texted. |
| `POST /api/m/patrol/scan` | Same scan fields, `jobId` optional | `{ ok, duplicate, jobId, scanId, checkpoint, flags, at }`. Without `jobId`, the scan goes to the guard's job under way that has the checkpoint on its route. This is what the `/c/{token}` link uses. |
| `POST /api/m/patrol/sync` | `[{ ...scan, "opId", "at", "jobId"? }]` (up to 100) | `{ results: [{ id, status: "applied" \| "duplicate" \| "rejected" \| "retry", message?, checkpoint?, flags? }] }` |
| `GET /api/m/patrol/tags` | `?siteId=` optional | Supervisors only: `{ sites }`, or `{ checkpoints: [{ id, name, method, zoneName, hasTag }] }`. |
| `POST /api/m/patrol/tags` | `{ "checkpointId", "uid" }` (`uid: null` clears) | Supervisors only: `{ ok, hasTag }`. `409` when the tag is already on another checkpoint. |

`photo` is a data URL (`data:image/jpeg;base64,...`), JPEG, PNG or WebP, at
most 2 MB after decoding; the type is taken from the bytes, not the prefix.
Downscale on the phone first (the web app sends 1600 px JPEGs).

A scan is accepted only for an `ACTIVE` job assigned to the caller whose
route has the checkpoint. Refusals use the usual error shape with
`details.code`:

| Status | `details.code` | Meaning |
| --- | --- | --- |
| 404 | `not_found` | No such checkpoint or job in your company. |
| 403 | `not_assigned` | The job is someone else's. |
| 409 | `job_not_active` | Start the job first (`details.jobId` is the job to start), or it has finished. |
| 409 | `not_on_route`, `inactive` | The checkpoint isn't on this job, or was switched off. |
| 422 | `needs_location`, `off_site` | GPS check-in without a fix, or too far away. |
| 422 | `needs_reason` | A manual override needs `note`. |
| 422 | `needs_photo`, `needs_note` | The checkpoint needs a photo or note: ask for it and send the scan again (same `opId`). `details.checkpoint` has `requirePhoto` and `requireNote`. |
| 400 | `needs_token`, `bad_photo` | No token or a malformed UID; a photo that isn't an image or is too big. |

Accepted scans can carry flags for the office: `OUT_OF_ORDER` (the route
enforces order and an earlier checkpoint has nothing recorded),
`TOO_FAST` (impossible travel since the previous scan: faster than 4 m/s on
foot or 35 m/s in a vehicle over more than 100 m), `SHORT_DWELL` (left the
previous checkpoint before its minimum stay), `MANUAL`, `OFF_SITE` (a tag or
label scanned more than radius + 150 m from where the checkpoint is),
`OFFLINE` (sent later). Flags never block a scan.

**Offline.** Queue the scan with an `opId` generated at the tap and the
phone time in `at`; send the queue to `/api/m/patrol/sync` when back online
and drop each entry whose status isn't `retry`. Phone times in the future,
before the job started or more than 24 hours old are replaced by the
server's time.

## Field operations

Safety, the site occurrence book, visitors, keys, post orders and forms.
Safety, occurrence book, visitors and keys are part of security operations
and answer `404` when a company switches that module off; forms need the
Professional or Enterprise plan (`402` otherwise). Every write that can be
made offline takes a client-generated `clientOpId` (8–64 of `A-Za-z0-9_-`):
a replay with the same id answers `200 { duplicate: true }` and changes
nothing, so the app can retry until it gets an answer.

| Method and path | Notes |
| --- | --- |
| `GET /api/m/safety` | `{ enabled, shift, welfare: { dueAt, stage: UPCOMING\|DUE\|REMIND\|ESCALATE, intervalMins, lastCheckAt, minutesLate } \| null, panic: { id, status, triggeredAt, acknowledgedAt, acknowledgedBy } \| null }`. Poll every 20–30 s, or on a push of type `welfare` / `panic_ack`. |
| `POST /api/m/safety/check-in` | "I'm OK": `{ clientOpId?, at?, lat?, lng?, offline? }` → `201 { nextDueAt }`. `409` when not clocked in. |
| `POST /api/m/safety/panic` | `{ clientOpId?, at?, lat?, lng?, accuracy?, note? }` → `201 { id, status, incidentRef }`; a retry or another press within 15 minutes of an open alert answers `200` with `duplicate` or `merged`. Never refused for a malformed extra field. Send immediately and keep retrying (every 5 s) until a `2xx`. |
| `GET /api/m/site` | Locations the guard may log against now (rostered ±12 h; supervisors: all active), with pending post orders, form count and visitors on site. |
| `GET /api/m/site/log?siteId=` | Occurrence book: the last 24 h of entries and the handover notes left for this guard. |
| `POST /api/m/site/log` | `{ clientOpId?, siteId, category: PATROL\|OBSERVATION\|DELIVERY\|CONTRACTOR\|MAINTENANCE\|HANDOVER\|OTHER, text, occurredAt?, lat?, lng?, photo?: dataUrl, offline? }` → `201 { id }`. |
| `GET /api/m/site/visitors?siteId=` | `{ onSite, left }`. |
| `POST /api/m/site/visitors` | `{ clientOpId?, siteId, name, company?, host?, purpose?, badgeNo?, vehicleRego?, phone?, signedInAt?, photo? }` → `201 { id }`. |
| `POST /api/m/site/visitors/{id}` | Sign out: `{ at? }`. |
| `GET /api/m/site/keys?siteId=` | Keys, cards, radios and equipment with who has them (`state: IN\|OUT\|OVERDUE`). |
| `POST /api/m/site/keys/{id}` | `{ action: "issue", issuedTo, issuedToGuardId?, issuedToCompany?, dueBackAt?, note? }` or `{ action: "return" }`. `409` if already out (or not out). |
| `GET /api/m/post-orders?siteId=` | Post orders (rendered `html`, safe to display) with `needsAck`; `pendingSiteIds` lists locations with something to acknowledge. |
| `POST /api/m/post-orders/{id}` | Acknowledge `{ version }` (must be the current version, else `409`). |
| `GET /api/m/forms` | Forms available at the guard's locations, with their fields. Cache it for offline use. |
| `POST /api/m/forms` | `{ clientOpId?, templateId, siteId?, submittedAt?, answers: { [fieldId]: value }, lat?, lng?, offline? }` → `201 { id }`. Photos are JPEG/PNG/WebP data URLs; signatures must be PNG (drawn on a canvas). |

**Clock-in and post orders.** A live clock-in (`POST /api/m/shifts/{id}`
or `/api/m/qr`) at a location with unacknowledged post orders answers
`409 { error, details: { code: "post_orders_required", siteId, pending: [{ id, title, version }] } }`.
Show the post orders, acknowledge, then clock in again. Clock-ins replayed
from the offline queue are recorded, not refused.

**Man-down.** A web page can't reliably read motion sensors or keep running
with the screen locked, so the web staff app has no man-down alarm. Native
apps can add one (background motion and a no-movement timer, with a
cancellable countdown) and raise it through `POST /api/m/safety/panic` with
a note such as "Man-down: no movement for 2 minutes".

## Messaging

The office (admins) and staff talk in conversations:

| `kind` | Who's in it | Who posts |
| --- | --- | --- |
| `DIRECT` | Two people. One conversation per pair. | Both. |
| `GROUP` | Chosen by an admin. | Members. |
| `SITE` | Staff rostered at the site in the last or next 14 days, and all admins. Updates with the roster. | Members. |
| `ANNOUNCEMENT` | All staff (or staff rostered at one site), and all admins. | Admins only. Can ask staff to acknowledge. |

Rules: staff can always message the office. Staff can message each other only
when the company turns on "Staff can message each other" (setting
`staff_direct_messages`); when it's off, existing staff-only threads become
read-only (`canPost: false`). Only admins create groups and channels. Everyone
sees only conversations they belong to, in their own company; anything else is
`404`.

### Conversations

`GET /api/messaging/conversations`

```json
{
  "unread": 3,
  "conversations": [
    {
      "id": "cmx…", "kind": "DIRECT", "title": "Auswide Admin", "siteId": null, "siteName": null,
      "participants": [{ "type": "ADMIN", "id": "…", "name": "Auswide Admin", "active": true }],
      "lastMessageAt": "2026-12-03T09:12:00.000Z", "createdAt": "2026-12-01T22:00:00.000Z",
      "unread": 2, "muted": false, "mutedUntil": null, "lastReadSeq": 1180,
      "lastMessage": { "id": "…", "seq": 1182, "preview": "Gate code changes tonight.", "senderName": "Auswide Admin", "mine": false, "createdAt": "…" }
    }
  ]
}
```

`GET /api/messaging/conversations/{id}` → the same fields (without
`lastMessage`) plus `canPost`, `canRequestAck` (admins in announcements) and
`memberCount`.

`POST /api/messaging/conversations` — start one. Staff may only use `DIRECT`:

```json
{ "kind": "DIRECT", "with": { "type": "ADMIN", "id": "<adminUserId>" } }
{ "kind": "GROUP", "title": "Night supervisors", "members": [{ "type": "GUARD", "id": "…" }] }
{ "kind": "SITE", "siteId": "…" }
{ "kind": "ANNOUNCEMENT", "title": "Site notices", "siteId": null }
```

`201 {"id", "created": true}`, or `200 {"id", "created": false}` when the direct
conversation or site channel already exists.

`GET /api/messaging/contacts` → who you can start a direct conversation with:
`{ staffDirectMessages, people: [{ type, id, name, note }], sites }` (sites for
admins only).

`PATCH /api/messaging/conversations/{id}` — `{ "mutedUntil": "<ISO>" | null }`
to mute or unmute push notifications; `{ "leave": true }` to leave a group;
admins: `{ "title": "…" }`.

### Messages

`GET /api/messaging/conversations/{id}/messages?before=&after=&limit=&changedSince=`

```json
{
  "messages": [
    {
      "id": "cmx…", "seq": 1182, "conversationId": "cmx…", "clientId": "3f8c…",
      "sender": { "type": "ADMIN", "id": "…", "name": "Auswide Admin" },
      "mine": false, "body": "Gate code changes tonight.", "deleted": false,
      "createdAt": "…", "editedAt": null, "deletedAt": null,
      "replyTo": null,
      "attachments": [{ "id": "…", "name": "gate.jpg", "mime": "image/jpeg", "size": 183224, "url": "/api/messaging/attachments/…" }],
      "requiresAck": false, "ackCount": 0
    }
  ],
  "changed": [], "hasMore": false, "oldestSeq": 1182, "newestSeq": 1182, "serverTime": "2026-12-03T09:12:05.120Z"
}
```

Bodies are plain text (up to 4000 characters). Render them as text, never as
HTML or Markdown. A deleted message keeps its place with `deleted: true`,
an empty `body` and no attachments: show "Message deleted". For staff, an
announcement that asks for acknowledgement also has `acknowledgedAt` (`null`
until they acknowledge).

`POST /api/messaging/conversations/{id}/messages`

```json
{ "clientId": "3f8c2a4e-6b1d-4c55-9a0e-2f4d1c7b8a90", "body": "On site, all quiet.", "replyToId": null, "attachmentIds": [], "requiresAck": false }
```

`201 {"message": Message, "duplicate": false}`; a resend of the same `clientId`
is `200` with `"duplicate": true`. Send a `body`, attachments, or both. Only
admins in announcement channels can set `requiresAck`.

`POST /api/messaging/conversations/{id}/read` with `{"seq": 1182}` (or `{}` for
everything) → `{ lastReadSeq, unread }`. The marker never moves backwards, so
devices can't race each other. Sending a message marks the conversation read
up to it.

`PATCH /api/messaging/messages/{id}` with `{"body": "…"}` — edit your own
message within 15 minutes of sending.

`DELETE /api/messaging/messages/{id}` — delete your own message (admins can
remove any message). Returns the message as now shown.

`POST /api/messaging/messages/{id}/ack` — staff acknowledge an announcement →
`{ acknowledgedAt }`. Repeating it is harmless.

`GET /api/messaging/messages/{id}/acks` — admins: `{ total, acknowledged, people: [{ guardId, name, acknowledgedAt }] }`.

`GET /api/messaging/unread` → `{ unread }`: the total for a badge.

### Attachments

Upload first, then send the message with the ids:

`POST /api/messaging/attachments` as `multipart/form-data` with a `file` field
(or JSON `{ "name", "dataUrl" }`) → `201 { id, name, mime, size, url }`.
JPEG, PNG, WebP, GIF and PDF up to 5 MB. The type is checked from the file's
bytes, so a renamed file of another type is refused (`400`). Up to 5 per
message. Uploads that aren't sent within a day are deleted.

`GET /api/messaging/attachments/{id}` returns the file (with the bearer
header) to members of the conversation it was sent in, and to the uploader
before it's sent. Everyone else gets `404`.

## Real-time updates (SSE)

`GET /api/messaging/stream` (with the bearer header and
`Accept: text/event-stream`) is a Server-Sent Events stream of the caller's
messages:

```
retry: 5000
event: ready
data: {"cursor":1181,"heartbeatMs":25000}

id: 1182
event: message
data: { …Message… }

id: 1182
event: message.updated
data: { …Message, edited or deleted… }

: ping 2026-12-03T09:12:30.000Z

event: reconnect
data: {"cursor":1182}
```

- Each event `id` is a message `seq`. Reconnect with `Last-Event-ID: <seq>` (or `?after=<seq>`) to resume without gaps; without either the stream starts from now.
- A comment line (`: ping`) arrives every 25 seconds. If nothing (not even a ping) arrives for about 60 seconds, reconnect.
- Streams end after 5 minutes with `event: reconnect`, or `event: error` if the token was revoked or the person deactivated (then sign in again). Reconnect after the `retry` delay.
- Browsers' `EventSource` can't send headers; native SSE clients (OkHttp EventSource, LDSwiftEventSource and similar) can.

The stream is a convenience while the app is in the foreground. Background
delivery is push notifications. If the stream can't connect, poll
`GET …/messages?after=<newestSeq>` and `GET /api/messaging/conversations`
every 15 seconds.

**Hosting note:** the stream polls Postgres every 2 seconds per open
connection and needs a long-running Node server (`next start`, Docker). On
serverless hosts (Vercel functions) responses are cut off at the function
time limit, so expect frequent reconnects or use polling.

## Push notifications

Pushes go through Firebase Cloud Messaging HTTP v1 for both Android and iOS
(iOS through FCM's APNs bridge: upload the APNs auth key to the Firebase
project and use the FCM SDK's registration token, not the raw APNs token).

Register after sign-in and whenever FCM gives the app a new token:

`POST /api/mobile/v1/devices`

```json
{ "token": "<FCM registration token>", "platform": "IOS", "appVersion": "1.4.0" }
```

`201 { device }`. A token registered to someone else (a shared phone) moves to
the caller. `DELETE /api/mobile/v1/devices` with `{"token": "…"}` stops pushes
to it (also done by logout when `deviceToken` is sent). Tokens FCM reports as
unregistered are deleted automatically.

A new message is pushed to every member who hasn't read it and hasn't muted
the conversation, except the sender:

```json
{
  "notification": { "title": "Auswide Admin", "body": "Gate code changes tonight." },
  "data": { "type": "message", "conversationId": "cmx…", "messageId": "cmx…", "seq": "1182" },
  "apns": { "payload": { "aps": { "sound": "default", "thread-id": "<conversationId>" } } },
  "android": { "priority": "HIGH", "notification": { "tag": "<conversationId>" } }
}
```

Group, site and announcement titles read "Sender in Conversation";
announcements needing acknowledgement read "Conversation: please acknowledge".
On tap, open `data.conversationId`.

Server configuration: `FCM_PROJECT_ID` and `FCM_SERVICE_ACCOUNT_JSON` (the
service account key JSON on one line, with the Firebase Cloud Messaging API
enabled). Without them pushes are only logged (`[push] -> …`).

## Rate limits

| What | Limit |
| --- | --- |
| Sign-in codes | 5 per number per hour; 10 requests per IP per hour |
| Code verification | 20 per IP per 15 minutes; 5 wrong tries per code |
| Sending messages | 30 per person per minute |
| Attachment uploads | 30 per person per 10 minutes |

Limits other than the per-number code limit are kept per server instance.
