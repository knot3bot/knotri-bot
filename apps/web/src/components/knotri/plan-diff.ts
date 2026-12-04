import type { Plan, PlanStep } from "./plan-draft";

/** The step fields a reader can see change. `id` is not one of them: a different id is another step. */
export const STEP_FIELDS = ["intent", "action", "target", "requires", "risk", "optional"] as const;
export type StepField = (typeof STEP_FIELDS)[number];

export type StepEdit = { id: string; fields: StepField[] };
export type PlanEdge = { from: string; to: string };

/**
 * What one revision of a plan did to the one before it.
 *
 * Everything is stated in terms of what a reader can check against the two bodies: steps that
 * appeared, steps that left, steps whose text changed, and dependencies that appeared or went away.
 * A repair is only legible if this list is short and exact, so nothing here guesses.
 */
export type PlanDiff = {
  goal: { before: string; after: string } | null;
  rollback: { before: string; after: string } | null;
  added: PlanStep[];
  removed: PlanStep[];
  edited: StepEdit[];
  /** Dependencies that now exist and did not before, between two steps both revisions have. */
  linked: PlanEdge[];
  unlinked: PlanEdge[];
  /** True when the two revisions say the same thing. */
  unchanged: boolean;
};

function sameField(before: PlanStep, after: PlanStep, field: StepField): boolean {
  if (field === "requires") {
    const left = new Set(before.requires);
    const right = new Set(after.requires);
    return left.size === right.size && [...left].every((id) => right.has(id));
  }
  if (field === "target") return (before.target ?? "") === (after.target ?? "");
  return before[field] === after[field];
}

/**
 * Compares two revisions. Edges are only reported between steps that exist in both: a dependency on
 * a step that just arrived is part of that step arriving, not a separate edit.
 */
export function diffPlans(before: Plan, after: Plan): PlanDiff {
  const beforeById = new Map(before.steps.map((step) => [step.id, step]));
  const afterById = new Map(after.steps.map((step) => [step.id, step]));

  const added = after.steps.filter((step) => !beforeById.has(step.id));
  const removed = before.steps.filter((step) => !afterById.has(step.id));

  const edited: StepEdit[] = [];
  const linked: PlanEdge[] = [];
  const unlinked: PlanEdge[] = [];

  for (const step of after.steps) {
    const previous = beforeById.get(step.id);
    if (!previous) continue;

    const fields = STEP_FIELDS.filter((field) => !sameField(previous, step, field));
    if (fields.length > 0) edited.push({ id: step.id, fields });

    for (const to of step.requires) {
      if (!beforeById.has(to) || !afterById.has(to)) continue;
      if (!previous.requires.includes(to)) linked.push({ from: to, to: step.id });
    }
    for (const to of previous.requires) {
      if (!beforeById.has(to) || !afterById.has(to)) continue;
      if (!step.requires.includes(to)) unlinked.push({ from: to, to: step.id });
    }
  }

  const goal =
    before.rootGoal === after.rootGoal ? null : { before: before.rootGoal, after: after.rootGoal };
  const rollback =
    before.rollbackPoint === after.rollbackPoint
      ? null
      : { before: before.rollbackPoint, after: after.rollbackPoint };

  return {
    goal,
    rollback,
    added,
    removed,
    edited,
    linked,
    unlinked,
    unchanged:
      goal === null &&
      rollback === null &&
      added.length === 0 &&
      removed.length === 0 &&
      edited.length === 0 &&
      linked.length === 0 &&
      unlinked.length === 0,
  };
}
