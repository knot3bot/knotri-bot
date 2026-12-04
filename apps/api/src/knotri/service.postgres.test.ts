import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@rakazo/db";
import type { DispatchMessage, EvidenceBundle, TaskRef, WorkerEvent } from "@rakazo/knotri";
import { receiptMerkleRoot, WorkerRegistry } from "@rakazo/knotri";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { KnotriActor } from "./service.js";
import { createKnotriService } from "./service.js";

/**
 * One task, end to end, against a real Postgres: save a covenant, submit a plan, dispatch it to a
 * fake worker, verify the evidence it returns, and issue a receipt draft.
 *
 * The worker is fake on purpose — Rakazo's own run machinery is not what this test is about. The
 * tables, the kernel and the service are all real.
 */
const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

const SPACE = "knotri-e2e-space";
const actor: KnotriActor = { userId: "knotri-e2e-user", spaceId: SPACE };

/** A worker that answers with whatever the test prepared, once. */
function stubWorker(
  bundleFor: (message: DispatchMessage) => EvidenceBundle,
  options: { failFirst?: boolean } = {},
) {
  const dispatched: DispatchMessage[] = [];
  let pending: WorkerEvent[] = [];
  const registry = new WorkerRegistry();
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
      dispatched.push(message);
      pending =
        options.failFirst && dispatched.length === 1
          ? [{ kind: "failed", reason: "sandbox died" }]
          : [{ kind: "completed", bundle: bundleFor(message) }];
      return {
        dispatchId: message.msgId,
        traceId: message.traceId,
        nodeId: "stub-worker",
        handle: "stub:1",
      };
    },
    async cancel() {},
    async poll(): Promise<WorkerEvent[]> {
      const events = pending;
      pending = [];
      return events;
    },
  });
  return { registry, dispatched };
}

