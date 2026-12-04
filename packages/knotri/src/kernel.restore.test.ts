import { describe, expect, it } from "vitest";
import { personalCovenant, taskCovenant } from "./covenant/test-fixtures.test-support.js";
import type { DispatchMessage } from "./dispatch/message.js";
import { EvidenceBundleSchema } from "./evidence/schema.js";
import type { IdFactory, KernelClock } from "./kernel.js";
import { createKernel, KernelRestoreError } from "./kernel.js";
import type { SemblanceGraph } from "./semblance/schema.js";
import { SemblanceGraphSchema } from "./semblance/schema.js";
import { createFakeWorker } from "./worker/fake-worker.test-support.js";
import { WorkerRegistry } from "./worker/provider.js";

/**
 * A task has to survive the process that started it. These tests build a second kernel on the
 * state a first one left behind - the same covenant, plan, approvals and audit chain - and check
 * that it can finish the work rather than merely describe it.
 */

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
  return { now: () => new Date(Date.UTC(2026, 11, 2, 8, 0, tick++)).toISOString() };
}

function build() {
  const worker = createFakeWorker();
  const workers = new WorkerRegistry();
  workers.register(worker);
  const kernel = createKernel({
    workers,
    ids: fixedIds(),
    clock: fixedClock(),
    ttlMs: 60_000,
  });
  return { kernel, worker, workers };
}

function evidence(message: DispatchMessage) {
  return EvidenceBundleSchema.parse({
    traceId: message.traceId,
    dispatchId: message.msgId,
    sourceHandle: message.targetHandle,
    status: "completed",
    startedAt: "2026-12-02T08:15:00.000Z",
    finishedAt: "2026-12-02T08:15:42.000Z",
    artifact: {
      text: "¥99",
      actionLog: [
        { at: "2026-12-02T08:15:01.000Z", kind: "navigate", stepId: "s1" },
        { at: "2026-12-02T08:15:02.000Z", kind: "extract", stepId: "s2" },
      ],
    },
    covenantDigest: message.covenant.digest,
  });
}

