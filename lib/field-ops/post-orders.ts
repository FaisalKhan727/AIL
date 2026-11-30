// Post orders (site instructions): the pure half. Versions, which ones a
// guard still has to acknowledge, and a small, safe markdown renderer.

export const POST_ORDER_MAX_BODY = 20_000;
export const FORMAT_HINT = "Plain text with simple formatting: # Heading, - bullet, 1. numbered, **bold**, *italic*, [link](https://…).";

export interface OrderVersions {
  id: string;
  title: string;
  /** Published versions (at least the current one) with whether each needs a fresh acknowledgement. */
  versions: { version: number; requireAck: boolean }[];
}

export interface GuardAck { postOrderId: string; version: number }

/**
 * The version a guard must have acknowledged: the latest version published
 * with "requires acknowledgement" (minor corrections don't reset it). Zero
 * when nothing needs acknowledging.
 */
export function requiredVersion(versions: { version: number; requireAck: boolean }[]): number {
  let need = 0;
  for (const v of versions) if (v.requireAck && v.version > need) need = v.version;
  // The first version always needs acknowledging, whatever its flag says.
  if (!need && versions.length) need = Math.min(...versions.map((v) => v.version));
  return need;
}

/** Post orders this guard hasn't acknowledged (at the required version or later). */
export function pendingOrders<T extends OrderVersions>(orders: T[], acks: GuardAck[]): (T & { requiredVersion: number; current: number })[] {
  const best = new Map<string, number>();
  for (const a of acks) best.set(a.postOrderId, Math.max(best.get(a.postOrderId) ?? 0, a.version));
  const out: (T & { requiredVersion: number; current: number })[] = [];
  for (const o of orders) {
    if (!o.versions.length) continue;
    const need = requiredVersion(o.versions);
    const current = Math.max(...o.versions.map((v) => v.version));
    if ((best.get(o.id) ?? 0) < need) out.push({ ...o, requiredVersion: need, current });
  }
  return out;
}

export const POST_ORDERS_REQUIRED = "post_orders_required";

export function gateMessage(siteName: string, n: number): string {
  return `Read and acknowledge the ${n === 1 ? "post order" : `${n} post orders`} for ${siteName} before you clock in.`;
}

// ---------------------------------------------------------------------------
// Markdown-lite: headings (#, ##, ###), bullet and numbered lists, **bold**,
// *italic*, `code`, https links and paragraphs. Everything is HTML-escaped
// first; the only tags in the output are the ones produced here.
// ---------------------------------------------------------------------------

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function inline(escaped: string): string {
  return escaped
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
    // [text](https://…) — only https links, opened in a new tab without a referrer.
    .replace(/\[([^\]]+)\]\((https:\/\/[^\s)"<>]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer nofollow">$1</a>');
}

export function renderMarkdown(src: string): string {
  const lines = escapeHtml(src.replace(/\r\n?/g, "\n")).split("\n");
  const out: string[] = [];
  let list: "ul" | "ol" | null = null;
  let para: string[] = [];
  const flushPara = () => { if (para.length) { out.push(`<p>${inline(para.join(" "))}</p>`); para = []; } };
  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    const ul = /^\s*[-*]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (!line.trim()) { flushPara(); closeList(); continue; }
    if (h) { flushPara(); closeList(); const n = h[1].length + 1; out.push(`<h${n}>${inline(h[2])}</h${n}>`); continue; }
    if (ul || ol) {
      flushPara();
      const kind = ul ? "ul" : "ol";
      if (list !== kind) { closeList(); out.push(`<${kind}>`); list = kind; }
      out.push(`<li>${inline((ul ?? ol)![1])}</li>`);
      continue;
    }
    closeList();
    para.push(line.trim());
  }
  flushPara();
  closeList();
  return out.join("");
}
