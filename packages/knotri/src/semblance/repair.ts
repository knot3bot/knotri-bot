import type { PlanRepair } from "../harmony/verdict.js";
import { assertValidGraph } from "./graph.js";
import type { SemblanceGraph, SemblanceStep } from "./schema.js";
import { SemblanceGraphSchema } from "./schema.js";

/**
 * Apply the narrow repairs the verdict allows. Every edit is additive: nothing is deleted and no
 * step's action changes, so a repaired plan cannot quietly become a different plan.
 */
export function applyRepairs(
  graph: SemblanceGraph,
  repairs: readonly PlanRepair[],
): SemblanceGraph {
  const steps = graph.steps.map((step) => ({ ...step }));

  for (const repair of repairs) {
    if (repair.kind === "annotate_step") {
      const step = steps.find((candidate) => candidate.id === repair.stepId);
      if (step) step.note = step.note ? `${step.note}; ${repair.note}` : repair.note;
      continue;
    }
    if (repair.kind === "mark_step_skipped") {
      const step = steps.find((candidate) => candidate.id === repair.stepId);
      if (step) step.optional = true;
      continue;
    }
    const id = uniqueReviewId(steps, repair.afterStepId);
    const review: SemblanceStep = {
      id,
      intent: repair.note,
      action: "custom",
      requires: repair.afterStepId ? [repair.afterStepId] : [],
      risk: "low",
      optional: true,
    };
    steps.push(review);
  }

  return assertValidGraph(SemblanceGraphSchema.parse({ ...graph, steps }));
}

function uniqueReviewId(steps: readonly SemblanceStep[], afterStepId: string | null): string {
  const base = afterStepId ? `review-after-${afterStepId}` : "review";
  const taken = new Set(steps.map((step) => step.id));
  if (!taken.has(base)) return base;
  let index = 2;
  while (taken.has(`${base}-${index}`)) index += 1;
  return `${base}-${index}`;
}
