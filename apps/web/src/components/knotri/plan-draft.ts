import type { KnotriGraphInput } from "@rakazo/contracts";

/**
 * The plan as the workbench reads and writes it. The graph body arrives as opaque JSON, so it is
 * checked once here instead of being cast at every use: a stored plan that no longer has the shape
 * shows as "no plan" rather than crashing the card that renders it.
 */
export type PlanStep = {
  id: string;
  intent: string;
  action: string;
  target?: string;
  requires: string[];
  risk: "low" | "medium" | "high";
  optional: boolean;
  /** What a repair added to this step. Read-only: a person can write a purpose, not a note. */
  note?: string;
};

export type Plan = {
  rootGoal: string;
  steps: PlanStep[];
  rollbackPoint: string;
};

/** Actions the kernel knows. A step whose action is not one of these can still be shown, not saved. */
export const PLAN_ACTIONS = [
  "navigate",
  "extract",
  "click",
  "type",
  "capture",
  "run",
  "download",
  "upload",
  "custom",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readStep(value: unknown): PlanStep | null {
  if (!isRecord(value)) return null;
  const { id, intent, action, target, requires, risk, optional, note } = value;
  if (typeof id !== "string" || typeof intent !== "string" || typeof action !== "string")
    return null;
  return {
    id,
    intent,
    action,
    ...(typeof target === "string" && target.length > 0 ? { target } : {}),
    requires: Array.isArray(requires)
      ? requires.filter((entry): entry is string => typeof entry === "string")
      : [],
    risk: risk === "medium" || risk === "high" ? risk : "low",
    optional: optional === true,
    ...(typeof note === "string" && note.length > 0 ? { note } : {}),
  };
}

/** The stored plan, or null when the body is not one. A plan with no steps is not a plan. */
export function readPlan(body: unknown): Plan | null {
  if (!isRecord(body)) return null;
  const { rootGoal, steps, rollbackPoint } = body;
  if (typeof rootGoal !== "string" || !Array.isArray(steps)) return null;
  const parsed: PlanStep[] = [];
  for (const entry of steps) {
    const step = readStep(entry);
    if (!step) return null;
    parsed.push(step);
  }
  const first = parsed[0];
  if (!first) return null;
  return {
    rootGoal,
    steps: parsed,
    rollbackPoint: typeof rollbackPoint === "string" && rollbackPoint ? rollbackPoint : first.id,
  };
}

/** What `tasks.revisePlan` takes. Dependencies travel with each step, so the graph keeps its shape. */
export function planToInput(plan: Plan): KnotriGraphInput {
  return {
    rootGoal: plan.rootGoal.trim(),
    rollbackPoint: plan.rollbackPoint || plan.steps[0]?.id || null,
    steps: plan.steps.map((step) => ({
      id: step.id,
      intent: step.intent.trim(),
      actionKind: step.action,
      ...(step.target?.trim() ? { target: step.target.trim() } : {}),
      dependsOn: step.requires,
      optional: step.optional,
      risk: step.risk,
    })),
  };
}

export function updateStep(plan: Plan, index: number, patch: Partial<PlanStep>): Plan {
  const steps = plan.steps.map((step, position) =>
    position === index ? { ...step, ...patch } : step,
  );
  return { ...plan, steps };
}

/**
 * Drops a step. Whatever waited for it now waits for nothing rather than for a step that is gone,
 * and a rollback point that named it moves to the step that took its place.
 */
export function removeStep(plan: Plan, index: number): Plan {
  const removed = plan.steps[index];
  const survivor = plan.steps[0];
  if (!removed || !survivor || plan.steps.length === 1) return plan;
  const steps = plan.steps
    .filter((_, position) => position !== index)
    .map((step) => ({ ...step, requires: step.requires.filter((id) => id !== removed.id) }));
  const rollbackPoint =
    plan.rollbackPoint === removed.id ? (steps[0]?.id ?? survivor.id) : plan.rollbackPoint;
  return { ...plan, steps, rollbackPoint };
}

/** Appends a step that runs after the last one, with an id no other step is using. */
export function addStep(plan: Plan): Plan {
  const taken = new Set(plan.steps.map((step) => step.id));
  let next = plan.steps.length + 1;
  while (taken.has(`s${next}`)) next += 1;
  const previous = plan.steps.at(-1);
  return {
    ...plan,
    steps: [
      ...plan.steps,
      {
        id: `s${next}`,
        intent: "",
        action: "extract",
        requires: previous ? [previous.id] : [],
        risk: "low",
        optional: false,
      },
    ],
  };
}

/** Why a plan cannot be saved yet, as a code the card turns into a sentence. Null means it can. */
export function planProblem(plan: Plan): "empty" | "intent_missing" | null {
  if (plan.steps.length === 0) return "empty";
  if (plan.steps.some((step) => step.intent.trim().length === 0)) return "intent_missing";
  return null;
}

/** Why an edge was refused. Codes, because the canvas says it in the reader's language. */
export type PlanLinkProblem = "self" | "unknown" | "exists" | "cycle";

/** True when `start` already waits, directly or not, for `target`. Used to refuse a cycle. */
function waitsFor(plan: Plan, start: string, target: string): boolean {
  const byId = new Map(plan.steps.map((step) => [step.id, step]));
  const seen = new Set<string>();
  const queue = [start];
  while (queue.length > 0) {
    const id = queue.shift();
    if (id === undefined || seen.has(id)) continue;
    if (id === target) return true;
    seen.add(id);
    for (const required of byId.get(id)?.requires ?? []) queue.push(required);
  }
  return false;
}

/**
 * Makes `to` wait for `from`. The arrow on the canvas means "runs after", so the edge lives on the
 * step that comes second - which is also the step that has to reject a cycle.
 */
export function connectSteps(
  plan: Plan,
  fromId: string,
  toId: string,
): { plan: Plan; problem: null } | { plan: null; problem: PlanLinkProblem } {
  const ids = new Set(plan.steps.map((step) => step.id));
  if (!ids.has(fromId) || !ids.has(toId)) return { plan: null, problem: "unknown" };
  if (fromId === toId) return { plan: null, problem: "self" };

  const target = plan.steps.find((step) => step.id === toId);
  if (target?.requires.includes(fromId)) return { plan: null, problem: "exists" };
  // Adding "to waits for from" closes a loop when `from` already waits for `to`.
  if (waitsFor(plan, fromId, toId)) return { plan: null, problem: "cycle" };

  return {
    plan: {
      ...plan,
      steps: plan.steps.map((step) =>
        step.id === toId ? { ...step, requires: [...step.requires, fromId] } : step,
      ),
    },
    problem: null,
  };
}

/** Drops the edge between two steps. A dependency that is not there is already what was asked for. */
export function disconnectSteps(plan: Plan, fromId: string, toId: string): Plan {
  return {
    ...plan,
    steps: plan.steps.map((step) =>
      step.id === toId ? { ...step, requires: step.requires.filter((id) => id !== fromId) } : step,
    ),
  };
}
