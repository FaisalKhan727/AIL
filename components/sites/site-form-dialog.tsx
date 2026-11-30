"use client";
import * as React from "react";
import { useForm } from "react-hook-form";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { AllowancePicker } from "@/components/payroll/allowance-picker";

interface FormValues {
  name: string;
  address: string;
  contactName?: string;
  contactPhone?: string;
  billRate?: string | null;
  notes?: string;
  active?: boolean;
  allowances?: string[];
  state?: string | null;
  latitude?: string | number | null;
  longitude?: string | number | null;
  geofenceM?: string | number;
}

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  initial?: Partial<FormValues> & { id?: string };
  onSaved?: () => void;
}

export function SiteFormDialog({ open, onOpenChange, initial, onSaved }: Props) {
  const { register, handleSubmit, reset, watch, setValue, formState: { isSubmitting } } = useForm<FormValues>({
    defaultValues: { active: true, ...initial },
  });
  const { toast } = useToast();
  React.useEffect(() => { if (open) reset({ active: true, allowances: [], geofenceM: 200, ...initial }); }, [open, initial, reset]);

  const onSubmit = async (raw: FormValues) => {
    const values = { ...raw, latitude: raw.latitude === "" ? null : raw.latitude, longitude: raw.longitude === "" ? null : raw.longitude, geofenceM: raw.geofenceM === "" || raw.geofenceM == null ? undefined : Number(raw.geofenceM) };
    try {
      if (initial?.id) {
        await api(`/api/sites/${initial.id}`, { method: "PATCH", body: JSON.stringify(values) });
        toast({ title: "Site updated", variant: "success" });
      } else {
        await api(`/api/sites`, { method: "POST", body: JSON.stringify(values) });
        toast({ title: "Site created", variant: "success" });
      }
      onOpenChange(false);
      onSaved?.();
    } catch (e: unknown) {
      toast({ title: "Save failed", description: e instanceof Error ? e.message : "", variant: "error" });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader><DialogTitle>{initial?.id ? "Edit site" : "Add site"}</DialogTitle></DialogHeader>
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-3">
          <div className="space-y-1"><Label>Name</Label><Input {...register("name", { required: true })} /></div>
          <div className="space-y-1"><Label>Address</Label><Input {...register("address", { required: true })} /></div>
          <div className="space-y-1">
            <Label htmlFor="s-state">State</Label>
            <select id="s-state" className="h-9 w-full rounded-md border bg-background px-2 text-sm" {...register("state")}>
              <option value="">Company&apos;s home state</option>
              {["VIC", "NSW", "QLD", "SA", "WA", "TAS", "ACT", "NT"].map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <p className="text-xs text-muted-foreground">Decides which state public holidays apply to shifts here.</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1"><Label>Contact name</Label><Input {...register("contactName")} /></div>
            <div className="space-y-1"><Label>Contact phone</Label><Input {...register("contactPhone")} /></div>
          </div>
          <div className="space-y-1">
            <Label>Bill rate ($ per guard-hour, ex GST)</Label>
            <Input type="number" step="0.01" min="0" placeholder="e.g. 58.00" {...register("billRate")} />
            <p className="text-xs text-muted-foreground">Used to invoice the client for approved hours at this site. Leave blank if the site isn&apos;t billed hourly.</p>
          </div>
          <AllowancePicker
            idPrefix="s-allow"
            value={watch("allowances") ?? []}
            onChange={(v: string[]) => setValue("allowances", v, { shouldDirty: true })}
            hint="Paid to every guard on every shift at this site, e.g. the aviation allowance at an airport."
          />
          <fieldset className="space-y-2 rounded-md border p-3">
            <legend className="px-1 text-[13px] font-medium">Clock-in location</legend>
            <div className="grid grid-cols-[1fr_1fr_110px] gap-2">
              <div className="space-y-1"><Label htmlFor="s-lat">Latitude</Label><Input id="s-lat" inputMode="decimal" placeholder="-37.8225" {...register("latitude")} /></div>
              <div className="space-y-1"><Label htmlFor="s-lng">Longitude</Label><Input id="s-lng" inputMode="decimal" placeholder="144.9580" {...register("longitude")} /></div>
              <div className="space-y-1"><Label htmlFor="s-geo">Radius (m)</Label><Input id="s-geo" type="number" min="25" max="5000" step="5" {...register("geofenceM")} /></div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => {
                if (!navigator.geolocation) return toast({ title: "This browser can't share its location", variant: "error" });
                navigator.geolocation.getCurrentPosition(
                  (p) => { setValue("latitude", p.coords.latitude.toFixed(6), { shouldDirty: true }); setValue("longitude", p.coords.longitude.toFixed(6), { shouldDirty: true }); },
                  () => toast({ title: "Couldn't get your location", description: "Allow location access, or paste the coordinates from a map.", variant: "error" }),
                  { enableHighAccuracy: true, timeout: 10000 },
                );
              }}>Use my current location</Button>
              {watch("latitude") && watch("longitude") ? (
                <a className="text-[12px] text-primary hover:underline" target="_blank" rel="noreferrer" href={`https://www.openstreetmap.org/?mlat=${watch("latitude")}&mlon=${watch("longitude")}#map=17/${watch("latitude")}/${watch("longitude")}`}>Check on a map ↗</a>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">Staff clocking in further than the radius from this point are flagged (or blocked, depending on Settings). Leave blank to skip the location check. In Google Maps, right-click the entrance to copy its coordinates.</p>
          </fieldset>
          <div className="space-y-1"><Label>Notes</Label><Textarea rows={2} {...register("notes")} /></div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" {...register("active")} /> Active</label>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={isSubmitting}>{initial?.id ? "Save" : "Create"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
