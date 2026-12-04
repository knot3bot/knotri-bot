import { describe, expect, it } from "vitest";
import {
  personalCovenant,
  policyPack,
  taskCovenant,
} from "./covenant/test-fixtures.test-support.js";
import type { DispatchMessage } from "./dispatch/message.js";
import type { EvidenceBundle } from "./evidence/schema.js";
import { EvidenceBundleSchema } from "./evidence/schema.js";
import type { IdFactory, KernelClock } from "./kernel.js";
import { createKernel, PlanningRejectedError, PolicyRejectedError } from "./kernel.js";
import { createMemorySink } from "./memory/sink.js";
import type { SemblanceGraph } from "./semblance/schema.js";
import { SemblanceGraphSchema } from "./semblance/schema.js";
import { createFakeWorker } from "./worker/fake-worker.test-support.js";
import { WorkerRegistry } from "./worker/provider.js";

const graph: SemblanceGraph = SemblanceGraphSchema.parse({
  rootGoal: "收集公开价格",
  steps: [
    { id: "s1", intent: "打开列表页", action: "navigate", target: "https://shop.example/list" },
    { id: "s2", intent: "提取价格", action: "extract", requires: ["s1"] },
  ],
  rollbackPoint: "s1",
});

function fixedIds(): IdFactory {
  let counter = 0;
  return (prefix) => `${prefix}-${++counter}`;
}

function fixedClock(): KernelClock {
  let tick = 0;
  return {
    now: () => new Date(Date.UTC(2026, 11, 1, 8, 0, tick++)).toISOString(),
  };
}

function build(overrides: { worker?: ReturnType<typeof createFakeWorker> } = {}) {
  const worker = overrides.worker ?? createFakeWorker();
  const workers = new WorkerRegistry();
  workers.register(worker);
  const memory = createMemorySink();
  const kernel = createKernel({
    workers,
    memory,
    ids: fixedIds(),
    clock: fixedClock(),
    ttlMs: 60_000,
  });
  return { kernel, worker, memory };
}

function evidence(
  message: DispatchMessage,
  overrides: Record<string, unknown> = {},
): EvidenceBundle {
  return EvidenceBundleSchema.parse({
    traceId: message.traceId,
    dispatchId: message.msgId,
    sourceHandle: message.targetHandle,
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
    covenantDigest: message.covenant.digest,
    ...overrides,
  });
}

