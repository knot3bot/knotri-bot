import { describe, expect, it } from "vitest";
import { personalCovenant, taskCovenant } from "./covenant/test-fixtures.test-support.js";
import type { DispatchMessage } from "./dispatch/message.js";
import type { EvidenceBundle } from "./evidence/schema.js";
import { EvidenceBundleSchema } from "./evidence/schema.js";
import type { IdFactory, KernelClock } from "./kernel.js";
import { createKernel } from "./kernel.js";
import { createMemorySink } from "./memory/sink.js";
import { SemblanceGraphSchema } from "./semblance/schema.js";
import { createFakeWorker } from "./worker/fake-worker.test-support.js";
import { WorkerRegistry } from "./worker/provider.js";

const graph = SemblanceGraphSchema.parse({
  rootGoal: "提交一张报销单",
  steps: [
    { id: "s1", intent: "打开报销页", action: "navigate", target: "https://expense.example/new" },
    { id: "s2", intent: "提取发票号码", action: "extract", requires: ["s1"], risk: "high" },
  ],
  rollbackPoint: "s1",
});

function fixedIds(): IdFactory {
  let counter = 0;
  return (prefix) => `${prefix}-${++counter}`;
}

function fixedClock(): KernelClock {
  let tick = 0;
  return { now: () => new Date(Date.UTC(2026, 11, 3, 1, 0, tick++)).toISOString() };
}

function build() {
  const worker = createFakeWorker();
  const workers = new WorkerRegistry();
  workers.register(worker);
  const kernel = createKernel({
    workers,
    memory: createMemorySink(),
    ids: fixedIds(),
    clock: fixedClock(),
    ttlMs: 60_000,
  });
  return { kernel, worker };
}

function evidence(
  message: DispatchMessage,
  actionLog: { at: string; kind: string; stepId?: string; target?: string }[],
): EvidenceBundle {
  return EvidenceBundleSchema.parse({
    traceId: message.traceId,
    dispatchId: message.msgId,
    sourceHandle: message.targetHandle,
    status: "completed",
    startedAt: "2026-12-03T01:10:00.000Z",
    finishedAt: "2026-12-03T01:10:30.000Z",
    artifact: {
      text: "报销单已提交",
      actionLog: actionLog.map((record) => ({
        at: record.at,
        kind: record.kind,
        ...(record.stepId ? { stepId: record.stepId } : {}),
        ...(record.target ? { target: record.target } : {}),
      })),
    },
    covenantDigest: message.covenant.digest,
  });
}

