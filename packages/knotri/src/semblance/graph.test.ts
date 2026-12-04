import { describe, expect, it } from "vitest";
import type * as z from "zod";
import {
  assertValidGraph,
  capabilitiesForSteps,
  findForbiddenConflicts,
  SemblanceGraphError,
  subgraphFor,
  topologicalOrder,
  validateGraph,
} from "./graph.js";
import { applyRepairs } from "./repair.js";
import type { SemblanceGraph, SemblanceStep } from "./schema.js";
import { SemblanceGraphSchema, SemblanceStepSchema } from "./schema.js";

type StepInput = z.input<typeof SemblanceStepSchema>;

function step(input: StepInput): SemblanceStep {
  return SemblanceStepSchema.parse(input);
}

function graph(
  overrides: { rootGoal?: string; steps?: StepInput[]; rollbackPoint?: string } = {},
): SemblanceGraph {
  return SemblanceGraphSchema.parse({
    rootGoal: "收集价格",
    steps: [
      { id: "s1", intent: "打开列表页", action: "navigate", target: "https://shop.example/list" },
      { id: "s2", intent: "提取价格", action: "extract", requires: ["s1"] },
      { id: "s3", intent: "截图留证", action: "capture", requires: ["s2"] },
    ],
    rollbackPoint: "s1",
    ...overrides,
  });
}

describe("semblance graph validation", () => {
  it("accepts a well-formed graph", () => {
    expect(validateGraph(graph())).toEqual([]);
    expect(topologicalOrder(graph())).toEqual(["s1", "s2", "s3"]);
  });

  it("rejects duplicate ids", () => {
    const errors = validateGraph(
      graph({
        steps: [
          { id: "s1", intent: "a", action: "navigate" },
          { id: "s1", intent: "b", action: "extract" },
        ],
      }),
    );

    expect(errors).toContain("duplicate step id s1");
  });

  it("rejects a dependency on a step that is not in the graph", () => {
    const errors = validateGraph(
      graph({ steps: [{ id: "s1", intent: "a", action: "extract", requires: ["missing"] }] }),
    );

    expect(errors).toContain("step s1 requires unknown step missing");
  });

  it("rejects a cycle", () => {
    const cyclic = graph({
      steps: [
        { id: "s1", intent: "a", action: "navigate", requires: ["s2"] },
        { id: "s2", intent: "b", action: "extract", requires: ["s1"] },
      ],
    });

    expect(validateGraph(cyclic)).toContain("steps form a cycle");
    expect(topologicalOrder(cyclic)).toBeNull();
  });

  it("rejects a rollback point that does not exist", () => {
    const errors = validateGraph(graph({ rollbackPoint: "missing" }));
    expect(errors).toContain("rollback point missing is missing");
  });

  it("throws instead of returning a broken graph", () => {
    expect(() => assertValidGraph(graph({ rollbackPoint: "missing" }))).toThrow(
      SemblanceGraphError,
    );
  });

  it("rejects a step that requires itself", () => {
    const errors = validateGraph(
      graph({ steps: [{ id: "s1", intent: "a", action: "navigate", requires: ["s1"] }] }),
    );

    expect(errors).toContain("step s1 requires itself");
  });
});

describe("subgraph extraction", () => {
  it("pulls in every dependency and keeps topological order", () => {
    const subgraph = subgraphFor(graph(), ["s3"]);

    expect(subgraph.steps.map((entry) => entry.id)).toEqual(["s1", "s2", "s3"]);
  });

  it("keeps an independent branch out", () => {
    const wide = graph({
      steps: [
        { id: "s1", intent: "a", action: "navigate" },
        { id: "s2", intent: "b", action: "extract", requires: ["s1"] },
        { id: "s9", intent: "other", action: "capture" },
      ],
    });

    expect(subgraphFor(wide, ["s2"]).steps.map((entry) => entry.id)).toEqual(["s1", "s2"]);
  });

  it("refuses to extract a step the graph does not have", () => {
    expect(() => subgraphFor(graph(), ["nope"])).toThrow(SemblanceGraphError);
  });
});

describe("capability needs", () => {
  it("derives capabilities from actions, not providers", () => {
    const steps = [
      step({ id: "s1", intent: "a", action: "navigate" }),
      step({ id: "s2", intent: "b", action: "run" }),
      step({ id: "s3", intent: "c", action: "upload" }),
    ];

    expect(capabilitiesForSteps(steps)).toEqual([
      "file_read_write",
      "file_upload",
      "terminal_run",
      "web_browse",
    ]);
  });

  it("asks for nothing extra from a custom step", () => {
    expect(capabilitiesForSteps([step({ id: "s1", intent: "x", action: "custom" })])).toEqual([]);
  });
});

describe("forbidden pre-check", () => {
  it("catches a step whose action is banned", () => {
    const conflicts = findForbiddenConflicts(
      [step({ id: "s1", intent: "a", action: "custom" })],
      [{ id: "no-custom", label: "不要自定义动作", actionKinds: ["custom"], targets: [] }],
    );

    expect(conflicts).toEqual([{ stepId: "s1", ruleId: "no-custom", matched: "custom" }]);
  });

  it("catches a target that names a banned destination", () => {
    const conflicts = findForbiddenConflicts(
      [
        step({
          id: "s1",
          intent: "a",
          action: "navigate",
          target: "https://shop.example/checkout",
        }),
      ],
      [{ id: "no-checkout", label: "不要进入结算", actionKinds: [], targets: ["checkout"] }],
    );

    expect(conflicts).toEqual([{ stepId: "s1", ruleId: "no-checkout", matched: "checkout" }]);
  });

  it("leaves a clean plan alone", () => {
    expect(findForbiddenConflicts(graph().steps, [])).toEqual([]);
  });
});

describe("plan repair", () => {
  it("annotates a step without changing its action", () => {
    const repaired = applyRepairs(graph(), [
      { kind: "annotate_step", stepId: "s2", note: "价格可能分页" },
    ]);

    expect(repaired.steps.find((entry) => entry.id === "s2")?.note).toBe("价格可能分页");
    expect(repaired.steps.find((entry) => entry.id === "s2")?.action).toBe("extract");
  });

  it("marks a step optional instead of deleting it", () => {
    const repaired = applyRepairs(graph(), [
      { kind: "mark_step_skipped", stepId: "s3", reason: "站点没有截图入口" },
    ]);

    expect(repaired.steps).toHaveLength(3);
    expect(repaired.steps.find((entry) => entry.id === "s3")?.optional).toBe(true);
  });

  it("appends a review step after the last executed step", () => {
    const repaired = applyRepairs(graph(), [
      { kind: "insert_review_step", afterStepId: "s2", note: "确认额外动作" },
    ]);

    const review = repaired.steps.at(-1);
    expect(review?.id).toBe("review-after-s2");
    expect(review?.optional).toBe(true);
    expect(review?.requires).toEqual(["s2"]);
    expect(validateGraph(repaired)).toEqual([]);
  });

  it("keeps review step ids unique across repeated repairs", () => {
    const once = applyRepairs(graph(), [
      { kind: "insert_review_step", afterStepId: "s2", note: "a" },
    ]);
    const twice = applyRepairs(once, [
      { kind: "insert_review_step", afterStepId: "s2", note: "b" },
    ]);

    const ids = twice.steps.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("review-after-s2-2");
  });
});
