import type { ComplianceResult, LicenceStatus } from "@/lib/licences";

export interface GuardDetail {
  id: string;
  firstName: string;
  lastName: string;
  phone: string;
  email: string | null;
  licenceNumber: string | null;
  licenceExpiry: string | null;
  payRate: string | null;
  employmentType: string;
  permanentNight: boolean;
  isSupervisor: boolean;
  allowances: string[];
  payrollRef: string | null;
  notes: string | null;
  active: boolean;
  homeSuburb: string | null;
  maxWeeklyHours: number | null;
  minWeeklyHours: number | null;
  createdAt: string;
  shifts: Array<{ id: string; startAt: string; endAt: string; status: string; site: { name: string }; roster: { name: string } }>;
  licences: Array<{ id: string; type: string; typeShort: string; number: string; state: string; expiryDate: string | null; daysLeft: number | null; status: LicenceStatus; verification: string }>;
  smsLogs: Array<{ id: string; direction: string; body: string; receivedAt: string; status: string | null }>;
}

export interface EmergencyContactRow { id: string; name: string; relationship: string | null; phone: string; email: string | null }

export interface RecordData {
  hrAccess: boolean;
  compliance: ComplianceResult;
  period: {
    start: string; end: string; frequency: string;
    rostered: number; worked: number; approved: number;
    previous: { start: string; end: string; worked: number; approved: number };
    maxWeeklyHours: number | null; minWeeklyHours: number | null;
  };
  upcoming: Array<{ id: string; startAt: string; endAt: string; status: string; hours: number; publishedAt: string | null; rosterId: string; site: { id: string; name: string }; roster: { name: string } }>;
  timesheets: Array<{ id: string; startAt: string; site: string; hours: number; tsStatus: string; paid: boolean }>;
  training: Array<{ id: string; title: string; category: string; mandatory: boolean; status: string; dueAt: string | null; completedAt: string | null; expiresAt: string | null; score: number | null; attempts: number; overdue: boolean; expired: boolean }>;
  leave: Array<{ id: string; type: string; startDate: string; endDate: string; status: string; note: string | null; decidedBy: string | null }>;
  emergencyContacts: EmergencyContactRow[];
  hr: null | {
    positionTitle: string | null; startDate: string | null; visaExpiry: string | null; visaState: string | null;
    onboarding: { done: number; total: number; overdue: number; complete: boolean } | null;
    documentsExpiring: number; awaitingAcknowledgement: number;
  };
}
