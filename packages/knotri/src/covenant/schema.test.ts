import { describe, expect, it } from "vitest";
import { mergeCovenants } from "./merge.js";
import { PersonalCovenantSchema, toSnippet } from "./schema.js";
import { personalCovenant, taskCovenant } from "./test-fixtures.test-support.js";

const base = {
  personal: personalCovenant(),
  task: taskCovenant(),
  covenantId: "cv-1",
};

describe("covenant merge", () => {
  it("keeps both personal and task red lines", () => {
    const covenant = mergeCovenants({
      ...base,
      task: taskCovenant({
        forbidden: [{ id: "no-upload", label: "不要上传私人文件", actionKinds: ["upload"] }],
      }),
    });

    expect(covenant.forbidden.map((rule) => rule.id)).toEqual(["no-pay", "no-upload"]);
  });

  it("unions actions when both sides name the same red line", () => {
    const covenant = mergeCovenants({
      ...base,
      task: taskCovenant({
        forbidden: [{ id: "no-pay", label: "不要付款", actionKinds: ["refund"] }],
      }),
    });

    expect(covenant.forbidden).toHaveLength(1);
    expect(covenant.forbidden[0]?.actionKinds).toEqual(["pay", "refund"]);
  });

  it("lets a task tighten approval but never loosen it", () => {
    const personal = personalCovenant({
      approval: { autoApprove: false, riskTriggers: ["支付"], riskClass: "medium" },
    });
    const covenant = mergeCovenants({
      ...base,
      personal,
      task: taskCovenant({
        approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
      }),
    });

    expect(covenant.approval.autoApprove).toBe(false);
    // A task cannot lower the risk class either: the personal floor still applies.
    expect(covenant.approval.riskClass).toBe("medium");
  });

  it("raises the risk class when the task is more dangerous than the person's floor", () => {
    const covenant = mergeCovenants({
      ...base,
      task: taskCovenant({
        approval: { autoApprove: true, riskTriggers: [], riskClass: "high" },
      }),
    });

    expect(covenant.approval.riskClass).toBe("high");
  });

  it("produces a stable digest that changes with the contract", () => {
    const first = mergeCovenants(base);
    const second = mergeCovenants(base);
    const changed = mergeCovenants({ ...base, task: taskCovenant({ objective: "别的目标" }) });

    expect(first.digest).toBe(second.digest);
    expect(changed.digest).not.toBe(first.digest);
    expect(first.digest.startsWith("sha256:")).toBe(true);
  });

  it("records which fields were kept out of the wire snippet", () => {
    const covenant = mergeCovenants({
      ...base,
      personal: personalCovenant({
        forbidden: [
          { id: "no-pay", label: "不要付款", actionKinds: ["pay"], reason: "内部风控要求" },
        ],
      }),
    });

    expect(covenant.redactedFromSnippet).toContain("forbidden.reason");
  });
});

describe("covenant snippet", () => {
  it("sends boundaries without the reasoning behind them", () => {
    const covenant = mergeCovenants({
      ...base,
      personal: personalCovenant({
        forbidden: [
          { id: "no-pay", label: "不要付款", actionKinds: ["pay"], reason: "内部风控要求" },
        ],
      }),
    });

    const snippet = toSnippet(covenant);
    const wire = JSON.stringify(snippet);

    expect(snippet.forbidden).toEqual([{ id: "no-pay", label: "不要付款" }]);
    expect(wire).not.toContain("内部风控要求");
    expect(wire).not.toContain("reason");
    expect(snippet.digest).toBe(covenant.digest);
  });

  it("drops task-only fields that the executor never needs", () => {
    const covenant = mergeCovenants(base);
    const snippet = toSnippet(covenant);

    expect(Object.keys(snippet).sort()).toEqual([
      "approval",
      "covenantId",
      "digest",
      "forbidden",
      "objective",
      "successCriteria",
      "valuePriority",
      "version",
    ]);
  });
});

describe("personal covenant defaults", () => {
  it("parses a minimal personal covenant", () => {
    const parsed = PersonalCovenantSchema.parse({
      id: "pc-min",
      version: 1,
      approval: { autoApprove: true, riskClass: "low" },
    });

    expect(parsed.forbidden).toEqual([]);
    expect(parsed.valuePriority).toEqual([]);
  });
});
