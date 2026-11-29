"use client";
// Shell state shared by the sidebar, top bar, command palette and keyboard
// shortcuts: sidebar collapse (kept in a cookie so the server renders the
// right width), theme (light, dark or system) and the open overlays.
import * as React from "react";

export type ThemeChoice = "light" | "dark" | "system";

interface Shell {
  collapsed: boolean;
  toggleSidebar: () => void;
  theme: ThemeChoice;
  setTheme: (t: ThemeChoice) => void;
  paletteOpen: boolean;
  openPalette: () => void;
  closePalette: () => void;
  shortcutsOpen: boolean;
  openShortcuts: () => void;
  closeShortcuts: () => void;
}

const Ctx = React.createContext<Shell | null>(null);

export function useShell(): Shell {
  const v = React.useContext(Ctx);
  if (!v) throw new Error("useShell outside ShellProvider");
  return v;
}

function applyTheme(t: ThemeChoice) {
  const dark = t === "dark" || (t === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
}

export function ShellProvider({ initialCollapsed, children }: { initialCollapsed: boolean; children: React.ReactNode }) {
  const [collapsed, setCollapsed] = React.useState(initialCollapsed);
  const [theme, setThemeState] = React.useState<ThemeChoice>("light");
  const [paletteOpen, setPalette] = React.useState(false);
  const [shortcutsOpen, setShortcuts] = React.useState(false);

  React.useEffect(() => {
    let t: ThemeChoice = "light";
    try { const s = localStorage.getItem("vigilo-theme"); if (s === "dark" || s === "system") t = s; } catch { /* private mode */ }
    setThemeState(t);
    if (t !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const on = () => applyTheme("system");
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  const value = React.useMemo<Shell>(() => ({
    collapsed,
    toggleSidebar: () => setCollapsed((c) => {
      document.cookie = `vigilo-sidebar=${c ? "open" : "collapsed"}; path=/; max-age=31536000; samesite=lax`;
      return !c;
    }),
    theme,
    setTheme: (t) => {
      setThemeState(t);
      try { localStorage.setItem("vigilo-theme", t); } catch { /* private mode */ }
      applyTheme(t);
    },
    paletteOpen,
    openPalette: () => setPalette(true),
    closePalette: () => setPalette(false),
    shortcutsOpen,
    openShortcuts: () => setShortcuts(true),
    closeShortcuts: () => setShortcuts(false),
  }), [collapsed, theme, paletteOpen, shortcutsOpen]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

