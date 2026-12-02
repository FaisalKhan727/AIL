# Vigilo product audit and Phase 1 report

Audit date 29–30 Nov 2026, against Deputy, Connecteam, Humanforce, Tanda,
Homebase and When I Work (and security-specific tools for the security
modules). Scores are out of 10. "Before" is the audit of branch commit
784a951; "after" is this branch after Phase 1. Scores only move where the
module itself changed; most functional gaps are scheduled for later phases.

## Scores

| Module | Before | After | What moved it / what still holds it back |
|---|---|---|---|
| Overview (dashboard) | 4 | 7 | Now live staffing, action centre, weekly labour cost vs billings, margins, overtime, compliance; widgets configurable. Needs drill-down charts and budgets (Phase 4). |
| Scheduling / rosters | 4 | 4.5 | Data-loss and reassignment bugs fixed. Still no drag-and-drop, open shifts, swaps, availability, conflict engine (Phase 2). |
| Live operations | — | 6 | New: on duty, missed clock-ins, unfilled shifts, coverage per location, call/assign actions. No map or geofence yet (needs location coordinates, Phase 3). |
| Employees | 5 | 6 | Bulk import (Excel/CSV, preview, update by mobile), case-insensitive and full-name search. Still missing availability, emergency contacts, documents, leave (Phase 2). |
| Timesheets | 6 | 6.5 | Short-break and allowance handling. Bulk approve still ignores flags; no break tracking in the app (Phase 3). |
| Payroll | 7 | 7.5 | Allowances, short-break penalty, owner-only finalise. No effective-dated award versions or compliance sign-off yet (Phase 3). |
| Compliance (licences) | 7.5 | 7.5 | Unchanged. Site-specific licence requirements still missing. |
| Training | 6 | 7.5 | Built-in library of 11 courses with quizzes, mandatory ones auto-assigned and renewed; company courses; staff compliance view. |
| Subcontractors | 5 | 7 | VIC and QLD labour hire licences checked against the official registers (live-tested), weekly re-check, SA/ACT recorded checks, ABN check. |
| Alarms / incidents / patrols | 7.5 / 6 / 6 | unchanged | Security module; UTC "today" bug in patrols remains (Phase 5). |
| Invoicing | 6.5 | 6.5 | Not yet a compliant tax invoice (supplier ABN/address), not emailed (Phase 4). |
| Reports (analytics) | 5 | 5 | Uses scheduled not worked hours; no cost/margin reports yet (Phase 4). |
| Billing (subscription) | 2 | 2 | Placeholder: no payment provider or plan limits (Phase 6). |
| Settings / admin | 3.5 | 6 | Key allow-list, owner-only sensitive settings, admin role change / disable / password reset. Company profile (ABN, logo) still missing. |
| Shell and design system | 4 | 8 | Grouped collapsible navigation, global search, shortcuts, light/dark, consistent tokens and type scale, loading/error/empty states. |
| Security and architecture | — | see below | |

## Phase 1: what was done

