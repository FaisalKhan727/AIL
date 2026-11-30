# Competitor gap analysis (Phase 7)

The product owner asked for "the functionality of other similar platforms".
This compares Vigilo with two groups of products:

- **Workforce management:** Deputy, Connecteam, Humanforce, Tanda, When I Work, Homebase.
- **Security operations:** TrackTik, Silvertrac, QR-Patrol, Guardhouse, Belfry, Trackforce.

Sources: general product knowledge of each vendor's publicly described
feature set (marketing pages, help centres and app-store listings as
remembered). Web access from the build environment was not used, so no
vendor-specific claims beyond "offers a feature of this kind" are made here,
there are no pricing comparisons, and anything listed should be re-checked
against each vendor's current site before it is used in sales material.
"Has it" means the product is generally described as offering that kind of
capability, not that the implementations are equivalent.

Vigilo's current state comes from docs/AUDIT.md (phase 1–6 reports), the
console navigation (components/shell/nav.ts) and the staff app, client
portal and subcontractor portal pages.

## Legend

- **WFM**: the workforce group. **SEC**: the security-operations group.
- **Status**: have / partial / missing / in progress (other workstream).
- **Priority**: P1 (customers ask in demos, blocks deals with security companies), P2 (common, expected soon), P3 (nice to have).

## Comparison

| # | Feature | Who has it | Vigilo status | Priority | This phase |
|---|---|---|---|---|---|
| 1 | Rostering grid, templates, open shifts, swaps, availability, leave | All WFM; TrackTik, Belfry, Trackforce | Have | — | — |
| 2 | Geofenced / QR / kiosk clock-in, offline clock-in | Deputy, Connecteam, Tanda, Humanforce, Homebase; all SEC | Have | — | — |
| 3 | Award interpretation, pay rules, payroll export | Tanda, Deputy, Humanforce (AU); Belfry | Have | — | — |
| 4 | Client invoicing, quotes, profitability | TrackTik, Belfry, Trackforce | Have | — | — |
| 5 | Client portal | TrackTik, Silvertrac, QR-Patrol, Guardhouse, Belfry, Trackforce | Have | — | Extended (activity log, visitor log) |
| 6 | Messaging, announcements with acknowledgement | Connecteam, Deputy, When I Work, Homebase; most SEC | Have | — | — |
| 7 | Incident reporting with photos | All SEC; Connecteam (forms) | Have | — | Panic creates an incident |
| 8 | Supervisor inspections / site audits | TrackTik, Trackforce, Silvertrac | Have | — | — |
| 9 | Training and quizzes | Connecteam, Humanforce, Deputy (basic) | Have | — | — |
| 10 | Mobile patrols, NFC/QR/GPS checkpoints, tour schedules, missed checkpoint alerts | All SEC | Partial | P1 | In progress (other workstream) |
| 11 | Employee profile, HR documents with expiry, onboarding/offboarding checklists, warnings, leave balances | Humanforce, Connecteam, Deputy, Tanda, Homebase; Belfry | Partial | P1 | In progress (other workstream) |
| 12 | **Lone worker welfare check-ins** (timed "are you OK" prompts, escalation on a missed check-in) | TrackTik, Trackforce, QR-Patrol, Guardhouse, Silvertrac; Connecteam (via forms/alerts, partial) | Missing | P1 | **Built** |
| 13 | **Panic / duress button** in the guard app (location, immediate alert, acknowledgement) | TrackTik, Trackforce, QR-Patrol, Guardhouse, Belfry | Missing | P1 | **Built** (web; man-down needs native) |
| 14 | Man-down (no-movement / fall detection) | TrackTik, Trackforce, QR-Patrol (native apps / devices) | Missing | P2 | Deferred: needs native sensors (see below) |
| 15 | **Daily activity reports (DAR) / occurrence book** with timestamped entries and photos | All SEC | Missing | P1 | **Built** |
| 16 | **Shift handover notes** to the next guard at the site | TrackTik, Silvertrac, Guardhouse, Belfry; Deputy (shift notes) | Missing | P1 | **Built** (part of the occurrence book) |
| 17 | **Visitor management** (sign-in/out, on-site list, roll-call) | TrackTik, Trackforce, Guardhouse, QR-Patrol | Missing | P1 | **Built** |
| 18 | **Key, access card and asset register** (issue/return, overdue) | TrackTik, Trackforce, Guardhouse | Missing | P2 | **Built** |
| 19 | **Post orders / site instructions** with acknowledgement and versions | TrackTik, Silvertrac, Belfry, Trackforce, Guardhouse | Missing (announcements with ack only) | P1 | **Built** (gates clock-in) |
| 20 | **Custom forms builder** (checklists, inspections, signatures, photos) | Connecteam, Deputy (forms), Humanforce; TrackTik, Silvertrac, QR-Patrol, Trackforce | Partial (fixed inspection checklists only) | P1 | **Built** |
| 21 | E-signatures on forms | Connecteam, TrackTik, QR-Patrol | Missing | P2 | **Built** (signature field) |
| 22 | Live GPS tracking during the shift (breadcrumbs) | TrackTik, Trackforce, QR-Patrol, Guardhouse, Connecteam | Partial (positions at clock-in/out and scans only, by design) | P2 | Deferred: needs native background location and a privacy decision |
| 23 | Employee recognition / kudos, surveys | Connecteam, Deputy (basic), Homebase | Missing | P3 | Deferred |
| 24 | Knowledge base / document library for staff | Connecteam, Humanforce | Partial (training courses) | P3 | Deferred (post orders cover site-specific instructions) |
| 25 | Hiring / applicant tracking | Homebase, Humanforce, Connecteam, Deputy (partner) | Missing | P3 | Deferred |
| 26 | Tips / wage advances / pay cards | Homebase, Deputy (partner) | Missing | P3 | Not planned (not common in AU security) |
| 27 | Demand forecasting from sales data | Deputy, Humanforce, Tanda | Missing | P3 | Not planned (security demand is contract-based) |
| 28 | Dispatch / alarm response with SOPs | TrackTik, Trackforce, Silvertrac | Have | — | — |
| 29 | Vehicle checks / equipment | TrackTik, Trackforce | Have | — | Forms can add custom vehicle inspections |
| 30 | Automated client reports (daily/weekly) | All SEC | Partial (service reports on demand) | P2 | Service report now includes the activity log and forms |
| 31 | Native mobile apps with push | All | Partial (PWA + mobile API, push via FCM) | P2 | New endpoints documented in the mobile API |

