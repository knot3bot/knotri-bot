import { PrismaPg } from "@prisma/adapter-pg";
import type { PrismaClient as PrismaClientType } from "@rakazo/db";
import { insertDispatch, insertVerdict, PrismaClient } from "@rakazo/db";
import type { WorkerProvider } from "@rakazo/knotri";
import { WorkerRegistry } from "@rakazo/knotri";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { KnotriActor } from "./service.js";
import { createKnotriService } from "./service.js";

/**
 * Worker routing against a real Postgres.
 *
 * The point of these tests is that the score is not something a worker says about itself: it is
 * counted from dispatch and verdict rows, inside one Space. A worker that keeps crossing red lines
 * leaves the rotation on its own record, and the next dispatch goes somewhere else.
 */
const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

const SPACE = "knotri-workers-space";
const OTHER_SPACE = "knotri-workers-other-space";
const actor: KnotriActor = { userId: "knotri-workers-user", spaceId: SPACE };

describePostgres("knotri worker routing (PostgreSQL)", () => {
  let prisma: PrismaClientType;

  beforeAll(async () => {
    const url = new URL(databaseUrl as string);
    url.searchParams.set("options", "-c app.rls_bypass=on");
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  });

  beforeEach(async () => {
    for (const spaceId of [SPACE, OTHER_SPACE]) {
      await prisma.knotriTask.deleteMany({ where: { spaceId } });
      await prisma.knotriCovenant.deleteMany({ where: { spaceId } });
      await prisma.knotriWorkerClearance.deleteMany({ where: { spaceId } });
      await prisma.knotriWorkerHold.deleteMany({ where: { spaceId } });
    }
  });

  afterAll(async () => {
    for (const spaceId of [SPACE, OTHER_SPACE]) {
      await prisma?.knotriTask.deleteMany({ where: { spaceId } });
      await prisma?.knotriCovenant.deleteMany({ where: { spaceId } });
      await prisma?.knotriWorkerClearance.deleteMany({ where: { spaceId } });
      await prisma?.knotriWorkerHold.deleteMany({ where: { spaceId } });
    }
    await prisma?.$disconnect();
  });

  function campaign(nodeId: string, dispatched: string[]): WorkerProvider {
    return {
      describe: () => ({
        nodeId,
        provider: "test",
        capabilities: ["web_browse", "human_approval"],
        riskClass: "medium",
      }),
      async dispatch(message) {
        dispatched.push(message.msgId);
        return {
          dispatchId: message.msgId,
          traceId: message.traceId,
          nodeId,
          handle: `${nodeId}://x`,
        };
      },
      async cancel() {},
      async poll() {
        return [];
      },
    };
  }

  /**
   * Rows the kernel would have written: one dispatch per run and a verdict for each. `batch` keeps
   * ids unique across calls; `hour` places a batch after a clearance in the same fixture day.
   */
  async function recordRuns(input: {
    taskId: string;
    nodeId: string;
    count: number;
    verdict: "harmonized" | "dissonant";
    covenantFailed?: boolean;
    batch?: string;
    hour?: number;
  }) {
    const batch = input.batch ?? "a";
    const hour = input.hour ?? 9;
    for (let index = 0; index < input.count; index += 1) {
      const dispatchId = `dispatch-${input.nodeId}-${batch}-${index}`;
      await insertDispatch(prisma, {
        id: dispatchId,
        taskId: input.taskId,
        workerNodeId: input.nodeId,
        provider: "test",
        mode: "in_process",
        subgraph: { rootGoal: "x", steps: [], rollbackPoint: "s1" },
        requestDigest: `digest-${input.nodeId}-${batch}-${index}`,
        state: "finished",
        ttlMs: 60_000,
      });
      const started = new Date(Date.UTC(2027, 0, 8, hour, 0, index * 10));
      await prisma.knotriDispatch.update({
        where: { id: dispatchId },
        data: { startedAt: started, endedAt: new Date(started.getTime() + 5_000) },
      });
      await insertVerdict(prisma, {
        id: `verdict-${input.nodeId}-${batch}-${index}`,
        taskId: input.taskId,
        dispatchId,
        traceId: `trace-${input.nodeId}`,
        verdict: input.verdict,
        object: { dimension: "object", ok: true, severity: "none", reasons: [] },
        semblance: { dimension: "semblance", ok: true, severity: "none", reasons: [] },
        covenant: {
          dimension: "covenant",
          ok: !input.covenantFailed,
          severity: input.covenantFailed ? "fail" : "none",
          reasons: [],
        },
        disposition: "archived",
        repairs: [],
        costMicros: 1_000,
        decidedAt: new Date(Date.UTC(2027, 0, 8, hour, 30, index)).toISOString(),
      });
    }
  }

  async function plannedTask(service: ReturnType<typeof createKnotriService>) {
    const covenant = await service.saveCovenant(actor, {
      scope: "personal",
      name: "我的义核",
      expectedVersion: 0,
      body: {
        id: "pc-workers",
        version: 1,
        forbidden: [{ id: "no-pay", label: "不要付款", actionKinds: ["pay"], targets: [] }],
        approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
        valuePriority: ["correctness"],
      },
    });
    return service.submit(actor, {
      objective: "看一页价格",
      personalCovenantId: covenant.id,
      taskCovenant: {
        id: "cv-task-workers",
        objective: "看一页价格",
        successCriteria: [{ kind: "text_present", value: "¥999" }],
        forbiddenLabels: [],
      },
      graph: {
        rootGoal: "看价格",
        rollbackPoint: "s1",
        steps: [
          {
            id: "s1",
            intent: "打开列表页",
            actionKind: "navigate",
            target: "https://shop.example/list",
            dependsOn: [],
            optional: false,
          },
        ],
      },
    });
  }

  it("scores a worker from its own verdicts and quarantines a red-line streak", async () => {
    const service = createKnotriService({ prisma, workers: new WorkerRegistry() });
    const task = await plannedTask(service);

    const registry = new WorkerRegistry();
    const dispatched: string[] = [];
    registry.register(campaign("good", dispatched));
    registry.register(campaign("burned", dispatched));
    const scoring = createKnotriService({ prisma, workers: registry });

    await recordRuns({ taskId: task.taskId, nodeId: "good", count: 3, verdict: "harmonized" });
    await recordRuns({
      taskId: task.taskId,
      nodeId: "burned",
      count: 3,
      verdict: "dissonant",
      covenantFailed: true,
    });

    const { items } = await scoring.workerPolicy.list(actor.spaceId, {});

    expect(items.map((item) => item.nodeId)).toEqual(["good", "burned"]);
    expect(items[0]?.samples).toBe(3);
    expect(items[0]?.score).toBeGreaterThan(items[1]?.score ?? 1);
    expect(items[1]?.quarantined).toBe(true);
    expect(items[1]?.quarantineReason).toBe("covenant_violations");
    expect(items[1]?.stats.covenantViolations).toBe(3);
    expect(items[0]?.stats.latencyMs).toBe(5_000);
  });

  it("sends the next dispatch away from a quarantined worker", async () => {
    const setup = createKnotriService({ prisma, workers: new WorkerRegistry() });
    const task = await plannedTask(setup);
    await recordRuns({
      taskId: task.taskId,
      nodeId: "burned",
      count: 3,
      verdict: "dissonant",
      covenantFailed: true,
    });

    const registry = new WorkerRegistry();
    const dispatched: string[] = [];
    registry.register(campaign("good", dispatched));
    registry.register(campaign("burned", dispatched));
    const service = createKnotriService({ prisma, workers: registry });

    const outcome = await service.dispatch(actor, { taskId: task.taskId });

    expect(outcome.kind).toBe("dispatched");
    expect(dispatched).toHaveLength(1);
    expect(
      await prisma.knotriDispatch.count({ where: { taskId: task.taskId, workerNodeId: "burned" } }),
    ).toBe(3);
    const fresh = await prisma.knotriDispatch.findFirst({
      where: { taskId: task.taskId, workerNodeId: "good" },
    });
    expect(fresh).not.toBeNull();
  });

  it("keeps one tenant's record out of another tenant's routing", async () => {
    const service = createKnotriService({ prisma, workers: new WorkerRegistry() });
    const task = await plannedTask(service);
    await recordRuns({
      taskId: task.taskId,
      nodeId: "good",
      count: 3,
      verdict: "dissonant",
      covenantFailed: true,
    });
    // Same node id, but the rows belong to another Space: they must not quarantine it here.
    await prisma.knotriTask.update({ where: { id: task.taskId }, data: { spaceId: OTHER_SPACE } });

    const registry = new WorkerRegistry();
    registry.register(campaign("good", []));
    const scoring = createKnotriService({ prisma, workers: registry });

    const { items } = await scoring.workerPolicy.list(actor.spaceId, {});
    expect(items[0]?.samples).toBe(0);
    expect(items[0]?.quarantined).toBe(false);
  });
  /** A service whose clock sits after the fixture rows, so a clearance lands behind them. */
  function withClock(registry: WorkerRegistry, at = "2027-01-08T10:00:00.000Z") {
    return createKnotriService({ prisma, workers: registry, now: () => at });
  }

  it("releases a quarantined worker and puts it back into the routing", async () => {
    const setup = createKnotriService({ prisma, workers: new WorkerRegistry() });
    const task = await plannedTask(setup);
    await recordRuns({
      taskId: task.taskId,
      nodeId: "burned",
      count: 3,
      verdict: "dissonant",
      covenantFailed: true,
    });

    const registry = new WorkerRegistry();
    const dispatched: string[] = [];
    registry.register(campaign("burned", dispatched));
    const service = withClock(registry);

    expect((await service.workerPolicy.list(actor.spaceId, {})).items[0]?.quarantined).toBe(true);

    const released = await service.workerPolicy.clear(actor, {
      nodeId: "burned",
      reason: "供应商已更换并复核",
    });

    expect(released.quarantined).toBe(false);
    expect(released.quarantineReason).toBeNull();
    expect(released.clearance).toMatchObject({
      by: actor.userId,
      reason: "供应商已更换并复核",
      violations: 3,
    });
    // A release is not a pardon: the record still says what happened, and the score still says it.
    expect(released.stats.covenantViolations).toBe(3);
    expect(released.score).toBeLessThan(0.5);

    const outcome = await service.dispatch(actor, { taskId: task.taskId });
    expect(outcome.kind).toBe("dispatched");
    expect(dispatched).toHaveLength(1);
  });

  it("takes the worker out again on the next streak, keeping the old record", async () => {
    const setup = createKnotriService({ prisma, workers: new WorkerRegistry() });
    const task = await plannedTask(setup);
    await recordRuns({
      taskId: task.taskId,
      nodeId: "burned",
      count: 3,
      verdict: "dissonant",
      covenantFailed: true,
    });

    const registry = new WorkerRegistry();
    registry.register(campaign("burned", []));
    const service = withClock(registry);
    await service.workerPolicy.clear(actor, { nodeId: "burned", reason: "供应商已更换并复核" });

    await recordRuns({
      taskId: task.taskId,
      nodeId: "burned",
      count: 3,
      verdict: "dissonant",
      covenantFailed: true,
      batch: "b",
      hour: 11,
    });

    const { items } = await service.workerPolicy.list(actor.spaceId, {});
    expect(items[0]?.quarantined).toBe(true);
    expect(items[0]?.clearance?.reason).toBe("供应商已更换并复核");
  });

  it("moves the starting line to the newest release, and keeps both records", async () => {
    const setup = createKnotriService({ prisma, workers: new WorkerRegistry() });
    const task = await plannedTask(setup);
    await recordRuns({
      taskId: task.taskId,
      nodeId: "burned",
      count: 3,
      verdict: "dissonant",
      covenantFailed: true,
    });

    const registry = new WorkerRegistry();
    registry.register(campaign("burned", []));
    let clock = "2027-01-08T10:00:00.000Z";
    const service = createKnotriService({ prisma, workers: registry, now: () => clock });

    await service.workerPolicy.clear(actor, { nodeId: "burned", reason: "第一次复核" });
    await recordRuns({
      taskId: task.taskId,
      nodeId: "burned",
      count: 3,
      verdict: "dissonant",
      covenantFailed: true,
      batch: "c",
      hour: 11,
    });

    clock = "2027-01-08T12:00:00.000Z";
    const second = await service.workerPolicy.clear(actor, {
      nodeId: "burned",
      reason: "第二次复核",
    });

    expect(second.quarantined).toBe(false);
    expect(second.clearance?.at).toBe("2027-01-08T12:00:00.000Z");
    // Three, not six: the streak that was in force counts from the first release.
    expect(second.clearance?.violations).toBe(3);
    const rows = await prisma.knotriWorkerClearance.findMany({
      where: { spaceId: SPACE },
      orderBy: { clearedAt: "asc" },
    });
    expect(rows.map((row) => row.reason)).toEqual(["第一次复核", "第二次复核"]);
  });

  it("refuses to release a worker that was never taken out", async () => {
    const registry = new WorkerRegistry();
    registry.register(campaign("good", []));
    const service = createKnotriService({ prisma, workers: registry });

    await expect(
      service.workerPolicy.clear(actor, { nodeId: "good", reason: "看起来没有问题" }),
    ).rejects.toThrow("not out of rotation");
    expect(await prisma.knotriWorkerClearance.count({ where: { spaceId: SPACE } })).toBe(0);
  });

  it("stops a worker on a person's word, before its record has anything to say", async () => {
    const setup = createKnotriService({ prisma, workers: new WorkerRegistry() });
    const task = await plannedTask(setup);

    const registry = new WorkerRegistry();
    const dispatched: string[] = [];
    // `fresh` has no runs at all: a hold must still be enough to keep it out of the rotation.
    registry.register(campaign("fresh", dispatched));
    registry.register(campaign("other", dispatched));
    const service = withClock(registry);

    const held = await service.workerPolicy.hold(actor, {
      nodeId: "fresh",
      reason: "上一轮它绕过了审批",
    });

    expect(held.quarantined).toBe(true);
    expect(held.quarantineReason).toBe("manual_hold");
    expect(held.hold).toMatchObject({ by: actor.userId, reason: "上一轮它绕过了审批" });
    // A hold is a decision, not a measurement: the score still says "unproven".
    expect(held.samples).toBe(0);
    expect(held.score).toBe(0.5);

    const outcome = await service.dispatch(actor, { taskId: task.taskId });
    expect(outcome.kind).toBe("dispatched");
    expect(
      await prisma.knotriDispatch.count({ where: { taskId: task.taskId, workerNodeId: "fresh" } }),
    ).toBe(0);
    expect(
      await prisma.knotriDispatch.count({ where: { taskId: task.taskId, workerNodeId: "other" } }),
    ).toBe(1);
  });

  it("lifts a hold on the record, and leaves the worker's history alone", async () => {
    const setup = createKnotriService({ prisma, workers: new WorkerRegistry() });
    const task = await plannedTask(setup);
    await recordRuns({ taskId: task.taskId, nodeId: "steady", count: 2, verdict: "harmonized" });

    const registry = new WorkerRegistry();
    registry.register(campaign("steady", []));
    const service = withClock(registry);

    await service.workerPolicy.hold(actor, { nodeId: "steady", reason: "先停一轮" });
    const released = await service.workerPolicy.clear(actor, {
      nodeId: "steady",
      reason: "看过了，误判",
    });

    expect(released.quarantined).toBe(false);
    expect(released.hold).toBeNull();
    expect(released.clearance).toMatchObject({ reason: "看过了，误判", violations: 0 });
    // The two harmonious runs are still the two harmonious runs.
    expect(released.stats.judged).toBe(2);
    expect(released.samples).toBe(2);

    const rows = await prisma.knotriWorkerHold.findMany({ where: { spaceId: SPACE } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.releasedBy).toBe(actor.userId);
    expect(rows[0]?.releasedAt).not.toBeNull();
  });

  it("refuses a stop that would change nothing", async () => {
    const registry = new WorkerRegistry();
    registry.register(campaign("steady", []));
    registry.register(campaign("burned", []));
    const service = createKnotriService({ prisma, workers: registry });

    await service.workerPolicy.hold(actor, { nodeId: "steady", reason: "先停一轮" });
    await expect(
      service.workerPolicy.hold(actor, { nodeId: "steady", reason: "再停一次" }),
    ).rejects.toThrow("already held");

    const setup = createKnotriService({ prisma, workers: new WorkerRegistry() });
    const task = await plannedTask(setup);
    await recordRuns({
      taskId: task.taskId,
      nodeId: "burned",
      count: 3,
      verdict: "dissonant",
      covenantFailed: true,
    });
    await expect(
      service.workerPolicy.hold(actor, { nodeId: "burned", reason: "先停一轮" }),
    ).rejects.toThrow("already out of rotation");
    expect(await prisma.knotriWorkerHold.count({ where: { spaceId: SPACE } })).toBe(1);
  });

  it("refuses a worker nobody registered", async () => {
    const service = createKnotriService({ prisma, workers: new WorkerRegistry() });

    await expect(
      service.workerPolicy.clear(actor, { nodeId: "ghost", reason: "看起来没有问题" }),
    ).rejects.toThrow("not found");
  });

  it("keeps one Space's release out of another Space's routing", async () => {
    const setup = createKnotriService({ prisma, workers: new WorkerRegistry() });
    const task = await plannedTask(setup);
    await recordRuns({
      taskId: task.taskId,
      nodeId: "burned",
      count: 3,
      verdict: "dissonant",
      covenantFailed: true,
    });
    // Same worker id, same instant, but released in a Space that is not this one.
    await prisma.knotriWorkerClearance.create({
      data: {
        id: "kwc-other-space",
        spaceId: OTHER_SPACE,
        workerNodeId: "burned",
        reason: "另一个空间的判断",
        clearedBy: "someone-else",
        clearedAt: new Date("2027-01-08T10:00:00.000Z"),
        violations: 3,
      },
    });

    const registry = new WorkerRegistry();
    registry.register(campaign("burned", []));
    const scoring = createKnotriService({ prisma, workers: registry });

    const { items } = await scoring.workerPolicy.list(actor.spaceId, {});
    expect(items[0]?.quarantined).toBe(true);
    expect(items[0]?.clearance).toBeNull();
  });
});
