import type { KnotriSubmitInput } from "@rakazo/contracts";
import type { SemblanceGraph } from "@rakazo/knotri";
import { SemblanceGraphSchema } from "@rakazo/knotri";

/** Maps the API's loose plan onto the kernel's graph, which is the only validator. */
export function toSemblanceGraph(input: KnotriSubmitInput["graph"]): SemblanceGraph {
  return SemblanceGraphSchema.parse({
    rootGoal: input.rootGoal,
    rollbackPoint: input.rollbackPoint ?? input.steps[0]?.id,
    steps: input.steps.map((step) => ({
      id: step.id,
      intent: step.intent,
      action: step.actionKind,
      ...(step.target ? { target: step.target } : {}),
      requires: step.dependsOn,
      optional: step.optional,
      risk: step.risk ?? "low",
    })),
  });
}
