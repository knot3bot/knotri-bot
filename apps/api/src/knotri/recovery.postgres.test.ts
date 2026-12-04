import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@rakazo/db";
import type { DispatchMessage, EvidenceBundle, TaskRef, WorkerEvent } from "@rakazo/knotri";
import { WorkerRegistry } from "@rakazo/knotri";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resumeInterruptedTasks } from "./recovery.js";
import type { KnotriActor } from "./service.js";
import { createKnotriService } from "./service.js";

/**
 * The restart pass, against a real Postgres. The task is dispatched by a service that then stops
 * polling it — the shape of a process that died between dispatch and verdict — and a second
 * service has nothing but the tables to go on.
 *
 * Each database test file gets its own copy of the migrated database, so this pass sees only the
 * rows these tests made, which is what makes its counts assertable.
 */
const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

const SPACE = "knotri-recovery-space";
const actor: KnotriActor = { userId: "knotri-recovery-user", spaceId: SPACE };

/**
 * A worker that answers one completion per dispatch, so two tasks never read each other's. With
 * `repeat`, the same completion is readable again - the shape of a run a second pass re-reads.
 */
function stubWorker(options: { repeat?: boolean } = {}) {
  const registry = new WorkerRegistry();
  const pending = new Map<string, WorkerEvent[]>();
  registry.register({
    describe: () => ({
      nodeId: "stub-worker",
      provider: "stub",
      capabilities: ["web_browse", "terminal_run"],
      riskClass: "high",
    }),
    async dispatch(message: DispatchMessage): Promise<TaskRef> {
      pending.set(message.msgId, [{ kind: "completed", bundle: bundleFor(message) }]);
      return {
        dispatchId: message.msgId,
        traceId: message.traceId,
        nodeId: "stub-worker",
        handle: "stub:1",
      };
    },
    async cancel() {},
    async poll(ref: TaskRef): Promise<WorkerEvent[]> {
      const events = pending.get(ref.dispatchId) ?? [];
      if (!options.repeat) pending.delete(ref.dispatchId);
      return events;
    },
  });
  return registry;
}

function bundleFor(message: DispatchMessage): EvidenceBundle {
  return {
    traceId: message.traceId,
    dispatchId: message.msgId,
    sourceHandle: message.targetHandle,
    status: "completed",
    startedAt: message.createdAt,
    finishedAt: new Date().toISOString(),
    artifact: {
      text: "三款价格分别是 ¥999、¥1299、¥1599",
      screenshots: [{ ref: "artifact-shot", mime: "image/png", digest: "sha256:shot" }],
      files: [],
      actionLog: message.subgraph.steps.map((step, index) => ({
        at: new Date(Date.now() + index * 1000).toISOString(),
        kind: "navigate",
        stepId: step.id,
        target: step.target ?? "https://shop.example/item",
      })),
    },
    riskFlags: [],
    covenantDigest: message.covenant.digest,
  };
}