describe("kernel lifecycle", () => {
  it("runs a task from submit to a harmonized verdict and settles it in memory", async () => {
    const { kernel, worker, memory } = build();
    const submitted = kernel.submit({
      personal: personalCovenant(),
      task: taskCovenant(),
      graph,
    });

    expect(submitted.state).toBe("planned");

    const dispatched = await kernel.dispatch(submitted.taskId);
    if (dispatched.kind !== "dispatched") throw new Error("expected dispatch");

    expect(worker.dispatched[0]?.msgId).toBe(dispatched.message.msgId);

    const verdict = await kernel.ingest(evidence(dispatched.message));

    expect(verdict.verdict).toBe("harmonized");
    expect(kernel.view(submitted.taskId).state).toBe("harmonized");
    expect(memory.snapshot().covenant).toHaveLength(1);
    expect(memory.snapshot().semblance).toHaveLength(1);
    expect(memory.snapshot().object).toHaveLength(1);
  });

  it("keeps an audit chain that verifies", async () => {
    const { kernel } = build();
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });
    const dispatched = await kernel.dispatch(submitted.taskId);
    if (dispatched.kind !== "dispatched") throw new Error("expected dispatch");
    await kernel.ingest(evidence(dispatched.message));

    const { audit } = kernel.view(submitted.taskId);
    expect(audit.map((entry) => entry.event)).toEqual([
      "plan",
      "dispatch",
      "start",
      "finish",
      "harmonize",
    ]);
    expect(kernel.verifyAudit(submitted.taskId)).toBe(true);
  });

  it("repairs plan drift and lets the task run again with a new revision", async () => {
    const { kernel } = build();
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });
    const dispatched = await kernel.dispatch(submitted.taskId);
    if (dispatched.kind !== "dispatched") throw new Error("expected dispatch");

    const verdict = await kernel.ingest(
      evidence(dispatched.message, {
        artifact: {
          text: "¥99",
          actionLog: [
            { at: "2026-12-01T08:15:01.000Z", kind: "navigate", stepId: "s1" },
            { at: "2026-12-01T08:15:02.000Z", kind: "scroll" },
            { at: "2026-12-01T08:15:03.000Z", kind: "extract", stepId: "s2" },
          ],
        },
      }),
    );

    const view = kernel.view(submitted.taskId);
    expect(verdict.verdict).toBe("repaired");
    expect(view.state).toBe("repaired");
    expect(view.revision).toBe(2);
    expect(view.graph.steps.at(-1)?.id).toBe("review-after-s2");

    const again = await kernel.dispatch(submitted.taskId);
    expect(again.kind).toBe("dispatched");
  });

  it("stops a run that broke a red line", async () => {
    const { kernel } = build();
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });
    const dispatched = await kernel.dispatch(submitted.taskId);
    if (dispatched.kind !== "dispatched") throw new Error("expected dispatch");

    const verdict = await kernel.ingest(
      evidence(dispatched.message, {
        artifact: {
          text: "¥99",
          actionLog: [
            { at: "2026-12-01T08:15:01.000Z", kind: "navigate", stepId: "s1" },
            { at: "2026-12-01T08:15:02.000Z", kind: "pay" },
          ],
        },
      }),
    );

    expect(verdict.verdict).toBe("dissonant");
    expect(verdict.dissonance?.blocking).toBe(true);
    expect(kernel.view(submitted.taskId).state).toBe("dissonant");
  });

  it("rejects a plan that already contains a forbidden action", () => {
    const { kernel } = build();

    expect(() =>
      kernel.submit({
        personal: personalCovenant({
          forbidden: [
            { id: "no-checkout", label: "不要结算", actionKinds: [], targets: ["checkout"] },
          ],
        }),
        task: taskCovenant(),
        graph: SemblanceGraphSchema.parse({
          ...graph,
          steps: [{ ...graph.steps[0]!, target: "https://shop.example/checkout" }],
        }),
      }),
    ).toThrow(PlanningRejectedError);
  });

  it("blocks instead of dispatching when no worker can do the job", async () => {
    const { kernel, worker } = build({
      worker: createFakeWorker({ descriptor: { capabilities: ["web_browse"] } }),
    });
    const submitted = kernel.submit({
      personal: personalCovenant(),
      task: taskCovenant(),
      graph: SemblanceGraphSchema.parse({
        ...graph,
        steps: [{ id: "s1", intent: "跑一条命令", action: "run" }],
      }),
    });

    const result = await kernel.dispatch(submitted.taskId);

    expect(result.kind).toBe("blocked");
    expect(result.kind === "blocked" && result.negotiation.reason).toBe("capability_mismatch");
    expect(worker.dispatched).toHaveLength(0);
    expect(kernel.view(submitted.taskId).state).toBe("blocked");
  });

  it("cannot be dispatched without the approval it needs", async () => {
    const { kernel, worker } = build();
    const personal = personalCovenant({
      approval: { autoApprove: false, riskTriggers: ["支付"], riskClass: "medium" },
    });
    const submitted = kernel.submit({ personal, task: taskCovenant(), graph });

    const result = await kernel.dispatch(submitted.taskId);

    // The gate asks before anything leaves the kernel, so the worker never sees the task and no
    // side effect can happen while the person is deciding.
    expect(result.kind).toBe("awaiting_approval");
    expect(worker.dispatched).toHaveLength(0);
    expect(kernel.view(submitted.taskId).state).toBe("awaiting_human");
  });

  it("harmonizes once the approval is recorded", async () => {
    const { kernel } = build();
    const personal = personalCovenant({
      approval: { autoApprove: false, riskTriggers: ["支付"], riskClass: "medium" },
    });
    const submitted = kernel.submit({ personal, task: taskCovenant(), graph });
    const first = await kernel.dispatch(submitted.taskId);
    expect(first.kind).toBe("awaiting_approval");

    expect(
      kernel.recordApproval(submitted.taskId, { traceId: "harmony-1", decision: "allow" }),
    ).toBe("awaiting_human");

    const dispatched = await kernel.dispatch(submitted.taskId);
    if (dispatched.kind !== "dispatched") throw new Error("expected dispatch after approval");

    const verdict = await kernel.ingest(evidence(dispatched.message));
    expect(verdict.verdict).toBe("harmonized");
  });

  it("moves to awaiting_human when the worker asks for a person", async () => {
    const { kernel, worker } = build();
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });
    const dispatched = await kernel.dispatch(submitted.taskId);
    if (dispatched.kind !== "dispatched") throw new Error("expected dispatch");

    worker.enqueue(dispatched.message.msgId, {
      kind: "awaiting_human",
      approvalId: "ap-1",
      reason: "即将提交表单",
    });

    const events = await kernel.poll(submitted.taskId);

    expect(events).toHaveLength(1);
    expect(kernel.view(submitted.taskId).state).toBe("awaiting_human");
  });

  it("fails a task the worker reports as failed", async () => {
    const { kernel, worker } = build();
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });
    const dispatched = await kernel.dispatch(submitted.taskId);
    if (dispatched.kind !== "dispatched") throw new Error("expected dispatch");

    worker.enqueue(dispatched.message.msgId, { kind: "failed", reason: "sandbox died" });
    await kernel.poll(submitted.taskId);

    expect(kernel.view(submitted.taskId).state).toBe("failed");
  });

  it("retries a failed task and forgets the approval that came before the failure", async () => {
    const { kernel, worker } = build();
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });
    kernel.recordApproval(submitted.taskId, { traceId: submitted.traceId, decision: "allow" });
    const dispatched = await kernel.dispatch(submitted.taskId);
    if (dispatched.kind !== "dispatched") throw new Error("expected dispatch");

    worker.enqueue(dispatched.message.msgId, { kind: "failed", reason: "sandbox died" });
    await kernel.poll(submitted.taskId);

    expect(kernel.retry(submitted.taskId)).toBe("planned");
    const view = kernel.view(submitted.taskId);
    expect(view.state).toBe("planned");
    // The next attempt has to earn its own yes: the old one was given for the attempt that failed.
    expect(view.approvals).toEqual([]);
    expect(view.audit.at(-1)?.event).toBe("retry");

    const again = await kernel.dispatch(submitted.taskId);
    expect(again.kind).toBe("dispatched");
  });

  it("takes the plan a person wrote, and counts it as a revision", () => {
    const { kernel } = build();
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });
    const before = kernel.view(submitted.taskId).audit.length;

    const revised = kernel.revise(
      submitted.taskId,
      SemblanceGraphSchema.parse({
        rootGoal: "收集公开价格",
        steps: [
          {
            id: "s1",
            intent: "打开列表页",
            action: "navigate",
            target: "https://shop.example/list",
          },
        ],
        rollbackPoint: "s1",
      }),
    );

    expect(revised.changed).toBe(true);
    expect(revised.revision).toBe(2);
    expect(revised.state).toBe("planned");
    const view = kernel.view(submitted.taskId);
    expect(view.graph.steps.map((step) => step.id)).toEqual(["s1"]);
    expect(view.audit).toHaveLength(before + 1);
    expect(view.audit.at(-1)?.event).toBe("revise");
    expect(view.audit.at(-1)?.from).toBe("planned");
    expect(kernel.verifyAudit(submitted.taskId)).toBe(true);
  });

  it("saves the same plan without touching the chain", () => {
    const { kernel } = build();
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });
    const before = kernel.view(submitted.taskId).audit.length;

    const revised = kernel.revise(submitted.taskId, graph);

    expect(revised.changed).toBe(false);
    expect(revised.revision).toBe(1);
    expect(kernel.view(submitted.taskId).audit).toHaveLength(before);
  });

  it("refuses a revised plan that walks into a red line", () => {
    const { kernel } = build();
    const personal = personalCovenant({
      forbidden: [
        { id: "no-checkout", label: "不要结算", actionKinds: ["click"], targets: ["checkout"] },
      ],
    });
    const submitted = kernel.submit({ personal, task: taskCovenant(), graph });

    expect(() =>
      kernel.revise(
        submitted.taskId,
        SemblanceGraphSchema.parse({
          ...graph,
          steps: [
            {
              id: "s1",
              intent: "点结算",
              action: "click",
              target: "https://shop.example/checkout",
            },
          ],
        }),
      ),
    ).toThrow(PlanningRejectedError);
    // The refused plan is not the plan: the task still holds what it had.
    expect(kernel.view(submitted.taskId).graph.steps.map((step) => step.id)).toEqual(["s1", "s2"]);
    expect(kernel.view(submitted.taskId).revision).toBe(1);
  });

  it("refuses a revision once a run is already following the plan", async () => {
    const { kernel } = build();
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });
    const dispatched = await kernel.dispatch(submitted.taskId);
    if (dispatched.kind !== "dispatched") throw new Error("expected dispatch");

    expect(() => kernel.revise(submitted.taskId, graph)).toThrow("Cannot apply revise");
  });

  it("puts a blocked task back on its plan when the person changes it", async () => {
    const { kernel } = build({
      worker: createFakeWorker({ descriptor: { capabilities: ["web_browse"] } }),
    });
    const submitted = kernel.submit({
      personal: personalCovenant(),
      task: taskCovenant(),
      graph: SemblanceGraphSchema.parse({
        ...graph,
        steps: [{ id: "s1", intent: "跑一条命令", action: "run" }],
      }),
    });
    const blocked = await kernel.dispatch(submitted.taskId);
    expect(blocked.kind).toBe("blocked");

    const revised = kernel.revise(
      submitted.taskId,
      SemblanceGraphSchema.parse({
        rootGoal: "收集公开价格",
        steps: [
          {
            id: "s1",
            intent: "打开列表页",
            action: "navigate",
            target: "https://shop.example/list",
          },
        ],
        rollbackPoint: "s1",
      }),
    );

    expect(revised.state).toBe("planned");
    expect((await kernel.dispatch(submitted.taskId)).kind).toBe("dispatched");
  });

  it("forgets the approval given for the plan it replaces", async () => {
    const { kernel } = build();
    const personal = personalCovenant({
      approval: { autoApprove: false, riskTriggers: ["支付"], riskClass: "medium" },
    });
    const submitted = kernel.submit({ personal, task: taskCovenant(), graph });
    expect((await kernel.dispatch(submitted.taskId)).kind).toBe("awaiting_approval");
    kernel.recordApproval(submitted.taskId, { traceId: submitted.traceId, decision: "allow" });
    expect(kernel.view(submitted.taskId).approvals).toHaveLength(1);

    const revised = kernel.revise(
      submitted.taskId,
      SemblanceGraphSchema.parse({
        rootGoal: "收集公开价格",
        steps: [
          {
            id: "s1",
            intent: "打开列表页",
            action: "navigate",
            target: "https://shop.example/list",
          },
        ],
        rollbackPoint: "s1",
      }),
    );

    // The task was waiting on a plan that is gone, so it goes back to being a plan, not a decision.
    expect(revised.state).toBe("planned");
    expect(kernel.view(submitted.taskId).approvals).toEqual([]);
    expect((await kernel.dispatch(submitted.taskId)).kind).toBe("awaiting_approval");
  });

  it("leaves completion to an explicit ingest", async () => {
    const { kernel, worker } = build();
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });
    const dispatched = await kernel.dispatch(submitted.taskId);
    if (dispatched.kind !== "dispatched") throw new Error("expected dispatch");

    worker.enqueue(dispatched.message.msgId, {
      kind: "completed",
      bundle: evidence(dispatched.message),
    });
    const events = await kernel.poll(submitted.taskId);

    expect(events[0]?.kind).toBe("completed");
    expect(kernel.view(submitted.taskId).state).toBe("dispatched");
  });

  it("cancels through the worker and refuses further work", async () => {
    const { kernel, worker } = build();
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });
    await kernel.dispatch(submitted.taskId);

    const state = await kernel.cancel(submitted.taskId);

    expect(state).toBe("cancelled");
    expect(worker.cancelled).toHaveLength(1);
    await expect(kernel.dispatch(submitted.taskId)).rejects.toThrow("Cannot apply dispatch");
  });

  it("refuses to verify the same dispatch twice", async () => {
    const { kernel } = build();
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });
    const dispatched = await kernel.dispatch(submitted.taskId);
    if (dispatched.kind !== "dispatched") throw new Error("expected dispatch");
    const bundle = evidence(dispatched.message);
    await kernel.ingest(bundle);

    await expect(kernel.ingest(bundle)).rejects.toThrow("Cannot apply finish");
  });

  it("fails the task when the worker refuses the dispatch", async () => {
    const { kernel } = build({ worker: createFakeWorker({ failDispatch: true }) });
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });

    await expect(kernel.dispatch(submitted.taskId)).rejects.toThrow("refused");
    expect(kernel.view(submitted.taskId).state).toBe("failed");
  });
});

