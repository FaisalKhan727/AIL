import { z } from "zod";
import { DAYS, validTime } from "@/lib/scheduling/patterns";

export const patternSchema = z.object({
  name: z.string().trim().min(1, "Give the shift a name").max(40),
  startTime: z.string().refine(validTime, "Use a time like 08:00"),
  endTime: z.string().refine(validTime, "Use a time like 16:00"),
  daysOfWeek: z.array(z.enum(DAYS)).min(1, "Pick at least one day"),
  headcount: z.coerce.number().int().min(1).max(50),
  role: z.string().trim().max(40).nullish(),
  active: z.boolean().optional(),
});

