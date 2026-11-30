"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/fetcher";

export interface FieldSettings {
  settings: Record<string, string | undefined>;
  sites: { siteId: string; name: string; welfareIntervalMins: number | null }[];
  canEditPortal: boolean;
}

export function useFieldSettings() {
  const qc = useQueryClient();
  const q = useQuery<FieldSettings>({ queryKey: ["field-settings"], queryFn: () => api(`/api/field-ops/settings`) });
  const save = async (body: { settings?: Record<string, unknown>; sites?: { siteId: string; welfareIntervalMins: number | null }[] }) => {
    await api(`/api/field-ops/settings`, { method: "PATCH", body: JSON.stringify(body) });
    await qc.invalidateQueries({ queryKey: ["field-settings"] });
  };
  return { ...q, save };
}