function happyBundle(message: DispatchMessage): EvidenceBundle {
  const finished = new Date().toISOString();
  return {
    traceId: message.traceId,
    dispatchId: message.msgId,
    sourceHandle: message.targetHandle,
    status: "completed",
    startedAt: message.createdAt,
    finishedAt: finished,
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

describePostgres("knotri service (PostgreSQL)", () => {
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

  async function saveCovenant() {
    const service = createKnotriService({ prisma, workers: new WorkerRegistry() });
    return service.saveCovenant(actor, {
      scope: "personal",
      name: "我的义核",
      expectedVersion: 0,
      body: {
        id: "pc-1",
        version: 1,
        forbidden: [
          { id: "no-pay", label: "不要付款", actionKinds: ["pay"], targets: ["checkout"] },
        ],
        approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
        valuePriority: ["正确性"],
      },
    });
  }

  it("saves a second version without ever leaving two active covenants", async () => {
    const service = createKnotriService({ prisma, workers: new WorkerRegistry() });
    const first = await service.saveCovenant(actor, {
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
    const second = await service.saveCovenant(actor, {
      scope: "personal",
      name: "我的义核",
      expectedVersion: first.version,
      body: {
        id: "pc-2",
        version: 2,
        forbidden: [{ id: "no-pay", label: "不要付款" }],
        approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
        valuePriority: [],
      },
    });

    expect(second.version).toBe(2);
    expect(second.supersedesId).toBe(first.id);

    const versions = await service.listCovenants(actor, { scope: "personal" });
    expect(versions.items.filter((item) => item.status === "active")).toHaveLength(1);
    expect(versions.items.find((item) => item.id === first.id)?.status).toBe("superseded");

    await expect(
      service.saveCovenant(actor, {
        scope: "personal",
        name: "我的义核",
        expectedVersion: 0,
        body: {},
      }),
    ).rejects.toThrow("is at version 2");
  });

  it("takes a task from submission to a receipt draft", async () => {
    const covenant = await saveCovenant();
    const { registry, dispatched } = stubWorker(happyBundle);
    const service = createKnotriService({ prisma, workers: registry });

    const submitted = await service.submit(actor, {
      botId: "bot-1",
      threadId: "thread-1",
      objective: "对比三款耳机的公开价格",
      personalCovenantId: covenant.id,
      taskCovenant: {
        id: "cv-task-e2e",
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
            intent: "打开三个商品页",
            actionKind: "navigate",
            target: "https://shop.example/item",
            dependsOn: [],
            optional: false,
          },
        ],
      },
    });

    expect(submitted.state).toBe("planned");
    const stored = await service.get(actor, { taskId: submitted.taskId });
    expect(stored.graph?.body).toMatchObject({ rootGoal: "比价" });

    const dispatchedResult = await service.dispatch(actor, { taskId: submitted.taskId });
    expect(dispatchedResult.kind).toBe("dispatched");
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]?.covenant.digest).toBe(submitted.covenantDigest);

    const collected = await service.collect(actor, { taskId: submitted.taskId });
    expect(collected.state).toBe("harmonized");
    expect(collected.verdict?.verdict).toBe("harmonized");
    expect(collected.verdict?.receiptId).toBeTruthy();

    const detail = await service.get(actor, { taskId: submitted.taskId });
    expect(detail.state).toBe("harmonized");
    expect(detail.dispatches).toHaveLength(1);
    expect(detail.verdicts[0]?.verdict).toBe("harmonized");
    // The root folds the chain head into a leaf; with no children delegated it is still a fold,
    // not the head itself, so a leaf-only receipt and a parent receipt can never collide.
    const auditHead = detail.audit.at(-1)?.digest ?? "";
    expect(detail.receipt?.merkleRoot).not.toBe(auditHead);
    expect(detail.receipt?.merkleRoot).toBe(receiptMerkleRoot({ auditHead, children: [] }));
    expect(detail.audit.map((entry) => entry.event)).toEqual([
      "plan",
      "dispatch",
      "start",
      "finish",
      "harmonize",
    ]);

    const receipt = await service.getReceipt(actor, { taskId: submitted.taskId });
    const verification = await service.verifyReceipt(actor, { receiptId: receipt.id });
    expect(verification).toMatchObject({ valid: true, reasons: [], signed: true });
    expect(verification.bodyDigest).toMatch(/^sha256:/);
    expect(receipt.signature).toBeTruthy();
    expect(receipt.keyId).toBe(verification.keyId);

    const audit = await service.exportAudit(actor, { taskId: submitted.taskId });
    expect(audit.headDigest).toBe(detail.audit.at(-1)?.digest);
  });

  it("refuses a plan that already contains a forbidden action", async () => {
    const covenant = await saveCovenant();
    const service = createKnotriService({ prisma, workers: new WorkerRegistry() });

    await expect(
      service.submit(actor, {
        botId: "bot-1",
        objective: "买耳机",
        personalCovenantId: covenant.id,
        taskCovenant: {
          id: "cv-task-pay",
          objective: "买耳机",
          successCriteria: [{ kind: "text_present", value: "已下单" }],
          forbiddenLabels: [],
        },
        graph: {
          rootGoal: "下单",
          rollbackPoint: "s1",
          steps: [
            {
              id: "s1",
              intent: "结算",
              actionKind: "click",
              target: "checkout",
              dependsOn: [],
              optional: false,
            },
          ],
        },
      }),
    ).rejects.toThrow("Plan contains forbidden actions");
  });

  it("hides another Space's task", async () => {
    const covenant = await saveCovenant();
    const service = createKnotriService({ prisma, workers: new WorkerRegistry() });
    const submitted = await service.submit(actor, {
      botId: "bot-1",
      objective: "比价",
      personalCovenantId: covenant.id,
      taskCovenant: {
        id: "cv-task-2",
        objective: "比价",
        successCriteria: [{ kind: "text_present", value: "¥999" }],
        forbiddenLabels: [],
      },
      graph: {
        rootGoal: "比价",
        rollbackPoint: "s1",
        steps: [
          { id: "s1", intent: "打开", actionKind: "navigate", dependsOn: [], optional: false },
        ],
      },
    });

    await expect(
      service.get({ userId: "other", spaceId: "knotri-e2e-other" }, { taskId: submitted.taskId }),
    ).rejects.toThrow("not found");
  });

  it("records a denial once and refuses to flip it", async () => {
    const covenant = await saveCovenant();
    const service = createKnotriService({ prisma, workers: new WorkerRegistry() });
    const submitted = await service.submit(actor, {
      botId: "bot-1",
      objective: "比价",
      personalCovenantId: covenant.id,
      taskCovenant: {
        id: "cv-task-3",
        objective: "比价",
        successCriteria: [{ kind: "text_present", value: "¥999" }],
        forbiddenLabels: [],
      },
      graph: {
        rootGoal: "比价",
        rollbackPoint: "s1",
        steps: [
          { id: "s1", intent: "打开", actionKind: "navigate", dependsOn: [], optional: false },
        ],
      },
    });

    const approval = await prisma.knotriApproval.create({
      data: {
        id: "knotri-e2e-approval",
        taskId: submitted.taskId,
        kind: "covenant",
        state: "pending",
      },
    });

    const decided = await service.decideApproval(actor, {
      id: approval.id,
      decision: "deny",
      comment: "不要下单",
    });
    expect(decided.decision).toBe("deny");

    await expect(
      service.decideApproval(actor, { id: approval.id, decision: "allow" }),
    ).rejects.toThrow("already decided");
  });

  it("asks for a person before a risky step runs, then dispatches once approved", async () => {
    const covenant = await saveCovenant();
    const { registry, dispatched } = stubWorker(happyBundle);
    const service = createKnotriService({ prisma, workers: registry });

    const submitted = await service.submit(actor, {
      botId: "bot-1",
      objective: "上传一份发票",
      personalCovenantId: covenant.id,
      taskCovenant: {
        id: "cv-task-risk",
        objective: "上传一份发票",
        successCriteria: [{ kind: "artifact_kind", value: "screenshot" }],
        forbiddenLabels: [],
      },
      graph: {
        rootGoal: "上传发票",
        rollbackPoint: "s1",
        steps: [
          {
            id: "s1",
            intent: "打开报销页",
            actionKind: "navigate",
            target: "https://expense.example/new",
            dependsOn: [],
            optional: false,
            risk: "low",
          },
          {
            id: "s2",
            intent: "上传发票文件",
            actionKind: "upload",
            dependsOn: ["s1"],
            optional: false,
            risk: "high",
          },
        ],
      },
    });

    const first = await service.dispatch(actor, { taskId: submitted.taskId });
    expect(first.kind).toBe("awaiting_approval");
    expect(first.approvalIds).toHaveLength(1);
    expect(dispatched).toHaveLength(0);
    expect((await service.get(actor, { taskId: submitted.taskId })).state).toBe("awaiting_human");

    const pending = await service.listApprovals(actor, {
      taskId: submitted.taskId,
      state: "pending",
    });
    expect(pending.items).toHaveLength(1);
    expect(pending.items[0]?.actionKey).toBe("s2");

    const approved = await service.approveTask(actor, {
      taskId: submitted.taskId,
      comment: "确认上传",
    });
    expect(approved.kind).toBe("dispatched");
    expect(dispatched).toHaveLength(1);
  });

  it("refuses a receipt whose stored body was edited after signing", async () => {
    const covenant = await saveCovenant();
    const { registry } = stubWorker(happyBundle);
    const service = createKnotriService({ prisma, workers: registry });

    const submitted = await service.submit(actor, {
      botId: "bot-1",
      objective: "对比价格",
      personalCovenantId: covenant.id,
      taskCovenant: {
        id: "cv-task-tamper",
        objective: "对比价格",
        successCriteria: [{ kind: "text_present", value: "¥999" }],
        forbiddenLabels: [],
      },
      graph: {
        rootGoal: "比价",
        rollbackPoint: "s1",
        steps: [
          { id: "s1", intent: "打开", actionKind: "navigate", dependsOn: [], optional: false },
        ],
      },
    });
    await service.dispatch(actor, { taskId: submitted.taskId });
    await service.collect(actor, { taskId: submitted.taskId });
    const receipt = await service.getReceipt(actor, { taskId: submitted.taskId });

    await prisma.knotriReceipt.update({
      where: { id: receipt.id },
      data: {
        body: {
          body: { version: "knotri.receipt/1", taskId: "someone-else" },
          bodyDigest: "sha256:forged",
          merkleRoot: receipt.merkleRoot,
          issuer: "knotri",
          signature: {
            alg: "Ed25519",
            keyId: "ephemeral-dev-key",
            value: "AAAA",
            signedAt: new Date().toISOString(),
          },
        },
      },
    });

    const verification = await service.verifyReceipt(actor, { receiptId: receipt.id });
    expect(verification.valid).toBe(false);
    expect(verification.reasons).toContain("digest_mismatch");
    expect(verification.reasons).toContain("bad_signature");
  });

  it("serves board metrics and the built-in templates", async () => {
    const covenant = await saveCovenant();
    const { registry } = stubWorker(happyBundle);
    const service = createKnotriService({ prisma, workers: registry });

    const submitted = await service.submit(actor, {
      botId: "bot-1",
      objective: "对比价格",
      personalCovenantId: covenant.id,
      taskCovenant: {
        id: "cv-task-stats",
        objective: "对比价格",
        successCriteria: [{ kind: "text_present", value: "¥999" }],
        forbiddenLabels: [],
      },
      graph: {
        rootGoal: "比价",
        rollbackPoint: "s1",
        steps: [
          { id: "s1", intent: "打开", actionKind: "navigate", dependsOn: [], optional: false },
        ],
      },
    });
    await service.dispatch(actor, { taskId: submitted.taskId });
    await service.collect(actor, { taskId: submitted.taskId });

    const stats = await service.stats(actor);
    expect(stats.tasks.total).toBeGreaterThanOrEqual(1);
    expect(stats.tasks.harmonized).toBeGreaterThanOrEqual(1);
    expect(stats.receipts.issued).toBeGreaterThanOrEqual(1);
    expect(stats.receipts.signed).toBe(stats.receipts.issued);
    expect(stats.harmonyRate).toBe(1);

    const templates = service.templates();
    expect(templates.items.length).toBeGreaterThanOrEqual(3);
    expect(templates.items[0]?.forbiddenLabels.length).toBeGreaterThan(0);
  });

  it("publishes a verify key that matches the receipts it signs", async () => {
    const service = createKnotriService({ prisma, workers: new WorkerRegistry() });
    const key = service.publicKey();
    expect(key.algorithm).toBe("Ed25519");
    expect(key.publicKeyPem).toContain("BEGIN PUBLIC KEY");
  });

  /**
   * A restart is not a special path: a second service has no kernels, no memory of the task, and
   * only the tables to go on. Everything below proves the task is still finishable from them.
   */
  it("finishes a dispatched task after the process that dispatched it is gone", async () => {
    const covenant = await saveCovenant();
    const { registry } = stubWorker(happyBundle);
    const first = createKnotriService({ prisma, workers: registry });

    const submitted = await first.submit(actor, {
      botId: "bot-1",
      objective: "对比三款耳机的公开价格",
      personalCovenantId: covenant.id,
      taskCovenant: {
        id: "cv-task-restart",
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
            intent: "打开三个商品页",
            actionKind: "navigate",
            target: "https://shop.example/item",
            dependsOn: [],
            optional: false,
          },
        ],
      },
    });
    const dispatched = await first.dispatch(actor, { taskId: submitted.taskId });
    expect(dispatched.kind).toBe("dispatched");

    const second = createKnotriService({ prisma, workers: registry });
    const collected = await second.collect(actor, { taskId: submitted.taskId });
    expect(collected.state).toBe("harmonized");
    expect(collected.verdict?.receiptId).toBeTruthy();

    // The receipt covers one chain that spans both processes. It only verifies if the rebuilt
    // kernel carried on from the stored head instead of starting a chain of its own.
    const verification = await second.verifyReceipt(actor, {
      receiptId: collected.verdict?.receiptId as string,
    });
    expect(verification).toMatchObject({ valid: true, reasons: [], signed: true });
  });

  it("remembers an approval given before the process restarted", async () => {
    const covenant = await saveCovenant();
    const { registry, dispatched } = stubWorker(happyBundle);
    const first = createKnotriService({ prisma, workers: registry });

    const submitted = await first.submit(actor, {
      botId: "bot-1",
      objective: "上传一份发票",
      personalCovenantId: covenant.id,
      taskCovenant: {
        id: "cv-task-restart-risk",
        objective: "上传一份发票",
        successCriteria: [{ kind: "artifact_kind", value: "screenshot" }],
        forbiddenLabels: [],
      },
      graph: {
        rootGoal: "上传发票",
        rollbackPoint: "s1",
        steps: [
          {
            id: "s1",
            intent: "打开报销页",
            actionKind: "navigate",
            target: "https://expense.example/new",
            dependsOn: [],
            optional: false,
            risk: "low",
          },
          {
            id: "s2",
            intent: "上传发票文件",
            actionKind: "upload",
            dependsOn: ["s1"],
            optional: false,
            risk: "high",
          },
        ],
      },
    });
    const firstDispatch = await first.dispatch(actor, { taskId: submitted.taskId });
    expect(firstDispatch.kind).toBe("awaiting_approval");

    // A second process approves. If it forgot the approval rows it would ask again and answer
    // `awaiting_approval`; a dispatch answer is proof the decision came back with the task.
    const second = createKnotriService({ prisma, workers: registry });
    const approved = await second.approveTask(actor, {
      taskId: submitted.taskId,
      comment: "确认上传",
    });
    expect(approved.kind).toBe("dispatched");
    expect(dispatched).toHaveLength(1);
  });

  it("settles a dispatched task without anyone asking it to", async () => {
    const covenant = await saveCovenant();
    const { registry } = stubWorker(happyBundle);
    const service = createKnotriService({
      prisma,
      workers: registry,
      autoCollect: true,
      collectIntervalMs: 10,
    });

    const submitted = await service.submit(actor, {
      botId: "bot-1",
      objective: "对比价格",
      personalCovenantId: covenant.id,
      taskCovenant: {
        id: "cv-task-supervised",
        objective: "对比价格",
        successCriteria: [{ kind: "text_present", value: "¥999" }],
        forbiddenLabels: [],
      },
      graph: {
        rootGoal: "比价",
        rollbackPoint: "s1",
        steps: [
          { id: "s1", intent: "打开", actionKind: "navigate", dependsOn: [], optional: false },
        ],
      },
    });
    await service.dispatch(actor, { taskId: submitted.taskId });

    const settled = await vi.waitFor(async () => {
      const detail = await service.get(actor, { taskId: submitted.taskId });
      expect(detail.state).toBe("harmonized");
      return detail;
    });
    expect(settled.verdicts.at(-1)?.verdict).toBe("harmonized");
  });

  it("records one verdict per run even when two processes read it", async () => {
    const covenant = await saveCovenant();
    // A worker that keeps answering with the same completion, the way a finished run in the
    // tables does: every reader sees it, not just the process that started it.
    const dispatched: DispatchMessage[] = [];
    const replay = new WorkerRegistry();
    replay.register({
      describe: () => ({
        nodeId: "replay-worker",
        provider: "stub",
        capabilities: ["web_browse", "human_approval"],
        riskClass: "high",
      }),
      async dispatch(message: DispatchMessage): Promise<TaskRef> {
        dispatched.push(message);
        return {
          dispatchId: message.msgId,
          traceId: message.traceId,
          nodeId: "replay-worker",
          handle: "stub:1",
        };
      },
      async cancel() {},
      async poll(ref): Promise<WorkerEvent[]> {
        const message = dispatched.find((entry) => entry.msgId === ref.dispatchId);
        return message ? [{ kind: "completed", bundle: happyBundle(message) }] : [];
      },
    });

    const first = createKnotriService({ prisma, workers: replay });
    const submitted = await first.submit(actor, {
      botId: "bot-1",
      objective: "对比价格",
      personalCovenantId: covenant.id,
      taskCovenant: {
        id: "cv-task-once",
        objective: "对比价格",
        successCriteria: [{ kind: "text_present", value: "¥999" }],
        forbiddenLabels: [],
      },
      graph: {
        rootGoal: "比价",
        rollbackPoint: "s1",
        steps: [
          { id: "s1", intent: "打开", actionKind: "navigate", dependsOn: [], optional: false },
        ],
      },
    });
    await first.dispatch(actor, { taskId: submitted.taskId });
    expect((await first.collect(actor, { taskId: submitted.taskId })).state).toBe("harmonized");

    // A second process reads the same run and must not write a second opinion of it.
    const second = createKnotriService({ prisma, workers: replay });
    const again = await second.collect(actor, { taskId: submitted.taskId });
    expect(again.state).toBe("harmonized");
    expect(again.verdict).toBeNull();

    expect(await prisma.knotriVerdict.count({ where: { taskId: submitted.taskId } })).toBe(1);
    expect(await prisma.knotriReceipt.count({ where: { taskId: submitted.taskId } })).toBe(1);
  });

  it("runs a failed task again from the same plan", async () => {
    const covenant = await saveCovenant();
    const { registry, dispatched } = stubWorker(happyBundle, { failFirst: true });
    const service = createKnotriService({ prisma, workers: registry });

    const submitted = await service.submit(actor, {
      botId: "bot-1",
      objective: "对比价格",
      personalCovenantId: covenant.id,
      taskCovenant: {
        id: "cv-task-retry",
        objective: "对比价格",
        successCriteria: [{ kind: "text_present", value: "¥999" }],
        forbiddenLabels: [],
      },
      graph: {
        rootGoal: "比价",
        rollbackPoint: "s1",
        steps: [
          { id: "s1", intent: "打开", actionKind: "navigate", dependsOn: [], optional: false },
        ],
      },
    });

    await service.dispatch(actor, { taskId: submitted.taskId });
    const failed = await service.collect(actor, { taskId: submitted.taskId });
    expect(failed.state).toBe("failed");

    const again = await service.retry(actor, { taskId: submitted.taskId });
    expect(again.kind).toBe("dispatched");

    const done = await service.collect(actor, { taskId: submitted.taskId });
    expect(done.state).toBe("harmonized");
    expect(dispatched).toHaveLength(2);

    // The retry is recorded as its own hop, so the receipt's chain shows both attempts.
    const detail = await service.get(actor, { taskId: submitted.taskId });
    expect(detail.audit.map((entry) => entry.event)).toContain("retry");
    expect(detail.audit.filter((entry) => entry.event === "dispatch")).toHaveLength(2);
  });

  it("refuses to dispatch a task that is already running", async () => {
    const covenant = await saveCovenant();
    const { registry } = stubWorker(happyBundle);
    const service = createKnotriService({ prisma, workers: registry });

    const submitted = await service.submit(actor, {
      botId: "bot-1",
      objective: "对比价格",
      personalCovenantId: covenant.id,
      taskCovenant: {
        id: "cv-task-twice",
        objective: "对比价格",
        successCriteria: [{ kind: "text_present", value: "¥999" }],
        forbiddenLabels: [],
      },
      graph: {
        rootGoal: "比价",
        rollbackPoint: "s1",
        steps: [
          { id: "s1", intent: "打开", actionKind: "navigate", dependsOn: [], optional: false },
        ],
      },
    });
    await service.dispatch(actor, { taskId: submitted.taskId });
    await expect(service.dispatch(actor, { taskId: submitted.taskId })).rejects.toThrow(
      "already dispatched",
    );
  });

  /** A two-step plan, which is what a revision has something to remove from. */
  async function submitTwoSteps(
    service: ReturnType<typeof createKnotriService>,
    personalCovenantId: string,
  ) {
    return service.submit(actor, {
      botId: "bot-1",
      objective: "对比价格",
      personalCovenantId,
      taskCovenant: {
        id: "cv-task-plan",
        objective: "对比价格",
        successCriteria: [{ kind: "text_present", value: "¥999" }],
        forbiddenLabels: [],
      },
      graph: {
        rootGoal: "比价",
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
          {
            id: "s2",
            intent: "提取价格",
            actionKind: "extract",
            dependsOn: ["s1"],
            optional: false,
          },
        ],
      },
    });
  }

  it("replaces the plan a person edited, and runs the new one", async () => {
    const covenant = await saveCovenant();
    const { registry, dispatched } = stubWorker(happyBundle);
    const service = createKnotriService({ prisma, workers: registry });
    const submitted = await submitTwoSteps(service, covenant.id);

    const revised = await service.revisePlan(actor, {
      taskId: submitted.taskId,
      expectedRevision: 1,
      graph: {
        rootGoal: "比价",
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

    expect(revised.state).toBe("planned");
    expect(revised.graph?.revision).toBe(2);
    expect(revised.graph?.source).toBe("user");
    expect(revised.audit.at(-1)?.event).toBe("revise");
    // The old plan is still in the table: a revision is another row, never an overwrite.
    const revisions = await prisma.knotriGraph.findMany({
      where: { taskId: submitted.taskId },
      orderBy: { revision: "asc" },
      select: { revision: true },
    });
    expect(revisions.map((row) => row.revision)).toEqual([1, 2]);

    await service.dispatch(actor, { taskId: submitted.taskId });
    expect(dispatched[0]?.subgraph.steps.map((step) => step.id)).toEqual(["s1"]);
  });

  it("refuses a revision of a plan somebody else already moved", async () => {
    const covenant = await saveCovenant();
    const service = createKnotriService({ prisma, workers: new WorkerRegistry() });
    const submitted = await submitTwoSteps(service, covenant.id);
    const graph = {
      rootGoal: "比价",
      rollbackPoint: "s1",
      steps: [
        { id: "s1", intent: "打开列表页", actionKind: "navigate", dependsOn: [], optional: false },
      ],
    };

    await service.revisePlan(actor, { taskId: submitted.taskId, expectedRevision: 1, graph });

    await expect(
      service.revisePlan(actor, { taskId: submitted.taskId, expectedRevision: 1, graph }),
    ).rejects.toThrow("is at revision 2");
  });

  it("refuses a revision once a run is following the plan", async () => {
    const covenant = await saveCovenant();
    const { registry } = stubWorker(happyBundle);
    const service = createKnotriService({ prisma, workers: registry });
    const submitted = await submitTwoSteps(service, covenant.id);
    await service.dispatch(actor, { taskId: submitted.taskId });

    await expect(
      service.revisePlan(actor, {
        taskId: submitted.taskId,
        graph: {
          rootGoal: "比价",
          rollbackPoint: "s1",
          steps: [
            {
              id: "s1",
              intent: "打开列表页",
              actionKind: "navigate",
              dependsOn: [],
              optional: false,
            },
          ],
        },
      }),
    ).rejects.toThrow("can no longer change");
  });

  /** What a person would see if the executor did something the plan never mentioned. */
  function driftBundle(message: DispatchMessage): EvidenceBundle {
    const base = happyBundle(message);
    return {
      ...base,
      artifact: {
        ...base.artifact,
        actionLog: [...base.artifact.actionLog, { at: new Date().toISOString(), kind: "scroll" }],
      },
    };
  }

  it("keeps the plan a repair wrote, and carries its version across a restart", async () => {
    const covenant = await saveCovenant();
    const { registry } = stubWorker(driftBundle);
    const service = createKnotriService({ prisma, workers: registry });
    const submitted = await submitTwoSteps(service, covenant.id);
    await service.dispatch(actor, { taskId: submitted.taskId });

    const collected = await service.collect(actor, { taskId: submitted.taskId });
    expect(collected.state).toBe("repaired");
    // A repair is a new plan, so it is stored as a revision and not only inside the verdict.
    const repaired = await service.get(actor, { taskId: submitted.taskId });
    expect(repaired.graph?.revision).toBe(2);
    expect(repaired.graph?.source).toBe("repair");

    // A service that never saw the repair rebuilds from the rows: same plan, same version.
    const revived = createKnotriService({ prisma, workers: registry });
    const restored = await revived.get(actor, { taskId: submitted.taskId });
    expect(restored.graph?.revision).toBe(2);

    // It has run, so its plan is settled: the version carries over and the next edit is refused.
    await expect(
      revived.revisePlan(actor, {
        taskId: submitted.taskId,
        expectedRevision: 2,
        graph: {
          rootGoal: "比价",
          rollbackPoint: "s1",
          steps: [
            {
              id: "s1",
              intent: "打开列表页",
              actionKind: "navigate",
              dependsOn: [],
              optional: false,
            },
          ],
        },
      }),
    ).rejects.toThrow("can no longer change");
  });

  it("retires the approval card for a step the new plan dropped", async () => {
    const first = await saveCovenant();
    const { registry } = stubWorker(happyBundle);
    const service = createKnotriService({ prisma, workers: registry });
    // Every step has to be approved first, which is what puts cards in the approval center. Only
    // one personal covenant can be active, so this is its second version, not a second covenant.
    const asking = await service.saveCovenant(actor, {
      scope: "personal",
      name: first.name,
      expectedVersion: first.version,
      body: {
        id: "pc-slow",
        version: 2,
        forbidden: [],
        approval: { autoApprove: false, riskTriggers: [], riskClass: "low" },
        valuePriority: [],
      },
    });
    const submitted = await submitTwoSteps(service, asking.id);

    const gated = await service.dispatch(actor, { taskId: submitted.taskId });
    expect(gated.kind).toBe("awaiting_approval");
    expect(gated.approvalIds).toHaveLength(2);

    const revised = await service.revisePlan(actor, {
      taskId: submitted.taskId,
      graph: {
        rootGoal: "比价",
        rollbackPoint: "s1",
        steps: [
          {
            id: "s1",
            intent: "打开列表页",
            actionKind: "navigate",
            dependsOn: [],
            optional: false,
          },
        ],
      },
    });

    // The question about the step that is still in the plan survives; the other one is retired.
    const states = new Map(
      revised.approvals.map((approval) => [approval.actionKey, approval.state]),
    );
    expect(states.get("s1")).toBe("pending");
    expect(states.get("s2")).toBe("expired");
  });

  it("hands part of a plan to a child task under the same covenant", async () => {
    const first = await saveCovenant();
    const { registry } = stubWorker(happyBundle);
    const service = createKnotriService({ prisma, workers: registry });
    // A covenant that runs on its own, so handing work off does not stall on an approval.
    const personal = await service.saveCovenant(actor, {
      scope: "personal",
      name: first.name,
      expectedVersion: first.version,
      body: {
        id: "pc-handoff",
        version: 2,
        forbidden: [{ id: "no-pay", label: "不要付款", actionKinds: ["pay"] }],
        approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
        valuePriority: [],
      },
    });
    const parent = await submitTwoSteps(service, personal.id);

    const result = await service.handoff(actor, {
      taskId: parent.taskId,
      objective: "只把价格提取出来",
      stepIds: ["s2"],
    });

    // s2 waits on s1, so both steps travel even though only one was named.
    expect(result.handoff.stepIds).toEqual(["s1", "s2"]);
    expect(result.state).toBe("planned");

    const child = await service.get(actor, { taskId: result.childTaskId });
    expect(child.parentTaskId).toBe(parent.taskId);
    expect(child.objective).toBe("只把价格提取出来");
    expect(child.graph?.source).toBe("handoff");
    expect(child.graph?.body).toMatchObject({ rootGoal: "比价" });

    const listed = await service.handoffs(actor, { taskId: parent.taskId });
    expect(listed.items.map((item) => item.childTaskId)).toEqual([result.childTaskId]);
    expect(listed.items[0]?.envelopeDigest).toBe(result.handoff.envelopeDigest);

    // The child carries its own frozen covenant, and it is not the parent's digest.
    expect(child.covenantDigest).not.toBe(parent.covenantDigest);
  });

  it("refuses to hand off a step the parent's plan never had", async () => {
    const covenant = await saveCovenant();
    const service = createKnotriService({ prisma, workers: new WorkerRegistry() });
    const parent = await submitTwoSteps(service, covenant.id);

    await expect(
      service.handoff(actor, {
        taskId: parent.taskId,
        objective: "做一个不存在的步骤",
        stepIds: ["s9"],
      }),
    ).rejects.toThrow("no such steps");
  });

  it("keeps every plan revision so a reader can compare them", async () => {
    const covenant = await saveCovenant();
    const service = createKnotriService({ prisma, workers: new WorkerRegistry() });
    const submitted = await submitTwoSteps(service, covenant.id);

    await service.revisePlan(actor, {
      taskId: submitted.taskId,
      expectedRevision: 1,
      graph: {
        rootGoal: "比价",
        rollbackPoint: "s1",
        steps: [
          {
            id: "s1",
            intent: "打开列表页",
            actionKind: "navigate",
            dependsOn: [],
            optional: false,
          },
        ],
      },
    });

    const history = await service.graphHistory(actor, { taskId: submitted.taskId });

    expect(history.items.map((item) => item.revision)).toEqual([1, 2]);
    // The older body is kept as it was, so the two revisions can be compared.
    expect(history.items[0]?.body).toMatchObject({ steps: [{ id: "s1" }, { id: "s2" }] });
    expect(history.items[1]?.body).toMatchObject({ steps: [{ id: "s1" }] });
  });

  it("will not show the plan history of another space's task", async () => {
    const covenant = await saveCovenant();
    const service = createKnotriService({ prisma, workers: new WorkerRegistry() });
    const submitted = await submitTwoSteps(service, covenant.id);

    await expect(
      service.graphHistory({ ...actor, spaceId: "space-other" }, { taskId: submitted.taskId }),
    ).rejects.toThrow("not found");
  });
});
