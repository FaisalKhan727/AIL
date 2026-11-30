// Self-serve sign-up: the form's rules, shared by the page and the API
// (app/api/signup). Pure, so it's unit-tested.
import { z } from "zod";
import { validAbn } from "@/lib/billing";
import { AU_STATES, type AuState } from "@/lib/payroll";

/** Same rule as admin accounts created in Settings (app/api/admins). */
export const PASSWORD_MIN = 10;

export const STATE_TZ: Record<AuState, string> = {
  VIC: "Australia/Melbourne",
  NSW: "Australia/Sydney",
  QLD: "Australia/Brisbane",
  SA: "Australia/Adelaide",
  WA: "Australia/Perth",
  TAS: "Australia/Hobart",
  ACT: "Australia/Sydney",
  NT: "Australia/Darwin",
};

export const AU_TIMEZONES = [
  "Australia/Melbourne", "Australia/Sydney", "Australia/Brisbane", "Australia/Adelaide", "Australia/Perth",
  "Australia/Hobart", "Australia/Darwin", "Australia/Broken_Hill", "Australia/Lord_Howe", "Australia/Eucla",
] as const;

export const signupSchema = z.object({
  companyName: z.string().trim().min(2, "Enter your company's name").max(120),
  abn: z.string().trim().refine((v) => validAbn(v), "That ABN isn't valid (11 digits with a correct check digit)."),
  state: z.enum(AU_STATES, { errorMap: () => ({ message: "Choose your state or territory" }) }),
  timezone: z.enum(AU_TIMEZONES, { errorMap: () => ({ message: "Choose a timezone" }) }),
  ownerName: z.string().trim().min(2, "Enter your name").max(120),
  email: z.string().trim().toLowerCase().email("Enter a valid email address").max(200),
  password: z.string().min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters`).max(200),
  acceptTerms: z.literal(true, { errorMap: () => ({ message: "Accept the terms to continue" }) }),
  // Honeypot: hidden from people, filled in by naive bots.
  website: z.string().max(500).optional(),
});
export type SignupInput = z.infer<typeof signupSchema>;

/** True when the hidden honeypot field was filled in. */
export const isBot = (raw: unknown) => Boolean(raw && typeof raw === "object" && typeof (raw as { website?: unknown }).website === "string" && (raw as { website: string }).website.trim() !== "");

/** URL-safe company slug with a random suffix (Company.slug is unique). */
export function slugFor(name: string, suffix: string): string {
  const base = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "company";
  return `${base}-${suffix}`;
}

/** Email verification links are valid this long. */
export const VERIFY_TTL_MS = 48 * 3_600_000;
