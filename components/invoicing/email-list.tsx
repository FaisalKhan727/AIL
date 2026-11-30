"use client";
import { Pill } from "@/components/ops/kit";

export interface EmailRow { id: string; toEmail: string; subject: string; status: string; error: string | null; createdAt: string }

const TONE = { SENT: "green", FAILED: "red", NOT_CONFIGURED: "amber" } as const;
const LABEL: Record<string, string> = { SENT: "Delivered to provider", FAILED: "Failed", NOT_CONFIGURED: "Not sent: no email provider" };

/** Emails recorded for an invoice or quote. */
export function EmailList({ emails }: { emails: EmailRow[] }) {
  if (!emails.length) return <p className="text-sm text-muted-foreground">No emails yet.</p>;
  return (
    <table className="w-full text-sm">
      <thead className="text-left text-[11px] uppercase tracking-wider text-muted-foreground"><tr><th className="py-1">When</th><th className="py-1">To</th><th className="py-1">Subject</th><th className="py-1">Status</th></tr></thead>
      <tbody>
        {emails.map((e) => (
          <tr key={e.id} className="h-11 border-t" data-testid="email-row">
            <td className="num whitespace-nowrap pr-3 text-xs">{new Date(e.createdAt).toLocaleString("en-AU", { dateStyle: "short", timeStyle: "short" })}</td>
            <td className="pr-3">{e.toEmail}</td>
            <td className="pr-3 text-muted-foreground">{e.subject}</td>
            <td title={e.error ?? undefined}><Pill tone={TONE[e.status as keyof typeof TONE] ?? "grey"}>{LABEL[e.status] ?? e.status}</Pill></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