describe("kernel handoff", () => {
  it("cuts a closed subgraph out of the parent's plan", () => {
    const { kernel } = build();
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });

    const { envelope, subgraph } = kernel.handoff(submitted.taskId, {
      spaceId: "space-1",
      childObjective: "只提取价格",
      stepIds: ["s2"],
    });

    // s2 waits for s1, so the child inherits s1 as well.
    expect(subgraph.steps.map((step) => step.id)).toEqual(["s1", "s2"]);
    expect(envelope.spaceId).toBe("space-1");
    expect(envelope.parentTaskId).toBe(submitted.taskId);
    expect(envelope.parentCovenantDigest).toBe(submitted.covenant.digest);
    expect(envelope.covenant.successCriteria).toEqual(submitted.covenant.successCriteria);
  });

  it("refuses to hand off from a cancelled task", async () => {
    const { kernel } = build();
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });
    await kernel.cancel(submitted.taskId);

    expect(() =>
      kernel.handoff(submitted.taskId, {
        spaceId: "space-1",
        childObjective: "只提取价格",
        stepIds: ["s2"],
      }),
    ).toThrow("Handoff refused: cancelled");
  });

  it("refuses a handoff that names no step or an unknown one", () => {
    const { kernel } = build();
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });

    expect(() =>
      kernel.handoff(submitted.taskId, {
        spaceId: "space-1",
        childObjective: "什么都不做",
        stepIds: [],
      }),
    ).toThrow("Handoff refused: empty");
    expect(() =>
      kernel.handoff(submitted.taskId, {
        spaceId: "space-1",
        childObjective: "做一个计划里没有的步骤",
        stepIds: ["s9"],
      }),
    ).toThrow("unknown step s9");
  });
});

