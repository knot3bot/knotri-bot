import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "../generated/prisma/client.js";
import {
  appendAudit,
  decideApproval,
  getActivePersonalCovenant,
  getReceiptForTask,
  getTask,
  getTaskDetail,
  insertApproval,
  insertCovenantVersion,
  insertDispatch,
  insertEvidence,
  insertGraph,
  insertReceipt,
  insertTask,
  insertVerdict,
  listApprovals,
  listVerdicts,
  readAudit,
  setTaskState,
  updateDispatch,
} from "./store.js";

/**
 * Exercises the store against a real Postgres. The migration under
 * `prisma/migrations/20270108090000_knotri_tables` has to be applied first; this file only owns
 * rows under its own Space ids and removes them afterwards.
 *
 * Runs when both `VERIFY_DATABASE` and `DATABASE_URL` are set, like the other Postgres tests.
 */
const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

const SPACE = "knotri-test-space";
const OTHER_SPACE = "knotri-test-space-other";
const TASK = "knotri-test-task";
const DISPATCH = "knotri-test-dispatch";

const at = "2027-01-08T09:00:00.000Z";

describePostgres("knotri store (PostgreSQL)", () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    // Every pooled connection needs the bypass, not just the one that ran a SET: the tables carry
    // row-level security, and this test owns no tenant of its own.
    const url = new URL(databaseUrl as string);
    url.searchParams.set("options", "-c app.rls_bypass=on");
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: url.toString() }),
    });
  });

  beforeEach(async () => {
    await prisma.knotriTask.deleteMany({ where: { spaceId: { in: [SPACE, OTHER_SPACE] } } });
    await prisma.knotriCovenant.deleteMany({
      where: { spaceId: { in: [SPACE, OTHER_SPACE] } },
    });
  });

  afterAll(async () => {
    await prisma?.knotriTask.deleteMany({ where: { spaceId: { in: [SPACE, OTHER_SPACE] } } });
    await prisma?.knotriCovenant.deleteMany({
      where: { spaceId: { in: [SPACE, OTHER_SPACE] } },
    });
    await prisma?.$disconnect();
  });

  async function seedTask() {
    const covenant = await insertCovenantVersion(prisma, {
      id: "knotri-test-cv",
      spaceId: SPACE,
      scope: "personal",
      ownerUserId: "user-1",
      name: "我的义核",
      version: 1,
      digest: "sha256:covenant",
      body: { forbidden: [] },
      createdBy: "user-1",
    });
    const task = await insertTask(prisma, {
      id: TASK,
      spaceId: SPACE,
      botId: "bot-1",
      threadId: "thread-1",
      userId: "user-1",
      objective: "对比三款耳机的公开价格",
      state: "planned",
      covenantId: covenant.id,
      covenantVersion: covenant.version,
      covenantDigest: covenant.digest,
    });
    const graph = await insertGraph(prisma, {
      id: "knotri-test-graph",
      taskId: task.id,
      revision: 1,
      digest: "sha256:graph",
      source: "planner",
      body: { rootGoal: "比价", steps: [] },
    });
    const dispatch = await insertDispatch(prisma, {
      id: DISPATCH,
      taskId: task.id,
      workerNodeId: "node-1",
      provider: "rakazo",
      mode: "in_process",
      subgraph: { steps: [] },
      requestDigest: "sha256:request",
      state: "dispatched",
      ttlMs: 60_000,
    });
    return { covenant, task, graph, dispatch };
  }

  it("finds the covenant in force for a person inside their Space only", async () => {
    await seedTask();
    const found = await getActivePersonalCovenant(prisma, {
      spaceId: SPACE,
      ownerUserId: "user-1",
    });
    expect(found?.digest).toBe("sha256:covenant");
    expect(
      await getActivePersonalCovenant(prisma, { spaceId: OTHER_SPACE, ownerUserId: "user-1" }),
    ).toBeNull();
  });

  it("hides a task from another Space", async () => {
    await seedTask();
    expect(await getTask(prisma, { spaceId: OTHER_SPACE, taskId: TASK })).toBeNull();
    await expect(
      setTaskState(prisma, { taskId: TASK, state: "dispatched" }),
    ).resolves.toBeUndefined();
  });

  it("stores evidence once per digest", async () => {
    await seedTask();
    const first = await insertEvidence(prisma, {
      id: "knotri-test-evidence",
      dispatchId: DISPATCH,
      digest: "sha256:evidence",
      fidelity: "full",
      body: { status: "completed" },
      artifactRefs: ["artifact-1"],
    });
    const second = await insertEvidence(prisma, {
      id: "knotri-test-evidence-2",
      dispatchId: DISPATCH,
      digest: "sha256:evidence",
      fidelity: "full",
      body: { status: "completed" },
      artifactRefs: ["artifact-1"],
    });
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
  });

  it("assembles the task page, including an intact audit chain", async () => {
    const { task } = await seedTask();
    await insertEvidence(prisma, {
      id: "knotri-test-evidence",
      dispatchId: DISPATCH,
      digest: "sha256:evidence",
      fidelity: "full",
      body: { status: "completed" },
      artifactRefs: [],
    });
    await insertVerdict(prisma, {
      id: "knotri-test-verdict",
      taskId: task.id,
      dispatchId: DISPATCH,
      traceId: "trace-1",
      verdict: "harmonized",
      object: { dimension: "object", ok: true, severity: "none", reasons: [] },
      semblance: { dimension: "semblance", ok: true, severity: "none", reasons: [] },
      covenant: { dimension: "covenant", ok: true, severity: "none", reasons: [] },
      disposition: "archived",
      repairs: [],
      decidedAt: at,
    });
    await insertReceipt(prisma, {
      id: "knotri-test-receipt",
      taskId: task.id,
      version: 1,
      merkleRoot: "sha256:root",
      digest: "sha256:receipt",
      body: { verdict: "harmonized" },
    });
    await appendAudit(prisma, {
      taskId: task.id,
      entries: [
        {
          seq: 1,
          at,
          from: "drafted",
          to: "planned",
          event: "plan",
          digest: "sha256:a1",
          prevDigest: null,
        },
        {
          seq: 2,
          at: "2027-01-08T09:00:01.000Z",
          from: "planned",
          to: "dispatched",
          event: "dispatch",
          digest: "sha256:a2",
          prevDigest: "sha256:a1",
        },
      ],
    });

    const detail = await getTaskDetail(prisma, { spaceId: SPACE, taskId: TASK });
    expect(detail?.graph?.revision).toBe(1);
    expect(detail?.dispatches).toHaveLength(1);
    expect(detail?.verdicts[0]?.traceId).toBe("trace-1");
    expect(detail?.receipt?.digest).toBe("sha256:receipt");
    expect(detail?.audit.map((entry) => entry.prevDigest)).toEqual([null, "sha256:a1"]);
    expect(await getReceiptForTask(prisma, { spaceId: SPACE, taskId: TASK })).not.toBeNull();
    expect(await readAudit(prisma, TASK)).toHaveLength(2);
  });

  it("decides an approval once and keeps the first decision", async () => {
    const { task } = await seedTask();
    await insertApproval(prisma, {
      id: "knotri-test-approval",
      taskId: task.id,
      kind: "covenant",
      dispatchId: DISPATCH,
    });
    const first = await decideApproval(prisma, {
      id: "knotri-test-approval",
      decision: "deny",
      decidedByUserId: "user-1",
      decidedAt: at,
      comment: "不要下单",
    });
    const second = await decideApproval(prisma, {
      id: "knotri-test-approval",
      decision: "allow",
      decidedByUserId: "user-2",
      decidedAt: "2027-01-08T09:05:00.000Z",
    });
    expect(first.updated).toBe(true);
    expect(second.updated).toBe(false);
    const approvals = await listApprovals(prisma, { spaceId: SPACE, taskId: TASK });
    expect(approvals[0]?.decision).toBe("deny");
    expect(approvals[0]?.decidedByUserId).toBe("user-1");
  });

  it("filters verdicts by Space and verdict kind", async () => {
    const { task } = await seedTask();
    await insertVerdict(prisma, {
      id: "knotri-test-verdict",
      taskId: task.id,
      dispatchId: DISPATCH,
      traceId: "trace-1",
      verdict: "dissonant",
      object: { dimension: "object", ok: false, severity: "fail", reasons: ["status:failed"] },
      semblance: { dimension: "semblance", ok: true, severity: "none", reasons: [] },
      covenant: { dimension: "covenant", ok: true, severity: "none", reasons: [] },
      disposition: "awaiting_human",
      repairs: [],
      decidedAt: at,
    });
    await updateDispatch(prisma, {
      dispatchId: DISPATCH,
      state: "finished",
      endedAt: at,
    });

    expect(await listVerdicts(prisma, { spaceId: SPACE, verdict: "dissonant" })).toHaveLength(1);
    expect(await listVerdicts(prisma, { spaceId: OTHER_SPACE })).toHaveLength(0);
    expect(await listVerdicts(prisma, { spaceId: SPACE, verdict: "harmonized" })).toHaveLength(0);
  });
});
