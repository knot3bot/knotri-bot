import * as z from "zod";
import { Id, IsoDate, RiskClassSchema } from "../primitives.js";

/**
 * A success criterion the kernel can check without a model. `manual` is the escape hatch for
 * goals only a person can judge: the kernel never assumes it passed.
 */
export const SuccessCriterionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text_present"), value: z.string().min(1) }),
  z.object({
    kind: z.literal("count_at_least"),
    value: z.number().int().positive(),
    unit: z.enum(["actions", "files", "screenshots"]).default("actions"),
  }),
  z.object({ kind: z.literal("artifact_kind"), value: z.enum(["text", "screenshot", "file"]) }),
  z.object({ kind: z.literal("manual"), value: z.string().min(1) }),
]);
export type SuccessCriterion = z.infer<typeof SuccessCriterionSchema>;

/**
 * `label` is the only part a worker ever sees. `reason` explains the red line to the person and
 * stays inside the kernel, so a contract never leaks its own reasoning to the executor.
 */
export const ForbiddenRuleSchema = z.object({
  id: Id,
  label: z.string().min(1),
  actionKinds: z.array(z.string().min(1)).default([]),
  targets: z.array(z.string().min(1)).default([]),
  reason: z.string().min(1).optional(),
});
export type ForbiddenRule = z.infer<typeof ForbiddenRuleSchema>;

export const ApprovalPolicySchema = z.object({
  /** False means a person approves before the worker runs. */
  autoApprove: z.boolean(),
  riskTriggers: z.array(z.string().min(1)).default([]),
  riskClass: RiskClassSchema,
});
export type ApprovalPolicy = z.infer<typeof ApprovalPolicySchema>;

/** Long-lived rules that belong to a person or a team, not to one task. */
export const PersonalCovenantSchema = z.object({
  id: Id,
  version: z.number().int().positive(),
  forbidden: z.array(ForbiddenRuleSchema).default([]),
  approval: ApprovalPolicySchema,
  valuePriority: z.array(z.string().min(1)).default([]),
  updatedAt: IsoDate.optional(),
});
export type PersonalCovenant = z.infer<typeof PersonalCovenantSchema>;

/** Rules bound to one task. A task may tighten the personal covenant, never loosen it. */
export const TaskCovenantSchema = z.object({
  id: Id.optional(),
  objective: z.string().min(1),
  successCriteria: z.array(SuccessCriterionSchema).min(1),
  forbidden: z.array(ForbiddenRuleSchema).default([]),
  approval: ApprovalPolicySchema.optional(),
  valuePriority: z.array(z.string().min(1)).optional(),
});
export type TaskCovenant = z.infer<typeof TaskCovenantSchema>;

/** The frozen contract a task runs under. Its digest travels with every dispatch. */
export const EffectiveCovenantSchema = z.object({
  covenantId: Id,
  version: z.number().int().positive(),
  objective: z.string().min(1),
  successCriteria: z.array(SuccessCriterionSchema).min(1),
  forbidden: z.array(ForbiddenRuleSchema),
  approval: ApprovalPolicySchema,
  valuePriority: z.array(z.string()),
  digest: z.string().min(1),
  /**
   * The Space policy this task was frozen under, when the Space had one. Stored with the covenant so
   * a receipt can name the floor without asking whether the policy has since changed. Defaults to
   * null so a covenant written before policy packs existed still reads back.
   */
  policyDigest: z.string().min(1).nullable().default(null),
  /** Field names deliberately kept out of the wire snippet. Kept for audit, never sent. */
  redactedFromSnippet: z.array(z.string()),
});
export type EffectiveCovenant = z.infer<typeof EffectiveCovenantSchema>;

/** What a worker receives: the contract's boundaries without the contract's reasoning. */
export const CovenantSnippetSchema = z.object({
  covenantId: Id,
  version: z.number().int().positive(),
  digest: z.string().min(1),
  objective: z.string().min(1),
  successCriteria: z.array(SuccessCriterionSchema),
  forbidden: z.array(z.object({ id: Id, label: z.string().min(1) })),
  approval: z.object({
    autoApprove: z.boolean(),
    riskTriggers: z.array(z.string()),
    riskClass: RiskClassSchema,
  }),
  valuePriority: z.array(z.string()),
});
export type CovenantSnippet = z.infer<typeof CovenantSnippetSchema>;

/** Project an effective covenant onto what may cross the trust boundary. */
export function toSnippet(covenant: EffectiveCovenant): CovenantSnippet {
  return CovenantSnippetSchema.parse({
    covenantId: covenant.covenantId,
    version: covenant.version,
    digest: covenant.digest,
    objective: covenant.objective,
    successCriteria: covenant.successCriteria,
    forbidden: covenant.forbidden.map((rule) => ({ id: rule.id, label: rule.label })),
    approval: covenant.approval,
    valuePriority: covenant.valuePriority,
  });
}