## What was built in this phase

1. **Lone worker safety** (security module): per-location welfare check-in
   interval (and a company default), prompts in the staff app, missed
   check-ins escalate (reminder to the worker, then text and push to managers
   through the job queue), panic button that sends location, alerts
   immediately, creates a linked incident and needs a manager's
   acknowledgement; retried from the phone until it gets through. Safety
   board on Live operations.
2. **Occurrence book / daily activity reports** (security module):
   timestamped entries by category with optional photo, handover notes shown
   to the next guard at the site, supervisor review, client portal view
   (names follow `client_portal_show_names`, off by default for the log), and
   an optional section in service reports.
3. **Visitor and key registers** (security module): visitor sign-in/out, on-site
   list and roll-call, key/card/radio/asset issue and return with overdue
   returns, client portal visitor log (off unless the company turns it on).
4. **Post orders** (all companies): versioned site instructions with safe
   markdown rendering; staff acknowledge before their first clock-in at the
   site and after each new version; acknowledgement status in the console.
5. **Custom forms** (Professional and Enterprise plans): builder with text,
   number, yes/no, choice, date/time, photo, signature and location fields,
   assigned to locations; filled in the staff app (offline with op ids),
   searchable and exportable submissions, notify on submit, optional service
   report section.

## Deferred, and why

- **Man-down / no-movement detection**: a web page can't reliably read motion
  sensors or keep running with the screen locked, so a web man-down alarm
  would give false confidence. It belongs in the native apps (background
  motion + timer, with the same panic endpoint `/api/m/safety/panic` as the
  alarm). Documented in docs/mobile-api.md.
- **Continuous GPS tracking**: the staff app deliberately records location only
  at clock-in/out, scans and panic. Breadcrumb tracking needs native
  background location and a company policy and staff notice decision.
- **Kudos, knowledge base, hiring, tips, demand forecasting**: lower value for
  Australian security companies than the field-operations items above.
