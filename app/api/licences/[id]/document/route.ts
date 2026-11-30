import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { currentAdmin, jsonError } from "@/lib/api";
import { audit } from "@/lib/server/audit";
import { adminNeedsEnrolment } from "@/lib/server/mfa";

// Serves the uploaded licence image / PDF. Readable by admins of the owning
// company and by the guard the licence belongs to.
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id || !session.user.companyId) return jsonError("unauthorized", 401);
  // Anyone else signed in (subcontractor or client portal users) gets nothing.
  const admin = session.user.role === "GUARD" ? null : await currentAdmin(session);
  if (session.user.role !== "GUARD" && !admin) return jsonError("unauthorized", 401);
  if (admin && (await adminNeedsEnrolment(admin.companyId, admin.id))) return jsonError("Your company requires two-step sign-in. Set it up to continue.", 403);

  const licence = await prisma.licence.findFirst({
    where: {
      id: params.id,
      companyId: session.user.companyId,
      ...(session.user.role === "GUARD" ? { guardId: session.user.id } : {}),
    },
    include: { document: true },
  });
  if (!licence?.document) return jsonError("not found", 404);

  if (admin) await audit({ companyId: admin.companyId, actorType: "ADMIN", actorId: admin.id, actorName: session.user.name ?? null, action: "export.downloaded", targetType: "LICENCE", targetId: licence.id, summary: `Opened a licence document (${licence.document.name})`, meta: { export: "licence_document", guardId: licence.guardId } });
  return new Response(new Uint8Array(licence.document.data), {
    headers: {
      "content-type": licence.document.mime,
      "content-disposition": `inline; filename="${licence.document.name.replace(/[^\w.-]+/g, "_")}"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