**Design system.** Tokens for the specified palette (background #F7F8FA,
surface #FFFFFF, text #171717, secondary #667085, border #E4E7EC, accent
#2457D6, success #15803D, warning #B45309, error #DC2626) with a matching
dark theme; Geist with Geist Mono for figures; type scale 24/18/14/13/12;
36 px controls, 6–8 px radii, 44 px table rows, 1 px borders instead of
shadows; sentence-case status badges with 4 px corners; joined stat strips
instead of a card per number. Hard-coded colours across 28 files replaced
by tokens so dark mode works everywhere.

**Shell.** Sidebar groups Workspace / Management / Security / Business /
Administration (224 px, collapsible to 64 px with tooltips, remembered per
browser); top bar with ⌘K search across employees, locations, clients,
invoices, pages and actions; shortcuts (G then a letter, `/`, `?`, `[`);
theme switch; account menu; mobile bottom bar with a grouped menu; skip
link. New Live operations and Help pages (setup checklist computed from
real records, guides, support form stored in the database).

**Security fixes from the audit.**
- Settings endpoint only writes known keys; timezone and compliance
  blocking are owner-only (a manager could previously overwrite pay rules
  through it).
- Admin sessions are re-checked against the database: disabling, role
  changes and password resets end existing sessions; 7-day maximum.
- Owner-only: accounting settings, Xero connection, finalising pay runs,
  admin management.
- Paid, invoiced or worked shifts can't be edited or deleted, and rosters
  containing them can't be deleted (previously a cascade deleted paid work).
- Reassigning a shift resets its confirmation so the new employee is asked.
- Case-insensitive search; no internal error text returned to clients;
  constant-time cron secret checks; training sync throttled on read paths.

**Features delivered alongside** (requested during the phase): employee bulk
import, mandatory training library, labour hire licence checks, allowances
and the less-than-8-hours-between-shifts penalty.

## Evidence

- Unit tests: 174 passing (`npm test`), including pay rules against the
  Fair Work pay guide, staff import validation, labour hire register
  parsing and ABN checksums.
- End-to-end (Playwright, production build): staff and training (22
  checks) and allowances and payroll (20 checks) pass on a fresh database.
- Visual sweep: all 22 console pages at 1440 px (light), 820 px (dark)
  and 390 px (light): no horizontal overflow and no console errors.
- Labour hire checks run against the live VIC and QLD registers: active,
  expired, suspended, cancelled and unknown licences all classified
  correctly.

## Known open findings (carried into later phases)

| Severity | Finding | Phase |
|---|---|---|
| Medium | In-memory rate limiter; per-IP key can be spoofed. Move counters to Postgres or Redis. | 6 — done: Postgres counters, trusted-proxy IP only, per-account keys (lib/rate-limit.ts) |
| Medium | `Shift` and `SmsLog` have no `companyId`; tenancy relies on joins. Add the column and composite keys. | 2 |
| Medium | Xero refresh-token rotation has no lock. | 5 |
| Medium | Unbounded list endpoints (employees, licences, analytics) and short polling intervals; needs cursor pagination and SSE. | 2 / 6 |
| Low | Uploaded documents stored in Postgres and MIME trusted from the client. | 3 |
| Low | No MFA, no audit log table, no route-level tenancy tests in CI. | 6 — done: TOTP MFA + require_mfa, append-only AuditEvent, tests/integration in CI |
| Low | Several "today" calculations use UTC (patrols, invoicing defaults). | 5 |

## Roadmap

1. **Phase 2 – scheduling and people.** Schedule grid rebuilt (day / week /
   fortnight / month, employee and location views, sticky headers,
   drag-and-drop and resize, copy/paste, bulk edit, undo/redo, density),
   open shifts and claims with single-accept locking, swaps, availability
   and leave, a server-side conflict engine (overlap, rest gap, weekly hours,
   licence and site requirements) used by create, edit, copy and publish,
   live labour cost while rostering, templates, change history, Excel/PDF
   export. Employee profile: availability, emergency contacts, documents,
   locations, history.
2. **Phase 3 – attendance and compliance.** Location coordinates and
   geofences, QR and kiosk clock-in, breaks, offline queue in the PWA,
   adjustment requests with original records kept, effective-dated award
   rule sets with reviewer sign-off.
3. **Phase 4 – intelligence and finance.** Constraint-based roster
   recommendations (deterministic scoring with hard and soft constraints;
   OR-Tools CP-SAT evaluated as a worker), replacement flow for cancelled
   shifts with ranked candidates and approval, budgets and profitability
   reports, compliant tax invoices.
4. **Phase 5 – industry and clients.** Security module separation, map in
   Live operations, client portal, supervisor inspections and service
   reports.
5. **Phase 6 – commercial SaaS.** Self-serve organisation sign-up and
   onboarding, subscription billing (Stripe) with plan limits and trials,
   module toggles, branding, MFA, audit log, background job queue,
   versioned public API, monitoring, load tests at 100 / 1,000 / 10,000
   employees.

## Phase 2 report: scheduling and people

| Module | After Phase 1 | After Phase 2 | Notes |
|---|---|---|---|
| Scheduling | 4.5 | 8 | New grid, day timeline, patterns, conflict engine, open shifts, history, live cost. |
| Employees | 6 | 7 | Availability, leave, emergency contacts and hour limits in the model; availability on the profile. |
| Staff app | 5 | 7 | Pick up open shifts, swaps, availability, leave. |
| Subcontractors | 7 | 8.5 | Portal for allocated shifts, own-employee assignment and timesheets. |

**Delivered**
- Conflict engine (`lib/scheduling/conflicts.ts`) used by create, edit, publish, portal and claims: double-booking across rosters, approved/pending leave, availability (local time, overnight windows), rest gap, weekly overtime and personal limits, licences and location licence requirements. Publishing refuses unresolved blocks.
- Shift patterns per location, edited from Clients (presets for 24/7 and overnight work); "Fill from patterns" creates open shifts for a roster, only what's missing, daylight-saving safe.
- Schedule board: week/fortnight grid by employee or location with an Open shifts row; day timeline with drag to move and resize (15-minute snap); drag between people and days (Alt copies); multi-select bulk assign/copy/delete; copy and paste; undo/redo; context menus; density; leave and unavailability shading; per-shift conflicts, cost, confirmation and lock state; totals for hours, award-rate labour cost with super, billable revenue and margin; side panel with ranked candidates and history; Excel export and print; virtualised rows.
- Employee self-service: open-shift claims (race-safe single conditional update; optional manager approval), offers to eligible staff, swaps with colleague acceptance and manager approval, weekly and one-off availability, leave requests; Requests page for managers.
- Subcontractor portal: allocate shifts to a subcontractor; their users sign in, see allocated shifts and their own employees' shifts, assign only their own employees (conflict-checked), and check timesheets; sessions re-checked against the database.
- Change history for every shift change; Shift carries companyId (backfilled) and indexes for date-range queries.

**Evidence**: 226 unit tests; browser suites on a production build: schedule grid 10/10, shift patterns 7/7, employee self-service 37/37 (including two employees claiming the same shift at once: exactly one succeeds), subcontractor portal 12/12 (including access-control checks).

**Not yet done (moved to later phases)**: AI-assisted roster recommendations and automatic replacement flow (Phase 4; the ranked candidates endpoint is the base), geofenced and QR clock-in, offline app (Phase 3), load testing with 1,000 and 10,000 employees (Phase 6).

## Phase 3 report: attendance and compliance

| Module | After Phase 2 | After Phase 3 | Notes |
|---|---|---|---|
| Attendance / staff app | 7 | 8.5 | Geofenced GPS clock-in, QR and kiosk, breaks, offline queue, time corrections. |
| Timesheets | 6.5 | 8 | Clock method, distance, off-site and offline flags, recorded breaks, scheduled vs worked variance, full audit trail, flag-aware bulk approval. |
| Payroll (compliance) | 7.5 | 8.5 | Effective-dated rule versions with owner approval, minimum engagement, state and part-day public holidays. |
| Live operations | 6 | 7 | Attendance alerts texted once per problem and listed. |
| Invoicing | 6.5 | 8 | Static guarding invoices with penalty bill rates, compliant tax invoice, template editor, print/PDF. |
| Quotes | — | 7.5 | New: send, client accepts or declines online, convert to client and bill rates. |

**Delivered**
- Locations: coordinates, radius, state; Settings: location check off / flag / block, late grace, alert numbers, home state.
- Staff app: GPS clock-in and out checked against the radius (refused in block mode, flagged otherwise), rotating QR codes and a kiosk page per location, breaks, offline actions queued and replayed idempotently, "Fix my times" requests.
- Requests → Time corrections: original clock record, current timesheet and requested times side by side; approval writes worked times and never edits the clock record; refused once paid or invoiced.
- Attendance job (`/api/cron/attendance`, every 5 minutes): missed and late clock-ins, missing clock-outs, early finishes, off-site clock-ins, each texted once (unique per shift and kind).
- Pay rules are versions with an effective date. Drafts need an owner's approval (a different owner when there is more than one); each shift is paid under the version in force on its date; versions used by finalised pay runs can't be retired or back-dated over.
- Minimum engagement top-ups for casual and part-time staff.
- Official 2026–27 public holidays for every state and territory from each government's published list (sources in `lib/holidays-au.ts`), applied per location state, with part-day holidays (SA/NT Christmas Eve and New Year's Eve from 7pm, QLD Christmas Eve from 6pm). Regional, local and bank holidays are left for each company to add.
- Invoicing and quotes (requested during the phase): Saturday / Sunday / public holiday / night bill rates per location, per-shift or weekly-summary lines, bulk generation, tax invoice requiring legal name and valid ABN, company profile and payment details, template editor with logo, colours, columns and wording, A4 print views, client links, quotes with online accept/decline (rate-limited), conversion to client and bill rates.

