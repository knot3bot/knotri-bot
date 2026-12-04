import { PrismaPg } from "@prisma/adapter-pg";
import type { PrismaClient as PrismaClientType } from "@rakazo/db";
import { insertDispatch, insertVerdict, PrismaClient } from "@rakazo/db";
import type { ReputationCard } from "@rakazo/knotri";
import {
  buildReputationCard,
  createReceiptSigner,
  generateSigningKeyPair,
  REPUTATION_VERSION,
  reputationDigest,
  signReputationCard,
  WorkerRegistry,
} from "@rakazo/knotri";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { KnotriActor } from "./service.js";
import { createKnotriService } from "./service.js";

/**
 * Reputation across deployments, against a real Postgres.
 *
 * The property worth testing is not "a card can be imported". It is that the receiver decides what
 * a card is worth: a signature from a key it listed, counts that add up, and a floor re-checked
 * rather than taken on trust. Everything else is a document in a table.
 */
const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

const SPACE = "knotri-reputation-space";
const OTHER_SPACE = "knotri-reputation-other-space";
const actor: KnotriActor = { userId: "knotri-reputation-user", spaceId: SPACE };

describePostgres("knotri reputation cards (PostgreSQL)", () => {
  let prisma: PrismaClientType;

  beforeAll(async () => {
    const url = new URL(databaseUrl as string);
    url.searchParams.set("options", "-c app.rls_bypass=on");
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  });

  beforeEach(async () => {
    for (const spaceId of [SPACE, OTHER_SPACE]) {
      await prisma.knotriReputationCard.deleteMany({ where: { spaceId } });
      await prisma.knotriTask.deleteMany({ where: { spaceId } });
      await prisma.knotriCovenant.deleteMany({ where: { spaceId } });
    }
  });

  afterAll(async () => {
    for (const spaceId of [SPACE, OTHER_SPACE]) {
      await prisma?.knotriReputationCard.deleteMany({ where: { spaceId } });
      await prisma?.knotriTask.deleteMany({ where: { spaceId } });
      await prisma?.knotriCovenant.deleteMany({ where: { spaceId } });
    }
    await prisma?.$disconnect();
  });

  function deployment(issuer: string) {
    const { privateKeyPem } = generateSigningKeyPair();
    return createReceiptSigner({ privateKeyPem, keyId: `key-${issuer}`, issuer });
  }

  /** Rows the kernel would have written: one dispatch per run and a verdict for each. */
  async function recordRuns(input: { taskId: string; nodeId: string; count: number }) {
    for (let index = 0; index < input.count; index += 1) {
      const dispatchId = `dispatch-${input.nodeId}-${index}`;
      await insertDispatch(prisma, {
        id: dispatchId,
        taskId: input.taskId,
        workerNodeId: input.nodeId,
        provider: "test",
        mode: "in_process",
        subgraph: { rootGoal: "x", steps: [], rollbackPoint: "s1" },
        requestDigest: `digest-${input.nodeId}-${index}`,
        state: "finished",
        ttlMs: 60_000,
      });
      const started = new Date(Date.UTC(2027, 0, 8, 9, 0, index * 10));
      await prisma.knotriDispatch.update({
        where: { id: dispatchId },
        data: { startedAt: started, endedAt: new Date(started.getTime() + 5_000) },
      });
      await insertVerdict(prisma, {
        id: `verdict-${input.nodeId}-${index}`,
        taskId: input.taskId,
        dispatchId,
        traceId: `trace-${input.nodeId}`,
        verdict: "harmonized",
        object: { dimension: "object", ok: true, severity: "none", reasons: [] },
        semblance: { dimension: "semblance", ok: true, severity: "none", reasons: [] },
        covenant: { dimension: "covenant", ok: true, severity: "none", reasons: [] },
        disposition: "archived",
        repairs: [],
        costMicros: 1_000,
        decidedAt: new Date(Date.UTC(2027, 0, 8, 9, 30, index)).toISOString(),
      });
    }
  }

  async function plannedTask(service: ReturnType<typeof createKnotriService>) {
    const covenant = await service.saveCovenant(actor, {
      scope: "personal",
      name: "我的义核",
      expectedVersion: 0,
      body: {
        id: "pc-reputation",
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
        id: "cv-task-reputation",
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

  /** A card another deployment cut for one worker, signed with its own key. */
  function foreignCard(
    signer: ReturnType<typeof deployment>,
    input: { nodeId: string; judged: number; harmonized?: number; violations?: number },
  ): ReputationCard {
    const harmonized = input.harmonized ?? input.judged;
    const { card } = buildReputationCard({
      issuer: signer.issuer,
      keyId: signer.keyId,
      window: { from: "2027-01-01T00:00:00.000Z", to: "2027-01-08T00:00:00.000Z" },
      generatedAt: "2027-01-08T00:00:00.000Z",
      stats: [
        {
          nodeId: input.nodeId,
          judged: input.judged,
          harmonized,
          repaired: 0,
          dissonant: input.judged - harmonized,
          ended: input.judged,
          covenantViolations: input.violations ?? 0,
          consecutiveCovenantViolations: 0,
          latencyMs: 5_000,
          costMicros: 1_000 * input.judged,
        },
      ],
    });
    return signReputationCard(card, signer);
  }

  /** A worker the router can offer, so a card's effect on the ranking can be observed. */
  function registerWorker(registry: WorkerRegistry, nodeId: string) {
    registry.register({
      describe: () => ({
        nodeId,
        provider: "test",
        capabilities: ["web_browse"],
        riskClass: "medium",
      }),
      async dispatch(message) {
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
    });
  }

  it("cuts a card from this Space's own record and leaves thin workers out", async () => {
    const signer = deployment("knotri.local");
    const service = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      signer,
      reputationKeys: [],
    });
    const task = await plannedTask(service);
    await recordRuns({ taskId: task.taskId, nodeId: "worker-a", count: 6 });
    await recordRuns({ taskId: task.taskId, nodeId: "worker-thin", count: 2 });

    const { card, omitted } = await service.reputation.export(actor, {});

    expect(card.version).toBe(REPUTATION_VERSION);
    expect(card.signature).not.toBeNull();
    expect(card.workers.map((row) => row.nodeId)).toEqual(["worker-a"]);
    expect(card.workers[0]?.judged).toBe(6);
    expect(omitted).toBe(1);
  });

  it("counts a trusted card in the ranking only where nobody here has run the worker", async () => {
    const partner = deployment("knotri.partner");
    const service = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      reputationKeys: [{ keyId: partner.keyId, publicKeyPem: partner.publicKeyPem }],
    });
    const task = await plannedTask(service);
    await recordRuns({ taskId: task.taskId, nodeId: "worker-local", count: 1 });

    const imported = await service.reputation.import(actor, {
      card: foreignCard(partner, { nodeId: "worker-a", judged: 12 }),
    });
    expect(imported.added).toBe(true);
    expect(imported.summary.trusted).toBe(true);
    expect(imported.summary.problems).toEqual([]);

    const registry = new WorkerRegistry();
    for (const nodeId of ["worker-a", "worker-local"]) {
      registry.register({
        describe: () => ({
          nodeId,
          provider: "test",
          capabilities: ["web_browse"],
          riskClass: "medium",
        }),
        async dispatch(message) {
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
      });
    }
    const routed = createKnotriService({
      prisma,
      workers: registry,
      reputationKeys: [{ keyId: partner.keyId, publicKeyPem: partner.publicKeyPem }],
    });
    const listed = await routed.workerPolicy.list(SPACE, {});

    const borrowed = listed.items.find((item) => item.nodeId === "worker-a");
    expect(borrowed?.samples).toBe(0);
    expect(borrowed?.foreign).toEqual({
      score: borrowed?.score,
      samples: 12,
      cards: 1,
    });
    // A hundred runs next door is better evidence than the cold-start default, and the local count
    // still says this deployment has never run it.
    expect(borrowed?.score).toBeGreaterThan(0.9);

    const local = listed.items.find((item) => item.nodeId === "worker-local");
    expect(local?.samples).toBe(1);
    expect(local?.foreign).toBeNull();
  });

  it("counts the same card once, however many times it is imported", async () => {
    const partner = deployment("knotri.partner");
    const keys = [{ keyId: partner.keyId, publicKeyPem: partner.publicKeyPem }];
    const service = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      reputationKeys: keys,
    });
    const card = foreignCard(partner, { nodeId: "worker-a", judged: 12 });

    const first = await service.reputation.import(actor, { card });
    const second = await service.reputation.import(actor, { card });

    expect(first.added).toBe(true);
    expect(second.added).toBe(false);
    expect(second.summary.id).toBe(first.summary.id);

    const held = await service.reputation.list(SPACE);
    expect(held.items).toHaveLength(1);
    const rows = await prisma.knotriReputationCard.count({ where: { spaceId: SPACE } });
    expect(rows).toBe(1);
  });

  it("keeps a card it cannot verify out of the score, and lets a later import trust it", async () => {
    const partner = deployment("knotri.partner");
    const card = foreignCard(partner, { nodeId: "worker-a", judged: 12 });
    const distrusting = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      reputationKeys: [],
    });

    const first = await distrusting.reputation.import(actor, { card });
    expect(first.summary.trusted).toBe(false);
    expect(first.summary.problems).toContain("reputation_key_untrusted");

    const registry = new WorkerRegistry();
    registry.register({
      describe: () => ({
        nodeId: "worker-a",
        provider: "test",
        capabilities: ["web_browse"],
        riskClass: "medium",
      }),
      async dispatch(message) {
        return {
          dispatchId: message.msgId,
          traceId: message.traceId,
          nodeId: "worker-a",
          handle: "a://x",
        };
      },
      async cancel() {},
      async poll() {
        return [];
      },
    });
    const stillDistrusting = createKnotriService({
      prisma,
      workers: registry,
      reputationKeys: [],
    });
    const before = await stillDistrusting.workerPolicy.list(SPACE, {});
    expect(before.items[0]?.foreign).toBeNull();
    expect(before.items[0]?.score).toBe(0.5);

    // The operator adds the key and imports the same document again: it is already here, and now
    // it counts. Without this path a card imported too early would never be usable.
    const trusting = createKnotriService({
      prisma,
      workers: registry,
      reputationKeys: [{ keyId: partner.keyId, publicKeyPem: partner.publicKeyPem }],
    });
    const second = await trusting.reputation.import(actor, { card });
    expect(second.added).toBe(false);
    expect(second.summary.trusted).toBe(true);

    const after = await trusting.workerPolicy.list(SPACE, {});
    expect(after.items[0]?.foreign?.samples).toBe(12);
  });

  it("refuses a document whose counts were edited after it was signed", async () => {
    const partner = deployment("knotri.partner");
    const service = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      reputationKeys: [{ keyId: partner.keyId, publicKeyPem: partner.publicKeyPem }],
    });
    const card = foreignCard(partner, { nodeId: "worker-a", judged: 12 });

    // Edited without resealing: the digest no longer matches the counts it covers.
    const tampered = { ...card, workers: [{ ...card.workers[0]!, judged: 11 }] };
    await expect(service.reputation.import(actor, { card: tampered })).rejects.toThrow(
      /not self-consistent/,
    );

    // Resealed so the digest matches again: 12 harmonious runs out of 11 judged cannot all be true,
    // and that is the check a receiver can run without trusting anything but arithmetic.
    const resealed = { ...tampered, digest: reputationDigest(tampered) };
    await expect(service.reputation.import(actor, { card: resealed })).rejects.toThrow(
      /reputation_counts_inconsistent:worker-a/,
    );
    expect(await prisma.knotriReputationCard.count({ where: { spaceId: SPACE } })).toBe(0);
  });

  it("keeps one Space's cards out of another Space's ranking", async () => {
    const partner = deployment("knotri.partner");
    await prisma.knotriCovenant.deleteMany({ where: { spaceId: OTHER_SPACE } });
    const service = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      reputationKeys: [{ keyId: partner.keyId, publicKeyPem: partner.publicKeyPem }],
    });
    await service.reputation.import(actor, {
      card: foreignCard(partner, { nodeId: "worker-a", judged: 12 }),
    });

    const elsewhere = await service.reputation.list(OTHER_SPACE);
    expect(elsewhere.items).toEqual([]);
  });

  it("withdraws a card and takes it back out of the ranking", async () => {
    const partner = deployment("knotri.partner");
    const keys = [{ keyId: partner.keyId, publicKeyPem: partner.publicKeyPem }];
    const service = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      reputationKeys: keys,
    });
    const card = foreignCard(partner, { nodeId: "worker-a", judged: 12 });
    const imported = await service.reputation.import(actor, { card });

    const registry = new WorkerRegistry();
    registerWorker(registry, "worker-a");
    const routed = createKnotriService({ prisma, workers: registry, reputationKeys: keys });
    expect((await routed.workerPolicy.list(SPACE, {})).items[0]?.foreign?.samples).toBe(12);

    const revoked = await service.reputation.revoke(actor, {
      digest: imported.summary.digest,
      reason: "对端承认是测试数据",
    });
    expect(revoked.revocation).toMatchObject({ by: actor.userId, reason: "对端承认是测试数据" });
    // The signature still checks out. Revocation is a decision about counting, not about the seal.
    expect(revoked.trusted).toBe(true);

    const after = await routed.workerPolicy.list(SPACE, {});
    expect(after.items[0]?.foreign).toBeNull();
    expect(after.items[0]?.score).toBe(0.5);
  });

  it("does not let a re-import undo a refusal, not even with the key added", async () => {
    const partner = deployment("knotri.partner");
    const card = foreignCard(partner, { nodeId: "worker-a", judged: 12 });
    const distrusting = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      reputationKeys: [],
    });

    const first = await distrusting.reputation.import(actor, { card });
    expect(first.summary.trusted).toBe(false);
    await distrusting.reputation.revoke(actor, { digest: card.digest, reason: "不想让这张卡计数" });

    // The very path that exists to rescue an untrusted card: add the key and import again.
    const trusting = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      reputationKeys: [{ keyId: partner.keyId, publicKeyPem: partner.publicKeyPem }],
    });
    const again = await trusting.reputation.import(actor, { card });

    expect(again.added).toBe(false);
    expect(again.summary.revocation).not.toBeNull();
    // The signature does check out now; that was never what the refusal was about. Two facts, and
    // the summary carries both: `trusted` is the seal, `revocation` is our decision about it.
    expect(again.summary.trusted).toBe(true);
    const row = await prisma.knotriReputationCard.findFirst({ where: { spaceId: SPACE } });
    // The stored flag never moved: the refusal short-circuits the "now it verifies" upgrade, and a
    // row is a note of what the import concluded rather than the current answer.
    expect(row?.trusted).toBe(false);
    expect(row?.revokedBy).toBe(actor.userId);

    // What actually matters: the claim still cannot move a ranking.
    const registry = new WorkerRegistry();
    registerWorker(registry, "worker-a");
    const routed = createKnotriService({
      prisma,
      workers: registry,
      reputationKeys: [{ keyId: partner.keyId, publicKeyPem: partner.publicKeyPem }],
    });
    expect((await routed.workerPolicy.list(SPACE, {})).items[0]?.foreign).toBeNull();
  });

  it("refuses to revoke a card twice, or one it never held", async () => {
    const partner = deployment("knotri.partner");
    const service = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      reputationKeys: [{ keyId: partner.keyId, publicKeyPem: partner.publicKeyPem }],
    });
    const card = foreignCard(partner, { nodeId: "worker-a", judged: 12 });
    await service.reputation.import(actor, { card });
    await service.reputation.revoke(actor, { digest: card.digest, reason: "第一次拒绝" });

    await expect(
      service.reputation.revoke(actor, { digest: card.digest, reason: "第二次拒绝" }),
    ).rejects.toThrow(/already revoked/);
    // The first reason stands: a second refusal must not overwrite it.
    const row = await prisma.knotriReputationCard.findFirst({ where: { spaceId: SPACE } });
    expect(row?.revokedReason).toBe("第一次拒绝");

    await expect(
      service.reputation.revoke(actor, { digest: "sha256:never-seen", reason: "没有这张卡" }),
    ).rejects.toThrow(/not found/);
  });
});