describePostgres("knotri restart recovery (PostgreSQL)", () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    const url = new URL(databaseUrl as string);
    url.searchParams.set("options", "-c app.rls_bypass=on");
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: url.toString() }),
    });
  });

  beforeEach(async () => {
    await prisma.knotriTask.deleteMany({ where: { spaceId: SPACE } });
    await prisma.knotriCovenant.deleteMany({ where: { spaceId: SPACE } });
  });

  afterAll(async () => {
    await prisma?.knotriTask.deleteMany({ where: { spaceId: SPACE } });
    await prisma?.knotriCovenant.deleteMany({ where: { spaceId: SPACE } });
    await prisma?.$disconnect();
  });

  /**
   * A task dispatched into a service that then stops looking at it. The registry is the caller's
   * so the restarted service reads the same run: a real one would read it from the tables.
   */
  async function dispatchedByACrashedProcess(workers: WorkerRegistry): Promise<string> {
    const setup = createKnotriService({ prisma, workers });
    // One covenant serves every task in a test; saving it twice would bump its version.
    const existing = await setup.listCovenants(actor, { scope: "personal" });
    const covenant =
      existing.items.find((item) => item.status === "active") ??
      (await setup.saveCovenant(actor, {
        scope: "personal",
        name: "我的义核",
        expectedVersion: 0,
        body: {
          id: "pc-1",
          version: 1,
          forbidden: [],
          approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
          valuePriority: ["正确性"],
        },
      }));
    const submitted = await setup.submit(actor, {
      botId: "bot-1",
      objective: "对比三款耳机的公开价格",
      personalCovenantId: covenant.id,
      taskCovenant: {
        id: "cv-recovery",
        objective: "对比三款耳机的公开价格",
        successCriteria: [{ kind: "text_present", value: "¥999" }],
        forbiddenLabels: [],
      },
      graph: {
        rootGoal: "比价",
        rollbackPoint: "s1",
        steps: [
          {
            id: "s1",
            intent: "打开商品页",
            actionKind: "navigate",
            target: "https://shop.example/item",
            dependsOn: [],
            optional: false,
          },
        ],
      },
    });
    const dispatched = await setup.dispatch(actor, { taskId: submitted.taskId });
    expect(dispatched.kind).toBe("dispatched");
    return submitted.taskId;
  }

  it("finishes a task the last process left running", async () => {
    const workers = stubWorker();
    const taskId = await dispatchedByACrashedProcess(workers);

    // The service a restarted API builds: no kernels, no memory of this task.
    const revived = createKnotriService({
      prisma,
      workers,
      autoCollect: true,
      collectIntervalMs: 10,
    });
    const report = await resumeInterruptedTasks({ prisma, service: revived });
    expect(report).toEqual({ found: 1, resumed: 1, skipped: 0 });

    const settled = await vi.waitFor(async () => {
      const detail = await revived.get(actor, { taskId });
      expect(detail.state).toBe("harmonized");
      return detail;
    });
    expect(settled.verdicts.at(-1)?.verdict).toBe("harmonized");
    expect(settled.receipt).not.toBeNull();
  });

  it("leaves a task with no owner for the person who opens it", async () => {
    const workers = stubWorker();
    const taskId = await dispatchedByACrashedProcess(workers);
    // A task row always gets the submitting user; clear it to model a fixture or an import.
    await prisma.knotriTask.update({ where: { id: taskId }, data: { userId: null } });

    const revived = createKnotriService({ prisma, workers, autoCollect: true });
    const report = await resumeInterruptedTasks({ prisma, service: revived });
    expect(report).toEqual({ found: 1, resumed: 0, skipped: 1 });

    // Nothing was written: the row is where the crashed process left it.
    const row = await prisma.knotriTask.findUniqueOrThrow({ where: { id: taskId } });
    expect(row.state).toBe("dispatched");
  });

  it("skips a task whose rows no longer add up, and keeps going", async () => {
    const workers = stubWorker();
    const healthy = await dispatchedByACrashedProcess(workers);
    const tampered = await dispatchedByACrashedProcess(workers);
    // An audit entry naming a transition the machine does not have is exactly what a hand-edited
    // row looks like, and a chain replayed from edited rows proves nothing.
    await prisma.knotriAuditEntry.updateMany({
      where: { taskId: tampered, seq: 2 },
      data: { payload: { event: "teleported", at: new Date().toISOString() } },
    });

    const revived = createKnotriService({
      prisma,
      workers,
      autoCollect: true,
      collectIntervalMs: 10,
    });
    const report = await resumeInterruptedTasks({ prisma, service: revived });
    expect(report).toEqual({ found: 2, resumed: 1, skipped: 1 });

    const settled = await vi.waitFor(async () => {
      const detail = await revived.get(actor, { taskId: healthy });
      expect(detail.state).toBe("harmonized");
      return detail;
    });
    expect(settled.receipt).not.toBeNull();

    // The unreadable row is untouched, and the pass still carried the healthy one to the end.
    const row = await prisma.knotriTask.findUniqueOrThrow({ where: { id: tampered } });
    expect(row.state).toBe("dispatched");
  });

  it("settles a run whose verdict was written but whose task was not", async () => {
    const workers = stubWorker({ repeat: true });
    const taskId = await dispatchedByACrashedProcess(workers);
    const service = createKnotriService({ prisma, workers });

    const first = await service.collect(actor, { taskId });
    expect(first.state).toBe("harmonized");

    // Exactly what a process leaves behind when it dies between the receipt and the state write:
    // the verdict is stored, the receipt is not, and the task still reads as running.
    await prisma.knotriReceipt.deleteMany({ where: { taskId } });
    await prisma.knotriTask.update({ where: { id: taskId }, data: { state: "executing" } });

    const replayed = await service.collect(actor, { taskId });
    expect(replayed.state).toBe("harmonized");
    expect((await service.get(actor, { taskId })).receipt).not.toBeNull();
  });
});