**Evidence**: 314 unit tests. Browser suites on a production build: attendance 37/37, invoicing and quotes 37/37, employee self-service 37/37, schedule grid, shift patterns and subcontractor portal suites all passing.

**Open items**
- Email delivery needs a provider (`RESEND_API_KEY`, `EMAIL_FROM`); until then sends are logged with a copyable client link. `PUBLIC_BASE_URL` must be the production domain.
- A five-minute schedule for the attendance job needs a paid Vercel plan or an external scheduler.
- Offline use after a full reload only covers pages visited online; the camera scanner hasn't been tried on a real phone.
- Holiday lists need adding each year from the official sources (2028 onwards).

## Phase 4 report: intelligence and finance

| Module | After Phase 3 | After Phase 4 | Notes |
|---|---|---|---|
| Scheduling | 8 | 9 | Suggested staff for open shifts with reasons; cover flow for dropped shifts. |
| Requests | 7.5 | 8.5 | Cover needed: ranked replacements, assign or offer. |
| Reports | 5 | 8 | Profitability by client, location, employee and week; estimated vs actual; Excel export. |
| Budgets | — | 7.5 | New: monthly/weekly budgets per company, client and location, forecast status, action-centre alert. |
| Overview | 7 | 7.5 | Labour cost and revenue come from the same engine as Reports and Payroll. |

