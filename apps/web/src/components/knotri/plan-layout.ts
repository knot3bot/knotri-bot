import type { Plan } from "./plan-draft";

/**
 * Where each step sits on the plan canvas. Layout is presentation only: the kernel knows the graph
 * by its `requires`, and nothing here changes what runs. That is why positions can be recomputed
 * from scratch on every render without touching the plan.
 */

export const NODE_WIDTH = 176;
export const NODE_HEIGHT = 68;
const COLUMN_GAP = 72;
const ROW_GAP = 24;
const PADDING = 24;

export type PlanNode = {
  id: string;
  /** Longest chain of dependencies behind this step. Steps that could run together share a level. */
  level: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type PlanEdge = { from: string; to: string };

export type PlanLayout = {
  nodes: PlanNode[];
  edges: PlanEdge[];
  width: number;
  height: number;
};

/**
 * A layered layout: x is the longest path from a root, y is the order inside that layer. A cycle
 * cannot be laid out honestly, so the walk stops when it revisits a step and the graph is drawn as
 * far as it can be instead of hanging.
 */
export function layoutPlan(plan: Plan): PlanLayout {
  const byId = new Map(plan.steps.map((step) => [step.id, step]));
  const levels = new Map<string, number>();
  const visiting = new Set<string>();

  const levelOf = (id: string): number => {
    const known = levels.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const step = byId.get(id);
    const parents = (step?.requires ?? []).filter(
      (required) => byId.has(required) && required !== id,
    );
    const level = parents.length === 0 ? 0 : Math.max(...parents.map(levelOf)) + 1;
    visiting.delete(id);
    levels.set(id, level);
    return level;
  };

  const rows = new Map<number, number>();
  const nodes: PlanNode[] = plan.steps.map((step) => {
    const level = levelOf(step.id);
    const row = rows.get(level) ?? 0;
    rows.set(level, row + 1);
    return {
      id: step.id,
      level,
      x: PADDING + level * (NODE_WIDTH + COLUMN_GAP),
      y: PADDING + row * (NODE_HEIGHT + ROW_GAP),
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
    };
  });

  const edges: PlanEdge[] = [];
  for (const step of plan.steps) {
    for (const required of step.requires) {
      if (byId.has(required) && required !== step.id) edges.push({ from: required, to: step.id });
    }
  }

  const columns = Math.max(...nodes.map((node) => node.level), 0) + 1;
  const deepest = Math.max(...[...rows.values(), 0]);
  return {
    nodes,
    edges,
    width: PADDING * 2 + columns * NODE_WIDTH + (columns - 1) * COLUMN_GAP,
    height: PADDING * 2 + deepest * NODE_HEIGHT + Math.max(deepest - 1, 0) * ROW_GAP,
  };
}

/** A cubic from the right edge of one node to the left edge of the next. */
export function edgePath(from: PlanNode, to: PlanNode): string {
  const x1 = from.x + from.width;
  const y1 = from.y + from.height / 2;
  const x2 = to.x;
  const y2 = to.y + to.height / 2;
  const bend = Math.max(32, Math.abs(x2 - x1) / 2);
  return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
}
