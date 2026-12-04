import * as z from "zod";
import { digestOf, Id, IsoDate } from "../primitives.js";
import type { TaskCovenant } from "./schema.js";
import { ApprovalPolicySchema, ForbiddenRuleSchema, TaskCovenantSchema } from "./schema.js";

/**
 * A policy pack is the floor of a Space: the red lines and approval limits that hold for every task
 * started in it, whoever starts it.
 *
 * The personal covenant answers "what is this person willing to let an agent do". A policy pack
 * answers a different question, "what does this team not do at all", and the difference matters at
 * one concrete point: a personal covenant is chosen by the caller. Without a floor, a task signed
 * under the loosest personal covenant is as good as the tightest one, and the promise that a task
 * may only ever narrow its contract has nothing underneath it to narrow from.
 *
 * It is a document, not a setting, for the same reason a receipt is: "which rules were in force on
 * the day this task ran" has to be answerable months later, and only a versioned, digested document
 * can answer it.
 */

/**
 * Where a pack came from. A Space inside an organization inherits the organization's floor and may
 * only tighten it, so the pack a task runs under can be a combination of two documents. The source
 * list says which two, and which version of each, without either document being copied in.
 */
export const PolicySourceSchema = z.object({
  scope: z.enum(["organization", "space"]),
  version: z.number().int().positive(),
  digest: z.string().min(1),
});
export type PolicySource = z.infer<typeof PolicySourceSchema>;

export const PolicyPackSchema = z.object({
  id: Id,
  version: z.number().int().positive(),
  forbidden: z.array(ForbiddenRuleSchema).default([]),
  approval: ApprovalPolicySchema,
  valuePriority: z.array(z.string().min(1)).default([]),
  /**
   * Every task must carry at least one criterion the kernel can check on its own. A pack can say
   * "no task of ours is accepted on somebody's say-so", which is a rule about evidence rather than
   * about forbidden actions, so it needs a field of its own.
   */
  requireEvidence: z.boolean().default(false),
  /**
   * Seal a finished task's receipt again when a delegated task lands after the first seal. Off
   * unless the Space asks for it: it writes a new document, and a document is never written twice
   * without somebody having decided that it may be.
   */
  autoReseal: z.boolean().default(false),
  /** Which documents this floor is made of. Empty for a pack published on its own. */
  sources: z.array(PolicySourceSchema).default([]),
  /** Why this version exists. Not part of the digest: it is a note about the rules, not a rule. */
  note: z.string().min(1).optional(),
  updatedAt: IsoDate.optional(),
});
export type PolicyPack = z.infer<typeof PolicyPackSchema>;

/**
 * The digest names the rules alone.
 *
 * `id` and `updatedAt` are left out on purpose: two versions with the same rules have to hash the
 * same, or a receipt could not be compared against a published pack without also comparing when it
 * was written. The note is left out for the same reason, and because editing an explanation must
 * never look like changing a red line.
 */
export function policyDigestOf(policy: PolicyPack): string {
  return digestOf({
    forbidden: policy.forbidden,
    approval: policy.approval,
    valuePriority: policy.valuePriority,
    requireEvidence: policy.requireEvidence,
  });
}

/**
 * What a task would have to change before it can run under this pack. Codes, not prose: the caller
 * decides whether to show them or to refuse.
 */
export function policyProblems(policy: PolicyPack, task: TaskCovenant): string[] {
  const parsed = PolicyPackSchema.parse(policy);
  const problems: string[] = [];
  if (parsed.requireEvidence) {
    const checkable = TaskCovenantSchema.parse(task).successCriteria.filter(
      (criterion) => criterion.kind !== "manual",
    );
    if (checkable.length === 0) problems.push("policy_requires_checkable_evidence");
  }
  return problems;
}
