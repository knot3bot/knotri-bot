import { describe, expect, it } from "vitest";
import { policyImpactOf } from "./impact.js";
import { mergeCovenants } from "./merge.js";
import { policyPack } from "./test-fixtures.test-support.js";

/**
 * The preview exists to answer one question before a publish: which step of which running task
 * would the gate refuse? It has to agree with the gate, so the cases below use the same vocabulary
 * a plan does (`action` kinds and a target) rather than a second notion of matching.
 */
const covenant = mergeCovenants({
  covenantId: "cv-1",
  personal: {
    id: "pc-1",
    version: 1,
    forbidden: [],
    approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
    valuePriority: [],
  },
  task: {
    id: "cv-task-1",
    objective: "上传发票",
    successCriteria: [{ kind: "text_present", value: "ok" }],
    forbidden: [],
  },
});

describe("policyImpactOf", () => {
  it("names the rule and the step a new red line would stop", () => {
    const impact = policyImpactOf(
      policyPack({ forbidden: [{ id: "no-upload", label: "不要上传", actionKinds: ["upload"] }] }),
      [
        {
          taskId: "task-1",
          objective: "上传发票",
          covenant,
          steps: [
            { id: "s1", action: "navigate" },
            { id: "s2", action: "upload", target: "https://files.example/invoice" },
          ],
        },
      ],
    );

    expect(impact).toHaveLength(1);
    expect(impact[0]).toMatchObject({ taskId: "task-1", rules: ["no-upload"], steps: ["s2"] });
  });

  it("matches a target fragment the way the gate does", () => {
    const impact = policyImpactOf(
      policyPack({
        forbidden: [{ id: "no-bank", label: "不要碰银行", actionKinds: [], targets: ["bank"] }],
      }),
      [
        {
          taskId: "task-1",
          objective: "查账",
          covenant,
          steps: [{ id: "s1", action: "navigate", target: "https://my-bank.example" }],
        },
      ],
    );
    expect(impact[0]?.steps).toEqual(["s1"]);
  });

  it("reports a plan the evidence rule would refuse even when no rule matches", () => {
    const manual = mergeCovenants({
      covenantId: "cv-2",
      personal: {
        id: "pc-1",
        version: 1,
        forbidden: [],
        approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
        valuePriority: [],
      },
      task: {
        id: "cv-task-2",
        objective: "看一眼",
        successCriteria: [{ kind: "manual", value: "看起来可以" }],
        forbidden: [],
      },
    });
    const impact = policyImpactOf(policyPack({ requireEvidence: true, forbidden: [] }), [
      {
        taskId: "task-2",
        objective: "看一眼",
        covenant: manual,
        steps: [{ id: "s1", action: "navigate" }],
      },
    ]);
    expect(impact[0]?.problems).toEqual(["policy_requires_checkable_evidence"]);
    expect(impact[0]?.steps).toEqual([]);
  });

  it("says nothing about tasks the floor does not touch", () => {
    const impact = policyImpactOf(
      policyPack({ forbidden: [{ id: "no-refund", label: "不要退款", actionKinds: ["refund"] }] }),
      [
        {
          taskId: "task-1",
          objective: "对比价格",
          covenant,
          steps: [{ id: "s1", action: "navigate", target: "https://shop.example" }],
        },
      ],
    );
    expect(impact).toEqual([]);
  });

  it("does not treat a rule with no kinds and no targets as matching everything", () => {
    const impact = policyImpactOf(
      policyPack({ forbidden: [{ id: "empty", label: "空规则", actionKinds: [], targets: [] }] }),
      [{ taskId: "task-1", objective: "x", covenant, steps: [{ id: "s1", action: "run" }] }],
    );
    expect(impact).toEqual([]);
  });
});
