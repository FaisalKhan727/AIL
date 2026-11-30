"use client";
import * as React from "react";
import { useForm } from "react-hook-form";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { AllowancePicker } from "@/components/payroll/allowance-picker";

interface FormValues {
  firstName: string;
  lastName: string;
  phone: string;
  email?: string;
  licenceNumber?: string;
  licenceExpiry?: string;
  payRate?: string;
  employmentType?: string;
  permanentNight?: boolean;
  isSupervisor?: boolean;
  allowances?: string[];
  payrollRef?: string;
  notes?: string;
  active?: boolean;
}

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  initial?: Partial<FormValues> & { id?: string };
  onSaved?: () => void;
}

export function GuardFormDialog({ open, onOpenChange, initial, onSaved }: Props) {
  const { register, handleSubmit, reset, watch, setValue, formState: { isSubmitting, errors } } = useForm<FormValues>({
    defaultValues: { active: true, ...initial },
  });
  const { toast } = useToast();

  React.useEffect(() => {
    if (open) reset({ active: true, employmentType: "CASUAL", allowances: [], ...initial });
  }, [open, initial, reset]);

  const onSubmit = async (values: FormValues) => {
    try {
      const payload = {
        ...values,
        payRate: values.payRate ? Number(values.payRate) : undefined,
      };
      if (initial?.id) {
        await api(`/api/guards/${initial.id}`, { method: "PATCH", body: JSON.stringify(payload) });
        toast({ title: "Employee updated", variant: "success" });
      } else {
        await api(`/api/guards`, { method: "POST", body: JSON.stringify(payload) });
        toast({ title: "Employee added", description: "Mandatory training has been assigned.", variant: "success" });
      }
      onOpenChange(false);
      onSaved?.();
    } catch (e: unknown) {
      toast({ title: "Save failed", description: e instanceof Error ? e.message : "Unknown error", variant: "error" });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{initial?.id ? "Edit employee" : "Add employee"}</DialogTitle>
          <DialogDescription>They sign in to the Vigilo app with a code texted to their mobile, and are assigned the mandatory training.</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>First name</Label>
              <Input {...register("firstName", { required: true })} />
            </div>
            <div className="space-y-1">
              <Label>Last name</Label>
              <Input {...register("lastName", { required: true })} />
            </div>
          </div>
          <div className="space-y-1">
            <Label>Mobile</Label>
            <Input placeholder="0412 345 678" inputMode="tel" {...register("phone", { required: true, pattern: /^[\d\s+()-]{8,20}$/ })} />
            {errors.phone && <p className="text-xs text-destructive">Enter a mobile like 0412 345 678.</p>}
          </div>
          <div className="space-y-1">
            <Label>Email</Label>
            <Input type="email" {...register("email")} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>Licence #</Label>
              <Input {...register("licenceNumber")} />
            </div>
            <div className="space-y-1">
              <Label>Licence expiry</Label>
              <Input type="date" {...register("licenceExpiry")} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>Employment</Label>
              <Select {...register("employmentType")}>
                <option value="CASUAL">Casual</option>
                <option value="PART_TIME">Part-time</option>
                <option value="FULL_TIME">Full-time</option>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Base pay rate ($/hr)</Label>
              <Input type="number" step="0.01" {...register("payRate")} />
            </div>
          </div>
          <p className="-mt-1 text-xs text-muted-foreground">
            Before casual loading and penalties. Award minimum from 1 July 2026: Level 1 $28.42, Level 3 $29.73. Payroll adds loadings from the pay rules.
          </p>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" {...register("permanentNight")} />
            <span>Permanent night worker<span className="block text-xs text-muted-foreground">Most rostered shifts include midnight to 6am (award cl. 20.3). Weekday night hours are paid at 130%, or 155% for casuals.</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" {...register("isSupervisor")} />
            <span>Supervisor<span className="block text-xs text-muted-foreground">Can carry out site inspections from the staff app.</span></span>
          </label>
          <AllowancePicker
            idPrefix="g-allow"
            value={watch("allowances") ?? []}
            onChange={(v: string[]) => setValue("allowances", v, { shouldDirty: true })}
            hint="Paid on every shift this guard works, e.g. first aid if they're the site's designated first aider. One-off claims (meals, km) go on the timesheet."
          />
          <div className="space-y-1">
            <Label>Payroll ID (optional)</Label>
            <Input placeholder="Employee code in your payroll system" {...register("payrollRef")} />
          </div>
          <div className="space-y-1">
            <Label>Notes</Label>
            <Textarea rows={2} {...register("notes")} />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" {...register("active")} /> Active
          </label>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={isSubmitting}>{initial?.id ? "Save" : "Create"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