describe("kernel restore", () => {
  it("carries a dispatched task into a new kernel that can still verify it", async () => {
    const first = build();
    const submitted = first.kernel.submit({
      personal: personalCovenant(),
      task: taskCovenant(),
      graph,
    });
    const outcome = await first.kernel.dispatch(submitted.taskId);
    if (outcome.kind !== "dispatched") throw new Error("expected a dispatch");

    // The process dies here. Everything the next one knows comes from these values.
    const before = first.kernel.view(submitted.taskId);

    const second = createKernel({
      workers: first.workers,
      ids: fixedIds(),
      clock: fixedClock(),
      ttlMs: 60_000,
    });
    second.restore({
      taskId: before.taskId,
      traceId: before.traceId,
      state: before.state,
      covenant: before.covenant,
      graph: before.graph,
      approvals: before.approvals,
      audit: before.audit,
      dispatch: outcome.message,
      ref: outcome.ref,
    });

    expect(second.view(submitted.taskId).state).toBe("dispatched");
    expect(second.verifyAudit(submitted.taskId)).toBe(true);

    first.worker.enqueue(outcome.message.msgId, {
      kind: "completed",
      bundle: evidence(outcome.message),
    });

    const events = await second.poll(submitted.taskId);
    expect(events.map((event) => event.kind)).toEqual(["completed"]);
    if (events[0]?.kind !== "completed") throw new Error("expected a completion");

    const verdict = await second.ingest(events[0].bundle);
    expect(verdict.verdict).toBe("harmonized");
    expect(second.view(submitted.taskId).state).toBe("harmonized");
  });

  it("brings the plan's version back with the plan", () => {
    const first = build();
    const submitted = first.kernel.submit({
      personal: personalCovenant(),
      task: taskCovenant(),
      graph,
    });
    // A repair moves the plan on; the version is what tells the next process where it is.
    const revised = first.kernel.revise(
      submitted.taskId,
      SemblanceGraphSchema.parse({ ...graph, steps: [graph.steps[0]] }),
    );
    const before = first.kernel.view(submitted.taskId);
    expect(revised.revision).toBe(2);

    const second = createKernel({ workers: first.workers, ids: fixedIds(), clock: fixedClock() });
    second.restore({
      taskId: before.taskId,
      traceId: before.traceId,
      state: before.state,
      covenant: before.covenant,
      graph: before.graph,
      revision: before.revision,
      audit: before.audit,
    });

    expect(second.view(submitted.taskId).revision).toBe(2);
    // And the next revision continues from there rather than reusing a number already taken.
    expect(second.revise(submitted.taskId, graph).revision).toBe(3);
  });

  it("continues the audit chain instead of starting a second one", async () => {
    const first = build();
    const submitted = first.kernel.submit({
      personal: personalCovenant(),
      task: taskCovenant(),
      graph,
    });
    const before = first.kernel.view(submitted.taskId);

    const second = createKernel({ workers: first.workers, ids: fixedIds(), clock: fixedClock() });
    second.restore({
      taskId: before.taskId,
      traceId: before.traceId,
      state: before.state,
      covenant: before.covenant,
      graph: before.graph,
      audit: before.audit,
    });

    await second.dispatch(submitted.taskId);

    const after = second.view(submitted.taskId);
    expect(after.audit.map((entry) => entry.seq)).toEqual([1, 2]);
    expect(after.audit[1]?.prevDigest).toBe(after.audit[0]?.digest);
    expect(second.verifyAudit(submitted.taskId)).toBe(true);
  });

  it("refuses rows whose audit chain and state disagree", () => {
    const { kernel } = build();
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });
    const view = kernel.view(submitted.taskId);

    const fresh = createKernel({ workers: new WorkerRegistry() });
    expect(() =>
      fresh.restore({
        taskId: view.taskId,
        traceId: view.traceId,
        state: "harmonized",
        covenant: view.covenant,
        graph: view.graph,
        audit: view.audit,
      }),
    ).toThrowError(KernelRestoreError);

    try {
      fresh.restore({
        taskId: view.taskId,
        traceId: view.traceId,
        state: "harmonized",
        covenant: view.covenant,
        graph: view.graph,
        audit: view.audit,
      });
    } catch (error) {
      expect((error as KernelRestoreError).problems).toContain("state_mismatch:planned:harmonized");
    }
  });

  it("refuses a chain with a hole in it", () => {
    const { kernel } = build();
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });
    const view = kernel.view(submitted.taskId);

    const fresh = createKernel({ workers: new WorkerRegistry() });
    expect(() =>
      fresh.restore({
        taskId: view.taskId,
        traceId: view.traceId,
        state: view.state,
        covenant: view.covenant,
        graph: view.graph,
        audit: [...view.audit, { ...view.audit[0]!, seq: 3, prevDigest: "sha256:elsewhere" }],
      }),
    ).toThrowError(KernelRestoreError);
  });

  it("refuses a dispatch it has no handle for, rather than pretending it can poll", () => {
    const { kernel } = build();
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });
    const view = kernel.view(submitted.taskId);

    const fresh = createKernel({ workers: new WorkerRegistry() });
    expect(() =>
      fresh.restore({
        taskId: view.taskId,
        traceId: view.traceId,
        state: view.state,
        covenant: view.covenant,
        graph: view.graph,
        audit: view.audit,
        dispatch: {
          msgId: "kt-1",
          traceId: view.traceId,
          taskId: view.taskId,
          createdAt: "2026-12-02T08:00:00.000Z",
        } as DispatchMessage,
      }),
    ).toThrowError(KernelRestoreError);
  });

  it("refuses a second task under an id it already holds", () => {
    const { kernel } = build();
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });
    expect(() =>
      kernel.submit({
        personal: personalCovenant(),
        task: taskCovenant(),
        graph,
        taskId: submitted.taskId,
      }),
    ).toThrowError(/already lives in this kernel/);
  });

  it("knows which tasks it holds", () => {
    const { kernel } = build();
    const submitted = kernel.submit({ personal: personalCovenant(), task: taskCovenant(), graph });
    expect(kernel.has(submitted.taskId)).toBe(true);
    expect(kernel.has("task-elsewhere")).toBe(false);
  });
});
