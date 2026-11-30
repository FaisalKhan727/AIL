"use client";
// ⌘K / Ctrl+K: jump to any page, run common actions, or find an employee,
// location, client or invoice. Also owns the global keyboard shortcuts.
import * as React from "react";
import { useRouter } from "next/navigation";
import { CornerDownLeft, Search } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/fetcher";
import { cn } from "@/lib/utils";
import { ALL_NAV } from "@/components/shell/nav";
import { useShellStatus } from "@/components/shell/sidebar";
import { useShell } from "@/components/shell/shell-context";

interface Item { id: string; group: string; title: string; sub?: string; href: string; hint?: string }

const ACTIONS: Item[] = [
  { id: "a-staff", group: "Actions", title: "Add an employee", href: "/guards?new=1" },
  { id: "a-import", group: "Actions", title: "Bulk import employees", href: "/guards?import=1" },
  { id: "a-roster", group: "Actions", title: "Create a roster", href: "/rosters?new=1" },
  { id: "a-ts", group: "Actions", title: "Approve timesheets", href: "/timesheets" },
  { id: "a-pay", group: "Actions", title: "Start a pay run", href: "/payroll" },
  { id: "a-inv", group: "Actions", title: "Create an invoice", href: "/invoicing" },
  { id: "a-course", group: "Actions", title: "Add a training course", href: "/training" },
];

const norm = (s: string) => s.toLowerCase();

export function CommandPalette() {
  const { modules } = useShellStatus();
  const router = useRouter();
  const { paletteOpen, closePalette } = useShell();
  const [q, setQ] = React.useState("");
  const [remote, setRemote] = React.useState<Item[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [sel, setSel] = React.useState(0);
  const listRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => { if (paletteOpen) { setQ(""); setRemote([]); setSel(0); } }, [paletteOpen]);

  React.useEffect(() => {
    if (q.trim().length < 2) { setRemote([]); return; }
    let live = true;
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const r = await api<{ results: { type: string; id: string; title: string; sub: string; href: string }[] }>(`/api/search?q=${encodeURIComponent(q.trim())}`);
        if (live) setRemote(r.results.map((x) => ({ id: `${x.type}-${x.id}`, group: `${x.type}s`, title: x.title, sub: x.sub, href: x.href })));
      } catch { if (live) setRemote([]); } finally { if (live) setLoading(false); }
    }, 150);
    return () => { live = false; clearTimeout(t); };
  }, [q]);

  const needle = norm(q.trim());
  const pages: Item[] = ALL_NAV.filter((n) => !n.module || modules[n.module]).filter((n) => !needle || norm(`${n.label} ${n.keywords ?? ""}`).includes(needle)).map((n) => ({ id: n.href, group: "Pages", title: n.label, href: n.href, hint: n.key ? `G ${n.key.toUpperCase()}` : undefined }));
  const actions = ACTIONS.filter((a) => !needle || norm(a.title).includes(needle));
  const items = [...remote, ...actions, ...pages].slice(0, 40);
  React.useEffect(() => { setSel(0); }, [q, remote.length]);

  function go(it: Item | undefined) {
    if (!it) return;
    closePalette();
    router.push(it.href);
  }
  function onKey(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); go(items[sel]); }
  }
  React.useEffect(() => { listRef.current?.querySelector(`[data-idx="${sel}"]`)?.scrollIntoView({ block: "nearest" }); }, [sel]);

  let lastGroup = "";
  return (
    <Dialog open={paletteOpen} onOpenChange={(v) => { if (!v) closePalette(); }}>
      <DialogContent className="gap-0 overflow-hidden p-0 sm:top-[18%] sm:max-w-xl sm:translate-y-0">
        <DialogHeader className="sr-only"><DialogTitle>Search</DialogTitle><DialogDescription>Search pages, actions and records</DialogDescription></DialogHeader>
        <div className="flex items-center gap-2 border-b px-3">
          <Search className="h-4 w-4 text-muted-foreground" strokeWidth={1.75} />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onKey}
            placeholder="Search employees, locations, clients, invoices or pages"
            className="h-12 flex-1 bg-transparent text-[14px] outline-none placeholder:text-muted-foreground"
            aria-label="Search"
            role="combobox"
            aria-expanded
            aria-controls="palette-list"
            aria-activedescendant={items[sel] ? `pal-${sel}` : undefined}
          />
          {loading && <span className="text-[12px] text-muted-foreground">Searching…</span>}
        </div>
        <div ref={listRef} id="palette-list" role="listbox" className="max-h-[min(60vh,420px)] overflow-y-auto p-1.5">
          {items.length === 0 && <p className="px-3 py-8 text-center text-[13px] text-muted-foreground">{q.trim().length >= 2 && !loading ? `Nothing matches "${q.trim()}".` : "Type to search."}</p>}
          {items.map((it, i) => {
            const header = it.group !== lastGroup ? it.group : null;
            lastGroup = it.group;
            return (
              <React.Fragment key={it.id}>
                {header && <div className="px-2 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">{header}</div>}
                <button
                  id={`pal-${i}`}
                  data-idx={i}
                  role="option"
                  aria-selected={i === sel}
                  onMouseMove={() => setSel(i)}
                  onClick={() => go(it)}
                  className={cn("flex h-9 w-full items-center gap-3 rounded-md px-2 text-left text-[13px]", i === sel ? "bg-muted" : "")}
                >
                  <span className="min-w-0 flex-1 truncate">
                    {it.title}
                    {it.sub && <span className="ml-2 text-muted-foreground">{it.sub}</span>}
                  </span>
                  {it.hint && <kbd className="kbd">{it.hint}</kbd>}
                  {i === sel && <CornerDownLeft className="h-3.5 w-3.5 text-muted-foreground" strokeWidth={1.75} />}
                </button>
              </React.Fragment>
            );
          })}
        </div>
        <div className="flex items-center gap-3 border-t px-3 py-2 text-[11px] text-muted-foreground">
          <span><kbd className="kbd">↑</kbd> <kbd className="kbd">↓</kbd> move</span>
          <span><kbd className="kbd">↵</kbd> open</span>
          <span><kbd className="kbd">esc</kbd> close</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export const SHORTCUTS: [string, string][] = [
  ["⌘ K  or  /", "Search and jump anywhere"],
  ["[", "Collapse or expand the sidebar"],
  ["?", "Show keyboard shortcuts"],
  ...ALL_NAV.filter((n) => n.key).map((n) => [`G then ${n.key!.toUpperCase()}`, `Go to ${n.label}`] as [string, string]),
];

