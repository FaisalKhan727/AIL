"use client";
import * as React from "react";
import { cn } from "@/lib/utils";
import { ShellProvider, useShell } from "@/components/shell/shell-context";
import { MobileBar, Sidebar, TopBar } from "@/components/shell/sidebar";
import { BottomTabs } from "@/components/shell/bottom-tabs";
import { CommandPalette, ShortcutsDialog, useGlobalShortcuts } from "@/components/shell/command-palette";

export function AppShell({ companyName, initialCollapsed, children }: { companyName: string; initialCollapsed: boolean; children: React.ReactNode }) {
  return (
    <ShellProvider initialCollapsed={initialCollapsed}>
      <Frame companyName={companyName}>{children}</Frame>
    </ShellProvider>
  );
}

function Frame({ companyName, children }: { companyName: string; children: React.ReactNode }) {
  const { collapsed } = useShell();
  useGlobalShortcuts();
  return (
    <div className="min-h-screen bg-background">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[60] focus:rounded-md focus:bg-card focus:px-3 focus:py-2 focus:text-[13px]">Skip to content</a>
      <Sidebar companyName={companyName} />
      <div className={cn("transition-[padding] duration-150", collapsed ? "md:pl-16" : "md:pl-56")}>
        <MobileBar companyName={companyName} />
        <TopBar />
        <main id="main" className="pb-tabbar md:pb-0">
          <div className="mx-auto max-w-[1600px] px-3 py-4 md:px-6 md:py-6">{children}</div>
        </main>
      </div>
      <BottomTabs />
      <CommandPalette />
      <ShortcutsDialog />
    </div>
  );
}
