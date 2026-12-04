import { PrismaPg } from "@prisma/adapter-pg";
import { installAuditEventStore, PrismaClient } from "@rakazo/db";
import type { DispatchMessage, EvidenceBundle, TaskRef } from "@rakazo/knotri";
import { WorkerRegistry } from "@rakazo/knotri";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mirrorTaskAudit } from "./audit-journal.js";
import type { KnotriActor } from "./service.js";
import { createKnotriService } from "./service.js";

/**
 * The mirror against a real Postgres: a task walked through its states writes one row per state a
 * person would look for into `audit_events`, attributed to whoever caused it, and walking it again
 * writes nothing. The worker is fake; the tables, the service and the audit writer are real.
 */
const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

const suffix = `${process.pid}-${Date.now()}`;
const ORG = `knotri-audit-org-${suffix}`;
const SPACE = `knotri-audit-space-${suffix}`;
const USER = `knotri-audit-user-${suffix}`;
const actor: KnotriActor = { userId: USER, spaceId: SPACE };
const HOST_SCHEMA_MISSING =
  "this database has no host schema (audit_events); run it against a fully migrated one";

function happyBundle(message: DispatchMessage): EvidenceBundle {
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
      actionLog: message.subgraph.steps.map((step) => ({
        at: new Date().toISOString(),
        kind: "navigate",
        stepId: step.id,
        target: step.target ?? "https://shop.example/item",
      })),
    },
    riskFlags: [],
    covenantDigest: message.covenant.digest,
  };
}

function stubWorker() {
  const registry = new WorkerRegistry();
  let pending: EvidenceBundle | null = null;
  registry.register({
    describe: () => ({
      nodeId: "stub-worker",
      provider: "stub",
      capabilities: [
        "web_browse",
        "desktop_automation",
        "terminal_run",
        "file_read_write",
        "file_upload",
        "human_approval",
      ],
      riskClass: "high",
    }),
    async dispatch(message: DispatchMessage): Promise<TaskRef> {
      pending = happyBundle(message);
      return {
        dispatchId: message.msgId,
        traceId: message.traceId,
        nodeId: "stub-worker",
        handle: "stub:1",
      };
    },
    async cancel() {},
    async poll() {
      const events = pending ? [{ kind: "completed" as const, bundle: pending }] : [];
      pending = null;
      return events;
    },
  });
  return registry;
}

