import * as z from "zod";
import { Id, RiskClassSchema } from "../primitives.js";

/**
 * What a step does, not how a particular product does it. Capability needs are derived from this,
 * so a step never names a worker.
 */
export const StepActionSchema = z.enum([
  "navigate",
  "extract",
  "click",
  "type",
  "run",
  "upload",
  "download",
  "capture",
  "custom",
]);
export type StepAction = z.infer<typeof StepActionSchema>;

export const SemblanceStepSchema = z.object({
  id: Id,
  /** What this step is for. The executor decides how; the kernel only checks the result. */
  intent: z.string().min(1),
  action: StepActionSchema,
  target: z.string().min(1).optional(),
  /** Ids that must finish first: the graph edges. */
  requires: z.array(Id).default([]),
  risk: RiskClassSchema.default("low"),
  /** A skipped optional step is not drift, so a plan can survive a site that lacks it. */
  optional: z.boolean().default(false),
  /** Kernel-side note from a repair. Never sent to a worker as an instruction. */
  note: z.string().min(1).optional(),
});
export type SemblanceStep = z.infer<typeof SemblanceStepSchema>;

export const SemblanceGraphSchema = z.object({
  rootGoal: z.string().min(1),
  steps: z.array(SemblanceStepSchema).min(1),
  /** Where execution can restart without repeating side effects. */
  rollbackPoint: Id,
});
export type SemblanceGraph = z.infer<typeof SemblanceGraphSchema>;

/** The part of a graph one dispatch covers, closed over `requires`. */
export const SemblanceSubgraphSchema = z.object({
  rootGoal: z.string().min(1),
  steps: z.array(SemblanceStepSchema).min(1),
  rollbackPoint: Id,
});
export type SemblanceSubgraph = z.infer<typeof SemblanceSubgraphSchema>;
