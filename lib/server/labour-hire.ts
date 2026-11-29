import { prisma } from "@/lib/prisma";
import { checkLabourHire, lookupAbn, type LhState } from "@/lib/labour-hire";

/** Check one licence against its register and store the result. */
export async function runLicenceCheck(licenceId: string, actor: string) {
  const lic = await prisma.labourHireLicence.findUniqueOrThrow({ where: { id: licenceId }, include: { subcontractor: true } });
  const r = await checkLabourHire(lic.state as LhState, { licenceNumber: lic.licenceNumber ?? undefined, abn: lic.subcontractor.abn ?? undefined, name: lic.subcontractor.name });
  return prisma.labourHireLicence.update({
    where: { id: lic.id },
    data: {
      status: r.status,
      registerStatus: r.registerStatus ?? null,
      holderName: r.holder ?? lic.holderName,
      licenceNumber: lic.licenceNumber ?? r.licenceNumber ?? null,
      expiresAt: r.expiresAt ? new Date(`${r.expiresAt}T00:00:00.000Z`) : r.status === "MANUAL_REQUIRED" ? lic.expiresAt : null,
      conditions: r.conditions ?? null,
      source: r.source,
      evidence: `${r.message} (${r.url})`,
      // A manual-only state keeps the last person's recorded check date.
      ...(r.status === "MANUAL_REQUIRED" ? {} : { checkedAt: new Date(), checkedBy: actor }),
    },
  });
}

export async function runAbnCheck(subcontractorId: string) {
  const sub = await prisma.subcontractor.findUniqueOrThrow({ where: { id: subcontractorId } });
  if (!sub.abn) return { message: "Add the subcontractor's ABN first." };
  const r = await lookupAbn(sub.abn);
  if (r.ok) await prisma.subcontractor.update({ where: { id: sub.id }, data: { abnStatus: r.status, abnEntityName: r.entityName, abnCheckedAt: new Date() } });
  return r;
}

/** One-line state for lists: is this subcontractor cleared to supply labour? */
export function labourHireSummary(lics: { state: string; status: string; expiresAt: Date | null }[], now = new Date()) {
  if (!lics.length) return { tone: "grey" as const, label: "No licence recorded" };
  const bad = lics.filter((l) => ["SUSPENDED", "CANCELLED", "REFUSED", "EXPIRED", "NOT_FOUND"].includes(l.status));
  if (bad.length) return { tone: "red" as const, label: `${bad.map((l) => l.state).join(", ")}: ${bad[0].status.toLowerCase().replace("_", " ")}` };
  const unchecked = lics.filter((l) => !["ACTIVE"].includes(l.status));
  if (unchecked.length) return { tone: "amber" as const, label: `${unchecked.map((l) => l.state).join(", ")}: check needed` };
  const soon = lics.find((l) => l.expiresAt && l.expiresAt.getTime() - now.getTime() < 30 * 86_400_000);
  if (soon) return { tone: "amber" as const, label: `${soon.state}: expires ${soon.expiresAt!.toISOString().slice(0, 10).split("-").reverse().join("/")}` };
  return { tone: "green" as const, label: `Licensed: ${lics.map((l) => l.state).join(", ")}` };
}
