// Occurrence book, visitor register and key/asset register: database side,
// shared by the staff app routes (/api/m/site/*) and the console routes.
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { decodeImage, opIdSchemaRe } from "@/lib/server/field-ops/common";
import { ASSET_KINDS, OCCURRENCE_CATEGORIES, clampEntryTime, loanState, signOutTime } from "@/lib/field-ops/registers";

const opId = z.string().regex(opIdSchemaRe).nullish();
const iso = z.string().datetime({ offset: true }).nullish();
const coord = z.number().finite().nullish();
const opt = (n: number) => z.string().trim().max(n).nullish().transform((v) => v || null);

export const occurrenceSchema = z.object({
  clientOpId: opId,
  siteId: z.string().min(1).max(64),
  category: z.enum(OCCURRENCE_CATEGORIES),
  text: z.string().trim().min(2, "Write what happened").max(4000),
  occurredAt: iso,
  lat: coord,
  lng: coord,
  photo: z.string().max(2_800_000, "The photo is too large (2 MB max)").nullish(),
  clientVisible: z.boolean().optional(),
});
export type OccurrenceInput = z.infer<typeof occurrenceSchema>;

export interface Author { kind: "guard" | "admin"; id: string; name: string; shiftId?: string | null; offline?: boolean }

export async function addOccurrence(companyId: string, author: Author, d: OccurrenceInput, now: Date = new Date()) {
  if (d.clientOpId) {
    const seen = await prisma.occurrenceEntry.findUnique({ where: { companyId_clientOpId: { companyId, clientOpId: d.clientOpId } }, select: { id: true } });
    if (seen) return { ok: true as const, id: seen.id, duplicate: true };
  }
  const photo = d.photo ? decodeImage(d.photo) : null;
  if (d.photo && !photo) return { ok: false as const, status: 400, message: "That photo couldn't be used. Use a JPEG, PNG or WebP under 2 MB." };
  try {
    const row = await prisma.occurrenceEntry.create({
      data: {
        companyId, siteId: d.siteId, category: d.category, text: d.text, occurredAt: clampEntryTime(d.occurredAt ? new Date(d.occurredAt) : null, now),
        authorName: author.name, guardId: author.kind === "guard" ? author.id : null, adminUserId: author.kind === "admin" ? author.id : null, shiftId: author.shiftId ?? null,
        lat: d.lat ?? null, lng: d.lng ?? null, clientVisible: d.clientVisible ?? true, recordedOffline: Boolean(author.offline), clientOpId: d.clientOpId ?? null,
        ...(photo ? { photo: { create: { mime: photo.mime, size: photo.data.length, data: photo.data } } } : {}),
      },
      select: { id: true },
    });
    return { ok: true as const, id: row.id, duplicate: false };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" && d.clientOpId) {
      const seen = await prisma.occurrenceEntry.findUniqueOrThrow({ where: { companyId_clientOpId: { companyId, clientOpId: d.clientOpId } }, select: { id: true } });
      return { ok: true as const, id: seen.id, duplicate: true };
    }
    throw e;
  }
}

export const occurrenceSelect = {
  id: true, siteId: true, category: true, text: true, occurredAt: true, authorName: true, guardId: true, adminUserId: true, clientVisible: true,
  reviewedAt: true, reviewedBy: true, recordedOffline: true, lat: true, lng: true, photo: { select: { mime: true } },
} satisfies Prisma.OccurrenceEntrySelect;

export function serialiseEntry(e: Prisma.OccurrenceEntryGetPayload<{ select: typeof occurrenceSelect }>) {
  const { photo, ...rest } = e;
  return { ...rest, occurredAt: e.occurredAt.toISOString(), reviewedAt: e.reviewedAt?.toISOString() ?? null, hasPhoto: Boolean(photo) };
}

// ---------------------------------------------------------------------------
// Visitors
// ---------------------------------------------------------------------------

