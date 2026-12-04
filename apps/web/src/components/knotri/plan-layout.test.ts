import { describe, expect, it } from "vitest";
import type { Plan } from "./plan-draft";
import { edgePath, layoutPlan, NODE_HEIGHT, NODE_WIDTH } from "./plan-layout";

const step = (id: string, requires: string[] = []) => ({
  id,
  intent: id,
  action: "extract",
  requires,
  risk: "low" as const,
  optional: false,
});

const plan = (steps: Plan["steps"]): Plan => ({
  rootGoal: "goal",
  steps,
  rollbackPoint: steps[0]?.id ?? "s1",
});

describe("plan layout", () => {
  it("puts a chain of steps in successive columns", () => {
    const layout = layoutPlan(plan([step("s1"), step("s2", ["s1"]), step("s3", ["s2"])]));

    expect(layout.nodes.map((node) => node.level)).toEqual([0, 1, 2]);
    expect(layout.nodes[1]?.x).toBeGreaterThan(layout.nodes[0]?.x ?? 0);
    expect(layout.nodes[2]?.x).toBeGreaterThan(layout.nodes[1]?.x ?? 0);
    // One dependency per step after the first.
    expect(layout.edges).toEqual([
      { from: "s1", to: "s2" },
      { from: "s2", to: "s3" },
    ]);
  });

  it("keeps steps that could run together in one column", () => {
    const layout = layoutPlan(plan([step("a"), step("b"), step("c", ["a", "b"])]));

    const [a, b, c] = layout.nodes;
    expect(a?.level).toBe(0);
    expect(b?.level).toBe(0);
    expect(a?.x).toBe(b?.x);
    expect(a?.y).not.toBe(b?.y);
    expect(c?.level).toBe(1);
  });

  it("sizes the surface to hold every column and row", () => {
    const layout = layoutPlan(
      plan([step("s1"), step("s2"), step("s3", ["s1"]), step("s4", ["s2"])]),
    );

    expect(layout.width).toBeGreaterThanOrEqual(NODE_WIDTH * 2);
    expect(layout.height).toBeGreaterThanOrEqual(NODE_HEIGHT * 2);
  });

  it("draws as far as it can when the stored plan contains a loop", () => {
    // A cycle cannot be laid out honestly; the point is that it does not hang or throw.
    const layout = layoutPlan(plan([step("s1", ["s2"]), step("s2", ["s1"])]));

    expect(layout.nodes).toHaveLength(2);
    expect(layout.edges).toHaveLength(2);
  });

  it("does not draw an edge for a dependency on a step that is gone", () => {
    const layout = layoutPlan(plan([step("s1"), step("s2", ["missing"])]));

    expect(layout.edges).toEqual([]);
    expect(layout.nodes[1]?.level).toBe(0);
  });

  it("routes an edge from the right edge of one step to the left edge of the next", () => {
    const layout = layoutPlan(plan([step("s1"), step("s2", ["s1"])]));
    const path = edgePath(layout.nodes[0]!, layout.nodes[1]!);

    expect(path.startsWith(`M ${NODE_WIDTH + 24} `)).toBe(true);
    expect(path).toContain("C ");
  });
});