**Delivered**
- Roster suggestions (`lib/scheduling/recommend.ts`): deterministic and explainable. Hard constraints are the conflict engine's blocks plus stated unavailability, personal hour limits, pending leave and licence problems. Soft constraints score overtime, fair spread of hours, experience at the location and pay rate. Most-constrained shifts first; each suggestion counts against later ones; branch and bound over an upper-bound score keeps it exact and fast (1,000 employees × 300 open shifts in about 0.5 s). Applying re-checks every assignment against the live roster.
- Cover flow (`lib/server/replacement.ts`): release a shift someone can't work, or an employee declines one; it opens, records who and why, and ranks replacements (excluding that person). Assign directly (published and texted) or offer to the top few. Optional automatic offers on decline, with a text to managers.
- Profitability engine (`lib/server/profitability.ts`): award-engine labour cost per pay-rule version with super and allowances, billable revenue with penalty bill rates, state and part-day holidays; estimated (rostered) vs approved (worked) hours; invoiced and paid actuals; unrated locations and employees without a pay rate listed.
- Budgets with copy-forward and budget vs actual vs forecast.
- Compliant tax invoices were delivered in Phase 3.

**Evidence**: 340 unit tests (including a 1,000 × 300 recommender scale test). Browser suites on a production build: reports 31/31, cover 27/27, attendance 37/37, invoicing 37/37, self-service 37/37; schedule grid, patterns and portal suites passing.

**Decisions and open items**
- OR-Tools CP-SAT was evaluated and not adopted: the greedy, most-constrained-first search with exact per-shift scoring meets the hard constraints and runs in under a second. A solver would only add value for whole-week optimisation (e.g. minimising total overtime across all shifts) and can be added as a background worker later.
- Overview figures shift slightly: revenue now includes penalty bill rates, unapproved shifts use rostered times, no-show shifts are excluded.
- Subcontracted shifts have no cost source yet (shown under "no pay rate"). Profitability at 10,000 shifts/month is batched but not yet load-tested (Phase 6 load tests).

## Phase 5 report: industry and clients

| Module | After Phase 4 | After Phase 5 | Notes |
|---|---|---|---|
| Live operations | 7 | 8.5 | Map of coverage, clock-in positions, patrols and alarms. |
| Client portal | — | 8 | New: coverage, roster, attendance, incidents, patrols/alarms, invoices/quotes, service reports, requests. |
| Inspections | — | 8 | New: supervisor checklists on the phone (offline), scoring, photos, follow-ups, alerts. |
| Service reports | — | 8 | New: client reports from recorded data, A4 print, issued snapshots with a link. |
| Messaging | — | 8 | New (requested during the phase): chat, site channels, acknowledged announcements, push, offline send. |
| Mobile API | — | 7.5 | New: bearer sign-in for native apps across the staff API; docs and OpenAPI. |
| Platform | — | — | Security operations as a switchable module; local-date fixes; Xero refresh lock. |