export const visitorInSchema = z.object({
  clientOpId: opId,
  siteId: z.string().min(1).max(64),
  name: z.string().trim().min(2, "Enter the visitor's name").max(120),
  company: opt(120),
  host: opt(120),
  purpose: opt(200),
  badgeNo: opt(40),
  vehicleRego: opt(20).transform((v) => (v ? v.toUpperCase() : null)),
  phone: opt(30),
  signedInAt: iso,
  photo: z.string().max(2_800_000).nullish(),
});

export async function signInVisitor(companyId: string, by: { name: string; guardId?: string | null }, d: z.infer<typeof visitorInSchema>, now: Date = new Date()) {
  if (d.clientOpId) {
    const seen = await prisma.visitorLog.findUnique({ where: { companyId_clientOpId: { companyId, clientOpId: d.clientOpId } }, select: { id: true } });
    if (seen) return { ok: true as const, id: seen.id, duplicate: true };
  }
  const photo = d.photo ? decodeImage(d.photo) : null;
  if (d.photo && !photo) return { ok: false as const, status: 400, message: "That photo couldn't be used. Use a JPEG, PNG or WebP under 2 MB." };
  try {
    const row = await prisma.visitorLog.create({
      data: {
        companyId, siteId: d.siteId, name: d.name, company: d.company, host: d.host, purpose: d.purpose, badgeNo: d.badgeNo, vehicleRego: d.vehicleRego, phone: d.phone,
        signedInAt: clampEntryTime(d.signedInAt ? new Date(d.signedInAt) : null, now), signedInBy: by.name, signedInGuardId: by.guardId ?? null, clientOpId: d.clientOpId ?? null,
        ...(photo ? { photo: { create: { mime: photo.mime, size: photo.data.length, data: photo.data } } } : {}),
      },
      select: { id: true },
    });
    return { ok: true as const, id: row.id, duplicate: false };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" && d.clientOpId) return { ok: true as const, id: "", duplicate: true };
    throw e;
  }
}

export async function signOutVisitor(companyId: string, id: string, by: string, at: Date | null, siteIds?: string[], now: Date = new Date()) {
  const v = await prisma.visitorLog.findFirst({ where: { id, companyId, ...(siteIds ? { siteId: { in: siteIds } } : {}) } });
  if (!v) return { ok: false as const, status: 404, message: "Visitor not found" };
  if (v.signedOutAt) return { ok: true as const, already: true };
  const r = await prisma.visitorLog.updateMany({ where: { id, signedOutAt: null }, data: { signedOutAt: signOutTime(v.signedInAt, at, now), signedOutBy: by } });
  return { ok: true as const, already: r.count === 0 };
}

export const visitorSelect = {
  id: true, siteId: true, name: true, company: true, host: true, purpose: true, badgeNo: true, vehicleRego: true, phone: true,
  signedInAt: true, signedInBy: true, signedOutAt: true, signedOutBy: true, photo: { select: { mime: true } },
} satisfies Prisma.VisitorLogSelect;

export function serialiseVisitor(v: Prisma.VisitorLogGetPayload<{ select: typeof visitorSelect }>) {
  const { photo, ...rest } = v;
  return { ...rest, signedInAt: v.signedInAt.toISOString(), signedOutAt: v.signedOutAt?.toISOString() ?? null, hasPhoto: Boolean(photo) };
}

// ---------------------------------------------------------------------------
// Keys and assets
// ---------------------------------------------------------------------------

export const assetSchema = z.object({
  siteId: z.string().min(1).max(64),
  kind: z.enum(ASSET_KINDS),
  label: z.string().trim().min(1, "Name the item").max(120),
  identifier: opt(60),
  notes: opt(500),
  active: z.boolean().optional(),
});

export const issueSchema = z.object({
  issuedTo: z.string().trim().min(2, "Who is taking it?").max(120),
  issuedToGuardId: z.string().max(64).nullish(),
  issuedToCompany: opt(120),
  dueBackAt: iso,
  note: opt(300),
});

