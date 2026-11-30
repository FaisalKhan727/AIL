// One navigation map for the sidebar, the mobile menu, the command palette
// and keyboard shortcuts, so they never drift apart.
import {
  Activity,
  BadgeCheck,
  BarChart3,
  Briefcase,
  Building2,
  CalendarDays,
  ClipboardList,
  CreditCard,
  FileSignature,
  FileText,
  FileWarning,
  GraduationCap,
  Inbox,
  Handshake,
  LayoutDashboard,
  LifeBuoy,
  MessageSquare,
  MessagesSquare,
  PlugZap,
  Receipt,
  Route,
  Settings,
  Siren,
  Truck,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { KeyRound, ScrollText } from "lucide-react";
import { BookOpenText, DoorOpen, FileCheck2, FormInput, HeartPulse } from "lucide-react";

export type BadgeKey = "compliance" | "alarms" | "incidents" | "patrols" | "timesheets" | "requests" | "messages";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  badge?: BadgeKey;
  /** Second key after "g" (g then o = Overview). */
  key?: string;
  /** Extra words the command palette matches. */
  keywords?: string;
  /** Hidden when the company switches this module off in Settings. */
  module?: "security";
}

export const NAV: { section: string; items: NavItem[] }[] = [
  {
    section: "Workspace",
    items: [
      { href: "/dashboard", label: "Overview", icon: LayoutDashboard, key: "o", keywords: "dashboard home" },
      { href: "/rosters", label: "Schedule", icon: CalendarDays, key: "s", keywords: "roster shifts" },
      { href: "/live", label: "Live operations", icon: Activity, key: "l", keywords: "on duty late command centre" },
      { href: "/timesheets", label: "Timesheets", icon: ClipboardList, badge: "timesheets", key: "t", keywords: "hours approve" },
      { href: "/requests", label: "Requests", icon: Inbox, badge: "requests", key: "q", keywords: "leave swaps open shifts claims approvals" },
      { href: "/messages", label: "Messages", icon: MessagesSquare, badge: "messages", key: "m", keywords: "chat announcements staff conversations" },
    ],
  },
  {
    section: "Management",
    items: [
      { href: "/guards", label: "Employees", icon: Users, key: "e", keywords: "staff guards people hr human resources documents onboarding" },
      { href: "/clients", label: "Clients", icon: Briefcase, key: "c", keywords: "customers" },
      { href: "/sites", label: "Locations", icon: Building2, key: "n", keywords: "sites" },
      { href: "/compliance", label: "Compliance", icon: BadgeCheck, badge: "compliance", key: "k", keywords: "licences licenses" },
      { href: "/training", label: "Training", icon: GraduationCap, keywords: "courses quiz induction" },
      { href: "/post-orders", label: "Post orders", icon: FileCheck2, keywords: "site instructions acknowledge sop" },
      { href: "/forms", label: "Forms", icon: FormInput, keywords: "custom forms checklist signature submissions" },
    ],
  },
  {
    section: "Security",
    items: [
      { href: "/alarms", label: "Alarm response", icon: Siren, badge: "alarms", key: "a", keywords: "dispatch", module: "security" },
      { href: "/safety", label: "Lone worker safety", icon: HeartPulse, keywords: "welfare check panic duress sos", module: "security" },
      { href: "/occurrence-book", label: "Occurrence book", icon: BookOpenText, keywords: "daily activity report dar log handover", module: "security" },
      { href: "/visitors", label: "Visitors and keys", icon: DoorOpen, keywords: "visitor register roll call keys access cards radios assets", module: "security" },
      { href: "/incidents", label: "Incidents", icon: FileWarning, badge: "incidents", key: "i", keywords: "reports occurrence" },
      { href: "/patrols", label: "Patrols", icon: Route, badge: "patrols", keywords: "mobile patrol checkpoints", module: "security" },
      { href: "/inspections", label: "Inspections", icon: ClipboardList, keywords: "supervisor site audit checklist" },
      { href: "/vehicles", label: "Vehicles", icon: Truck, keywords: "equipment fleet", module: "security" },
      { href: "/subcontractors", label: "Subcontractors", icon: Handshake, keywords: "labour hire" },
    ],
  },
  {
    section: "Business",
    items: [
      { href: "/payroll", label: "Payroll", icon: Wallet, key: "p", keywords: "pay run wages" },
      { href: "/invoicing", label: "Invoicing", icon: Receipt, keywords: "invoices billing clients bill rates template" },
      { href: "/quotes", label: "Quotes", icon: FileSignature, keywords: "quotations proposals pricing" },
      { href: "/service-reports", label: "Service reports", icon: FileText, keywords: "client monthly report sla" },
      { href: "/analytics", label: "Reports", icon: BarChart3, key: "r", keywords: "analytics financials profit" },
      { href: "/integrations", label: "Integrations", icon: PlugZap, keywords: "xero myob quickbooks" },
    ],
  },
  {
    section: "Administration",
    items: [
      { href: "/settings", label: "Settings", icon: Settings, keywords: "company admins" },
      { href: "/billing", label: "Billing", icon: CreditCard, keywords: "subscription plan" },
      { href: "/sms-log", label: "SMS log", icon: MessageSquare, keywords: "messages texts" },
      { href: "/audit", label: "Audit log", icon: ScrollText, keywords: "activity security history who changed sign-ins" },
      { href: "/developers", label: "Developers", icon: KeyRound, keywords: "api keys webhooks integrations" },
      { href: "/help", label: "Help and support", icon: LifeBuoy, key: "h", keywords: "shortcuts guide feedback" },
    ],
  },
];

export const ALL_NAV = NAV.flatMap((g) => g.items);

/** The navigation with switched-off modules removed (and empty sections dropped). */
export function navFor(modules: { security: boolean }) {
  const on = (i: NavItem) => !i.module || modules[i.module];
  return NAV.map((g) => ({ ...g, items: g.items.filter(on) })).filter((g) => g.items.length);
}
export const isActive = (pathname: string, href: string) => pathname === href || pathname.startsWith(href + "/");