**Delivered**
- Live map (Leaflet; tile server configurable): locations coloured by coverage with geofence, clock-in positions, patrol last checkpoint, open alarms. Positions come from clock-ins and scans only.
- Security operations module (owner switch): alarm response, patrols and vehicles hidden from every menu, the staff app and the dashboard, and refused by their APIs when off.
- Client portal at /client with its own users (ClientUser), 30-day sessions re-checked against the database, everything scoped by company and client; guard names hidden unless the company allows them; client requests answered from the console.
- Supervisor inspections (Guard.isSupervisor): checklists with critical items, PASS / ATTENTION / FAIL scoring, photos, follow-up actions, offline submission replayed once, FAIL texts managers; console list, detail, follow-ups and checklist editor.
- Service reports per client and period from recorded data (hours, on-time starts, unfilled shifts, incidents, alarm and patrol SLAs, inspections); A4 print with company branding; issued reports frozen behind /r/<token> and listed in the client portal.
- Messaging: direct, group, site channels and announcements with acknowledgements; read state; attachments checked by content; SSE with polling fallback; push via FCM (iOS through APNs) with a logging fallback; staff-to-staff messages off by default.
- Mobile API: phone + code sign-in issuing 90-day bearer tokens (hashed, revocable, revoked on deactivation), accepted by every staff endpoint; docs/mobile-api.md and docs/openapi-mobile.json.
- Fixes: "today" used the UTC date (wrong until 10–11am in Australia) in patrol work, timesheet and payroll defaults, payment dates and imports; concurrent Xero refreshes could spend the single-use token (now serialised with an advisory lock); licence documents were readable by any signed-in non-staff session (now only the owner employee or an admin); printed invoices and quotes lost their letterhead.

**Evidence**: 406 unit tests. Browser suites on a production build: inspections 54/54, client portal 75/75, messaging 90/90, live map and modules 13/13, plus earlier suites (cover, attendance, invoicing, self-service, reports) passing after the merges.

**Open items**
- Real-time messaging needs a long-running server; on serverless hosting it falls back to 15-second polling.
- Push needs Firebase credentials (FCM_PROJECT_ID, FCM_SERVICE_ACCOUNT_JSON); email needs Resend. No manager sign-in for native apps yet.
- Map tiles: OpenStreetMap's public servers aren't meant for commercial volume; set NEXT_PUBLIC_MAP_TILE_URL to a paid provider for production.
- Rate limits are per server instance (fixed in Phase 6: shared Postgres counters).

## Phase 6 report: commercial SaaS

| Area | Before | After | Notes |
|---|---|---|---|
| Sign-up and onboarding | — | 8 | Self-serve sign-up with ABN check, email verification, bot limits; welcome checklist from real records. |
| Billing (subscription) | 2 | 8 | Stripe Checkout, customer portal, signed idempotent webhooks, seat sync, plan limits, read-only grace. Prices from Stripe. |
| Security | — | 8.5 | TOTP two-step sign-in with recovery codes and a company-wide requirement; append-only audit log; Postgres rate limits keyed by trusted IP and account. |
| Integrations | — | 8 | Public API v1 with scoped keys, cursor pagination, signed webhooks with retries and SSRF guard; docs and OpenAPI. |
| Scale and operations | — | 7.5 | Load-tested at 100 / 1,000 / 10,000 employees; Postgres job queue; JSON logs, Sentry, health checks; operations guide. |
| CI | — | 8 | GitHub Actions: typecheck, lint, unit tests, tenancy tests on a throwaway schema, build. |

**Load test summary** (p95, 4-core VM; details in docs/LOAD_TEST.md): every interactive endpoint under 800 ms at 1,000 employees (dashboard 0.20 s, schedule week 0.30 s, timesheets 0.20 s, profitability 0.42 s, suggestions 0.51 s, cover 0.31 s). At 10,000 most pages are under 2.5 s; schedule week 3.1 s, cover 2.6 s, suggestions 2.9 s, profitability 4.5 s and pay run build 10.4 s are over target. Fixed on the way: timesheets and pay run build failed outright at 10,000 (query parameter limit, transaction timeout), and the attendance alert job only read the first 5,000 shifts across all companies.

