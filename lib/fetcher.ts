export async function api<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    let payload: unknown = null;
    try { payload = await res.json(); } catch { /* ignore */ }
    // The company turned on required two-step sign-in (lib/api.ts).
    if (res.status === 403 && (payload as { code?: unknown } | null)?.code === "mfa_enrolment_required" && typeof window !== "undefined") window.location.href = "/mfa-setup";
    const msg =
      (typeof payload === "object" && payload && "error" in payload && typeof (payload as { error?: unknown }).error === "string")
        ? (payload as { error: string }).error
        : `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

/** One page of a paginated array endpoint (lib/pagination.ts): the rows, the next page's cursor and the total, when sent. */
export async function apiPage<T = unknown>(url: string, cursor?: string | null): Promise<{ items: T[]; nextCursor: string | null; total: number | null }> {
  const u = cursor ? `${url}${url.includes("?") ? "&" : "?"}cursor=${encodeURIComponent(cursor)}` : url;
  const res = await fetch(u, { headers: { "content-type": "application/json" } });
  if (!res.ok) {
    let payload: unknown = null;
    try { payload = await res.json(); } catch { /* ignore */ }
    throw new Error(typeof payload === "object" && payload && typeof (payload as { error?: unknown }).error === "string" ? (payload as { error: string }).error : `Request failed (${res.status})`);
  }
  const total = res.headers.get("x-total-count");
  return { items: (await res.json()) as T[], nextCursor: res.headers.get("x-next-cursor"), total: total === null ? null : Number(total) };
}