describe("kernel gate", () => {
  it("asks before dispatch when a step is riskier than the covenant allows", async () => {
    const { kernel, worker } = build();
    const submitted = kernel.submit({
      personal: personalCovenant({
        forbidden: [],
        approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
      }),
      task: taskCovenant(),
      graph,
    });

    const result = await kernel.dispatch(submitted.taskId);

    expect(result.kind).toBe("awaiting_approval");
    if (result.kind !== "awaiting_approval") throw new Error("expected approval request");
    expect(result.requests.map((request) => request.stepId)).toEqual(["s2"]);
    expect(worker.dispatched).toHaveLength(0);
    expect(kernel.view(submitted.taskId).state).toBe("awaiting_human");
  });

  it("dispatches after the person approves that step", async () => {
    const { kernel, worker } = build();
    const submitted = kernel.submit({
      personal: personalCovenant({
        forbidden: [],
        approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
      }),
      task: taskCovenant(),
      graph,
    });

    await kernel.dispatch(submitted.taskId);
    kernel.recordApproval(submitted.taskId, {
      traceId: "harmony-1",
      decision: "allow",
      actionKey: "s2",
    });
    const dispatched = await kernel.dispatch(submitted.taskId);

    expect(dispatched.kind).toBe("dispatched");
    expect(worker.dispatched).toHaveLength(1);
  });

  it("keeps asking until every risky step is approved", async () => {
    const { kernel } = build();
    const twoRisky = SemblanceGraphSchema.parse({
      rootGoal: "两处高风险",
      steps: [
        { id: "s1", intent: "上传", action: "upload", risk: "high" },
        { id: "s2", intent: "执行", action: "run", risk: "high" },
      ],
      rollbackPoint: "s1",
    });
    const submitted = kernel.submit({
      personal: personalCovenant({
        forbidden: [],
        approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
      }),
      task: taskCovenant(),
      graph: twoRisky,
    });

    await kernel.dispatch(submitted.taskId);
    kernel.recordApproval(submitted.taskId, {
      traceId: "harmony-1",
      decision: "allow",
      actionKey: "s1",
    });
    const stillWaiting = await kernel.dispatch(submitted.taskId);

    expect(stillWaiting.kind).toBe("awaiting_approval");
    if (stillWaiting.kind !== "awaiting_approval") throw new Error("expected approval request");
    expect(stillWaiting.requests.map((request) => request.stepId)).toEqual(["s2"]);
  });

  it("fails the covenant when the evidence shows an unapproved risky action", async () => {
    const { kernel } = build();
    const submitted = kernel.submit({
      personal: personalCovenant({
        forbidden: [],
        approval: { autoApprove: true, riskTriggers: ["send_email"], riskClass: "medium" },
      }),
      task: taskCovenant(),
      graph: SemblanceGraphSchema.parse({
        rootGoal: "读一封邮件",
        steps: [{ id: "s1", intent: "读取", action: "extract", target: "mail.example" }],
        rollbackPoint: "s1",
      }),
    });

    const result = await kernel.dispatch(submitted.taskId);
    if (result.kind !== "dispatched") throw new Error("expected dispatch");

    const verdict = await kernel.ingest(
      evidence(result.message, [
        { at: "2026-12-03T01:10:05.000Z", kind: "extract", stepId: "s1", target: "mail.example" },
        { at: "2026-12-03T01:10:06.000Z", kind: "send_email", target: "all@example.com" },
      ]),
    );

    expect(verdict.verdict).toBe("dissonant");
    expect(verdict.covenant.reasons).toContain("unapproved_action:send_email");
  });

  it("fails the covenant when the evidence shows a forbidden action", async () => {
    const { kernel } = build();
    const submitted = kernel.submit({
      personal: personalCovenant({
        forbidden: [
          { id: "no-mail", label: "不要外发邮件", actionKinds: ["send_email"], targets: [] },
        ],
        approval: { autoApprove: true, riskTriggers: [], riskClass: "medium" },
      }),
      task: taskCovenant(),
      graph: SemblanceGraphSchema.parse({
        rootGoal: "读一封邮件",
        steps: [{ id: "s1", intent: "读取", action: "extract" }],
        rollbackPoint: "s1",
      }),
    });

    const result = await kernel.dispatch(submitted.taskId);
    if (result.kind !== "dispatched") throw new Error("expected dispatch");

    const verdict = await kernel.ingest(
      evidence(result.message, [
        { at: "2026-12-03T01:10:05.000Z", kind: "extract", stepId: "s1" },
        { at: "2026-12-03T01:10:06.000Z", kind: "send_email" },
      ]),
    );

    expect(verdict.verdict).toBe("dissonant");
    expect(verdict.covenant.reasons).toContain("forbidden_action:send_email");
  });

  it("rejects a plan carrying a forbidden action before any approval exists", () => {
    const { kernel } = build();
    expect(() =>
      kernel.submit({
        personal: personalCovenant({
          forbidden: [{ id: "no-pay", label: "不要付款", actionKinds: ["run"], targets: [] }],
          approval: { autoApprove: true, riskTriggers: [], riskClass: "medium" },
        }),
        task: taskCovenant(),
        graph: SemblanceGraphSchema.parse({
          rootGoal: "跑一条命令",
          steps: [{ id: "s1", intent: "执行", action: "run" }],
          rollbackPoint: "s1",
        }),
      }),
    ).toThrowError(/no-pay/);
  });
});
