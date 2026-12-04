import { describe, expect, it } from "vitest";
import { diffPlans } from "./plan-diff";
import type { Plan, PlanStep } from "./plan-draft";

const step = (overrides: Partial<PlanStep> & { id: string }): PlanStep => ({
  intent: `do ${overrides.id}`,
  action: "extract",
  requires: [],
  risk: "low",
  optional: false,
  ...overrides,
});

const plan = (steps: PlanStep[], extra: Partial<Plan> = {}): Plan => ({
  rootGoal: "收集公开价格",
  rollbackPoint: "s1",
  steps,
  ...extra,
});

describe("plan diff", () => {
  it("says nothing changed when the two revisions are the same plan", () => {
    const before = plan([step({ id: "s1" }), step({ id: "s2", requires: ["s1"] })]);
    const after = plan([step({ id: "s1" }), step({ id: "s2", requires: ["s1"] })]);

    expect(diffPlans(before, after)).toEqual({
      goal: null,
      rollback: null,
      added: [],
      removed: [],
      edited: [],
      linked: [],
      unlinked: [],
      unchanged: true,
    });
  });

  it("reports a step a repair added, and one the person removed", () => {
    const before = plan([step({ id: "s1" }), step({ id: "s2" })]);
    const after = plan([step({ id: "s1" }), step({ id: "s9", intent: "review the prices" })]);

    const diff = diffPlans(before, after);

    expect(diff.added.map((entry) => entry.id)).toEqual(["s9"]);
    expect(diff.removed.map((entry) => entry.id)).toEqual(["s2"]);
    expect(diff.unchanged).toBe(false);
  });

  it("names the fields that changed on a step both revisions have", () => {
    const before = plan([step({ id: "s1", intent: "打开列表页", action: "navigate" })]);
    const after = plan([step({ id: "s1", intent: "打开详情页", action: "navigate" })]);

    expect(diffPlans(before, after).edited).toEqual([{ id: "s1", fields: ["intent"] }]);
  });

  it("treats a cleared address and a missing one as the same thing", () => {
    // The card saves an empty input as no target at all, so the two spellings must compare equal.
    const before = plan([step({ id: "s1", target: "" })]);
    const after = plan([step({ id: "s1" })]);

    expect(diffPlans(before, after).edited).toEqual([]);
  });

  it("reports an address that was removed", () => {
    const before = plan([step({ id: "s1", target: "https://shop.example" })]);
    const after = plan([step({ id: "s1" })]);

    expect(diffPlans(before, after).edited).toEqual([{ id: "s1", fields: ["target"] }]);
  });

  it("reports a new dependency as a link, not only as a field change", () => {
    const before = plan([step({ id: "s1" }), step({ id: "s2" })]);
    const after = plan([step({ id: "s1" }), step({ id: "s2", requires: ["s1"] })]);

    const diff = diffPlans(before, after);

    expect(diff.linked).toEqual([{ from: "s1", to: "s2" }]);
    expect(diff.unlinked).toEqual([]);
    expect(diff.edited).toEqual([{ id: "s2", fields: ["requires"] }]);
  });

  it("reports a dependency that went away", () => {
    const before = plan([step({ id: "s1" }), step({ id: "s2", requires: ["s1"] })]);
    const after = plan([step({ id: "s1" }), step({ id: "s2" })]);

    expect(diffPlans(before, after).unlinked).toEqual([{ from: "s1", to: "s2" }]);
  });

  it("does not count a new step's own dependencies as links between old steps", () => {
    const before = plan([step({ id: "s1" })]);
    const after = plan([step({ id: "s1" }), step({ id: "s3", requires: ["s1"] })]);

    const diff = diffPlans(before, after);

    expect(diff.added.map((entry) => entry.id)).toEqual(["s3"]);
    expect(diff.linked).toEqual([]);
  });

  it("does not report a dependency on a step that is gone", () => {
    const before = plan([step({ id: "s1" }), step({ id: "s2", requires: ["s1"] })]);
    const after = plan([step({ id: "s2" })]);

    const diff = diffPlans(before, after);

    expect(diff.removed.map((entry) => entry.id)).toEqual(["s1"]);
    // The edge left with the step; saying "s2 no longer waits for s1" would only be noise.
    expect(diff.unlinked).toEqual([]);
  });

  it("reports a new goal and a moved restart point", () => {
    const before = plan([step({ id: "s1" }), step({ id: "s2" })]);
    const after = plan([step({ id: "s1" }), step({ id: "s2" })], {
      rootGoal: "收集公开价格并核对库存",
      rollbackPoint: "s2",
    });

    const diff = diffPlans(before, after);

    expect(diff.goal).toEqual({ before: "收集公开价格", after: "收集公开价格并核对库存" });
    expect(diff.rollback).toEqual({ before: "s1", after: "s2" });
    expect(diff.unchanged).toBe(false);
  });

  it("ignores the order of the step list when nothing else moved", () => {
    // A plan is a graph: the order rows are stored in is not a change to what runs.
    const before = plan([step({ id: "s1" }), step({ id: "s2" })]);
    const after = plan([step({ id: "s2" }), step({ id: "s1" })]);

    expect(diffPlans(before, after).unchanged).toBe(true);
  });
});
