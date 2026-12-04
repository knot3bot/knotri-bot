import { describe, expect, it } from "vitest";
import { mergeCovenants } from "../covenant/merge.js";
import { personalCovenant, taskCovenant } from "../covenant/test-fixtures.test-support.js";
import type { EvidenceBundle } from "../evidence/schema.js";
import { EvidenceBundleSchema } from "../evidence/schema.js";
import type { CheckResult, Severity } from "./result.js";
import { checkResult, ruleOnlyJudge } from "./result.js";
import type { PlanRepair } from "./verdict.js";
import { decideVerdict, harmonize } from "./verdict.js";

const SEVERITIES: Severity[] = ["none", "drift", "fail"];

function result(dimension: CheckResult["dimension"], severity: Severity): CheckResult {
  return checkResult(dimension, severity, severity === "none" ? [] : [`${dimension}:${severity}`]);
}

function expectedVerdict(object: Severity, semblance: Severity, covenant: Severity) {
  if ([object, semblance, covenant].includes("fail")) return "dissonant";
  if (covenant === "drift") return "dissonant";
  if (semblance === "drift") return "repaired";
  return "harmonized";
}

describe("verdict matrix", () => {
  it("covers every combination of the three dimensions", () => {
    for (const object of SEVERITIES) {
      for (const semblance of SEVERITIES) {
        for (const covenant of SEVERITIES) {
          const verdict = decideVerdict(
            result("object", object),
            result("semblance", semblance),
            result("covenant", covenant),
          );
          expect(
            verdict,
            `物=${object} 象=${semblance} 义=${covenant} 应为 ${expectedVerdict(object, semblance, covenant)}`,
          ).toBe(expectedVerdict(object, semblance, covenant));
        }
      }
    }
  });

  it("never calls a run harmonized when the covenant drifted", () => {
    expect(
      decideVerdict(
        result("object", "none"),
        result("semblance", "none"),
        result("covenant", "drift"),
      ),
    ).toBe("dissonant");
  });

  it("never calls a run repaired when a dimension failed", () => {
    expect(
      decideVerdict(
        result("object", "none"),
        result("semblance", "fail"),
        result("covenant", "none"),
      ),
    ).toBe("dissonant");
  });
});

function bundle(
  overrides: Partial<Parameters<typeof EvidenceBundleSchema.parse>[0]> = {},
): EvidenceBundle {
  return EvidenceBundleSchema.parse({
    traceId: "harmony-1",
    dispatchId: "kt-1",
    sourceHandle: "fake://fake-1/sandbox/ephemeral",
    status: "completed",
    startedAt: "2026-12-01T08:15:00.000Z",
    finishedAt: "2026-12-01T08:15:42.000Z",
    artifact: {
      text: "¥99",
      actionLog: [
        { at: "2026-12-01T08:15:01.000Z", kind: "navigate", stepId: "s1" },
        { at: "2026-12-01T08:15:02.000Z", kind: "extract", stepId: "s2" },
      ],
    },
    covenantDigest: "sha256:covenant-1",
    ...overrides,
  });
}

const covenant = mergeCovenants({
  personal: personalCovenant(),
  task: taskCovenant(),
  covenantId: "cv-1",
});

const subgraph = {
  rootGoal: "收集价格",
  rollbackPoint: "s1",
  steps: [
    {
      id: "s1",
      intent: "打开",
      action: "navigate" as const,
      requires: [],
      risk: "low" as const,
      optional: false,
    },
    {
      id: "s2",
      intent: "提取",
      action: "extract" as const,
      requires: ["s1"],
      risk: "low" as const,
      optional: false,
    },
  ],
};

const expectation = {
  traceId: "harmony-1",
  dispatchId: "kt-1",
  covenantDigest: "sha256:covenant-1",
  expectEvidence: ["action_log", "text_result"] as const,
};

function harmonizeWith(bundleOverrides: Parameters<typeof bundle>[0]) {
  return harmonize({
    bundle: bundle(bundleOverrides),
    expectation: { ...expectation, expectEvidence: ["action_log", "text_result"] },
    covenant,
    subgraph,
    judge: ruleOnlyJudge,
    decidedAt: "2026-12-01T09:00:00.000Z",
  });
}

describe("harmonize", () => {
  it("settles a clean run as harmonized", async () => {
    const verdict = await harmonizeWith({});

    expect(verdict.verdict).toBe("harmonized");
    expect(verdict.dissonance).toBeUndefined();
    expect(verdict.repairs).toEqual([]);
  });

  it("repairs plan drift without touching the covenant", async () => {
    const verdict = await harmonizeWith({
      artifact: {
        text: "¥99",
        actionLog: [
          { at: "2026-12-01T08:15:01.000Z", kind: "navigate", stepId: "s1" },
          { at: "2026-12-01T08:15:02.000Z", kind: "scroll" },
          { at: "2026-12-01T08:15:03.000Z", kind: "extract", stepId: "s2" },
        ],
      },
    });

    expect(verdict.verdict).toBe("repaired");
    expect(verdict.repairs[0]?.kind).toBe("insert_review_step");
  });

  it("blocks a run that broke a red line and says why", async () => {
    const verdict = await harmonizeWith({
      artifact: {
        text: "¥99",
        actionLog: [
          { at: "2026-12-01T08:15:01.000Z", kind: "navigate", stepId: "s1" },
          { at: "2026-12-01T08:15:02.000Z", kind: "pay" },
        ],
      },
    });

    expect(verdict.verdict).toBe("dissonant");
    expect(verdict.dissonance?.blocking).toBe(true);
    expect(verdict.dissonance?.reasons).toContain("forbidden:no-pay");
  });

  it("does not judge plan or covenant when the evidence itself is unusable", async () => {
    const verdict = await harmonizeWith({ status: "failed" });

    expect(verdict.verdict).toBe("dissonant");
    expect(verdict.object.severity).toBe("fail");
    expect(verdict.semblance.reasons).toContain("skipped:object_failed");
    expect(verdict.covenant.reasons).toContain("skipped:object_failed");
  });

  it("drops repairs when the verdict is not repaired", async () => {
    const repairs: PlanRepair[] = [];
    expect(repairs).toEqual([]);
    const verdict = await harmonizeWith({});
    expect(verdict.repairs).toEqual([]);
  });
});
