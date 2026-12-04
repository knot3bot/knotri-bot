import { PrismaPg } from "@prisma/adapter-pg";
import type { PrismaClient as PrismaClientType } from "@rakazo/db";
import { PrismaClient } from "@rakazo/db";
import { createReceiptSigner, generateSigningKeyPair } from "@rakazo/knotri";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPeerNotifications } from "./peer-notifications.js";

/**
 * Notices to peers, against a real database: the row is written before delivery is attempted, a
 * repeated decision is one row, and a failed delivery leaves the notice owed rather than lost.
 */
const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

const SPACE = "knotri-peer-space";
const PEER = "peer-deployment";
const AT = "2026-12-04T09:00:00.000Z";

describePostgres("knotri peer notifications (PostgreSQL)", () => {
  let prisma: PrismaClientType;
  let sequence = 0;
  const keys = generateSigningKeyPair();
  const signer = createReceiptSigner({
    privateKeyPem: keys.privateKeyPem,
    keyId: "peer-key",
    issuer: "our-deployment",
  });

  beforeAll(async () => {
    const url = new URL(databaseUrl as string);
    url.searchParams.set("options", "-c app.rls_bypass=on");
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  });

  beforeEach(async () => {
    await prisma.knotriPeerNotification.deleteMany({ where: { spaceId: SPACE } });
    await prisma.knotriReputationCard.deleteMany({ where: { spaceId: SPACE } });
    sequence = 0;
  });

  afterAll(async () => {
    await prisma?.knotriPeerNotification.deleteMany({ where: { spaceId: SPACE } });
    await prisma?.knotriReputationCard.deleteMany({ where: { spaceId: SPACE } });
    await prisma?.$disconnect();
  });

  function port(deliver?: Parameters<typeof createPeerNotifications>[0]["deliver"]) {
    return createPeerNotifications({
      prisma,
      now: () => AT,
      ids: (prefix) => `${prefix}-${++sequence}`,
      signer,
      ...(deliver ? { deliver } : {}),
    });
  }

  it("writes the notice, signs it, and marks it delivered", async () => {
    const delivered: string[] = [];
    const notifications = port(async (input) => {
      delivered.push(`${input.topic}:${input.issuer}`);
      expect(input.signature).toMatch(/^[A-Za-z0-9_-]+$/);
    });

    await notifications.cardRevoked({
      spaceId: SPACE,
      issuer: PEER,
      digest: "digest-1",
      reason: "claims do not add up",
    });

    const list = await notifications.list(SPACE);
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      issuer: PEER,
      topic: "reputation.revoked",
      subjectId: "digest-1",
      keyId: "peer-key",
      deliveredAt: AT,
      deliveries: 1,
      lastError: null,
    });
    expect(delivered).toEqual(["reputation.revoked:peer-deployment"]);
    expect(list.pending).toBe(0);
  });

  it("keeps the notice owed when the peer is down, and flush delivers it later", async () => {
    let healthy = false;
    const notifications = port(async () => {
      if (!healthy) throw new Error("connect ECONNREFUSED");
      return undefined;
    });

    await notifications.cardRevoked({
      spaceId: SPACE,
      issuer: PEER,
      digest: "digest-1",
      reason: "claims do not add up",
    });
    let list = await notifications.list(SPACE);
    expect(list.pending).toBe(1);
    expect(list.items[0]).toMatchObject({ deliveries: 1, deliveredAt: null });
    expect(list.items[0]?.lastError).toContain("ECONNREFUSED");

    healthy = true;
    list = await notifications.flush({ spaceId: SPACE });
    expect(list.pending).toBe(0);
    expect(list.items[0]).toMatchObject({ deliveries: 2, lastError: null, deliveredAt: AT });
  });

  it("turns a repeated decision into one notice, not two", async () => {
    const notifications = port(async () => undefined);
    for (let index = 0; index < 3; index += 1) {
      await notifications.attestationRevoked({
        spaceId: SPACE,
        issuer: PEER,
        digest: "attestation-1",
        reason: "we no longer vouch for this",
      });
    }
    expect((await notifications.list(SPACE)).items).toHaveLength(1);
  });

  it("does not notify this deployment about its own decision", async () => {
    const notifications = port(async () => undefined);
    await notifications.cardRevoked({
      spaceId: SPACE,
      issuer: "our-deployment",
      digest: "digest-1",
      reason: "local only",
    });
    expect((await notifications.list(SPACE)).items).toHaveLength(0);
  });

  it("tells every deployment whose card mentions a worker we stopped", async () => {
    for (const [issuer, nodeId] of [
      ["peer-a", "worker-1"],
      ["peer-b", "worker-2"],
    ] as const) {
      await prisma.knotriReputationCard.create({
        data: {
          id: `card-${issuer}`,
          spaceId: SPACE,
          issuer,
          keyId: `key-${issuer}`,
          digest: `digest-${issuer}`,
          trusted: true,
          workers: 1,
          windowFrom: new Date(AT),
          windowTo: new Date(AT),
          generatedAt: new Date(AT),
          importedBy: "user-1",
          body: {
            version: "knotri.reputation/1",
            issuer,
            workers: [{ nodeId }],
          },
        },
      });
    }

    const notifications = port(async () => undefined);
    await notifications.workerHeld({ spaceId: SPACE, nodeId: "worker-1", reason: "bad output" });

    const list = await notifications.list(SPACE);
    expect(list.items.map((item) => item.issuer)).toEqual(["peer-a"]);
    expect(list.items[0]).toMatchObject({ topic: "worker.held", subjectId: "worker-1" });
  });
});