describe("worker routing", () => {
  function score(nodeId: string, value: number) {
    return {
      nodeId,
      score: value,
      breakdown: {
        harmonizedRate: value,
        unauthorizedRate: 1 - value,
        evidenceCompleteness: value,
        latencyScore: value,
        costScore: value,
      },
      samples: 6,
      quarantined: false,
      quarantineReason: null,
    };
  }

  it("hands the run to the worker the caller scored higher", async () => {
    const fallback = createFakeWorker({ descriptor: { nodeId: "fallback" } });
    const preferred = createFakeWorker({ descriptor: { nodeId: "preferred" } });
    const workers = new WorkerRegistry();
    workers.register(fallback);
    workers.register(preferred);
    const kernel = createKernel({ workers, ids: fixedIds(), clock: fixedClock(), ttlMs: 60_000 });
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });

    // Alphabetical order would pick "fallback"; the scores are the only reason it does not.
    const dispatched = await kernel.dispatch(submitted.taskId, {
      workerScores: { fallback: score("fallback", 0.2), preferred: score("preferred", 0.9) },
    });

    if (dispatched.kind !== "dispatched") throw new Error("expected dispatch");
    expect(dispatched.ref.nodeId).toBe("preferred");
    expect(preferred.dispatched).toHaveLength(1);
    expect(fallback.dispatched).toHaveLength(0);
  });

  it("refuses to dispatch to a quarantined worker and says why", async () => {
    const burned = createFakeWorker({ descriptor: { nodeId: "burned" } });
    const workers = new WorkerRegistry();
    workers.register(burned);
    const kernel = createKernel({ workers, ids: fixedIds(), clock: fixedClock(), ttlMs: 60_000 });
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });

    const outcome = await kernel.dispatch(submitted.taskId, {
      workerScores: {
        burned: {
          ...score("burned", 0.99),
          quarantined: true,
          quarantineReason: "covenant_violations",
        },
      },
    });

    if (outcome.kind !== "blocked") throw new Error("expected a blocked negotiation");
    expect(outcome.negotiation.reason).toBe("no_healthy_worker");
    expect(burned.dispatched).toHaveLength(0);
    expect(kernel.view(submitted.taskId).state).toBe("blocked");
  });
});

describe("the Space policy floor", () => {
  it("refuses a task that cannot satisfy the pack, before it becomes a task", () => {
    const { kernel } = build();
    expect(() =>
      kernel.submit({
        policy: policyPack({ requireEvidence: true }),
        personal: personalCovenant(),
        task: taskCovenant({ successCriteria: [{ kind: "manual", value: "看起来可以" }] }),
        graph,
      }),
    ).toThrow(PolicyRejectedError);
  });

  it("freezes the pack's digest into the covenant it returns", () => {
    const { kernel } = build();
    const submitted = kernel.submit({
      policy: policyPack(),
      personal: personalCovenant(),
      task: taskCovenant(),
      graph,
    });
    expect(submitted.covenant.policyDigest).toMatch(/^sha256:/);
    expect(submitted.covenant.forbidden.map((rule) => rule.id)).toEqual(["no-pay", "no-refund"]);
  });
});
