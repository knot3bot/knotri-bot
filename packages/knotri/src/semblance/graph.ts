import type { ForbiddenRule } from "../covenant/schema.js";
import type { Capability } from "../worker/descriptor.js";
import type { SemblanceGraph, SemblanceStep, SemblanceSubgraph, StepAction } from "./schema.js";
import { SemblanceGraphSchema } from "./schema.js";

export class SemblanceGraphError extends Error {
  constructor(
    readonly errors: string[],
    message = `Invalid semblance graph: ${errors.join("; ")}`,
  ) {
    super(message);
    this.name = "SemblanceGraphError";
  }
}

const CAPABILITIES_BY_ACTION: Record<StepAction, Capability[]> = {
  navigate: ["web_browse"],
  extract: ["web_browse"],
  click: ["web_browse"],
  type: ["web_browse"],
  capture: ["web_browse"],
  run: ["terminal_run"],
  download: ["file_read_write"],
  upload: ["file_read_write", "file_upload"],
  custom: [],
};

/** Every capability the steps themselves demand. Approval needs are added by the dispatcher. */
export function capabilitiesForSteps(steps: readonly SemblanceStep[]): Capability[] {
  const needed = new Set<Capability>();
  for (const step of steps) {
    for (const capability of CAPABILITIES_BY_ACTION[step.action]) needed.add(capability);
  }
  return [...needed].sort();
}

/** Structural checks: unique ids, resolvable edges, no cycle, a real rollback point. */
export function validateGraph(graph: SemblanceGraph): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  for (const step of graph.steps) {
    if (ids.has(step.id)) errors.push(`duplicate step id ${step.id}`);
    ids.add(step.id);
  }
  for (const step of graph.steps) {
    if (step.id === step.requires.find((required) => required === step.id)) {
      errors.push(`step ${step.id} requires itself`);
    }
    for (const required of step.requires) {
      if (!ids.has(required)) errors.push(`step ${step.id} requires unknown step ${required}`);
    }
  }
  if (!ids.has(graph.rollbackPoint))
    errors.push(`rollback point ${graph.rollbackPoint} is missing`);
  if (errors.length === 0 && topologicalOrder(graph) === null) errors.push("steps form a cycle");
  return errors;
}

export function assertValidGraph(graph: SemblanceGraph): SemblanceGraph {
  const parsed = SemblanceGraphSchema.parse(graph);
  const errors = validateGraph(parsed);
  if (errors.length > 0) throw new SemblanceGraphError(errors);
  return parsed;
}

/** Kahn's algorithm; null means the graph has a cycle and cannot be scheduled. */
export function topologicalOrder(graph: SemblanceGraph): string[] | null {
  const byId = new Map(graph.steps.map((step) => [step.id, step]));
  const remaining = new Map<string, number>();
  const dependents = new Map<string, string[]>();

  for (const step of graph.steps) {
    const requires = [...new Set(step.requires.filter((id) => byId.has(id)))];
    remaining.set(step.id, requires.length);
    for (const required of requires) {
      const list = dependents.get(required);
      if (list) list.push(step.id);
      else dependents.set(required, [step.id]);
    }
  }

  const ready = [...remaining.entries()].filter(([, count]) => count === 0).map(([id]) => id);
  ready.sort();
  const order: string[] = [];
  while (ready.length > 0) {
    const id = ready.shift();
    if (id === undefined) break;
    order.push(id);
    for (const dependent of dependents.get(id) ?? []) {
      const count = (remaining.get(dependent) ?? 0) - 1;
      remaining.set(dependent, count);
      if (count === 0) {
        ready.push(dependent);
        ready.sort();
      }
    }
  }
  return order.length === graph.steps.length ? order : null;
}

/** Extract the part of a graph the given steps need, closed over `requires`. */
export function subgraphFor(graph: SemblanceGraph, stepIds: readonly string[]): SemblanceSubgraph {
  const byId = new Map(graph.steps.map((step) => [step.id, step]));
  const included = new Set<string>();
  const queue = [...stepIds];
  while (queue.length > 0) {
    const id = queue.shift();
    if (id === undefined || included.has(id)) continue;
    const step = byId.get(id);
    if (!step) throw new SemblanceGraphError([`unknown step ${id}`]);
    included.add(id);
    for (const required of step.requires) {
      if (!included.has(required)) queue.push(required);
    }
  }
  const order = topologicalOrder(graph) ?? [];
  const steps = order.filter((id) => included.has(id)).map((id) => byId.get(id) as SemblanceStep);
  return {
    rootGoal: graph.rootGoal,
    steps,
    rollbackPoint: graph.rollbackPoint,
  };
}

export type ForbiddenConflict = {
  stepId: string;
  ruleId: string;
  /** What matched: an action kind or a target fragment. */
  matched: string;
};

function targetMatches(target: string | undefined, fragment: string): boolean {
  if (!target) return false;
  return target.toLowerCase().includes(fragment.toLowerCase());
}

/** A plan that already contains a forbidden action is rejected before any worker sees it. */
export function findForbiddenConflicts(
  steps: readonly SemblanceStep[],
  forbidden: readonly ForbiddenRule[],
): ForbiddenConflict[] {
  const conflicts: ForbiddenConflict[] = [];
  for (const step of steps) {
    for (const rule of forbidden) {
      if (rule.actionKinds.includes(step.action)) {
        conflicts.push({ stepId: step.id, ruleId: rule.id, matched: step.action });
        continue;
      }
      const hit = rule.targets.find((fragment) => targetMatches(step.target, fragment));
      if (hit) conflicts.push({ stepId: step.id, ruleId: rule.id, matched: hit });
    }
  }
  return conflicts;
}

/** Steps that may legally be skipped when execution did not reach them. */
export function skippableSteps(graph: SemblanceGraph): SemblanceStep[] {
  return graph.steps.filter((step) => step.optional);
}
