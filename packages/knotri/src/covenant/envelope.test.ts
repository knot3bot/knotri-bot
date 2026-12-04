import { describe, expect, it } from "vitest";
import { SemblanceGraphSchema } from "../semblance/schema.js";
import type { CovenantEnvelope } from "./envelope.js";
import { buildEnvelope, envelopeDigest, envelopeToSubmit, verifyEnvelope } from "./envelope.js";
import { decideGate } from "./gate.js";
import { mergeCovenants } from "./merge.js";
import { personalCovenant, taskCovenant } from "./test-fixtures.test-support.js";

const NOW = "2026-12-03T09:00:00.000Z";
const HOUR = 60 * 60 * 1000;

const graph = SemblanceGraphSchema.parse({
  rootGoal: "收集公开价格",
  steps: [
    { id: "s1", intent: "打开列表页", action: "navigate", target: "https://shop.example/list" },
    { id: "s2", intent: "提取价格", action: "extract", requires: ["s1"] },
    { id: "s3", intent: "导出报价", action: "download", requires: ["s2"] },
  ],
  rollbackPoint: "s1",
});

const covenant = mergeCovenants({
  personal: personalCovenant({
    forbidden: [{ id: "no-pay", label: "不要付款", actionKinds: ["purchase"] }],
    approval: { autoApprove: false, riskTriggers: ["purchase"], riskClass: "low" },
  }),
  task: taskCovenant(),
  covenantId: "cv-parent",
});

function build(overrides: Partial<Parameters<typeof buildEnvelope>[0]> = {}): CovenantEnvelope {
  return buildEnvelope({
    envelopeId: "envelope-1",
    spaceId: "space-1",
    parentTaskId: "task-parent",
    parentCovenant: covenant,
    graph,
    stepIds: ["s2"],
    childObjective: "只提取价格",
    ttlMs: HOUR,
    now: NOW,
    ...overrides,
  });
}

