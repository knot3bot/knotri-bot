import { actionMatchesRule } from "./gate.js";
import type { PolicyPack } from "./policy.js";
import { PolicyPackSchema } from "./policy.js";
import type { EffectiveCovenant } from "./schema.js";

/**
 * What a new floor would do to the tasks that are already running.
 *
 * Publishing a pack is not retroactive: a task froze its covenant when it was submitted, and that
 * copy is what the gate reads at every step. So the honest question is not "would these tasks have
 * been allowed to start" but "is there a step of theirs the new floor would now refuse". A task
 * whose plan already names a newly forbidden action will be stopped at that step, after somebody
 * has paid for the work before it, and that is worth knowing before the pack is published rather
 * than after.
 *
 * The evidence rule is checked the same way: a plan with only manual criteria cannot satisfy a pack
 * that requires checkable evidence, and it would be refused at the next gate rather than at submit.
 *
 * Matching uses the gate's own matcher. A preview built on a second implementation would eventually
 * disagree with the refusal it is previewing.
 */
export type PolicyImpactTask = {
  taskId: string;
  objective: string;
  covenant: EffectiveCovenant;
  steps: readonly { id: string; action: string; target?: string | undefined }[];
};

export type PolicyImpact = {
  taskId: string;
  objective: string;
  /** Stable codes, such as `policy_requires_checkable_evidence`. */
  problems: string[];
  /** Forbidden rules of the new pack that already match a step of this plan. */
  rules: string[];
  /** The steps that would be refused, so a reader can see where the task would stop. */
  steps: string[];
};

export function policyImpactOf(
  policy: PolicyPack,
  tasks: readonly PolicyImpactTask[],
): PolicyImpact[] {
  const pack = PolicyPackSchema.parse(policy);
  const impacted: PolicyImpact[] = [];

  for (const task of tasks) {
    const problems: string[] = [];
    if (pack.requireEvidence) {
      const checkable = task.covenant.successCriteria.filter(
        (criterion) => criterion.kind !== "manual",
      );
      if (checkable.length === 0) problems.push("policy_requires_checkable_evidence");
    }

    const rules = new Set<string>();
    const steps = new Set<string>();
    for (const step of task.steps) {
      for (const rule of pack.forbidden) {
        if (!actionMatchesRule(rule, { kinds: [step.action], target: step.target })) continue;
        rules.add(rule.id);
        steps.add(step.id);
      }
    }

    if (problems.length === 0 && rules.size === 0) continue;
    impacted.push({
      taskId: task.taskId,
      objective: task.objective,
      problems,
      rules: [...rules].sort(),
      steps: [...steps].sort(),
    });
  }

  return impacted.sort((left, right) => (left.taskId < right.taskId ? -1 : 1));
}
