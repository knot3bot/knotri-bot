import * as z from "zod";
import type { EffectiveCovenant, ForbiddenRule, SuccessCriterion } from "../covenant/schema.js";
import { Id, RiskClassSchema } from "../primitives.js";
import { findForbiddenConflicts, topologicalOrder } from "../semblance/graph.js";
import type { SemblanceGraph } from "../semblance/schema.js";
import { SemblanceGraphSchema, StepActionSchema } from "../semblance/schema.js";

/**
 * What a planner is allowed to return. A model produces this; so does a person drawing the graph
 * by hand. Both go through the same validation, because a planner that can skip validation is a
 * planner that can smuggle a forbidden action past the covenant.
 */
export const PlanDraftStepSchema = z.object({
  id: Id,
  intent: z.string().min(1),
  action: StepActionSchema,
  target: z.string().min(1).optional(),
  requires: z.array(Id).default([]),
  risk: RiskClassSchema.default("low"),
  optional: z.boolean().default(false),
});
export type PlanDraftStep = z.infer<typeof PlanDraftStepSchema>;

export const PlanDraftSchema = z.object({
  rootGoal: z.string().min(1),
  steps: z.array(PlanDraftStepSchema).min(1),
  rollbackPoint: Id.optional(),
});
export type PlanDraft = z.infer<typeof PlanDraftSchema>;

export type PlannerInput = {
  objective: string;
  successCriteria: readonly SuccessCriterion[];
  forbidden: readonly ForbiddenRule[];
  /** Optional scaffolding from a template, a previous run, or the operator. */
  hints?: {
    target?: string;
    steps?: readonly { intent: string; action: PlanDraftStep["action"] }[];
  };
  maxSteps?: number;
};

/**
 * The planner port. `name` is recorded with the graph so a verdict can point at what planned it.
 * Implementations may call a model, a template, or a person; the kernel only cares that the result
 * survives `normalizePlan`.
 */
export type Planner = {
  readonly name: string;
  plan(input: PlannerInput): Promise<PlanDraft> | PlanDraft;
};

export class PlanRejectedError extends Error {
  constructor(
    readonly problems: string[],
    message = `Plan rejected: ${problems.join("; ")}`,
  ) {
    super(message);
    this.name = "PlanRejectedError";
  }
}

const DEFAULT_MAX_STEPS = 24;
/** Above this a plan stops being reviewable by a human, which is the point of having a plan. */
const REVIEWABLE_STEPS = 12;

/**
 * Structural and covenant validation in one place: ids, edges, cycles, rollback point, and every
 * action the covenant forbids. It returns warnings for things a person should look at, and throws
 * for things that must not run at all.
 */
export function normalizePlan(
  draft: PlanDraft,
  options: { covenant?: EffectiveCovenant; maxSteps?: number } = {},
): { graph: SemblanceGraph; warnings: string[] } {
  const parsed = PlanDraftSchema.parse(draft);
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
  const problems: string[] = [];

  if (parsed.steps.length > maxSteps) {
    problems.push(`too_many_steps:${parsed.steps.length}>${maxSteps}`);
  }

  const ids = new Set<string>();
  for (const step of parsed.steps) {
    if (ids.has(step.id)) problems.push(`duplicate_step_id:${step.id}`);
    ids.add(step.id);
  }
  for (const step of parsed.steps) {
    if (step.requires.includes(step.id)) problems.push(`self_dependency:${step.id}`);
    for (const required of step.requires) {
      if (!ids.has(required)) problems.push(`unknown_dependency:${step.id}->${required}`);
    }
  }

  const rollbackPoint =
    parsed.rollbackPoint ?? parsed.steps.find((step) => step.requires.length === 0)?.id;
  if (!rollbackPoint) problems.push("missing_rollback_point");
  else if (!ids.has(rollbackPoint)) problems.push(`unknown_rollback_point:${rollbackPoint}`);

  // Checked here rather than inside `assertValidGraph` so a cycle is reported by name instead of
  // hiding behind a structural error the caller would have to decode.
  if (
    topologicalOrder({
      rootGoal: parsed.rootGoal,
      steps: parsed.steps,
      rollbackPoint: rollbackPoint ?? (parsed.steps[0]?.id as string),
    }) === null
  ) {
    problems.push("steps form a cycle");
  }

  if (problems.length > 0) throw new PlanRejectedError(problems);

  const graph = SemblanceGraphSchema.parse({
    rootGoal: parsed.rootGoal,
    rollbackPoint,
    steps: parsed.steps,
  });

  if (options.covenant) {
    const conflicts = findForbiddenConflicts(graph.steps, options.covenant.forbidden);
    if (conflicts.length > 0) {
      throw new PlanRejectedError(conflicts.map((conflict) => `forbidden:${conflict.ruleId}`));
    }
  }

  const warnings: string[] = [];
  const highRisk = graph.steps.filter((step) => step.risk === "high");
  if (highRisk.length > 0) {
    warnings.push(`high_risk_steps:${highRisk.map((step) => step.id).join(",")}`);
  }
  if (graph.steps.length > REVIEWABLE_STEPS) {
    warnings.push(`long_plan:${graph.steps.length}`);
  }
  const optional = graph.steps.filter((step) => step.optional);
  if (optional.length > 0) {
    warnings.push(`optional_steps:${optional.map((step) => step.id).join(",")}`);
  }

  return { graph, warnings };
}

/**
 * Turns explicit steps into a legal chain. This is the planner of last resort: it invents nothing,
 * so it is safe when no model is configured and useful when a template already knows the steps.
 * An objective with no steps is refused rather than guessed at.
 */
export function structuralPlanner(): Planner {
  return {
    name: "structural",
    plan(input: PlannerInput): PlanDraft {
      const steps = input.hints?.steps ?? [];
      if (steps.length === 0) {
        throw new PlanRejectedError(["planner_needs_steps"], "No steps were supplied to plan from");
      }
      const drafted: PlanDraftStep[] = steps.map((step, index) => ({
        id: `step-${index + 1}`,
        intent: step.intent,
        action: step.action,
        requires: index === 0 ? [] : [`step-${index}`],
        risk: "low",
        optional: false,
        ...(input.hints?.target ? { target: input.hints.target } : {}),
      }));
      return { rootGoal: input.objective, steps: drafted, rollbackPoint: "step-1" };
    },
  };
}

/** Deterministic planning from success criteria alone: observe, act, then capture proof. */
export function defaultPlanner(): Planner {
  return {
    name: "default",
    plan(input: PlannerInput): PlanDraft {
      const wantsProof = input.successCriteria.some(
        (criterion) =>
          criterion.kind === "artifact_kind" &&
          (criterion.value === "screenshot" || criterion.value === "file"),
      );
      const steps: PlanDraftStep[] = [
        {
          id: "step-observe",
          intent: `Open ${input.hints?.target ?? "the working context"} for: ${input.objective}`,
          action: "navigate",
          requires: [],
          risk: "low",
          optional: false,
          ...(input.hints?.target ? { target: input.hints.target } : {}),
        },
        {
          id: "step-act",
          intent: input.objective,
          action: "custom",
          requires: ["step-observe"],
          risk: "low",
          optional: false,
        },
        ...(wantsProof
          ? [
              {
                id: "step-capture",
                intent: "Capture the result as evidence",
                action: "capture" as const,
                requires: ["step-act"],
                risk: "low" as const,
                optional: false,
              },
            ]
          : []),
      ];
      return { rootGoal: input.objective, steps, rollbackPoint: "step-observe" };
    },
  };
}
