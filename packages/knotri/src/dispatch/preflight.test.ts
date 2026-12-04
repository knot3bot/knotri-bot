import { describe, expect, it } from "vitest";
import { mergeCovenants } from "../covenant/merge.js";
import { personalCovenant, taskCovenant } from "../covenant/test-fixtures.test-support.js";
import type { SemblanceGraph } from "../semblance/schema.js";
import { SemblanceGraphSchema } from "../semblance/schema.js";
import { createFakeWorker } from "../worker/fake-worker.test-support.js";
import { WorkerRegistry } from "../worker/provider.js";
import { dispatchToWire } from "./message.js";
import { deriveExpectedEvidence, preflight } from "./preflight.js";

const graph: SemblanceGraph = SemblanceGraphSchema.parse({
  rootGoal: "收集价格",
  steps: [
    { id: "s1", intent: "打开列表页", action: "navigate", target: "https://shop.example/list" },
    { id: "s2", intent: "提取价格", action: "extract", requires: ["s1"] },
  ],
  rollbackPoint: "s1",
});

const subgraph = {
  rootGoal: graph.rootGoal,
  steps: graph.steps,
  rollbackPoint: graph.rollbackPoint,
};

function input(overrides: Record<string, unknown> = {}) {
  return {
    msgId: "kt-1",
    traceId: "harmony-1",
    taskId: "task-1",
    covenant: mergeCovenants({
      personal: personalCovenant(),
      task: taskCovenant(),
      covenantId: "cv-1",
    }),
    graph,
    subgraph,
    ttlMs: 60_000,
    callbacks: { onComplete: "kernel://harmony/evidence" },
    now: "2026-12-01T08:00:00.000Z",
    ...overrides,
  };
}

function registryWith(worker = createFakeWorker()) {
  const registry = new WorkerRegistry();
  registry.register(worker);
  return { registry, worker };
}

describe("preflight", () => {
  it("blocks with zero side effects when no worker provides what the plan needs", () => {
    const { registry, worker } = registryWith(
      createFakeWorker({ descriptor: { capabilities: ["web_browse", "human_approval"] } }),
    );

    const outcome = preflight(registry, {
      ...input(),
      subgraph: {
        ...subgraph,
        steps: [{ ...graph.steps[0]!, id: "s1", action: "run" }],
      },
    });

    expect(outcome.kind).toBe("blocked");
    expect(outcome.kind === "blocked" && outcome.negotiation.reason).toBe("capability_mismatch");
    expect(outcome.kind === "blocked" && outcome.negotiation.detail).toContain("terminal_run");
    expect(worker.dispatched).toHaveLength(0);
  });

  it("blocks a plan that already contains a forbidden action", () => {
    const { registry, worker } = registryWith();

    const outcome = preflight(registry, {
      ...input(),
      subgraph: {
        ...subgraph,
        steps: [{ ...graph.steps[0]!, target: "https://shop.example/checkout" }],
      },
      covenant: mergeCovenants({
        personal: personalCovenant({
          forbidden: [
            { id: "no-checkout", label: "不要结算", actionKinds: [], targets: ["checkout"] },
          ],
        }),
        task: taskCovenant(),
        covenantId: "cv-1",
      }),
    });

    expect(outcome.kind).toBe("blocked");
    expect(outcome.kind === "blocked" && outcome.negotiation.reason).toBe("forbidden_conflict");
    expect(worker.dispatched).toHaveLength(0);
  });

  it("blocks when the worker is not cleared for the risk class", () => {
    const { registry } = registryWith(
      createFakeWorker({ descriptor: { riskClass: "low", capabilities: ["web_browse"] } }),
    );
    const covenant = mergeCovenants({
      personal: personalCovenant({
        approval: { autoApprove: true, riskTriggers: [], riskClass: "high" },
      }),
      task: taskCovenant(),
      covenantId: "cv-1",
    });

    const outcome = preflight(registry, { ...input({ covenant }) });

    expect(outcome.kind === "blocked" && outcome.negotiation.reason).toBe("risk_escalation");
  });

  it("needs a human gate when the covenant does not auto-approve", () => {
    const covenant = mergeCovenants({
      personal: personalCovenant({
        approval: { autoApprove: false, riskTriggers: ["支付"], riskClass: "medium" },
      }),
      task: taskCovenant(),
      covenantId: "cv-1",
    });
    const { registry } = registryWith(
      createFakeWorker({ descriptor: { capabilities: ["web_browse"] } }),
    );

    const outcome = preflight(registry, { ...input({ covenant }) });

    expect(outcome.kind === "blocked");
    expect(outcome.kind === "blocked" && outcome.negotiation.detail).toContain("human_approval");
  });

  it("builds a dispatch with an ephemeral handle and the evidence the verdict needs", () => {
    const { registry } = registryWith();
    const outcome = preflight(registry, input());

    expect(outcome.kind).toBe("ready");
    if (outcome.kind !== "ready") return;

    expect(outcome.message.targetHandle).toBe("fake://fake-1/sandbox/ephemeral");
    expect(outcome.message.output.expectEvidence).toEqual(["action_log", "text_result"]);
    expect(outcome.message.covenant.digest).toBe(input().covenant.digest);
    expect(outcome.descriptor.nodeId).toBe("fake-1");
  });

  it("keeps the wire payload snake_case and free of covenant reasoning", () => {
    const { registry } = registryWith();
    const outcome = preflight(registry, {
      ...input(),
      covenant: mergeCovenants({
        personal: personalCovenant({
          forbidden: [
            { id: "no-pay", label: "不要付款", actionKinds: ["pay"], reason: "内部风控" },
          ],
        }),
        task: taskCovenant(),
        covenantId: "cv-1",
      }),
    });
    if (outcome.kind !== "ready") throw new Error("expected ready");

    const wire = dispatchToWire(outcome.message);

    expect(wire.msg_id).toBe("kt-1");
    expect(wire.covenant_snippet.forbidden).toEqual([{ id: "no-pay", label: "不要付款" }]);
    expect(JSON.stringify(wire)).not.toContain("内部风控");
    expect(wire.output_spec.expect_evidence).toEqual(["action_log", "text_result"]);
  });
});

describe("expected evidence", () => {
  it("asks for a screenshot only when a criterion needs one", () => {
    const covenant = mergeCovenants({
      personal: personalCovenant(),
      task: taskCovenant({ successCriteria: [{ kind: "artifact_kind", value: "screenshot" }] }),
      covenantId: "cv-1",
    });

    expect(deriveExpectedEvidence(covenant)).toEqual(["action_log", "screenshot"]);
  });
});
