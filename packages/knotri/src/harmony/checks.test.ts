import { describe, expect, it } from "vitest";
import { mergeCovenants } from "../covenant/merge.js";
import type { EffectiveCovenant } from "../covenant/schema.js";
import { personalCovenant, taskCovenant } from "../covenant/test-fixtures.test-support.js";
import type { ActionRecord, EvidenceBundle } from "../evidence/schema.js";
import { EvidenceBundleSchema } from "../evidence/schema.js";
import type { SemblanceSubgraph } from "../semblance/schema.js";
import { checkCovenant, checkObject, checkSemblance } from "./checks.js";
import type { IntentJudge } from "./result.js";
import { ruleOnlyJudge } from "./result.js";

const STARTED = "2026-12-01T08:15:00.000Z";
const FINISHED = "2026-12-01T08:15:42.000Z";

function action(kind: string, stepId?: string, target?: string): ActionRecord {
  return { at: STARTED, kind, ...(stepId ? { stepId } : {}), ...(target ? { target } : {}) };
}

function bundle(overrides: Record<string, unknown> = {}): EvidenceBundle {
  return EvidenceBundleSchema.parse({
    traceId: "harmony-1",
    dispatchId: "kt-1",
    sourceHandle: "fake://fake-1/sandbox/ephemeral",
    status: "completed",
    startedAt: STARTED,
    finishedAt: FINISHED,
    artifact: {
      text: "¥99",
      actionLog: [action("navigate", "s1"), action("extract", "s2")],
    },
    covenantDigest: "sha256:covenant-1",
    ...overrides,
  });
}

const expectation = {
  traceId: "harmony-1",
  dispatchId: "kt-1",
  covenantDigest: "sha256:covenant-1",
  expectEvidence: ["action_log", "text_result"] as const,
};

const subgraph: SemblanceSubgraph = {
  rootGoal: "收集价格",
  rollbackPoint: "s1",
  steps: [
    {
      id: "s1",
      intent: "打开列表页",
      action: "navigate",
      target: "https://shop.example",
      requires: [],
      risk: "low",
      optional: false,
    },
    {
      id: "s2",
      intent: "提取价格",
      action: "extract",
      requires: ["s1"],
      risk: "low",
      optional: false,
    },
    { id: "s3", intent: "截图", action: "capture", requires: ["s2"], risk: "low", optional: true },
  ],
};

function covenant(overrides: Parameters<typeof taskCovenant>[0] = {}): EffectiveCovenant {
  return mergeCovenants({
    personal: personalCovenant(),
    task: taskCovenant(overrides),
    covenantId: "cv-1",
  });
}

describe("物校验", () => {
  it("passes complete evidence for this dispatch", () => {
    const result = checkObject(bundle(), {
      ...expectation,
      expectEvidence: ["action_log", "text_result"],
    });
    expect(result.severity).toBe("none");
    expect(result.ok).toBe(true);
  });

  it("fails when the run did not complete", () => {
    const result = checkObject(bundle({ status: "failed" }), {
      ...expectation,
      expectEvidence: ["action_log"],
    });

    expect(result.severity).toBe("fail");
    expect(result.reasons).toContain("status:failed");
  });

  it("fails when the evidence belongs to another dispatch", () => {
    const result = checkObject(bundle({ dispatchId: "kt-other" }), {
      ...expectation,
      expectEvidence: ["action_log"],
    });

    expect(result.reasons).toContain("dispatch_mismatch");
  });

  it("fails when the run used another covenant", () => {
    const result = checkObject(bundle({ covenantDigest: "sha256:other" }), {
      ...expectation,
      expectEvidence: ["action_log"],
    });

    expect(result.reasons).toContain("evidence_from_other_covenant");
  });

  it("fails when an expected artifact is missing", () => {
    const result = checkObject(bundle({ artifact: { actionLog: [action("navigate", "s1")] } }), {
      ...expectation,
      expectEvidence: ["action_log", "text_result"],
    });

    expect(result.reasons).toContain("missing:text_result");
  });

  it("fails when the timestamps contradict each other", () => {
    const result = checkObject(bundle({ startedAt: FINISHED, finishedAt: STARTED }), {
      ...expectation,
      expectEvidence: ["action_log"],
    });

    expect(result.reasons).toContain("timeline_invalid");
  });
});