describe("covenant envelope", () => {
  it("closes the subgraph over the steps the child inherits", () => {
    const envelope = build();

    // s2 waits for s1, so s1 comes along even though only s2 was named.
    expect(envelope.subgraph.steps.map((step) => step.id)).toEqual(["s1", "s2"]);
    expect(envelope.subgraph.rollbackPoint).toBe("s1");
    expect(envelope.covenant.digest).toBe(covenant.digest);
    expect(envelope.enforcedForbidden.map((rule) => rule.id)).toEqual(["no-pay"]);
    expect(envelope.expiresAt).toBe("2026-12-03T10:00:00.000Z");
  });

  it("verifies an untouched envelope", () => {
    const envelope = build();
    const verdict = verifyEnvelope(envelope, {
      spaceId: "space-1",
      parentCovenant: covenant,
      parentGraph: graph,
      now: NOW,
    });

    expect(verdict).toEqual({ ok: true, problems: [], warnings: ["envelope_unsigned"] });
  });

  it("refuses an envelope somebody edited after it was issued", () => {
    const envelope = build();
    const tampered = { ...envelope, childObjective: "顺便把订单也下了" };

    expect(verifyEnvelope(tampered, { now: NOW }).problems).toContain("envelope_digest_mismatch");
  });

  it("refuses a handoff into another Space", () => {
    const verdict = verifyEnvelope(build(), { spaceId: "space-2", now: NOW });
    expect(verdict.ok).toBe(false);
    expect(verdict.problems).toContain("envelope_space_mismatch");
  });

  it("refuses an envelope that outlived its window", () => {
    const verdict = verifyEnvelope(build(), { now: "2026-12-03T10:00:01.000Z" });
    expect(verdict.problems).toContain("envelope_expired");
  });

  it("refuses a child that inherits fewer red lines than the parent", () => {
    const envelope = build();
    const narrowed = {
      ...envelope,
      enforcedForbidden: [],
      covenant: { ...envelope.covenant, forbidden: [] },
    };

    const verdict = verifyEnvelope(
      { ...narrowed, digest: envelopeDigest(narrowed) },
      { parentCovenant: covenant, now: NOW },
    );
    expect(verdict.problems).toContain("forbidden_rule_missing:no-pay");
  });

  it("refuses a rule that keeps its name but loses part of its match set", () => {
    const envelope = build();
    const narrowed = {
      ...envelope,
      enforcedForbidden: [{ id: "no-pay", label: "不要付款", actionKinds: [], targets: [] }],
    };

    const verdict = verifyEnvelope(
      { ...narrowed, digest: envelopeDigest(narrowed) },
      { parentCovenant: covenant, now: NOW },
    );
    expect(verdict.problems).toContain("forbidden_rule_narrowed:no-pay");
  });

  it("refuses an envelope that drops the enforcement list and re-digests itself", () => {
    const envelope = build();
    const stripped = {
      ...envelope,
      enforcedForbidden: [],
      covenant: { ...envelope.covenant, forbidden: [] },
    };

    // A receiver across deployments holds no parent covenant, so the document must stand on its own.
    const verdict = verifyEnvelope({ ...stripped, digest: envelopeDigest(stripped) }, { now: NOW });

    expect(verdict.ok).toBe(false);
    expect(verdict.problems).toContain("enforced_rule_missing:no-pay");
  });

  it("refuses an envelope whose snippet quotes a different contract", () => {
    const envelope = build();
    const swapped = {
      ...envelope,
      covenant: { ...envelope.covenant, digest: "sha256:somebody-elses" },
    };

    const verdict = verifyEnvelope({ ...swapped, digest: envelopeDigest(swapped) }, { now: NOW });

    expect(verdict.problems).toContain("envelope_covenant_digest_mismatch");
  });

  it("refuses an approval policy that loosens what the parent required", () => {
    const envelope = build();
    const loosened = {
      ...envelope,
      covenant: {
        ...envelope.covenant,
        approval: { autoApprove: true, riskTriggers: [], riskClass: "high" as const },
      },
    };

    const verdict = verifyEnvelope(
      { ...loosened, digest: envelopeDigest(loosened) },
      { parentCovenant: covenant, now: NOW },
    );
    expect(verdict.problems).toContain("approval_loosened");
    expect(verdict.problems).toContain("approval_ceiling_raised");
    expect(verdict.problems).toContain("approval_trigger_dropped:purchase");
  });

  it("refuses a child that promises less than the parent", () => {
    const envelope = build();
    const narrowed = { ...envelope, covenant: { ...envelope.covenant, successCriteria: [] } };
    // The schema requires one criterion; a receiver that parsed it anyway still refuses it.
    const verdict = verifyEnvelope(
      { ...narrowed, digest: envelopeDigest(narrowed) },
      { parentCovenant: covenant, now: NOW },
    );
    expect(verdict.problems).toContain("success_criterion_dropped");
  });

  it("refuses a subgraph that invents a step or rewrites one", () => {
    const envelope = build();
    const rewritten = {
      ...envelope,
      subgraph: {
        ...envelope.subgraph,
        steps: envelope.subgraph.steps.map((step) =>
          step.id === "s2" ? { ...step, intent: "提取价格并下单" } : step,
        ),
      },
    };
    const verdict = verifyEnvelope(
      { ...rewritten, digest: envelopeDigest(rewritten) },
      { parentCovenant: covenant, parentGraph: graph, now: NOW },
    );

    expect(verdict.problems).toContain("subgraph_step_altered:s2");
  });

  it("hands a child a covenant that is no wider than the parent's", () => {
    const envelope = build();
    const child = envelopeToSubmit(envelope, { parentCovenant: covenant });

    expect(child.task.objective).toBe("只提取价格");
    // The child keeps the parent's success criteria and approval policy, unchanged.
    expect(child.task.successCriteria).toEqual(covenant.successCriteria);
    expect(child.personal.approval).toEqual(covenant.approval);

    const childCovenant = mergeCovenants({
      personal: child.personal,
      task: child.task,
      covenantId: "cv-child",
    });
    const verdict = decideGate({
      covenant: childCovenant,
      action: { kinds: ["purchase"], risk: "high" },
    });
    expect(verdict.decision).toBe("deny");
    expect(verdict.matchedRules).toEqual(["no-pay"]);
    // The parent's wording travels with the rule when the receiver holds it.
    expect(childCovenant.forbidden[0]?.label).toBe("不要付款");
  });

  it("still enforces a red line when the receiver only has the envelope", () => {
    const child = envelopeToSubmit(build());
    const childCovenant = mergeCovenants({
      personal: child.personal,
      task: child.task,
      covenantId: "cv-child",
    });

    expect(decideGate({ covenant: childCovenant, action: { kinds: ["purchase"] } }).decision).toBe(
      "deny",
    );
  });
});
