// Status badges shared by the client portal's Guards, Licences and Timesheets pages.
import { Pill, type Tone } from "@/components/ops/kit";
import { APPROVAL_LABEL, type ClientApprovalStatus, type GuardLicenceBadge } from "@/lib/client-timesheets";

export const LICENCE_BADGE: Record<GuardLicenceBadge, { label: string; tone: Tone }> = {
  VERIFIED: { label: "Licence verified", tone: "green" },
  EXPIRING: { label: "Licence expiring soon", tone: "amber" },
  EXPIRED: { label: "Licence expired", tone: "red" },
  UNVERIFIED: { label: "Licence not yet verified", tone: "amber" },
  NONE: { label: "No licence on file", tone: "red" },
};

export function LicenceBadge({ badge }: { badge: GuardLicenceBadge }) {
  const b = LICENCE_BADGE[badge];
  return <Pill tone={b.tone}>{b.label}</Pill>;
}

const APPROVAL_TONE: Record<ClientApprovalStatus, Tone> = { PENDING: "amber", APPROVED: "green", APPROVED_AUTO: "green", QUERIED: "blue" };

export function ApprovalBadge({ status }: { status: ClientApprovalStatus }) {
  return <Pill tone={APPROVAL_TONE[status]}>{APPROVAL_LABEL[status]}</Pill>;
}

const QUERY: Record<string, { label: string; tone: Tone }> = {
  OPEN: { label: "Waiting for our answer", tone: "blue" },
  ACCEPTED: { label: "Accepted", tone: "green" },
  DECLINED: { label: "Declined", tone: "red" },
  WITHDRAWN: { label: "Withdrawn", tone: "grey" },
};

export function QueryBadge({ status, billingOnly }: { status: string; billingOnly?: boolean }) {
  const q = QUERY[status] ?? QUERY.OPEN;
  return <Pill tone={q.tone}>{status === "ACCEPTED" && billingOnly ? "Accepted for invoicing" : q.label}</Pill>;
}
