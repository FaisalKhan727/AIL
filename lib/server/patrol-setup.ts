// Patrol set-up: sub-sites (zones) and checkpoints at a company's sites.
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { zOptStr, zStr } from "@/lib/server/crud";
import { SCAN_METHODS } from "@/lib/patrol/rules";
import { newCheckpointToken, normaliseNfcUid } from "@/lib/patrol/tokens";
import { maskNotes } from "@/lib/server/patrol";

const zLat = z.union([z.number(), z.string()]).nullish().transform((v) => (v === undefined ? undefined : v === null || v === "" ? null : Number(v))).refine((v) => v == null || (Number.isFinite(v) && Math.abs(v) <= 90), "Latitude must be between -90 and 90");
const zLng = z.union([z.number(), z.string()]).nullish().transform((v) => (v === undefined ? undefined : v === null || v === "" ? null : Number(v))).refine((v) => v == null || (Number.isFinite(v) && Math.abs(v) <= 180), "Longitude must be between -180 and 180");
const zRadius = z.union([z.number(), z.string()]).nullish().transform((v) => (v === undefined ? undefined : v === null || v === "" ? null : Math.round(Number(v)))).refine((v) => v == null || (Number.isFinite(v) && v >= 5 && v <= 5000), "Radius must be 5 to 5000 m");

export const zoneSchema = z.object({
  siteId: z.string().min(1),
  name: zStr(120),
  description: zOptStr(500),
  instructions: zOptStr(1000),
  accessNotes: zOptStr(500),
  latitude: zLat,
  longitude: zLng,
  radiusM: zRadius,
  position: z.coerce.number().int().min(0).max(1000).optional(),
  active: z.boolean().optional(),
});

export const checkpointSchema = z.object({
  siteId: z.string().min(1),
  zoneId: z.string().nullish().transform((v) => (v === undefined ? undefined : v || null)),
  name: zStr(120),
  instructions: zOptStr(1000),
  method: z.enum(SCAN_METHODS),
  nfcUid: z.string().max(64).nullish().transform((v) => (v === undefined ? undefined : v ? v : null)),
  latitude: zLat,
  longitude: zLng,
  radiusM: zRadius,
  requirePhoto: z.boolean().optional(),
  requireNote: z.boolean().optional(),
  position: z.coerce.number().int().min(0).max(10000).optional(),
  active: z.boolean().optional(),
});

/** Zone as listed: gate codes masked. */
export function listZone<T extends { accessNotes: string | null }>(z: T) {
  return { ...z, accessNotes: maskNotes(z.accessNotes), hasAccessNotes: Boolean(z.accessNotes) };
}

/** Check a checkpoint payload's references and NFC UID; returns the data to write or a message. */
export async function checkpointData(companyId: string, d: Partial<z.infer<typeof checkpointSchema>>, existingId?: string): Promise<{ data: Partial<z.infer<typeof checkpointSchema>> } | { error: string; status: number }> {
  const out = { ...d };
  if (d.siteId && !(await prisma.site.findFirst({ where: { id: d.siteId, companyId }, select: { id: true } }))) return { error: "site not found", status: 404 };
  if (d.zoneId) {
    const z = await prisma.siteZone.findFirst({ where: { id: d.zoneId, companyId }, select: { siteId: true } });
    if (!z) return { error: "sub-site not found", status: 404 };
    if (d.siteId && z.siteId !== d.siteId) return { error: "That sub-site is at another site.", status: 400 };
  }
  if (d.nfcUid !== undefined && d.nfcUid !== null) {
    const uid = normaliseNfcUid(d.nfcUid);
    if (!uid) return { error: "That isn't an NFC tag ID. Use the hex serial number, e.g. 04:A2:3B:4C:5D:6E:80.", status: 400 };
    const taken = await prisma.checkpoint.findFirst({ where: { companyId, nfcUid: uid, ...(existingId ? { id: { not: existingId } } : {}) }, select: { name: true } });
    if (taken) return { error: `That tag is already registered to ${taken.name}.`, status: 409 };
    out.nfcUid = uid;
  }
  return { data: out };
}

/** Register (or clear) a checkpoint's NFC tag. Shared by the console and the staff app. */
export async function registerTag(companyId: string, checkpointId: string, rawUid: string | null): Promise<{ ok: true; nfcUid: string | null; name: string } | { ok: false; status: number; message: string }> {
  const cp = await prisma.checkpoint.findFirst({ where: { id: checkpointId, companyId }, select: { id: true, name: true } });
  if (!cp) return { ok: false, status: 404, message: "Checkpoint not found." };
  const uid = rawUid === null ? null : normaliseNfcUid(rawUid);
  if (rawUid !== null && !uid) return { ok: false, status: 400, message: "That isn't an NFC tag ID." };
  if (uid) {
    const taken = await prisma.checkpoint.findFirst({ where: { companyId, nfcUid: uid, id: { not: cp.id } }, select: { name: true } });
    if (taken) return { ok: false, status: 409, message: `That tag is already registered to ${taken.name}.` };
  }
  try {
    await prisma.checkpoint.update({ where: { id: cp.id }, data: { nfcUid: uid } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return { ok: false, status: 409, message: "That tag is already registered to another checkpoint." };
    throw e;
  }
  return { ok: true, nfcUid: uid, name: cp.name };
}

/** Give every checkpoint in the list a QR token (labels for checkpoints migrated from stops). */
export async function ensureQrCodes(ids: string[]) {
  const missing = await prisma.checkpoint.findMany({ where: { id: { in: ids }, qrCode: null }, select: { id: true } });
  for (const m of missing) await prisma.checkpoint.update({ where: { id: m.id }, data: { qrCode: newCheckpointToken() } });
}

export const checkpointSelect = {
  id: true, siteId: true, zoneId: true, name: true, instructions: true, address: true, method: true, nfcUid: true, qrCode: true,
  latitude: true, longitude: true, radiusM: true, requirePhoto: true, requireNote: true, position: true, active: true,
  _count: { select: { routeItems: true } },
} satisfies Prisma.CheckpointSelect;