**Evidence**: 487 unit tests, 28 tenancy integration tests. Browser suites on a production build: sign-up and billing 47/47 (with test Stripe settings), platform 48/48, self-service 37/37, attendance 37/37, invoicing 37/37, reports 31/31, cover 27/27, client portal 75/75, messaging 90/90, inspections 54/54, live map 13/13, schedule grid, patterns and subcontractor portal suites passing.

**Before launch (configuration, not code)**: Stripe keys and price IDs; real plan limits and feature split (placeholders in lib/plans.ts); TERMS_URL and PRIVACY_URL; email provider (Resend); FCM credentials for push; a paid map tile provider; TRUST_PROXY settings when not on Vercel; CRON_SECRET; a long-running server (or the worker script) for instant messaging and prompt background jobs.

**Open items**
- At 10,000 employees: profitability and pay run build need caching or a background job; the schedule grid needs a location/region filter (one roster week is 45,000 shifts, 17.6 MB); the timesheet period response is large; the compliance page doesn't page licences yet.
- Webhooks don't yet fire for shift moves, copies, publish, claims, swaps and the subcontractor portal; browser-generated exports aren't audited; enabling MFA doesn't end other sessions; no manager sign-in for native apps.
- Checkout and the customer portal have not been run against live Stripe.

## Phase 7 report: employee record and HR

Asked for: "for the employee section we should be able to see their license
details, there should be a section of HR."

**Employee record.** The profile is now a tabbed record: Overview (contact,
emergency contacts, employment summary, compliance, hours this pay period,
upcoming shifts), Licences (every credential with type, number, state,
issue/expiry, verification by whom, when and how, the photo/scan viewer,
full event history, add/edit, VIC register re-check; the legacy licence on
the employee record when nothing is in the registry), Training, Availability
and leave, Schedule, Timesheets and pay, HR, Documents, Devices, Activity
(audit trail for the person, shift changes, SMS log). The Employees list has
compliance, soonest licence expiry, employment type, expiring document and
incomplete onboarding columns and filters, and CSV export.

**HR** (`// ---- HR` block in the schema, migration `20261205100000_hr`):
employment details (dates, position, award classification as free text with a
note to check the award, standard hours, probation, reporting manager, work
locations), personal details, emergency contacts as a list (the single legacy
contact is copied across losslessly; the old columns are kept), onboarding
paperwork dates (TFN declaration, super choice, bank details, FWIS, CEIS for
casuals, contract, police check, right to work) with visa expiry. No TFN or
bank account numbers are stored. Employee documents (PDF/JPEG/PNG/WebP up to
10 MB, type decided by magic bytes, bytes kept apart from metadata), shared
with the employee and acknowledged once in the staff app by typed name.
Onboarding/offboarding checklists from per-company templates, started
automatically on hire and deactivation, with items Vigilo can see ticked
automatically. Conduct notes (notes, commendations, warnings with level and
an attached letter). Leave balances as a clearly labelled estimate (opening
balance, optional accrual from approved hours at NES rates, casuals none).
Daily visa and document expiry reminders by SMS through the job queue,
surfaced on Compliance and in the dashboard action centre.

**Access.** Setting `hr_access`: by default owners and managers; owners can
restrict HR (HR and Documents tabs, notes, personal details, balances) to
selected admins, and owners always keep access. Emergency contacts stay
visible to every admin. Every HR write and every open of an HR document is
in the audit log (`hr.*`).

**Gaps.** Leave accrual ignores award-specific entitlements, leave loading,
public holidays inside leave and long service leave; balances are not synced
from payroll. Documents can't be replaced in place (upload a new version).
Word documents are not accepted (no safe magic-byte check for .docx).
Reminder texts to managers go to phone numbers, not to admin accounts.

## Phase 7 report: field operations (competitor gaps)

Gap analysis against Deputy, Connecteam, Humanforce, Tanda, When I Work, Homebase, TrackTik, Silvertrac, QR-Patrol, Guardhouse, Belfry and Trackforce in docs/COMPETITOR_GAPS.md. Patrol checkpoints/tours and the HR employee profile are separate workstreams.