export async function issueAsset(companyId: string, assetId: string, by: string, d: z.infer<typeof issueSchema>, siteIds?: string[], now: Date = new Date()) {
  const asset = await prisma.siteAsset.findFirst({ where: { id: assetId, companyId, active: true, ...(siteIds ? { siteId: { in: siteIds } } : {}) } });
  if (!asset) return { ok: false as const, status: 404, message: "Item not found" };
  if (asset.currentLoanId) return { ok: false as const, status: 409, message: `${asset.label} is already out. Return it first.` };
  if (d.issuedToGuardId && !(await prisma.guard.findFirst({ where: { id: d.issuedToGuardId, companyId }, select: { id: true } }))) return { ok: false as const, status: 404, message: "That staff member wasn't found." };
  const due = d.dueBackAt ? new Date(d.dueBackAt) : null;
  if (due && due <= now) return { ok: false as const, status: 400, message: "The return time must be in the future." };
  try {
    const loan = await prisma.$transaction(async (tx) => {
      const l = await tx.assetLoan.create({ data: { companyId, assetId, siteId: asset.siteId, issuedTo: d.issuedTo, issuedToGuardId: d.issuedToGuardId ?? null, issuedToCompany: d.issuedToCompany, issuedAt: now, issuedBy: by, dueBackAt: due, note: d.note } });
      const r = await tx.siteAsset.updateMany({ where: { id: assetId, currentLoanId: null }, data: { currentLoanId: l.id } });
      if (r.count !== 1) throw new Error("taken");
      return l;
    });
    return { ok: true as const, loanId: loan.id };
  } catch (e) {
    if (e instanceof Error && e.message === "taken") return { ok: false as const, status: 409, message: `${asset.label} was just issued by someone else.` };
    throw e;
  }
}

export async function returnAsset(companyId: string, assetId: string, by: string, siteIds?: string[], now: Date = new Date()) {
  const asset = await prisma.siteAsset.findFirst({ where: { id: assetId, companyId, ...(siteIds ? { siteId: { in: siteIds } } : {}) } });
  if (!asset) return { ok: false as const, status: 404, message: "Item not found" };
  if (!asset.currentLoanId) return { ok: false as const, status: 409, message: `${asset.label} isn't out.` };
  const loanId = asset.currentLoanId;
  await prisma.$transaction([
    prisma.assetLoan.updateMany({ where: { id: loanId, returnedAt: null }, data: { returnedAt: now, returnedBy: by } }),
    prisma.siteAsset.updateMany({ where: { id: assetId, currentLoanId: loanId }, data: { currentLoanId: null } }),
  ]);
  return { ok: true as const };
}

/** Items at these locations with their current loan and state. */
export async function assetsAt(companyId: string, siteIds: string[] | null, now: Date = new Date()) {
  const assets = await prisma.siteAsset.findMany({ where: { companyId, ...(siteIds ? { siteId: { in: siteIds } } : {}) }, orderBy: [{ siteId: "asc" }, { kind: "asc" }, { label: "asc" }], take: 2000 });
  const loanIds = assets.map((a) => a.currentLoanId).filter((x): x is string => Boolean(x));
  const loans = new Map((loanIds.length ? await prisma.assetLoan.findMany({ where: { id: { in: loanIds } } }) : []).map((l) => [l.id, l]));
  return assets.map((a) => {
    const l = a.currentLoanId ? loans.get(a.currentLoanId) : null;
    return {
      id: a.id, siteId: a.siteId, kind: a.kind, label: a.label, identifier: a.identifier, notes: a.notes, active: a.active,
      state: l ? loanState(l, now) : "IN",
      loan: l ? { id: l.id, issuedTo: l.issuedTo, issuedToCompany: l.issuedToCompany, issuedAt: l.issuedAt.toISOString(), issuedBy: l.issuedBy, dueBackAt: l.dueBackAt?.toISOString() ?? null, note: l.note } : null,
    };
  });
}
