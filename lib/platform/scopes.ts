// API key scopes. No imports, so the console can use the labels too.
export const SCOPES = [
  "employees:read",
  "shifts:read",
  "shifts:write",
  "timesheets:read",
  "sites:read",
  "clients:read",
  "invoices:read",
  "webhooks:manage",
] as const;
export type Scope = (typeof SCOPES)[number];

export const SCOPE_LABELS: Record<Scope, string> = {
  "employees:read": "Read employees",
  "shifts:read": "Read shifts and rosters",
  "shifts:write": "Create and change shifts",
  "timesheets:read": "Read approved timesheets",
  "sites:read": "Read locations",
  "clients:read": "Read clients",
  "invoices:read": "Read invoices",
  "webhooks:manage": "Manage webhook endpoints",
};
