"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { money } from "@/lib/ops";

/** The client's accept / decline panel under a quote. */
export function QuoteAnswer({ token, status, from, total, label, declineReason }: { token: string; status: string; from: string; total: number; label: string; declineReason: string | null }) {
  const router = useRouter();
  const [mode, setMode] = React.useState<"accept" | "decline">("accept");
  const [name, setName] = React.useState("");
  const [agree, setAgree] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");

  if (status !== "SENT") {
    const msg =
      status === "ACCEPTED" ? `Thank you. ${label} has been accepted and ${from || "we"} will be in touch to arrange the start.` :
      status === "DECLINED" ? `${label} was declined${declineReason ? `: “${declineReason}”` : "."}` :
      status === "EXPIRED" ? `${label} has expired. Contact ${from || "us"} for an updated quote.` : "";
    return <p className="rounded-lg border bg-card px-4 py-3 text-[14px]" data-testid="quote-answer-status">{msg}</p>;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/q/${token}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(mode === "accept" ? { action: "accept", name, agree } : { action: "decline", reason }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Something went wrong. Try again.");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg border bg-card p-4 text-[14px]">
      <div className="flex gap-1" role="tablist">
        <Button type="button" size="sm" variant={mode === "accept" ? "default" : "outline"} onClick={() => setMode("accept")}>Accept quote</Button>
        <Button type="button" size="sm" variant={mode === "decline" ? "default" : "outline"} onClick={() => setMode("decline")}>Decline</Button>
      </div>
      {mode === "accept" ? (
        <>
          <div className="space-y-1">
            <Label htmlFor="qa-name">Your full name</Label>
            <Input id="qa-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required minLength={2} maxLength={120} />
          </div>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={agree} onChange={(e) => setAgree(e.target.checked)} required />
            <span>I accept quotation {label} for {money(total)} (inc GST) on the terms shown, and I&apos;m authorised to accept it for the business named above.</span>
          </label>
          <p className="text-[12px] text-muted-foreground">Your name, the time and your IP address are recorded with your acceptance.</p>
        </>
      ) : (
        <div className="space-y-1">
          <Label htmlFor="qa-reason">Why are you declining?</Label>
          <Textarea id="qa-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={1000} />
        </div>
      )}
      {error && <p className="text-[13px] text-destructive" role="alert">{error}</p>}
      <Button type="submit" disabled={busy}>{busy ? "Sending…" : mode === "accept" ? "Accept quote" : "Decline quote"}</Button>
    </form>
  );
}
