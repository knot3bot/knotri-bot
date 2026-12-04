import type { DispatchMessage } from "@rakazo/knotri";
import { DispatchMessageSchema } from "@rakazo/knotri";
import { describe, expect, it } from "vitest";
import { createInProcessWorker } from "./in-process-worker.js";
import type { KnotriRunGateway, RakazoRunSnapshot, StartRunInput } from "./run-gateway.js";

const message: DispatchMessage = DispatchMessageSchema.parse({
  msgId: "kt-1",
  traceId: "harmony-1",
  taskId: "task-1",
  covenant: {
    covenantId: "cv-1",
    version: 1,
    digest: "sha256:covenant",
    objective: "比价",
    successCriteria: [{ kind: "text_present", value: "¥999" }],
    forbidden: [],
    approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
    valuePriority: [],
  },
  subgraph: {
    rootGoal: "比价",
    steps: [
      {
        id: "s1",
        intent: "打开页面",
        action: "navigate",
        requires: [],
        risk: "low",
        optional: false,
      },
    ],
    rollbackPoint: "s1",
  },
  targetHandle: "ephemeral",
  output: { expectEvidence: ["text_result"], ttlMs: 60_000 },
  callbacks: { onComplete: "kernel://harmony/evidence" },
  createdAt: "2026-12-03T02:00:00.000Z",
});

const emptySnapshot: RakazoRunSnapshot = {
  runId: "run-1",
  status: "queued",
  error: null,
  startedAt: null,
  completedAt: null,
  holdReason: null,
  effects: [],
  artifacts: [],
  events: [],
};

function fakeGateway(overrides: Partial<KnotriRunGateway> = {}) {
  const started: StartRunInput[] = [];
  const cancelled: string[] = [];
  let snapshot: RakazoRunSnapshot = emptySnapshot;

  const gateway: KnotriRunGateway = {
    async start(input) {
      started.push(input);
      return { runId: "run-1", taskId: "rakazo-task-1" };
    },
    async snapshot() {
      return snapshot;
    },
    async cancel(runId) {
      cancelled.push(runId);
    },
    ...overrides,
  };

  return {
    gateway,
    started,
    cancelled,
    setSnapshot(next: RakazoRunSnapshot) {
      snapshot = next;
    },
  };
}

const target = {
  spaceId: "space-1",
  botId: "bot-1",
  threadId: "thread-1",
  userId: "user-1",
};

describe("createInProcessWorker", () => {
  it("starts a run in the task's own Rakazo coordinates and returns a ref to it", async () => {
    const { gateway, started } = fakeGateway();
    const worker = createInProcessWorker({
      gateway,
      resolveTarget: async () => target,
      now: () => "2026-12-03T02:10:00.000Z",
    });

    const ref = await worker.dispatch(message);

    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ ...target, prompt: expect.stringContaining("【目标】") });
    expect(ref).toMatchObject({ dispatchId: "kt-1", nodeId: "rakazo-in-process" });
    expect(ref.handle).toBe("run:run-1");
  });

  it("refuses to start anywhere when the task has no target", async () => {
    const { gateway, started } = fakeGateway();
    const worker = createInProcessWorker({ gateway, resolveTarget: async () => null });

    await expect(worker.dispatch(message)).rejects.toThrow("has no Rakazo target");
    expect(started).toHaveLength(0);
  });

  it("reports nothing until the run reaches a state worth reporting", async () => {
    const { gateway, setSnapshot } = fakeGateway();
    const worker = createInProcessWorker({ gateway, resolveTarget: async () => target });
    const ref = await worker.dispatch(message);

    setSnapshot({ ...emptySnapshot, status: "running" });
    expect(await worker.poll(ref)).toEqual([]);
  });

  it("returns the completion bundle exactly once", async () => {
    const { gateway, setSnapshot } = fakeGateway();
    const worker = createInProcessWorker({
      gateway,
      resolveTarget: async () => target,
      now: () => "2026-12-03T02:10:00.000Z",
    });
    const ref = await worker.dispatch(message);

    setSnapshot({
      ...emptySnapshot,
      status: "completed",
      startedAt: "2026-12-03T02:00:00.000Z",
      completedAt: "2026-12-03T02:09:00.000Z",
    });

    const first = await worker.poll(ref);
    const second = await worker.poll(ref);

    expect(first).toHaveLength(1);
    expect(first[0]?.kind).toBe("completed");
    expect(second).toEqual([]);
  });

  it("passes cancellation through to the run", async () => {
    const { gateway, cancelled } = fakeGateway();
    const worker = createInProcessWorker({ gateway, resolveTarget: async () => target });
    const ref = await worker.dispatch(message);

    await worker.cancel(ref);
    await worker.cancel(ref);

    expect(cancelled).toEqual(["run-1", "run-1"]);
  });

  it("keeps reading a run it did not start, after a restart", async () => {
    const { gateway, setSnapshot } = fakeGateway();
    const worker = createInProcessWorker({ gateway, resolveTarget: async () => target });

    // Nothing was dispatched in this process: the handle is all the restart has.
    await worker.resume?.(
      {
        dispatchId: "kt-1",
        traceId: "harmony-1",
        nodeId: "rakazo-in-process",
        handle: "run:run-1",
      },
      message,
    );
    setSnapshot({
      ...emptySnapshot,
      status: "completed",
      startedAt: "2026-12-03T02:00:00.000Z",
      completedAt: "2026-12-03T02:09:00.000Z",
    });

    const events = await worker.poll({
      dispatchId: "kt-1",
      traceId: "harmony-1",
      nodeId: "rakazo-in-process",
      handle: "run:run-1",
    });

    expect(events).toHaveLength(1);
    expect(events[0]?.kind).toBe("completed");
    if (events[0]?.kind !== "completed") throw new Error("expected a completion");
    expect(events[0].bundle.dispatchId).toBe("kt-1");
  });

  it("advertises the capabilities a Rakazo computer actually has", () => {
    const { gateway } = fakeGateway();
    const worker = createInProcessWorker({ gateway, resolveTarget: async () => target });
    const descriptor = worker.describe();

    expect(descriptor.provider).toBe("rakazo");
    expect(descriptor.capabilities).toContain("desktop_automation");
    expect(descriptor.capabilities).toContain("human_approval");
  });
});
