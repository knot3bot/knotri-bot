import { describe, expect, it } from "vitest";
import { mergeCovenants } from "../covenant/merge.js";
import { personalCovenant, taskCovenant } from "../covenant/test-fixtures.test-support.js";
import { defaultPlanner, normalizePlan, PlanRejectedError, structuralPlanner } from "./planner.js";

const covenant = mergeCovenants({
  personal: personalCovenant({
    forbidden: [{ id: "no-pay", label: "不要付款", actionKinds: ["pay"], targets: [] }],
  }),
  task: taskCovenant(),
  covenantId: "cv-plan",
});

describe("normalizePlan", () => {
  it("accepts a legal plan and derives the rollback point from its root", () => {
    const { graph, warnings } = normalizePlan(
      {
        rootGoal: "收集价格",
        steps: [
          {
            id: "s1",
            intent: "打开列表",
            action: "navigate",
            requires: [],
            risk: "low",
            optional: false,
          },
          {
            id: "s2",
            intent: "提取",
            action: "extract",
            requires: ["s1"],
            risk: "low",
            optional: false,
          },
        ],
      },
      { covenant },
    );

    expect(graph.rollbackPoint).toBe("s1");
    expect(warnings).toEqual([]);
  });

  it("refuses duplicate step ids", () => {
    expect(() =>
      normalizePlan({
        rootGoal: "g",
        steps: [
          { id: "s1", intent: "a", action: "navigate", requires: [], risk: "low", optional: false },
          { id: "s1", intent: "b", action: "extract", requires: [], risk: "low", optional: false },
        ],
      }),
    ).toThrowError(/duplicate_step_id:s1/);
  });

  it("refuses a dependency on a step that is not in the plan", () => {
    expect(() =>
      normalizePlan({
        rootGoal: "g",
        steps: [
          {
            id: "s1",
            intent: "a",
            action: "navigate",
            requires: ["s9"],
            risk: "low",
            optional: false,
          },
        ],
      }),
    ).toThrowError(/unknown_dependency:s1->s9/);
  });

  it("refuses a cyclic plan", () => {
    expect(() =>
      normalizePlan({
        rootGoal: "g",
        steps: [
          {
            id: "s1",
            intent: "a",
            action: "navigate",
            requires: ["s2"],
            risk: "low",
            optional: false,
          },
          {
            id: "s2",
            intent: "b",
            action: "extract",
            requires: ["s1"],
            risk: "low",
            optional: false,
          },
        ],
      }),
    ).toThrowError(/cycle/);
  });

  it("refuses a rollback point outside the plan", () => {
    expect(() =>
      normalizePlan({
        rootGoal: "g",
        rollbackPoint: "s9",
        steps: [
          { id: "s1", intent: "a", action: "navigate", requires: [], risk: "low", optional: false },
        ],
      }),
    ).toThrowError(/unknown_rollback_point:s9/);
  });

  it("refuses a plan that already contains a forbidden action", () => {
    expect(() =>
      normalizePlan(
        {
          rootGoal: "g",
          steps: [
            {
              id: "s1",
              intent: "结算",
              action: "click",
              target: "https://shop.example/checkout",
              requires: [],
              risk: "low",
              optional: false,
            },
          ],
        },
        {
          covenant: mergeCovenants({
            personal: personalCovenant({
              forbidden: [
                { id: "no-checkout", label: "不要结账", actionKinds: [], targets: ["checkout"] },
              ],
            }),
            task: taskCovenant(),
            covenantId: "cv-plan-2",
          }),
        },
      ),
    ).toThrow(PlanRejectedError);
  });

  it("warns about high-risk, long, and optional plans without refusing them", () => {
    const steps = Array.from({ length: 14 }, (_, index) => ({
      id: `s${index + 1}`,
      intent: `step ${index + 1}`,
      action: "extract" as const,
      requires: index === 0 ? [] : [`s${index}`],
      risk: index === 3 ? ("high" as const) : ("low" as const),
      optional: index === 5,
    }));

    const { warnings } = normalizePlan({ rootGoal: "g", steps });

    expect(warnings).toContain("high_risk_steps:s4");
    expect(warnings).toContain("long_plan:14");
    expect(warnings).toContain("optional_steps:s6");
  });

  it("caps the number of steps a plan may carry", () => {
    const steps = Array.from({ length: 30 }, (_, index) => ({
      id: `s${index + 1}`,
      intent: "x",
      action: "extract" as const,
      requires: [],
      risk: "low" as const,
      optional: false,
    }));
    expect(() => normalizePlan({ rootGoal: "g", steps }, { maxSteps: 24 })).toThrowError(
      /too_many_steps:30>24/,
    );
  });
});

describe("structuralPlanner", () => {
  it("chains the given steps in order", async () => {
    const draft = await structuralPlanner().plan({
      objective: "整理报表",
      successCriteria: taskCovenant().successCriteria,
      forbidden: [],
      hints: {
        target: "https://sheet.example",
        steps: [
          { intent: "打开表格", action: "navigate" },
          { intent: "导出", action: "download" },
        ],
      },
    });

    expect(draft.steps.map((step) => step.requires)).toEqual([[], ["step-1"]]);
    expect(draft.steps[0]?.target).toBe("https://sheet.example");
    expect(normalizePlan(draft).graph.steps).toHaveLength(2);
  });

  it("refuses to invent steps when none were supplied", () => {
    let caught: unknown;
    try {
      structuralPlanner().plan({ objective: "随便", successCriteria: [], forbidden: [] });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PlanRejectedError);
    expect((caught as PlanRejectedError).problems).toEqual(["planner_needs_steps"]);
  });
});

describe("defaultPlanner", () => {
  it("always observes before acting and captures proof when one is demanded", async () => {
    const draft = await defaultPlanner().plan({
      objective: "拿到发票",
      successCriteria: [{ kind: "artifact_kind", value: "file" }],
      forbidden: [],
      hints: { target: "https://billing.example" },
    });

    expect(draft.steps.map((step) => step.action)).toEqual(["navigate", "custom", "capture"]);
    expect(normalizePlan(draft).graph.rollbackPoint).toBe("step-observe");
  });

  it("skips the capture step when no artifact is required", async () => {
    const draft = await defaultPlanner().plan({
      objective: "读一条公告",
      successCriteria: [{ kind: "text_present", value: "公告" }],
      forbidden: [],
    });
    expect(draft.steps.map((step) => step.action)).toEqual(["navigate", "custom"]);
  });
});
