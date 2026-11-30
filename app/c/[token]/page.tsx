import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { isCheckpointToken } from "@/lib/patrol/tokens";

export const dynamic = "force-dynamic";

// A checkpoint's QR label: a phone camera opens this link. Signed-in staff
// go straight to the scan screen; everyone else signs in to the staff app
// first and comes back here. The token alone records nothing.
export default async function CheckpointLink({ params }: { params: { token: string } }) {
  if (!isCheckpointToken(params.token)) redirect("/m");
  const target = `/m/scan?t=${params.token}`;
  const session = await getServerSession(authOptions);
  if (session?.user?.role === "GUARD") redirect(target);
  redirect(`/m/login?next=${encodeURIComponent(target)}`);
}
