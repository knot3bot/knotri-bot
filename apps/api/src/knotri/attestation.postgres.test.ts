import { PrismaPg } from "@prisma/adapter-pg";
import type { PrismaClient as PrismaClientType } from "@rakazo/db";
import { PrismaClient } from "@rakazo/db";
import type { ReputationCard } from "@rakazo/knotri";
import {
  buildAttestation,
  buildReputationCard,
  createEphemeralSigner,
  createReceiptSigner,
  generateSigningKeyPair,
  signReputationCard,
  WorkerRegistry,
} from "@rakazo/knotri";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { KnotriActor } from "./service.js";
import { createKnotriService } from "./service.js";

/**
 * Trust that travels one hop further than the configuration file.
 *
 * The property under test is narrow and worth being narrow: a deployment that already trusts one key
 * can be handed a vouch for a second key, and after that the second key's cards count — without a
 * redeploy and without re-importing anything. The refusal cases matter as much: a vouch never
 * chains, never outlives its date, and never survives being withdrawn.
 */
const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

const SPACE = "knotri-attestation-space";
const OTHER_SPACE = "knotri-attestation-other";
const actor: KnotriActor = { userId: "knotri-attestation-user", spaceId: SPACE };

describePostgres("knotri key attestations (PostgreSQL)", () => {
  let prisma: PrismaClientType;

  beforeAll(async () => {
    const url = new URL(databaseUrl as string);
    url.searchParams.set("options", "-c app.rls_bypass=on");
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  });

  beforeEach(async () => {
    for (const spaceId of [SPACE, OTHER_SPACE]) {
      await prisma.knotriReputationAttestation.deleteMany({ where: { spaceId } });
      await prisma.knotriReputationCard.deleteMany({ where: { spaceId } });
    }
  });

  afterAll(async () => {
    for (const spaceId of [SPACE, OTHER_SPACE]) {
      await prisma?.knotriReputationAttestation.deleteMany({ where: { spaceId } });
      await prisma?.knotriReputationCard.deleteMany({ where: { spaceId } });
    }
    await prisma?.$disconnect();
  });

  function deployment(issuer: string) {
    const { privateKeyPem } = generateSigningKeyPair();
    return createReceiptSigner({ privateKeyPem, keyId: `key-${issuer}`, issuer });
  }

  function cardFrom(
    signer: ReturnType<typeof deployment>,
    input: { nodeId: string; judged: number },
  ): ReputationCard {
    const { card } = buildReputationCard({
      issuer: signer.issuer,
      keyId: signer.keyId,
      window: { from: "2027-01-01T00:00:00.000Z", to: "2027-01-08T00:00:00.000Z" },
      generatedAt: "2027-01-08T00:00:00.000Z",
      stats: [
        {
          nodeId: input.nodeId,
          judged: input.judged,
          harmonized: input.judged,
          repaired: 0,
          dissonant: 0,
          ended: input.judged,
          covenantViolations: 0,
          consecutiveCovenantViolations: 0,
          latencyMs: 5_000,
          costMicros: 1_000,
        },
      ],
    });
    return signReputationCard(card, signer);
  }

  /** A worker the router can offer, so a borrowed score can be observed. */
  function registryWith(nodeId: string) {
    const registry = new WorkerRegistry();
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
    return registry;
  }

  it("lets a configured key vouch for a partner key, and the partner's card counts without a redeploy", async () => {
    const gateway = deployment("knotri.gateway");
    const partner = deployment("knotri.partner");

    // The partner's card arrives first, while nothing here can check its key.
    const before = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      reputationKeys: [],
    });
    const imported = await before.reputation.import(actor, {
      card: cardFrom(partner, { nodeId: "worker-a", judged: 12 }),
    });
    expect(imported.summary.trusted).toBe(false);

    const gatewayDeployment = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      signer: gateway,
      reputationKeys: [gateway],
    });
    const vouch = await gatewayDeployment.attestations.export(actor, {
      subject: {
        issuer: partner.issuer,
        keyId: partner.keyId,
        publicKeyPem: partner.publicKeyPem,
      },
      scope: "自 2026-01 起互换过凭证，这一段成绩单是真的",
      days: 30,
    });
    expect(vouch.attestedBy.keyId).toBe(gateway.keyId);

    // The receiving deployment trusts the gateway and nothing else. The vouch is the whole reason
    // the partner's key is now usable.
    const receiver = createKnotriService({
      prisma,
      workers: registryWith("worker-a"),
      reputationKeys: [{ keyId: gateway.keyId, publicKeyPem: gateway.publicKeyPem }],
    });
    const taken = await receiver.attestations.import(actor, { attestation: vouch });
    expect(taken.added).toBe(true);
    expect(taken.summary.trusted).toBe(true);
    expect(taken.summary.problems).toEqual([]);

    // No second import of the card: the key changed, and the ranking is decided when it is read.
    const ranked = await receiver.workerPolicy.list(SPACE, {});
    expect(ranked.items[0]?.foreign?.samples).toBe(12);
    expect(ranked.items[0]?.score).toBeGreaterThan(0.5);

    const cards = await receiver.reputation.list(SPACE);
    expect(cards.items[0]?.trusted).toBe(true);
    expect(cards.items[0]?.attestedBy).toMatchObject({
      keyId: gateway.keyId,
      issuer: gateway.issuer,
      digest: vouch.digest,
    });
  });

  it("stops counting the card when the vouch is withdrawn, and keeps the card on the screen", async () => {
    const gateway = deployment("knotri.gateway");
    const partner = deployment("knotri.partner");
    const gatewayDeployment = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      signer: gateway,
      reputationKeys: [gateway],
    });
    const vouch = await gatewayDeployment.attestations.export(actor, {
      subject: {
        issuer: partner.issuer,
        keyId: partner.keyId,
        publicKeyPem: partner.publicKeyPem,
      },
      scope: "互换成绩单",
    });

    const receiver = createKnotriService({
      prisma,
      workers: registryWith("worker-a"),
      reputationKeys: [{ keyId: gateway.keyId, publicKeyPem: gateway.publicKeyPem }],
    });
    await receiver.reputation.import(actor, {
      card: cardFrom(partner, { nodeId: "worker-a", judged: 12 }),
    });
    await receiver.attestations.import(actor, { attestation: vouch });
    expect((await receiver.workerPolicy.list(SPACE, {})).items[0]?.foreign?.samples).toBe(12);

    const revoked = await receiver.attestations.revoke(actor, {
      digest: vouch.digest,
      reason: "对端承认那把钥匙泄露过",
    });
    expect(revoked.revocation).toMatchObject({
      by: actor.userId,
      reason: "对端承认那把钥匙泄露过",
    });

    const after = await receiver.workerPolicy.list(SPACE, {});
    expect(after.items[0]?.foreign).toBeNull();
    expect(after.items[0]?.score).toBe(0.5);

    // The card itself is untouched: withdrawing a key is not deleting somebody's document.
    const cards = await receiver.reputation.list(SPACE);
    expect(cards.items).toHaveLength(1);
    expect(cards.items[0]?.trusted).toBe(false);
    expect(cards.items[0]?.attestedBy).toBeNull();
    expect(cards.items[0]?.problems).toContain("reputation_key_untrusted");
  });

  it("never chains: an attested key cannot vouch for a third one", async () => {
    const gateway = deployment("knotri.gateway");
    const partner = deployment("knotri.partner");
    const cousin = deployment("knotri.cousin");

    const gatewayDeployment = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      signer: gateway,
      reputationKeys: [gateway],
    });
    const forPartner = await gatewayDeployment.attestations.export(actor, {
      subject: {
        issuer: partner.issuer,
        keyId: partner.keyId,
        publicKeyPem: partner.publicKeyPem,
      },
      scope: "互换成绩单",
    });
    // The partner, now attested, tries to bring a friend along.
    const partnerDeployment = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      signer: partner,
      reputationKeys: [partner],
    });
    const forCousin = await partnerDeployment.attestations.export(actor, {
      subject: {
        issuer: cousin.issuer,
        keyId: cousin.keyId,
        publicKeyPem: cousin.publicKeyPem,
      },
      scope: "我的朋友也可以信",
    });

    const receiver = createKnotriService({
      prisma,
      workers: registryWith("worker-a"),
      reputationKeys: [{ keyId: gateway.keyId, publicKeyPem: gateway.publicKeyPem }],
    });
    await receiver.attestations.import(actor, { attestation: forPartner });
    const refused = await receiver.attestations.import(actor, { attestation: forCousin });

    // Kept and shown — somebody did make this claim — and worth nothing.
    expect(refused.added).toBe(true);
    expect(refused.summary.trusted).toBe(false);
    expect(refused.summary.problems).toContain("attestation_key_untrusted");

    await receiver.reputation.import(actor, {
      card: cardFrom(cousin, { nodeId: "worker-a", judged: 12 }),
    });
    expect((await receiver.workerPolicy.list(SPACE, {})).items[0]?.foreign).toBeNull();
  });

  it("adds nothing once the date has passed, without anybody having to clean up", async () => {
    const gateway = deployment("knotri.gateway");
    const partner = deployment("knotri.partner");
    // A vouch that was true in 2019 and was never renewed: signed by a key we trust, intact, and
    // out of date. Editing the date on a live document would only test the digest check.
    const expired = buildAttestation({
      subject: {
        issuer: partner.issuer,
        keyId: partner.keyId,
        publicKeyPem: partner.publicKeyPem,
        algorithm: "Ed25519",
      },
      signer: gateway,
      scope: "2019 年互换过成绩单",
      issuedAt: "2019-01-01T00:00:00.000Z",
      expiresAt: "2020-01-01T00:00:00.000Z",
    });

    const receiver = createKnotriService({
      prisma,
      workers: registryWith("worker-a"),
      reputationKeys: [{ keyId: gateway.keyId, publicKeyPem: gateway.publicKeyPem }],
    });
    const taken = await receiver.attestations.import(actor, { attestation: expired });
    expect(taken.summary.trusted).toBe(false);
    expect(taken.summary.problems).toContain("attestation_expired");

    await receiver.reputation.import(actor, {
      card: cardFrom(partner, { nodeId: "worker-a", judged: 12 }),
    });
    expect((await receiver.workerPolicy.list(SPACE, {})).items[0]?.foreign).toBeNull();
  });

  it("keeps one row per document, so the same vouch arriving twice is one entry", async () => {
    const gateway = deployment("knotri.gateway");
    const partner = deployment("knotri.partner");
    const gatewayDeployment = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      signer: gateway,
      reputationKeys: [gateway],
    });
    const vouch = await gatewayDeployment.attestations.export(actor, {
      subject: {
        issuer: partner.issuer,
        keyId: partner.keyId,
        publicKeyPem: partner.publicKeyPem,
      },
      scope: "互换成绩单",
    });

    const receiver = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      reputationKeys: [{ keyId: gateway.keyId, publicKeyPem: gateway.publicKeyPem }],
    });
    const first = await receiver.attestations.import(actor, { attestation: vouch });
    const second = await receiver.attestations.import(actor, { attestation: vouch });

    expect(first.added).toBe(true);
    expect(second.added).toBe(false);
    expect(second.summary.id).toBe(first.summary.id);
    expect(await prisma.knotriReputationAttestation.count({ where: { spaceId: SPACE } })).toBe(1);

    const listed = await receiver.attestations.list(SPACE);
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]?.subject.keyId).toBe(partner.keyId);
  });

  it("refuses to vouch for itself, for an unreadable key, or with a throwaway signing key", async () => {
    const gateway = deployment("knotri.gateway");
    const service = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      signer: gateway,
      reputationKeys: [gateway],
    });

    await expect(
      service.attestations.export(actor, {
        subject: {
          issuer: gateway.issuer,
          keyId: gateway.keyId,
          publicKeyPem: gateway.publicKeyPem,
        },
        scope: "自己担保自己",
      }),
    ).rejects.toThrow(/cannot be about the key that signs it/);

    await expect(
      service.attestations.export(actor, {
        subject: { issuer: "knotri.partner", keyId: "key-x", publicKeyPem: "not a pem" },
        scope: "手输错了",
      }),
    ).rejects.toThrow(/not a usable PEM/);

    // A dev deployment signs with a throwaway key; a vouch from it would look official and prove
    // nothing, so it is refused rather than quietly issued.
    const throwaway = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      signer: createEphemeralSigner("knotri.dev"),
    });
    await expect(
      throwaway.attestations.export(actor, {
        subject: {
          issuer: "knotri.partner",
          keyId: "key-partner",
          publicKeyPem: gateway.publicKeyPem,
        },
        scope: "开发机上随手签的",
      }),
    ).rejects.toThrow(/throwaway key/);
  });

  it("does not let one Space borrow another Space's vouches", async () => {
    const gateway = deployment("knotri.gateway");
    const partner = deployment("knotri.partner");
    const gatewayDeployment = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      signer: gateway,
      reputationKeys: [gateway],
    });
    const vouch = await gatewayDeployment.attestations.export(actor, {
      subject: {
        issuer: partner.issuer,
        keyId: partner.keyId,
        publicKeyPem: partner.publicKeyPem,
      },
      scope: "互换成绩单",
    });

    const other: KnotriActor = { userId: actor.userId, spaceId: OTHER_SPACE };
    const receiver = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      reputationKeys: [{ keyId: gateway.keyId, publicKeyPem: gateway.publicKeyPem }],
    });
    await receiver.attestations.import(actor, { attestation: vouch });
    await receiver.reputation.import(other, {
      card: cardFrom(partner, { nodeId: "worker-a", judged: 12 }),
    });

    // The card is in the other Space, where nobody vouched for its key.
    expect((await receiver.reputation.list(other.spaceId)).items[0]?.trusted).toBe(false);
    expect((await receiver.attestations.list(other.spaceId)).items).toHaveLength(0);
  });

  it("carries its own vouch forward, and refuses to renew somebody else's", async () => {
    const gateway = deployment("knotri.gateway");
    const partner = deployment("knotri.partner");

    const ours = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      signer: gateway,
      reputationKeys: [gateway],
    });
    const vouch = await ours.attestations.export(actor, {
      subject: {
        issuer: partner.issuer,
        keyId: partner.keyId,
        publicKeyPem: partner.publicKeyPem,
      },
      scope: "互换成绩单",
    });
    const imported = await ours.attestations.import(actor, { attestation: vouch });
    expect(imported.summary.renewable).toBe(true);
    // A month out is not "soon": the warning has to mean something when it appears.
    expect(imported.summary.expiringSoon).toBe(false);

    const again = await ours.attestations.renew(actor, { digest: vouch.digest });
    expect(again.added).toBe(true);
    expect(again.summary.digest).not.toBe(vouch.digest);
    expect(again.summary.subject).toEqual({ issuer: partner.issuer, keyId: partner.keyId });
    expect(again.summary.scope).toBe(vouch.scope);
    // Same claim, later clock: the default span is the one being renewed.
    expect(Date.parse(again.summary.expiresAt)).toBeGreaterThan(Date.parse(vouch.expiresAt));

    // Renewing the same vouch twice would leave two live documents for one key, and "which expiry
    // counts" would depend on row order.
    await expect(ours.attestations.renew(actor, { digest: vouch.digest })).rejects.toThrow(
      /already renewed/,
    );

    // The original document is still listed: a renewal is a second decision, not an edit.
    const held = await ours.attestations.list(SPACE);
    expect(held.items.map((item) => item.digest)).toEqual(
      expect.arrayContaining([vouch.digest, again.summary.digest]),
    );

    // Three days is inside the notice window, so the list starts saying it lapses soon.
    const short = await ours.attestations.renew(actor, { digest: again.summary.digest, days: 3 });
    expect(short.summary.expiringSoon).toBe(true);

    // A vouch somebody else made has to be renewed by them: we cannot sign their claim.
    const receiver = createKnotriService({
      prisma,
      workers: new WorkerRegistry(),
      reputationKeys: [{ keyId: gateway.keyId, publicKeyPem: gateway.publicKeyPem }],
    });
    const theirs = await receiver.attestations.import(actor, { attestation: vouch });
    expect(theirs.summary.renewable).toBe(false);
    await expect(receiver.attestations.renew(actor, { digest: vouch.digest })).rejects.toThrow(
      /can renew this vouch/,
    );
  });
});