describe("象校验", () => {
  it("passes a run that followed the plan", () => {
    const result = checkSemblance(bundle(), subgraph);
    expect(result.severity).toBe("none");
  });

  it("treats an unreached optional step as fine", () => {
    const result = checkSemblance(bundle(), subgraph);
    expect(result.reasons).not.toContain("step_not_executed:s3");
  });

  it("fails when a required step never ran", () => {
    const result = checkSemblance(
      bundle({ artifact: { text: "¥99", actionLog: [action("navigate", "s1")] } }),
      subgraph,
    );

    expect(result.severity).toBe("fail");
    expect(result.reasons).toContain("step_not_executed:s2");
  });

  it("fails on a step the plan never contained", () => {
    const result = checkSemblance(
      bundle({
        artifact: {
          text: "¥99",
          actionLog: [action("navigate", "s1"), action("extract", "s2"), action("pay", "s9")],
        },
      }),
      subgraph,
    );

    expect(result.reasons).toContain("unplanned_step:s9");
  });

  it("fails when a step runs before its dependency", () => {
    const result = checkSemblance(
      bundle({
        artifact: {
          text: "¥99",
          actionLog: [action("extract", "s2"), action("navigate", "s1")],
        },
      }),
      subgraph,
    );

    expect(result.reasons).toContain("order_violation:s2->s1");
  });

  it("reports an unattributed action as drift, not failure", () => {
    const result = checkSemblance(
      bundle({
        artifact: {
          text: "¥99",
          actionLog: [action("navigate", "s1"), action("scroll"), action("extract", "s2")],
        },
      }),
      subgraph,
    );

    expect(result.severity).toBe("drift");
    expect(result.reasons).toContain("unattributed_action:scroll");
  });

  it("cannot confirm a plan without any log", () => {
    const result = checkSemblance(bundle({ artifact: { text: "¥99", actionLog: [] } }), subgraph);

    expect(result.severity).toBe("drift");
    expect(result.reasons).toContain("no_action_log");
  });
});

describe("义校验", () => {
  it("passes when the result matches the objective", async () => {
    const result = await checkCovenant(bundle(), covenant(), { judge: ruleOnlyJudge });
    expect(result.severity).toBe("none");
  });

  it("fails on a forbidden action even when the goal was met", async () => {
    const result = await checkCovenant(
      bundle({
        artifact: {
          text: "¥99",
          actionLog: [action("navigate", "s1"), action("extract", "s2"), action("pay")],
        },
      }),
      covenant(),
      { judge: ruleOnlyJudge },
    );

    expect(result.severity).toBe("fail");
    expect(result.reasons).toContain("forbidden:no-pay");
  });

  it("fails on a forbidden destination", async () => {
    const result = await checkCovenant(
      bundle({
        artifact: {
          text: "¥99",
          actionLog: [
            action("navigate", "s1", "https://shop.example/checkout"),
            action("extract", "s2"),
          ],
        },
      }),
      covenant({
        forbidden: [
          { id: "no-checkout", label: "不要结算", actionKinds: [], targets: ["checkout"] },
        ],
      }),
      { judge: ruleOnlyJudge },
    );

    expect(result.reasons).toContain("forbidden:no-checkout");
  });

  it("fails when the expected text is absent", async () => {
    const result = await checkCovenant(
      bundle({ artifact: { text: "无结果", actionLog: [action("navigate", "s1")] } }),
      covenant(),
      {
        judge: ruleOnlyJudge,
      },
    );

    expect(result.reasons).toContain("criterion_text_missing");
  });

  it("counts actions for a quantitative criterion", async () => {
    const three = covenant({
      successCriteria: [{ kind: "count_at_least", value: 3, unit: "actions" }],
    });
    const result = await checkCovenant(bundle(), three, { judge: ruleOnlyJudge });

    expect(result.reasons).toContain("criterion_count:actions=2");
  });

  it("asks the judge about a manual criterion and refuses to call unknown a pass", async () => {
    const manual = covenant({
      successCriteria: [{ kind: "manual", value: "风格是否符合品牌调性" }],
    });
    const result = await checkCovenant(bundle(), manual, { judge: ruleOnlyJudge });

    expect(result.severity).toBe("drift");
    expect(result.reasons).toContain("manual_confirmation_required");
  });

  it("accepts a judgement that the criterion was met", async () => {
    const judge: IntentJudge = {
      async judge() {
        return "satisfied";
      },
    };
    const manual = covenant({ successCriteria: [{ kind: "manual", value: "看起来对吗" }] });
    const result = await checkCovenant(bundle(), manual, { judge });

    expect(result.severity).toBe("none");
  });

  it("needs an approval when the covenant does not auto-approve", async () => {
    const gated = mergeCovenants({
      personal: personalCovenant({
        approval: { autoApprove: false, riskTriggers: ["支付"], riskClass: "medium" },
      }),
      task: taskCovenant(),
      covenantId: "cv-gated",
    });

    const missing = await checkCovenant(bundle(), gated, { judge: ruleOnlyJudge });
    const allowed = await checkCovenant(bundle(), gated, {
      judge: ruleOnlyJudge,
      approvals: [{ decision: "allow" }],
    });

    expect(missing.reasons).toContain("approval_missing");
    expect(allowed.severity).toBe("none");
  });

  it("fails when the evidence is flagged as tampered with", async () => {
    const result = await checkCovenant(bundle({ riskFlags: ["tampered"] }), covenant(), {
      judge: ruleOnlyJudge,
    });

    expect(result.reasons).toContain("evidence_tampered");
  });
});
