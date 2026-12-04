import { PrismaPg } from "@prisma/adapter-pg";
import { insertReceipt, PrismaClient } from "@rakazo/db";
import type {
  DispatchMessage,
  EvidenceBundle,
  ReceiptSigner,
  TaskRef,
  WorkerEvent,
} from "@rakazo/knotri";
import {
  createReceiptSigner,
  digestOf,
  generateSigningKeyPair,
  receiptMerkleRoot,
  WorkerRegistry,
} from "@rakazo/knotri";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as z from "zod";
import type { KnotriActor } from "./service.js";
import { createKnotriService } from "./service.js";

/**
 * A parent receipt covers the receipts of the tasks it delegated to.
 *
 * The delegation is real (a handoff row, a child task, a child receipt of its own), because the
 * claim being tested is exactly the one that cannot be faked: the parent's merkle root has to be
 * recomputable from the child's digest. The child that finishes *after* the parent is sealed is the
 * interesting case — the parent must say it does not cover that work rather than stay silent.
 */
const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

const SPACE = "knotri-receipt-tree-space";
const actor: KnotriActor = { userId: "knotri-receipt-tree-user", spaceId: SPACE };

/** The envelope a stored receipt row holds, narrowed just enough to read its children. */
const StoredEnvelope = z
  .object({
    body: z
      .object({
        children: z.array(z.object({ taskId: z.string(), receiptDigest: z.string() })),
      })
      .loose(),
  })
  .loose();

