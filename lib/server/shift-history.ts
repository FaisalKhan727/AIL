import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export interface ChangeInput {
  shiftId?: string | null;
  rosterId?: string | null;
  action: string;
  summary: string;
  before?: unknown;
  after?: unknown;
}

/** Record schedule changes for the change history. Never fails the request. */
export async function logChanges(companyId: string, actor: string, changes: ChangeInput[]) {
  if (!changes.length) return;
  try {
    await prisma.shiftChange.createMany({
      data: changes.map((c) => ({
        companyId, actor, action: c.action, summary: c.summary.slice(0, 300),
        shiftId: c.shiftId ?? null, rosterId: c.rosterId ?? null,
        before: (c.before ?? undefined) as Prisma.InputJsonValue | undefined,
        after: (c.after ?? undefined) as Prisma.InputJsonValue | undefined,
      })),
    });
  } catch (e) {
    console.error("[shift-history]", e);
  }
}
