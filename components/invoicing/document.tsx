// The one renderer for tax invoices and quotes. No hooks and no "use client",
// so the print route and the public links render it on the server and the
// template editor renders the same component as its live preview.
import * as React from "react";
import { COLUMN_LABEL, RATE_LABEL, dmy, formatAbn, type CompanyProfile, type InvoiceTemplate, type RateType, type TemplateColumn } from "@/lib/billing";
import { money } from "@/lib/ops";

export interface DocLine {
  id?: string;
  description: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  unit?: string | null; // quotes: hour / shift / week …
  serviceDate?: string | null; // yyyy-MM-dd
  siteName?: string | null;
  guardName?: string | null;
  startTime?: string | null;
  endTime?: string | null;
  rateType?: string | null; // static guarding lines
}

export interface DocData {
  kind: "invoice" | "quote";
  number: string;
  status?: string; // DRAFT | SENT | PAID | VOID | ACCEPTED | DECLINED | EXPIRED
  issueDate: string | null; // yyyy-MM-dd
  dueDate?: string | null; // invoices
  dueNote?: string; // shown when there is no due date yet
  validUntil?: string | null; // quotes
  periodStart?: string | null;
  periodEnd?: string | null;
  billTo: { name: string; abn?: string | null; address?: string | null; contact?: string | null; email?: string | null };
  siteName?: string | null; // quotes
  description?: string | null; // quotes: scope of the service
  lines: DocLine[];
  gstRate: number;
  subtotal: number;
  gst: number;
  total: number;
  amountPaid?: number;
  balance?: number;
  weekly?: { hours: number; rate: number; subtotal: number; gst: number; total: number } | null;
  notes?: string | null;
  terms?: string | null;
  acceptedName?: string | null;
  acceptedAt?: string | null;
}

const DATA_COLS: TemplateColumn[] = ["date", "site", "guard", "times"];

function cell(l: DocLine, c: TemplateColumn): string {
  if (c === "date") return l.serviceDate ? dmy(l.serviceDate) : "";
  if (c === "site") return l.siteName ?? "";
  if (c === "guard") return l.guardName ?? "";
  if (c === "times") return l.startTime && l.endTime ? `${l.startTime}–${l.endTime}` : "";
  return "";
}

/**
 * Static guarding lines are described from their fields, leaving out what a
 * visible column already shows; the guard's name appears only in its column.
 * Other lines (patrols, extras, quotes) use their stored description.
 */
function describe(l: DocLine, shown: TemplateColumn[]): string {
  if (!l.rateType || !(l.rateType in RATE_LABEL)) return l.description;
  const summary = !l.startTime;
  const bits = ["Static guarding"];
  if (l.siteName && !shown.includes("site")) bits.push(l.siteName);
  if (l.serviceDate && !shown.includes("date")) bits.push(summary ? `week commencing ${dmy(l.serviceDate)}` : dmy(l.serviceDate));
  else if (summary && l.serviceDate) bits.push("week");
  if (l.startTime && l.endTime && !shown.includes("times")) bits.push(`${l.startTime}–${l.endTime}`);
  bits.push(`${RATE_LABEL[l.rateType as RateType]} rate`);
  return bits.join(" · ");
}

const qty = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