| Module | Before | After | Notes |
|---|---|---|---|
| Lone worker safety | — | 7.5 | Welfare check-ins per location, reminder then escalation via the job queue, panic button with incident and acknowledgement, safety board on Live operations. Man-down needs the native apps. |
| Occurrence book (DAR) | — | 8 | Timestamped entries with photos, handover notes for the next guard, review, client portal activity log, service report section. |
| Visitors and keys | — | 7.5 | Visitor sign-in/out, roll-call, key/card/radio register with single-issue locking and overdue returns, optional client visitor log. |
| Post orders | — | 8 | Versioned site instructions, safe markdown, acknowledgement required before clock-in (minor corrections don't reset it). |
| Custom forms | Partial (fixed inspection checklists) | 8 | Builder with 12 field types incl. photo, drawn signature and location; offline submission with op ids; search, CSV export, notify, service report section. Professional and Enterprise plans. |

**Evidence**: 511 unit tests (24 new), 39 integration tests (tenancy for every new endpoint, plus welfare escalation timing, panic dedupe/ack, post-order gating, key locking, offline form replay against the database). Browser suite scripts/e2e-field-ops.mjs 75/75 on a production build (phone viewport guard, client portal, console); client portal 75/75, inspections 54/54, live map 13/13 after the change.

**Open items**
- `/api/cron/safety` must run every minute (vercel.json has it); on a long-running host schedule it like the other cron routes.
- Push to console users needs the native manager app (no manager sign-in for native apps yet); until then escalations rely on texts to the safety contacts.
- A missed welfare check escalates once; there is no repeat escalation while it stays unanswered.
- Continuous GPS tracking, kudos, knowledge base and hiring are deferred (see the gap analysis).

## Phase 8 report: client timesheets (client portal)

Product owner's request: a client portal where clients only see the number of guards working on their sites, their licences, and can approve timesheets and ask for hours to be adjusted. The existing portal was extended rather than replaced.

| Module | Before | After | Notes |
|---|---|---|---|
| Client portal | 8 | 8.5 | Owner chooses the sections clients see (`client_portal_sections`, preset "Guards, licences and timesheets only", optional per-client list on Portal access); hidden sections drop out of the nav and their APIs answer 404. New Guards on site and Licences pages. |
| Client timesheet approval | — | 7.5 | Weekly worked shifts with rostered/actual times; approve one or all with a typed name (`ClientShiftApproval`), auto-approval N days after the week ends (company timezone), approval reset when worked times change. |
| Client hours queries | — | 7.5 | Client proposes start/finish/break with a reason (`ClientHoursQuery`); managers texted; console Requests → Client queries and the client's Hours queries dialog show the clock record, timesheet and proposal; accept, accept for billing only, or decline with a note; client emailed. |
| Invoicing | — | +0.5 | `invoice_requires_client_approval` holds unapproved shifts back and the builder says how many; open queries always hold a shift. |

**Rules.** Licence numbers only with `client_portal_show_licence_numbers` (off by default); documents, photos, notes and the verifier's name are never shared; driver's licences, police checks and rejected credentials aren't listed. Guard names follow `client_portal_show_names` (otherwise "Guard 1/2/…"). Client approval is separate from the company's own timesheet approval (`tsStatus`) and from payroll. Accepting a query writes the proposed times and approves the timesheet at them; it is refused once the shift is in a pay run (then "accept for billing only": pay stays, the invoice bills the client's hours) or invoiced (decline and adjust the invoice). Every client approval, query, withdrawal, decision, reset and auto-approval is in the audit log (`client_timesheet.*`).

**Evidence**: 628 unit tests (28 new: section visibility, licence exposure, approval state machine incl. reset and auto-approval timing across timezones, acceptance locks, invoice filter); 75 integration tests (13 new plus tenancy for every new client and console endpoint). Browser suite scripts/e2e-client-timesheets.mjs 60/60 on a production build (preset, 404s, guards-on-site counts, licence numbers, approve one and all, query → text → accept → re-approve, invoiced refusal, invoice filter, auto-approval via the cron, cross-client and cross-company, 390px); client portal 75/75, invoicing 37/37, self-service 37/37 after the change.

**Open items**
- `/api/cron/client-timesheets` runs hourly (vercel.json); on a long-running host schedule it like the other cron routes.
- A query on an already invoiced shift can only be declined; credit notes are manual.
- The console Timesheets page doesn't show the client's approval yet (it's on the client's Hours queries dialog, the invoice builder and the public API).
- A deleted client leaves its per-client sections setting behind (harmless).
