import { describe, expect, it } from "vitest";
import {
  addStep,
  connectSteps,
  disconnectSteps,
  planProblem,
  planToInput,
  readPlan,
  removeStep,
  updateStep,
} from "./plan-draft";

const stored = {
  rootGoal: "收集公开价格",
  rollbackPoint: "s1",
  steps: [
    { id: "s1", intent: "打开列表页", action: "navigate", target: "https://shop.example/list" },
    { id: "s2", intent: "提取价格", action: "extract", requires: ["s1"] },
  ],
};

const plan = readPlan(stored);
if (!plan) throw new Error("the fixture has to read as a plan");

describe("reading a stored plan", () => {
  it("fills the defaults the kernel applies, so the editor shows what will be saved", () => {
    expect(plan.steps[1]).toEqual({
      id: "s2",
      intent: "提取价格",
      action: "extract",
      requires: ["s1"],
      risk: "low",
      optional: false,
    });
  });

  it("refuses a body that is not a plan instead of rendering it", () => {
    expect(readPlan(null)).toBeNull();
    expect(readPlan({ rootGoal: "x" })).toBeNull();
    expect(readPlan({ rootGoal: "x", steps: [] })).toBeNull();
    expect(readPlan({ rootGoal: "x", steps: [{ id: "s1", action: "extract" }] })).toBeNull();
  });

  it("falls back to the first step when the rollback point is missing", () => {
    expect(readPlan({ ...stored, rollbackPoint: null })?.rollbackPoint).toBe("s1");
  });

  it("keeps the note a repair left on a step, and does not invent one", () => {
    const noted = readPlan({
      ...stored,
      steps: [{ ...stored.steps[0], note: "价格含税" }, stored.steps[1]],
    });

    expect(noted?.steps[0]?.note).toBe("价格含税");
    // A step nobody annotated has no note key at all, so a diff does not see an empty note appear.
    expect(noted?.steps[1]).not.toHaveProperty("note");
  });
});

describe("saving a plan", () => {
  it("maps the draft back onto what the RPC takes", () => {
    const input = planToInput(updateStep(plan, 0, { intent: "  打开列表页  " }));

    expect(input.rootGoal).toBe("收集公开价格");
    expect(input.rollbackPoint).toBe("s1");
    expect(input.steps[0]).toEqual({
      id: "s1",
      intent: "打开列表页",
      actionKind: "navigate",
      target: "https://shop.example/list",
      dependsOn: [],
      optional: false,
      risk: "low",
    });
    expect(input.steps[1]?.dependsOn).toEqual(["s1"]);
  });

  it("does not send an empty address as a target", () => {
    const input = planToInput(updateStep(plan, 0, { target: "   " }));
    expect(input.steps[0]).not.toHaveProperty("target");
  });
});

describe("editing a plan", () => {
  it("drops the edges that pointed at a removed step", () => {
    const edited = removeStep(plan, 0);

    expect(edited.steps.map((step) => step.id)).toEqual(["s2"]);
    expect(edited.steps[0]?.requires).toEqual([]);
    // The rollback point named the step that is gone, so it moves to the one that remains.
    expect(edited.rollbackPoint).toBe("s2");
  });

  it("keeps the rollback point when it names a step that stays", () => {
    expect(removeStep(plan, 1).rollbackPoint).toBe("s1");
  });

  it("will not leave a plan with no steps", () => {
    const one = removeStep(plan, 1);
    expect(removeStep(one, 0)).toBe(one);
  });

  it("appends a step that runs after the last one", () => {
    const grown = addStep(plan);
    const added = grown.steps.at(-1);

    expect(grown.steps).toHaveLength(3);
    expect(added?.id).toBe("s3");
    expect(added?.requires).toEqual(["s2"]);
  });

  it("gives the new step an id no other step uses", () => {
    const crowded = addStep({ ...plan, steps: [...plan.steps, { ...plan.steps[1]!, id: "s3" }] });
    expect(crowded.steps.at(-1)?.id).toBe("s4");
  });

  it("says what is still missing before it can be saved", () => {
    expect(planProblem(plan)).toBeNull();
    expect(planProblem(updateStep(plan, 0, { intent: "  " }))).toBe("intent_missing");
    expect(planProblem({ ...plan, steps: [] })).toBe("empty");
  });
});

describe("drawing a dependency between two steps", () => {
  it("makes the second step wait for the first", () => {
    const loose = { ...plan, steps: plan.steps.map((step) => ({ ...step, requires: [] })) };
    const result = connectSteps(loose, "s1", "s2");

    expect(result.problem).toBeNull();
    expect(result.plan?.steps.find((step) => step.id === "s2")?.requires).toEqual(["s1"]);
    // The step that comes first is untouched: an edge lives on the step that waits.
    expect(result.plan?.steps.find((step) => step.id === "s1")?.requires).toEqual([]);
  });

  it("refuses a link that would close a loop", () => {
    expect(connectSteps(plan, "s2", "s1")).toEqual({ plan: null, problem: "cycle" });
  });

  it("refuses a step waiting for itself, a missing step, and a link that already exists", () => {
    expect(connectSteps(plan, "s1", "s1").problem).toBe("self");
    expect(connectSteps(plan, "s1", "s9").problem).toBe("unknown");
    expect(connectSteps(plan, "s1", "s2").problem).toBe("exists");
  });

  it("drops a dependency without touching the others", () => {
    expect(disconnectSteps(plan, "s1", "s2").steps[1]?.requires).toEqual([]);
    expect(disconnectSteps(plan, "s9", "s1").steps[0]?.requires).toEqual([]);
  });
});