describePostgres("knotri audit mirror (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let service: ReturnType<typeof createKnotriService>;
  /**
   * The mirror writes into the host's `audit_events`, so this suite needs the whole schema, not
   * just the `knotri_*` tables. A database migrated for KNOTRI alone skips it with this reason
   * instead of failing: see `docs/knotri/RELEASE.md` for how the deployment's schema is built.
   */
  let hostSchema = false;

  beforeAll(async () => {
    const url = new URL(databaseUrl as string);
    url.searchParams.set("options", "-c app.rls_bypass=on");
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
    const [probe] = await prisma.$queryRaw<{ present: boolean }[]>`
      select to_regclass('public.audit_events') is not null as present
    `;
    hostSchema = probe?.present === true;
    if (!hostSchema) return;
    installAuditEventStore(prisma as never);
    await prisma.organization.create({
      data: { id: ORG, name: "Acme", slug: ORG, createdAt: new Date() },
    });
    await prisma.space.create({ data: { id: SPACE, organizationId: ORG, name: "Audit" } });
    await prisma.user.create({
      data: { id: USER, name: "Owner", email: `owner-${suffix}@x.test` },
    });
    await prisma.member.create({
      data: { id: USER, organizationId: ORG, userId: USER, role: "owner", createdAt: new Date() },
    });
  });

  beforeEach(async () => {
    if (!hostSchema) return;
    await prisma.knotriTask.deleteMany({ where: { spaceId: SPACE } });
    await prisma.knotriCovenant.deleteMany({ where: { spaceId: SPACE } });
    await prisma.auditEvent.deleteMany({ where: { spaceId: SPACE } });
    service = createKnotriService({ prisma, workers: stubWorker() });
  });

  afterAll(async () => {
    if (hostSchema) {
      installAuditEventStore(undefined);
      await prisma.auditEvent.deleteMany({ where: { organizationId: ORG } });
      await prisma.knotriTask.deleteMany({ where: { spaceId: SPACE } });
      await prisma.knotriCovenant.deleteMany({ where: { spaceId: SPACE } });
      await prisma.member.deleteMany({ where: { organizationId: ORG } });
      await prisma.space.deleteMany({ where: { id: SPACE } });
      await prisma.user.deleteMany({ where: { id: USER } });
      await prisma.organization.deleteMany({ where: { id: ORG } });
    }
    await prisma?.$disconnect();
  });

  async function submitTask() {
    const covenant = await service.saveCovenant(actor, {
      scope: "personal",
      name: "我的义核",
      expectedVersion: 0,
      body: {
        id: "pc-1",
        version: 1,
        forbidden: [],
        approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
        valuePriority: [],
      },
    });
    return service.submit(actor, {
      objective: "对比三款耳机的公开价格",
      personalCovenantId: covenant.id,
      taskCovenant: {
        id: "cv-task",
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
  }

  async function rows() {
    return prisma.auditEvent.findMany({
      where: { spaceId: SPACE },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
  }

  it("records the states a person would look for, attributed to whoever caused them", async (ctx) => {
    if (!hostSchema) return ctx.skip(HOST_SCHEMA_MISSING);
    const submitted = await submitTask();
    await service.dispatch(actor, { taskId: submitted.taskId });
    await service.collect(actor, { taskId: submitted.taskId });

    const recorded = await rows();
    expect(recorded.map((row) => row.action)).toEqual([
      "knotri.task.planned",
      "knotri.task.dispatched",
      "knotri.task.harmonized",
    ]);
    expect(recorded[0]).toMatchObject({ actorType: "user", actorId: USER, outcome: "success" });
    expect(recorded[1]).toMatchObject({ actorType: "user", actorId: USER, outcome: "success" });
    // The verdict is the deployment's, not the reader's: nobody "did" it.
    expect(recorded[2]).toMatchObject({ actorType: "system", actorId: null, outcome: "success" });
    for (const row of recorded) {
      expect(row).toMatchObject({
        organizationId: ORG,
        targetType: "knotri_task",
        targetId: submitted.taskId,
      });
      expect(row.id.startsWith(`knotri:${submitted.taskId}:`)).toBe(true);
    }
    // Starting and finishing sit between two recorded decisions; copying them would bury them.
    expect(recorded.some((row) => row.action.includes("executing"))).toBe(false);
  });

  it("puts the routing decision in the log, not a running score", async (ctx) => {
    if (!hostSchema) return ctx.skip(HOST_SCHEMA_MISSING);
    const submitted = await submitTask();
    await service.dispatch(actor, { taskId: submitted.taskId });

    const dispatched = (await rows()).find((row) => row.action === "knotri.task.dispatched");
    expect(dispatched).toBeDefined();
    // The decision is the event; the number that supported it rides along. A score is derived, so
    // it never becomes an action of its own — it is only ever true at the moment it was read.
    expect(dispatched?.metadata).toMatchObject({
      worker: "stub-worker",
      samples: 0,
      score: 0.5,
    });
    const { candidates } = (dispatched?.metadata ?? {}) as { candidates?: number };
    expect(candidates).toBeGreaterThanOrEqual(0);

    // And it stays on the dispatch row: the planned hop must not pick up worker facts.
    const planned = (await rows()).find((row) => row.action === "knotri.task.planned");
    expect(planned?.metadata).not.toHaveProperty("worker");
  });

  it("writes nothing when the same chain is walked again", async (ctx) => {
    if (!hostSchema) return ctx.skip(HOST_SCHEMA_MISSING);
    const submitted = await submitTask();
    await service.dispatch(actor, { taskId: submitted.taskId });
    await service.collect(actor, { taskId: submitted.taskId });
    const before = await rows();

    const detail = await service.get(actor, { taskId: submitted.taskId });
    await mirrorTaskAudit(actor, submitted.taskId, detail.audit);
    await mirrorTaskAudit(actor, submitted.taskId, detail.audit);

    expect(await rows()).toHaveLength(before.length);
  });

  it("records a plan revision, which happens inside a transaction", async (ctx) => {
    if (!hostSchema) return ctx.skip(HOST_SCHEMA_MISSING);
    const submitted = await submitTask();
    await service.revisePlan(actor, {
      taskId: submitted.taskId,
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
          {
            id: "s2",
            intent: "记下价格",
            actionKind: "extract",
            target: "https://shop.example/item",
            dependsOn: ["s1"],
            optional: false,
          },
        ],
      },
    });

    const recorded = await rows();
    expect(recorded.map((row) => row.action)).toEqual([
      "knotri.task.planned",
      "knotri.plan.revised",
    ]);
    expect(recorded[1]).toMatchObject({ actorId: USER, outcome: "success" });
  });
});