export function ShortcutsDialog() {
  const { shortcutsOpen, closeShortcuts } = useShell();
  return (
    <Dialog open={shortcutsOpen} onOpenChange={(v) => { if (!v) closeShortcuts(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Keyboard shortcuts</DialogTitle><DialogDescription>They work anywhere except while typing in a field.</DialogDescription></DialogHeader>
        <dl className="divide-y text-[13px]">
          {SHORTCUTS.map(([k, d]) => (
            <div key={k} className="flex items-center justify-between py-2"><dt className="text-muted-foreground">{d}</dt><dd><kbd className="kbd">{k}</kbd></dd></div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}

/** Global shortcuts. Ignored while typing in inputs. */
export function useGlobalShortcuts() {
  const router = useRouter();
  const { openPalette, toggleSidebar, openShortcuts } = useShell();
  React.useEffect(() => {
    let pendingG = 0;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); openPalette(); return; }
      const t = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (e.key === "/") { e.preventDefault(); openPalette(); return; }
      if (e.key === "?") { e.preventDefault(); openShortcuts(); return; }
      if (e.key === "[") { e.preventDefault(); toggleSidebar(); return; }
      if (e.key.toLowerCase() === "g") { pendingG = Date.now(); return; }
      if (pendingG && Date.now() - pendingG < 1200) {
        pendingG = 0;
        const target = ALL_NAV.find((n) => n.key === e.key.toLowerCase());
        if (target) { e.preventDefault(); router.push(target.href); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, openPalette, toggleSidebar, openShortcuts]);
}
