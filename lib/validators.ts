import { z } from "zod";
import { normalisePhone } from "@/lib/phone";

/** A phone number in E.164; Australian 04xx / 61… forms are converted. */
export const phoneE164 = z
  .string()
  .trim()
  .transform((v, ctx) => {
    const n = normalisePhone(v);
    if (!n) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Enter a mobile like 0412 345 678 or +61412345678" });
    return n ?? v;
  });

export const guardCreateSchema = z.object({
  firstName: z.string().trim().min(1),
  lastName: z.string().trim().min(1),
  phone: phoneE164,
  email: z.string().trim().email().optional().or(z.literal("").transform(() => undefined)),
  licenceNumber: z.string().trim().optional().or(z.literal("").transform(() => undefined)),
  licenceExpiry: z.string().optional().or(z.literal("").transform(() => undefined)),
  payRate: z.coerce.number().nonnegative().optional(),
  employmentType: z.enum(["CASUAL", "PART_TIME", "FULL_TIME"]).optional(),
  permanentNight: z.boolean().optional(),
  isSupervisor: z.boolean().optional(),
  allowances: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  payrollRef: z.string().trim().max(40).optional().or(z.literal("").transform(() => undefined)),
  notes: z.string().optional().or(z.literal("").transform(() => undefined)),
  active: z.boolean().optional(),
});

export const guardUpdateSchema = guardCreateSchema.partial();

const optNum = z.union([z.number(), z.string()]).nullish().transform((v) => (v === undefined ? undefined : v === null || v === "" ? null : Number(v))).refine((v) => v == null || Number.isFinite(v), "Must be a number");

export const siteCreateSchema = z.object({
  name: z.string().trim().min(1),
  address: z.string().trim().min(1),
  contactName: z.string().trim().optional().or(z.literal("").transform(() => undefined)),
  contactPhone: z.string().trim().optional().or(z.literal("").transform(() => undefined)),
  // Hourly rate charged to the client; empty clears it.
  billRate: z.union([z.number(), z.string()]).nullish().transform((v) => (v === undefined ? undefined : v === null || v === "" ? null : Number(v))).refine((v) => v === undefined || v === null || (Number.isFinite(v) && v >= 0), "Bill rate must be a positive number"),
  notes: z.string().optional().or(z.literal("").transform(() => undefined)),
  active: z.boolean().optional(),
  allowances: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  state: z.enum(["VIC", "NSW", "QLD", "SA", "WA", "TAS", "ACT", "NT"]).nullish().or(z.literal("").transform(() => null)),
  // The client the location belongs to (checked against the company by the route).
  clientId: z.string().min(1).max(64).nullish(),
  // Clock-in geofence. Empty clears the coordinates (no location check).
  latitude: optNum.refine((v) => v == null || (v >= -90 && v <= 90), "Latitude must be between -90 and 90"),
  longitude: optNum.refine((v) => v == null || (v >= -180 && v <= 180), "Longitude must be between -180 and 180"),
  geofenceM: z.coerce.number().int().min(25, "Geofence must be at least 25 m").max(5000, "Geofence can be at most 5 km").optional(),
}).refine((v) => (v.latitude == null) === (v.longitude == null), { message: "Enter both latitude and longitude, or neither", path: ["latitude"] });

export const siteUpdateSchema = siteCreateSchema.innerType().partial().refine((v) => v.latitude === undefined || (v.latitude == null) === (v.longitude == null), { message: "Enter both latitude and longitude, or neither", path: ["latitude"] });

export const rosterCreateSchema = z.object({
  name: z.string().trim().min(1),
  startDate: z.string().min(1),
  endDate: z.string().min(1),
});

export const rosterUpdateSchema = rosterCreateSchema.partial().extend({
  status: z.enum(["DRAFT", "PUBLISHED", "ARCHIVED"]).optional(),
});

const dowEnum = z.enum(["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"]);

export const recurrenceSchema = z.object({
  daysOfWeek: z.array(dowEnum).min(1),
  untilDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "untilDate must be yyyy-MM-dd"),
});

export const shiftCreateSchema = z.object({
  rosterId: z.string().min(1),
  // Leave out (or null) for an open shift that staff can claim.
  guardId: z.string().min(1).nullish(),
  templateId: z.string().min(1).nullish(),
  // Open shifts: how many identical shifts to create.
  headcount: z.coerce.number().int().min(1).max(50).optional(),
  siteId: z.string().min(1),
  startAt: z.string().min(1),
  endAt: z.string().min(1),
  role: z.string().optional().or(z.literal("").transform(() => undefined)),
  notes: z.string().optional().or(z.literal("").transform(() => undefined)),
  recurrence: recurrenceSchema.optional(),
  // Why a guard without a current, verified security licence is being
  // rostered anyway. Only consulted when the company blocks such shifts.
  complianceOverride: z.string().trim().max(200).optional(),
});

export const shiftBatchCreateSchema = z.object({
  rosterId: z.string().min(1),
  guardIds: z.array(z.string().min(1)).min(1),
  siteId: z.string().min(1),
  startAt: z.string().min(1),
  endAt: z.string().min(1),
  role: z.string().optional().or(z.literal("").transform(() => undefined)),
  notes: z.string().optional().or(z.literal("").transform(() => undefined)),
});

export const shiftUpdateSchema = shiftCreateSchema.partial().extend({
  // Allocate to a subcontractor company (null clears it).
  subcontractorId: z.string().min(1).nullish(),
  status: z.enum(["PENDING", "CONFIRMED", "REJECTED", "WORKED", "NO_SHOW", "CANCELLED"]).optional(),
  workedStart: z.string().optional().or(z.literal("").transform(() => undefined)),
  workedEnd: z.string().optional().or(z.literal("").transform(() => undefined)),
});

export const inboundSmsSchema = z.object({
  From: z.string().min(1),
  To: z.string().optional(),
  Body: z.string(),
  MessageSid: z.string().optional(),
});
