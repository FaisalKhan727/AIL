import { z } from "zod";
import { QUOTE_UNITS, RATE_TYPES } from "@/lib/billing";
import { zDate, zOptStr, zStr } from "@/lib/server/crud";

export const quoteLineSchema = z.object({
  description: zStr(200),
  quantity: z.coerce.number().finite().positive().max(100_000),
  unit: z.enum(QUOTE_UNITS),
  rate: z.coerce.number().finite().min(-1_000_000).max(1_000_000),
  rateType: z.enum(RATE_TYPES).nullish(),
});

const prospectSchema = z.object({
  name: zStr(160),
  email: z.union([z.literal(""), z.string().trim().email().max(200)]).optional(),
  contact: zOptStr(120),
  abn: zOptStr(20),
  address: zOptStr(300),
});

export const quoteSchema = z
  .object({
    clientId: z.string().min(1).nullish(),
    prospect: prospectSchema.nullish(),
    siteName: zOptStr(160),
    description: zOptStr(3000),
    validUntil: zDate,
    gstRate: z.coerce.number().min(0).max(30).default(10),
    weeklyHours: z.coerce.number().min(0).max(5000).nullish(),
    notes: zOptStr(2000),
    terms: zOptStr(3000),
    lines: z.array(quoteLineSchema).min(1, "A quote needs at least one line.").max(50),
  })
  .refine((q) => Boolean(q.clientId) !== Boolean(q.prospect), "Choose an existing client or enter a new client's details.");

export type QuoteInput = z.infer<typeof quoteSchema>;

/** Prisma data for a quote's own columns (lines are written separately). */
export function quoteColumns(d: QuoteInput) {
  return {
    clientId: d.clientId ?? null,
    prospectName: d.prospect?.name ?? null,
    prospectEmail: d.prospect?.email || null,
    prospectContact: d.prospect?.contact ?? null,
    prospectAbn: d.prospect?.abn ?? null,
    prospectAddress: d.prospect?.address ?? null,
    siteName: d.siteName ?? null,
    description: d.description ?? null,
    validUntil: d.validUntil,
    gstRate: d.gstRate,
    weeklyHours: d.weeklyHours ?? null,
    notes: d.notes ?? null,
    terms: d.terms ?? null,
  };
}

export const quoteLineRows = (lines: QuoteInput["lines"]) =>
  lines.map((l, i) => ({ description: l.description, quantity: l.quantity, unit: l.unit, rate: l.rate, rateType: l.rateType ?? null, position: i }));