function stubWorker(bundleFor: (message: DispatchMessage) => EvidenceBundle) {
  let pending: WorkerEvent[] = [];
  const registry = new WorkerRegistry();
  registry.register({
    describe: () => ({
      nodeId: "receipt-worker",
      provider: "stub",
      capabilities: ["web_browse"],
      riskClass: "high",
    }),
    async dispatch(message: DispatchMessage): Promise<TaskRef> {
      pending = [{ kind: "completed", bundle: bundleFor(message) }];
      return {
        dispatchId: message.msgId,
        traceId: message.traceId,
        nodeId: "receipt-worker",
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
  return registry;
}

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

describePostgres("knotri receipt tree (PostgreSQL)", () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    const url = new URL(databaseUrl as string);
    url.searchParams.set("options", "-c app.rls_bypass=on");
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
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

  async function saveCovenant(service: ReturnType<typeof createKnotriService>) {
    return service.saveCovenant(actor, {
      scope: "personal",
      name: "我的义核",
      expectedVersion: 0,
      body: {
        id: "pc-receipt-tree",
        version: 1,
        forbidden: [{ id: "no-pay", label: "不要付款", actionKinds: ["pay"], targets: [] }],
        approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
        valuePriority: ["correctness"],
      },
    });
  }

  async function submitParent(service: ReturnType<typeof createKnotriService>, covenantId: string) {
    return service.submit(actor, {
      objective: "对比三款耳机的价格",
      personalCovenantId: covenantId,
      taskCovenant: {
        id: "cv-task-receipt-tree",
        objective: "对比三款耳机的价格",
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

  async function runToReceipt(
    service: ReturnType<typeof createKnotriService>,
    taskId: string,
  ): Promise<void> {
    const dispatched = await service.dispatch(actor, { taskId });
    if (dispatched.kind !== "dispatched") {
      throw new Error(`task ${taskId} was not dispatched: ${dispatched.kind}`);
    }
    const collected = await service.collect(actor, { taskId });
    if (collected.state !== "harmonized") {
      throw new Error(`task ${taskId} settled as ${collected.state}`);
    }
  }

  it("folds a child receipt's digest into the parent's root", async () => {
    const service = createKnotriService({ prisma, workers: stubWorker(happyBundle) });
    const covenant = await saveCovenant(service);
    const parent = await submitParent(service, covenant.id);
    const cut = await service.handoff(actor, {
      taskId: parent.taskId,
      objective: "只把价格提取出来",
      stepIds: ["s2"],
    });

    await runToReceipt(service, cut.childTaskId);
    const childReceipt = await service.getReceipt(actor, { taskId: cut.childTaskId });
    expect(childReceipt.signature).toBeTruthy();

    await runToReceipt(service, parent.taskId);
    const parentReceipt = await service.getReceipt(actor, { taskId: parent.taskId });
    const detail = await service.get(actor, { taskId: parent.taskId });
    const auditHead = detail.audit.at(-1)?.digest ?? "";

    // The root is a fold over the chain head plus the child digest, never the head on its own.
    expect(parentReceipt.merkleRoot).not.toBe(auditHead);
    expect(parentReceipt.merkleRoot).toBe(
      receiptMerkleRoot({
        auditHead,
        children: [{ taskId: cut.childTaskId, receiptDigest: childReceipt.digest }],
      }),
    );

    const verification = await service.verifyReceipt(actor, { receiptId: parentReceipt.id });
    expect(verification.valid).toBe(true);
    expect(verification.reasons).toEqual([]);
    expect(verification.warnings).toEqual([]);
    expect(verification.coverage.children).toEqual([
      { taskId: cut.childTaskId, receiptDigest: childReceipt.digest },
    ]);
    expect(verification.coverage.pending).toEqual([]);
  });

  it("names a child that is still running instead of claiming it", async () => {
    const service = createKnotriService({ prisma, workers: stubWorker(happyBundle) });
    const covenant = await saveCovenant(service);
    const parent = await submitParent(service, covenant.id);
    const cut = await service.handoff(actor, {
      taskId: parent.taskId,
      objective: "只把价格提取出来",
      stepIds: ["s2"],
    });

    // The parent finishes first, while its delegate has not even been dispatched yet.
    await runToReceipt(service, parent.taskId);
    const parentReceipt = await service.getReceipt(actor, { taskId: parent.taskId });

    const before = await service.verifyReceipt(actor, { receiptId: parentReceipt.id });
    expect(before.valid).toBe(true);
    expect(before.coverage.children).toEqual([]);
    expect(before.coverage.pending).toEqual([cut.childTaskId]);
    // Nothing is hidden: the child is named as pending, so there is nothing to warn about yet.
    expect(before.warnings).toEqual([]);

    await runToReceipt(service, cut.childTaskId);

    // The child has a receipt now, and the parent's root cannot cover it. That is a warning, not a
    // rewrite of history: the parent was telling the truth about the moment it was sealed.
    const after = await service.verifyReceipt(actor, { receiptId: parentReceipt.id });
    expect(after.valid).toBe(true);
    expect(after.warnings).toContain(`child_receipt_missing:${cut.childTaskId}`);
  });

  it("refuses a child list that no longer folds to the recorded root", async () => {
    const service = createKnotriService({ prisma, workers: stubWorker(happyBundle) });
    const covenant = await saveCovenant(service);
    const parent = await submitParent(service, covenant.id);
    const cut = await service.handoff(actor, {
      taskId: parent.taskId,
      objective: "只把价格提取出来",
      stepIds: ["s2"],
    });
    await runToReceipt(service, cut.childTaskId);
    await runToReceipt(service, parent.taskId);
    const parentReceipt = await service.getReceipt(actor, { taskId: parent.taskId });

    const stored = await prisma.knotriReceipt.findUnique({
      where: { id: parentReceipt.id },
      select: { body: true },
    });
    if (!stored) throw new Error("the parent receipt row disappeared");
    const envelope = StoredEnvelope.parse(stored.body);
    const child = envelope.body.children[0];
    if (!child) throw new Error("the parent receipt recorded no child");
    child.receiptDigest = digestOf({ forged: "child" });
    await prisma.knotriReceipt.update({
      where: { id: parentReceipt.id },
      data: { body: envelope as never },
    });

    const verification = await service.verifyReceipt(actor, { receiptId: parentReceipt.id });
    expect(verification.valid).toBe(false);
    expect(verification.reasons).toContain("merkle_root_mismatch");
  });

  it("can be verified offline, and says the child rows were not checked", async () => {
    const service = createKnotriService({ prisma, workers: stubWorker(happyBundle) });
    const covenant = await saveCovenant(service);
    const parent = await submitParent(service, covenant.id);
    const cut = await service.handoff(actor, {
      taskId: parent.taskId,
      objective: "只把价格提取出来",
      stepIds: ["s2"],
    });
    await runToReceipt(service, cut.childTaskId);
    await runToReceipt(service, parent.taskId);

    const exported = await service.exportReceipt(actor, { taskId: parent.taskId });
    const offline = await service.verifyOffline(actor, { receipt: exported });
    expect(offline.valid).toBe(true);
    expect(offline.coverage.children).toHaveLength(1);
    expect(offline.warnings).toContain("child_receipts_unchecked");
  });

  it("re-seals after a delegate finishes, and the new seal names the one it replaces", async () => {
    const service = createKnotriService({ prisma, workers: stubWorker(happyBundle) });
    const covenant = await saveCovenant(service);
    const parent = await submitParent(service, covenant.id);
    const cut = await service.handoff(actor, {
      taskId: parent.taskId,
      objective: "只把价格提取出来",
      stepIds: ["s2"],
    });

    // The parent is sealed while its delegate is still out: the document is true about that moment
    // and says so, which is the case a re-seal exists for.
    await runToReceipt(service, parent.taskId);
    const first = await service.getReceipt(actor, { taskId: parent.taskId });
    await runToReceipt(service, cut.childTaskId);
    const childReceipt = await service.getReceipt(actor, { taskId: cut.childTaskId });
    expect((await service.verifyReceipt(actor, { receiptId: first.id })).warnings).toContain(
      `child_receipt_missing:${cut.childTaskId}`,
    );

    const second = await service.resealReceipt(actor, {
      taskId: parent.taskId,
      reason: "委派的那一段晚完成，把它的凭证并进来",
    });
    expect(second.version).toBe(2);
    expect(second.id).not.toBe(first.id);
    // Same chain, more coverage: the re-seal folds the child in without moving the audit head.
    const detail = await service.get(actor, { taskId: parent.taskId });
    const auditHead = detail.audit.at(-1)?.digest ?? "";
    expect(second.merkleRoot).toBe(
      receiptMerkleRoot({
        auditHead,
        children: [{ taskId: cut.childTaskId, receiptDigest: childReceipt.digest }],
      }),
    );

    const verification = await service.verifyReceipt(actor, { receiptId: second.id });
    expect(verification.valid).toBe(true);
    expect(verification.reasons).toEqual([]);
    expect(verification.warnings).toEqual([]);
    expect(verification.coverage.seal).toBe(2);
    expect(verification.coverage.supersedes).toBe(first.id);
    expect(verification.coverage.children).toEqual([
      { taskId: cut.childTaskId, receiptDigest: childReceipt.digest },
    ]);
    expect(verification.coverage.pending).toEqual([]);

    // The first seal is untouched and still opens: a re-seal succeeds a document, it does not edit it.
    const original = await service.verifyReceipt(actor, { receiptId: first.id });
    expect(original.valid).toBe(true);
    expect(original.coverage.seal).toBe(1);
    expect(original.coverage.supersedes).toBeNull();

    // And the task page now shows the newest seal.
    expect((await service.getReceipt(actor, { taskId: parent.taskId })).id).toBe(second.id);
    // One re-seal is enough: a second would cover nothing the second seal does not already cover.
    await expect(
      service.resealReceipt(actor, { taskId: parent.taskId, reason: "再来一次" }),
    ).rejects.toThrow(/already covers everything/);
  });

  it("lists every seal, and says which delegate a re-seal would now fold in", async () => {
    const service = createKnotriService({ prisma, workers: stubWorker(happyBundle) });
    const covenant = await saveCovenant(service);
    const parent = await submitParent(service, covenant.id);
    const cut = await service.handoff(actor, {
      taskId: parent.taskId,
      objective: "只把价格提取出来",
      stepIds: ["s2"],
    });

    await runToReceipt(service, parent.taskId);
    const first = await service.getReceipt(actor, { taskId: parent.taskId });

    // The delegate landed after the seal: the history is where a person finds out there is
    // something worth sealing again, instead of having to run Verify and read a warning.
    await runToReceipt(service, cut.childTaskId);
    const before = await service.receiptHistory(actor, { taskId: parent.taskId });
    expect(before.seals.map((seal) => seal.seal)).toEqual([1]);
    expect(before.seals[0]).toMatchObject({ receiptId: first.id, children: 0, pending: 1 });
    expect(before.coverage.pending).toEqual([cut.childTaskId]);
    expect(before.finishedSince).toEqual([cut.childTaskId]);

    await service.resealReceipt(actor, {
      taskId: parent.taskId,
      reason: "委派的那一段晚完成，把它的凭证并进来",
    });

    // Newest first, and the older seal is still listed: the history grew rather than being rewritten.
    const after = await service.receiptHistory(actor, { taskId: parent.taskId });
    expect(after.seals.map((seal) => seal.seal)).toEqual([2, 1]);
    expect(after.seals[0]?.supersedes).toBe(first.id);
    expect(after.seals[1]?.receiptId).toBe(first.id);
    expect(after.seals[1]?.supersedes).toBeNull();
    expect(after.coverage.seal).toBe(2);
    expect(after.coverage.children.map((child) => child.taskId)).toEqual([cut.childTaskId]);
    // Nothing left to fold in, so the page stops offering.
    expect(after.finishedSince).toEqual([]);
  });

  it("refuses to list a history for a task that never produced a receipt", async () => {
    const service = createKnotriService({ prisma, workers: stubWorker(happyBundle) });
    const covenant = await saveCovenant(service);
    const parent = await submitParent(service, covenant.id);

    await expect(service.receiptHistory(actor, { taskId: parent.taskId })).rejects.toThrow(
      /Receipt for task/,
    );
  });

  it("refuses to re-seal a task that never produced a receipt", async () => {
    const service = createKnotriService({ prisma, workers: stubWorker(happyBundle) });
    const covenant = await saveCovenant(service);
    const parent = await submitParent(service, covenant.id);

    await expect(
      service.resealReceipt(actor, { taskId: parent.taskId, reason: "还没有凭证" }),
    ).rejects.toThrow(/Receipt for task/);
  });

  it("still verifies a receipt sealed before children were folded in", async () => {
    const { privateKeyPem } = generateSigningKeyPair();
    const signer: ReceiptSigner = createReceiptSigner({
      privateKeyPem,
      keyId: "knotri-test-key",
      issuer: "knotri.test",
    });
    const service = createKnotriService({
      prisma,
      workers: stubWorker(happyBundle),
      signer,
    });
    const covenant = await saveCovenant(service);
    const parent = await submitParent(service, covenant.id);
    await runToReceipt(service, parent.taskId);

    const detail = await service.get(actor, { taskId: parent.taskId });
    const auditHead = detail.audit.at(-1)?.digest ?? "";
    const v1 = await service.getReceipt(actor, { taskId: parent.taskId });
    await prisma.knotriReceipt.delete({ where: { id: v1.id } });

    // The version 1 shape: the chain head *was* the root, and there was no notion of children.
    const body = {
      version: "knotri.receipt/1",
      spaceId: SPACE,
      taskId: parent.taskId,
      objective: "对比三款耳机的价格",
      merkleRoot: auditHead,
      issuedAt: new Date().toISOString(),
    };
    const signed = signer.sign(body, auditHead, new Date().toISOString());
    const receipt = await insertReceipt(prisma, {
      id: "receipt-legacy-v1",
      taskId: parent.taskId,
      version: 1,
      merkleRoot: auditHead,
      digest: signed.bodyDigest,
      signature: signed.signature?.value ?? null,
      keyId: signed.signature?.keyId ?? null,
      body: signed,
    });

    const verification = await service.verifyReceipt(actor, { receiptId: receipt.id });
    expect(verification.valid).toBe(true);
    expect(verification.reasons).toEqual([]);
    expect(verification.coverage.children).toEqual([]);
    expect(verification.coverage.pending).toEqual([]);
  });
});
