import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@rakazo/db";
import type { ReceiptSigner } from "@rakazo/knotri";
import {
  CovenantEnvelopeSchema,
  createReceiptSigner,
  envelopeDigest,
  generateSigningKeyPair,
  WorkerRegistry,
} from "@rakazo/knotri";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { KnotriActor } from "./service.js";
import { createKnotriService } from "./service.js";

/**
 * The receiving half of a handoff, against a real Postgres.
 *
 * A cross-deployment receiver is simulated by moving the parent's own row into another Space of the
 * same database: the envelope still names `SPACE`, but the receiver's queries cannot see the parent
 * any more. That is exactly the position a second deployment is in.
 */
const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

const SPACE = "knotri-handoff-in-space";
const ORIGIN = "knotri-handoff-origin-space";
const actor: KnotriActor = { userId: "knotri-handoff-user", spaceId: SPACE };
const receiver: KnotriActor = { userId: "knotri-handoff-receiver", spaceId: SPACE };

describePostgres("knotri handoff receiver (PostgreSQL)", () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    const url = new URL(databaseUrl as string);
    url.searchParams.set("options", "-c app.rls_bypass=on");
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  });

  beforeEach(async () => {
    for (const spaceId of [SPACE, ORIGIN]) {
      await prisma.knotriTask.deleteMany({ where: { spaceId } });
      await prisma.knotriCovenant.deleteMany({ where: { spaceId } });
    }
  });

  afterAll(async () => {
    for (const spaceId of [SPACE, ORIGIN]) {
      await prisma?.knotriTask.deleteMany({ where: { spaceId } });
      await prisma?.knotriCovenant.deleteMany({ where: { spaceId } });
    }
    await prisma?.$disconnect();
  });

  async function saveCovenant() {
    const service = createKnotriService({ prisma, workers: new WorkerRegistry() });
    return service.saveCovenant(actor, {
      scope: "personal",
      name: "我的义核",
      expectedVersion: 0,
      body: {
        id: "pc-handoff",
        version: 1,
        forbidden: [{ id: "no-pay", label: "不要付款", actionKinds: ["pay"], targets: [] }],
        approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
        valuePriority: ["correctness"],
      },
    });
  }

  async function parentWithHandoff(options: { signer?: ReceiptSigner } = {}) {
    const covenant = await saveCovenant();
    const service = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      ...(options.signer ? { signer: options.signer } : {}),
    });
    const parent = await service.submit(actor, {
      objective: "对比三款耳机的价格",
      personalCovenantId: covenant.id,
      taskCovenant: {
        id: "cv-task-handoff",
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
    const cut = await service.handoff(actor, {
      taskId: parent.taskId,
      objective: "只把价格提取出来",
      stepIds: ["s2"],
    });
    const row = await prisma.knotriHandoff.findUnique({ where: { childTaskId: cut.childTaskId } });
    if (!row) throw new Error("the handoff row was not written");
    return {
      service,
      parent,
      envelope: CovenantEnvelopeSchema.parse(row.envelope),
      childTaskId: cut.childTaskId,
    };
  }

  /**
   * Moves the parent and the child it cut out of the receiver's Space: the rows are in this
   * database, the receiver's queries are not. That is the position a second deployment is in.
   */
  async function hideParent(taskId: string, childTaskId: string) {
    for (const id of [taskId, childTaskId]) {
      await prisma.knotriTask.update({ where: { id }, data: { spaceId: ORIGIN } });
    }
  }

  it("starts the child task from an envelope whose parent it cannot see", async () => {
    const { parent, envelope, childTaskId } = await parentWithHandoff();
    await hideParent(parent.taskId, childTaskId);

    const service = createKnotriService({ prisma, workers: new WorkerRegistry() });
    const accepted = await service.acceptHandoff(receiver, { envelope });

    expect(accepted.verifiedAgainstParent).toBe(false);
    expect(accepted.parentTaskId).toBe(parent.taskId);
    expect(accepted.envelopeDigest).toBe(envelope.digest);
    expect(accepted.state).toBe("planned");
    expect(accepted.taskId).not.toBe(childTaskId);

    const detail = await service.get(receiver, { taskId: accepted.taskId });
    expect(detail.objective).toBe("只把价格提取出来");
    expect(detail.parentTaskId).toBe(parent.taskId);
    expect(detail.graph?.source).toBe("handoff");
    // The red line travelled as an enforced rule, not only as a label.
    expect(detail.covenantDigest).not.toBe(parent.covenantDigest);
    const covenant = await prisma.knotriCovenant.findUnique({
      where: { id: detail.covenantId },
    });
    expect(JSON.stringify(covenant?.body)).toContain("no-pay");
  });

  it("uses the parent's own covenant when this deployment happens to hold it", async () => {
    const { parent, envelope } = await parentWithHandoff();

    const service = createKnotriService({ prisma, workers: new WorkerRegistry() });
    const accepted = await service.acceptHandoff(receiver, { envelope });

    expect(accepted.verifiedAgainstParent).toBe(true);
    expect(accepted.parentTaskId).toBe(parent.taskId);
  });

  it("refuses an envelope somebody edited in transit", async () => {
    const { envelope } = await parentWithHandoff();
    const service = createKnotriService({ prisma, workers: new WorkerRegistry() });

    await expect(
      service.acceptHandoff(receiver, { envelope: { ...envelope, childObjective: "顺便下个单" } }),
    ).rejects.toThrow("envelope_digest_mismatch");
  });

  it("treats a second accept of the same envelope as a retry, not a second child", async () => {
    const { parent, envelope, childTaskId } = await parentWithHandoff();
    await hideParent(parent.taskId, childTaskId);
    const service = createKnotriService({ prisma, workers: new WorkerRegistry() });

    const first = await service.acceptHandoff(receiver, { envelope });
    const second = await service.acceptHandoff(receiver, { envelope });

    expect(second.taskId).toBe(first.taskId);
    expect(
      await prisma.knotriTask.count({
        where: { spaceId: SPACE, handoffEnvelopeDigest: envelope.digest },
      }),
    ).toBe(1);
  });

  it("refuses an envelope that outlived its window", async () => {
    const { envelope } = await parentWithHandoff();
    const later = new Date(Date.parse(envelope.expiresAt) + 1000).toISOString();
    const service = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      now: () => later,
    });

    await expect(service.acceptHandoff(receiver, { envelope })).rejects.toThrow("envelope_expired");
  });

  it("refuses an envelope cut for another Space", async () => {
    const { envelope } = await parentWithHandoff();
    const service = createKnotriService({ prisma, workers: new WorkerRegistry() });

    await expect(
      service.acceptHandoff({ ...receiver, spaceId: "space-somewhere-else" }, { envelope }),
    ).rejects.toThrow("envelope_space_mismatch");
  });

  it("refuses a re-digested envelope that quietly dropped a red line", async () => {
    const { envelope } = await parentWithHandoff();
    const service = createKnotriService({ prisma, workers: new WorkerRegistry() });
    const stripped = {
      ...envelope,
      enforcedForbidden: [],
      covenant: { ...envelope.covenant, forbidden: [] },
    };

    await expect(
      service.acceptHandoff(receiver, {
        envelope: { ...stripped, digest: envelopeDigest(stripped) },
      }),
    ).rejects.toThrow("enforced_rule_missing:no-pay");
  });

  it("writes nothing when the document is not an envelope", async () => {
    const service = createKnotriService({ prisma, workers: new WorkerRegistry() });

    await expect(service.acceptHandoff(receiver, { envelope: { hello: "world" } })).rejects.toThrow(
      "not a Knotri handoff envelope",
    );
    expect(await prisma.knotriTask.count({ where: { spaceId: SPACE } })).toBe(0);
  });

  /**
   * Signing is the half a digest cannot do: the digest says the document is intact, the signature
   * says who cut it. These tests hold both deployments' keys explicitly, the way two installs
   * swapping public keys would.
   */
  describe("signature", () => {
    function signerFor(keyId: string, issuer = "origin.example"): ReceiptSigner {
      const { privateKeyPem } = generateSigningKeyPair();
      return createReceiptSigner({ privateKeyPem, keyId, issuer });
    }

    it("checks the signature against the key it trusts", async () => {
      const sender = signerFor("origin-2026");
      const { parent, envelope, childTaskId } = await parentWithHandoff({ signer: sender });
      await hideParent(parent.taskId, childTaskId);

      const service = createKnotriService({
        prisma,
        workers: new WorkerRegistry(),
        handoffKeys: [{ keyId: sender.keyId, publicKeyPem: sender.publicKeyPem }],
      });
      const accepted = await service.acceptHandoff(receiver, { envelope });

      expect(accepted.signatureVerified).toBe(true);
      expect(accepted.signedBy).toBe("origin-2026");
      expect(accepted.warnings).toEqual([]);
    });

    it("refuses an envelope signed by a key it does not know", async () => {
      const sender = signerFor("origin-2026");
      const stranger = signerFor("whoever-2026");
      const { parent, envelope, childTaskId } = await parentWithHandoff({ signer: sender });
      await hideParent(parent.taskId, childTaskId);

      const service = createKnotriService({
        prisma,
        workers: new WorkerRegistry(),
        handoffKeys: [{ keyId: stranger.keyId, publicKeyPem: stranger.publicKeyPem }],
      });

      await expect(service.acceptHandoff(receiver, { envelope })).rejects.toThrow(
        "envelope_key_untrusted",
      );
      expect(await prisma.knotriTask.count({ where: { spaceId: SPACE } })).toBe(0);
    });

    it("refuses a re-digested envelope whose signature no longer matches", async () => {
      const sender = signerFor("origin-2026");
      const { parent, envelope, childTaskId } = await parentWithHandoff({ signer: sender });
      await hideParent(parent.taskId, childTaskId);

      const service = createKnotriService({
        prisma,
        workers: new WorkerRegistry(),
        handoffKeys: [{ keyId: sender.keyId, publicKeyPem: sender.publicKeyPem }],
      });
      const edited = { ...envelope, childObjective: "顺便下个单" };

      await expect(
        service.acceptHandoff(receiver, {
          envelope: { ...edited, digest: envelopeDigest(edited) },
        }),
      ).rejects.toThrow("envelope_bad_signature");
    });

    it("says the signature could not be checked when no key is configured", async () => {
      const { parent, envelope, childTaskId } = await parentWithHandoff();
      await hideParent(parent.taskId, childTaskId);

      // An ephemeral key changes on restart and proves nothing, so it is not trusted by default.
      const service = createKnotriService({ prisma, workers: new WorkerRegistry() });
      const accepted = await service.acceptHandoff(receiver, { envelope });

      expect(accepted.signatureVerified).toBe(false);
      expect(accepted.signedBy).toBe("ephemeral-dev-key");
      expect(accepted.warnings).toContain("envelope_signature_unchecked");
    });
  });
});