export function DocumentView({ doc, template, profile, logo }: { doc: DocData; template: InvoiceTemplate; profile: CompanyProfile; logo: string | null }) {
  const accent = template.accent;
  // A detail column shows when the template turns it on and some line has it.
  const dataCols = DATA_COLS.filter((c) => template.columns[c] && doc.lines.some((l) => cell(l, c)));
  const showQty = template.columns.hours;
  const showRate = template.columns.rate;
  const isQuote = doc.kind === "quote";
  const supplier = profile.legalName.trim() || profile.tradingName.trim() || "Your company";
  const trading = profile.tradingName.trim() && profile.legalName.trim() && profile.tradingName.trim() !== profile.legalName.trim() ? profile.tradingName.trim() : "";
  const hasPayment = Boolean(profile.bsb || profile.accountNumber || profile.payId);
  const stamp =
    doc.status === "DRAFT" ? (isQuote ? "Draft" : "Draft — not issued") :
    doc.status === "VOID" ? "Void" :
    doc.status === "PAID" ? "Paid" :
    doc.status === "ACCEPTED" ? "Accepted" :
    doc.status === "DECLINED" ? "Declined" :
    doc.status === "EXPIRED" ? "Expired" : "";

  return (
    <article className="doc-sheet bg-white text-[12.5px] leading-[1.45] text-neutral-900" style={{ fontFamily: "var(--font-sans), system-ui, sans-serif" }}>
      <div className="h-1.5" style={{ background: accent }} />
      <div className="px-10 pb-10 pt-8">
        <header className="doc-header flex items-start justify-between gap-8">
          <div className="min-w-0">
            {logo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={logo} alt={`${supplier} logo`} className="mb-3 max-h-16 max-w-[220px] object-contain" />
            ) : null}
            <div className="text-[15px] font-semibold">{supplier}</div>
            {trading && <div className="text-neutral-600">trading as {trading}</div>}
            {profile.abn && <div>ABN {formatAbn(profile.abn)}</div>}
            {profile.address && <div className="whitespace-pre-line text-neutral-700">{profile.address}</div>}
            {(profile.phone || profile.email) && <div className="text-neutral-700">{[profile.phone, profile.email].filter(Boolean).join(" · ")}</div>}
          </div>
          <div className="shrink-0 text-right">
            <h1 className="text-[22px] font-semibold tracking-tight" style={{ color: accent }}>{isQuote ? "Quotation" : "Tax invoice"}</h1>
            <div className="mt-1 font-mono text-[14px] font-semibold" data-testid="doc-number">{doc.number}</div>
            {stamp && <div className="mt-1 text-[11px] font-semibold uppercase tracking-wider text-neutral-500">{stamp}</div>}
          </div>
        </header>

        {template.headerText && <p className="mt-5 whitespace-pre-line text-neutral-700" data-testid="doc-header-text">{template.headerText}</p>}

        <section className="mt-6 grid grid-cols-2 gap-8">
          <div>
            <div className="text-[11px] font-medium uppercase tracking-wider text-neutral-500">{isQuote ? "Prepared for" : "Bill to"}</div>
            <div className="mt-1 font-semibold">{doc.billTo.name}</div>
            {doc.billTo.abn && <div>ABN {formatAbn(doc.billTo.abn)}</div>}
            {doc.billTo.address && <div className="whitespace-pre-line">{doc.billTo.address}</div>}
            {doc.billTo.contact && <div>Attn: {doc.billTo.contact}</div>}
            {doc.billTo.email && <div>{doc.billTo.email}</div>}
          </div>
          <dl className="grid grid-cols-[auto_auto] content-start justify-end gap-x-4 gap-y-0.5 text-right">
            <dt className="text-neutral-500">{isQuote ? "Quote number" : "Invoice number"}</dt><dd className="font-mono">{doc.number}</dd>
            <dt className="text-neutral-500">{isQuote ? "Date" : "Issue date"}</dt><dd>{doc.issueDate ? dmy(doc.issueDate) : "Not issued"}</dd>
            {!isQuote && (<><dt className="text-neutral-500">Due date</dt><dd>{doc.dueDate ? dmy(doc.dueDate) : doc.dueNote ?? "—"}</dd></>)}
            {isQuote && doc.validUntil && (<><dt className="text-neutral-500">Valid until</dt><dd>{dmy(doc.validUntil)}</dd></>)}
            {doc.periodStart && doc.periodEnd && (<><dt className="text-neutral-500">Service period</dt><dd>{dmy(doc.periodStart)} – {dmy(doc.periodEnd)}</dd></>)}
          </dl>
        </section>

        {isQuote && (doc.siteName || doc.description) && (
          <section className="mt-6">
            {doc.siteName && <div><span className="text-neutral-500">Site: </span><span className="font-medium">{doc.siteName}</span></div>}
            {doc.description && <p className="mt-1 whitespace-pre-line">{doc.description}</p>}
          </section>
        )}

        <table className="mt-6 w-full border-collapse">
          <thead>
            <tr className="text-left text-[11px] font-medium uppercase tracking-wider text-neutral-600" style={{ borderBottom: `2px solid ${accent}` }}>
              {dataCols.map((c) => <th key={c} className="py-2 pr-3 font-medium">{COLUMN_LABEL[c]}</th>)}
              <th className="py-2 pr-3 font-medium">Description</th>
              {showQty && <th className="w-16 py-2 pr-3 text-right font-medium">{isQuote ? "Qty" : "Hours / qty"}</th>}
              {showRate && <th className="w-24 py-2 pr-3 text-right font-medium">Rate</th>}
              <th className="w-28 py-2 text-right font-medium">Amount</th>
            </tr>
          </thead>
          <tbody>
            {doc.lines.length === 0 && <tr><td colSpan={dataCols.length + 4} className="py-6 text-center text-neutral-500">No lines</td></tr>}
            {doc.lines.map((l, i) => (
              <tr key={l.id ?? i} className="border-b border-neutral-200 align-top">
                {dataCols.map((c) => <td key={c} className="whitespace-nowrap py-1.5 pr-3 tabular-nums">{cell(l, c)}</td>)}
                <td className="py-1.5 pr-3">{describe(l, dataCols)}</td>
                {showQty && <td className="py-1.5 pr-3 text-right tabular-nums">{qty(l.quantity)}{l.unit ? <span className="text-neutral-500"> {l.unit}{l.quantity === 1 ? "" : "s"}</span> : null}</td>}
                {showRate && <td className="py-1.5 pr-3 text-right tabular-nums">{money(l.unitPrice)}</td>}
                <td className="py-1.5 text-right tabular-nums">{money(l.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <section className="mt-4 flex justify-end">
          <dl className="w-72 space-y-1">
            <div className="flex justify-between"><dt>Subtotal (ex GST)</dt><dd className="tabular-nums">{money(doc.subtotal)}</dd></div>
            <div className="flex justify-between"><dt>GST ({doc.gstRate}%)</dt><dd className="tabular-nums">{money(doc.gst)}</dd></div>
            <div className="flex justify-between pt-1.5 text-[14px] font-semibold" style={{ borderTop: `2px solid ${accent}` }}><dt>Total (inc GST)</dt><dd className="tabular-nums" data-testid="doc-total">{money(doc.total)}</dd></div>
            {!isQuote && doc.amountPaid !== undefined && doc.amountPaid > 0 && (
              <>
                <div className="flex justify-between"><dt>Paid</dt><dd className="tabular-nums">−{money(doc.amountPaid)}</dd></div>
                <div className="flex justify-between font-semibold"><dt>Amount owing</dt><dd className="tabular-nums">{money(doc.balance)}</dd></div>
              </>
            )}
          </dl>
        </section>
        <p className="mt-1 text-right text-[11px] text-neutral-500">Total includes GST of {money(doc.gst)}. Amounts in Australian dollars.</p>

        {isQuote && doc.weekly && (
          <p className="mt-4 rounded border border-neutral-200 px-3 py-2">
            Estimated weekly cost for {qty(doc.weekly.hours)} guard-hours at {money(doc.weekly.rate)}/h: {money(doc.weekly.subtotal)} + GST {money(doc.weekly.gst)} = <span className="font-semibold">{money(doc.weekly.total)}</span> a week. A guide only; you are billed for the hours worked.
          </p>
        )}

        {doc.notes && <p className="mt-6 whitespace-pre-line text-neutral-700">{doc.notes}</p>}

        {!isQuote && (
          <section className="mt-8 grid grid-cols-2 gap-8 border-t border-neutral-200 pt-4">
            <div>
              <div className="text-[11px] font-medium uppercase tracking-wider text-neutral-500">How to pay</div>
              {hasPayment ? (
                <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3" data-testid="doc-payment">
                  {profile.accountName && (<><dt className="text-neutral-500">Account name</dt><dd>{profile.accountName}</dd></>)}
                  {profile.bsb && (<><dt className="text-neutral-500">BSB</dt><dd className="font-mono">{profile.bsb}</dd></>)}
                  {profile.accountNumber && (<><dt className="text-neutral-500">Account</dt><dd className="font-mono">{profile.accountNumber}</dd></>)}
                  {profile.payId && (<><dt className="text-neutral-500">PayID</dt><dd>{profile.payId}</dd></>)}
                  <dt className="text-neutral-500">Reference</dt><dd className="font-mono">{doc.number}</dd>
                </dl>
              ) : (
                <p className="mt-1 text-neutral-500">Use {doc.number} as the reference with your payment.</p>
              )}
            </div>
            <div className="whitespace-pre-line text-neutral-700" data-testid="doc-terms">{template.paymentTermsText || (doc.dueNote ? `Payment due ${doc.dueNote}.` : "")}</div>
          </section>
        )}

        {isQuote && (doc.terms || template.quoteTerms) && (
          <section className="mt-8 border-t border-neutral-200 pt-4">
            <div className="text-[11px] font-medium uppercase tracking-wider text-neutral-500">Terms</div>
            <p className="mt-1 whitespace-pre-line text-neutral-700">{doc.terms || template.quoteTerms}</p>
          </section>
        )}
        {isQuote && doc.acceptedName && (
          <p className="mt-6 rounded border border-neutral-300 px-3 py-2">Accepted by {doc.acceptedName}{doc.acceptedAt ? ` on ${dmy(doc.acceptedAt.slice(0, 10))}` : ""}.</p>
        )}

        {template.footerText && <footer className="mt-8 whitespace-pre-line border-t border-neutral-200 pt-3 text-[11px] text-neutral-500" data-testid="doc-footer-text">{template.footerText}</footer>}
      </div>
    </article>
  );
}

/** A4 page CSS for the print routes and public links. */
export const A4_CSS = `
@page { size: A4; margin: 0; }
.doc-page { min-height: 100vh; background: #e5e5e5; padding: 24px 12px; }
.doc-sheet { width: 210mm; min-height: 297mm; margin: 0 auto; box-shadow: 0 1px 3px rgba(0,0,0,.12); }
@media (max-width: 820px) { .doc-sheet { width: 100%; min-height: 0; } }
@media print {
  html, body, .doc-page { background: #fff !important; padding: 0 !important; }
  .doc-sheet { box-shadow: none; width: 210mm; }
  .doc-noprint { display: none !important; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}
`;
