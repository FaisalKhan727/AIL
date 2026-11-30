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
| Medium | In-memory rate limiter; per-IP key can be spoofed. Move counters to Postgres or Redis. | 6 |
| Medium | `Shift` and `SmsLog` have no `companyId`; tenancy relies on joins. Add the column and composite keys. | 2 |
| Medium | Xero refresh-token rotation has no lock. | 5 |
| Medium | Unbounded list endpoints (employees, licences, analytics) and short polling intervals; needs cursor pagination and SSE. | 2 / 6 |
| Low | Uploaded documents stored in Postgres and MIME trusted from the client. | 3 |
| Low | No MFA, no audit log table, no route-level tenancy tests in CI. | 6 |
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
