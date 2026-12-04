import type { KnotriPeerNotice, KnotriPeerNoticeList } from "@rakazo/contracts";
import type { KnotriClient } from "@rakazo/db";
import {
  insertPeerNotification,
  listPeerNotifications,
  listPendingPeerNotifications,
  listReputationAttestations,
  markPeerNotificationDelivered,
  markPeerNotificationFailed,
  readJsonColumn,
  runAsSystem,
} from "@rakazo/db";
import type { ReputationSigner } from "@rakazo/knotri";
import { digestOf, reputationSigningPayload } from "@rakazo/knotri";
import { bestEffort } from "@rakazo/logging";
import * as z from "zod";
import { noteKnotriAudit } from "./audit-journal.js";

/**
 * Telling the other side.
 *
 * Every decision this module reports is about somebody else's record: a worker stopped, a card
 * refused, a vouch withdrawn, a vouch about to lapse. The peer keeps acting on the old answer until
 * it hears otherwise, and the decision is already committed by then, so the notice cannot be a
 * fire-and-forget webhook in the request that made it. It is a row first, a delivery second.
 *
 * Nothing here carries task content. A notice says which of their keys or workers we stopped
 * trusting and why we say so; it never quotes an objective, a person, or a plan. Two deployments
 * exchanging decisions is not the same thing as two deployments exchanging work.
 */
export type PeerTopic =
  | "worker.held"
  | "worker.released"
  | "reputation.revoked"
  | "attestation.revoked"
  | "attestation.expiring";

/** The document as it is stored and sent; a body that does not parse is reported, not guessed at. */
export const PeerNoticeBodySchema = z.object({
  version: z.literal("knotri.peer-notice/1"),
  issuer: z.string().min(1),
  keyId: z.string().min(1),
  topic: z.string().min(1),
  subjectId: z.string().min(1),
  /** Free of task content on purpose. */
  detail: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  decidedAt: z.string().min(1),
});
export type PeerNoticeBody = z.infer<typeof PeerNoticeBodySchema>;

export type PeerDeliveryInput = {
  issuer: string;
  topic: PeerTopic;
  body: PeerNoticeBody;
  signature: string | null;
  keyId: string | null;
};

export type PeerDelivery = (input: PeerDeliveryInput) => Promise<void>;

/** What the decision sites call. Kept narrow so a new notice cannot reach into their state. */
export type PeerNotifier = {
  workerHeld(input: { spaceId: string; nodeId: string; reason: string }): Promise<void>;
  workerReleased(input: { spaceId: string; nodeId: string; reason: string }): Promise<void>;
  cardRevoked(input: {
    spaceId: string;
    issuer: string;
    digest: string;
    reason: string;
  }): Promise<void>;
  attestationRevoked(input: {
    spaceId: string;
    issuer: string;
    digest: string;
    reason: string;
  }): Promise<void>;
};

export function createPeerNotifications(options: {
  prisma: KnotriClient;
  now: () => string;
  ids: (prefix: string) => string;
  signer: ReputationSigner;
  /** Absent when no peer endpoints are configured: notices queue and wait. */
  deliver?: PeerDelivery;
}) {
  const { prisma, now, ids, signer } = options;

  function bodyOf(input: {
    topic: PeerTopic;
    subjectId: string;
    detail: PeerNoticeBody["detail"];
  }): PeerNoticeBody {
    return {
      version: "knotri.peer-notice/1",
      issuer: signer.issuer,
      keyId: signer.keyId,
      topic: input.topic,
      subjectId: input.subjectId,
      detail: input.detail,
      decidedAt: now(),
    };
  }

  /**
   * A notice to ourselves is noise: our own records already say it. An empty issuer names nobody,
   * so it is skipped rather than queued forever.
   */
  async function notify(input: {
    spaceId: string;
    issuer: string;
    topic: PeerTopic;
    subjectId: string;
    detail: PeerNoticeBody["detail"];
  }): Promise<void> {
    if (!input.issuer || input.issuer === signer.issuer) return;
    const body = bodyOf(input);
    const digest = digestOf(body);
    const signature = signer.signPayload(
      reputationSigningPayload({ digest, issuer: signer.issuer, keyId: signer.keyId }),
    );
    const id = ids("pn");
    const { row, inserted } = await insertPeerNotification(prisma, {
      id,
      spaceId: input.spaceId,
      issuer: input.issuer,
      topic: input.topic,
      subjectId: input.subjectId,
      digest,
      body,
      signature,
      keyId: signer.keyId,
    });
    if (!inserted) return;

    await noteKnotriAudit(
      { userId: "system", spaceId: input.spaceId },
      {
        id: `knotri:peer:notified:${row.id}`,
        action: "knotri.peer.notified",
        target: { type: "knotri_peer", id: input.issuer },
        metadata: { topic: input.topic, digest },
      },
    );
    // The peer being down must not undo the decision that caused the notice. The row stays owed
    // and the next flush tries again.
    await bestEffort(`knotri: deliver ${input.topic} to ${input.issuer}`, deliver(row.id));
  }

  async function deliver(id: string): Promise<void> {
    if (!options.deliver) return;
    const [pending] = (await listPendingPeerNotifications(prisma, { limit: 200 })).filter(
      (row) => row.id === id,
    );
    if (!pending) return;
    try {
      await options.deliver({
        issuer: pending.issuer,
        topic: pending.topic as PeerTopic,
        body: readJsonColumn(
          PeerNoticeBodySchema,
          pending.body,
          { table: "knotri_peer_notifications", column: "body", id: pending.id },
          "reject",
        ),
        signature: pending.signature,
        keyId: pending.keyId,
      });
      await markPeerNotificationDelivered(prisma, { id, at: now() });
    } catch (error) {
      await markPeerNotificationFailed(prisma, {
        id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  function toNotice(row: {
    id: string;
    issuer: string;
    topic: string;
    subjectId: string;
    digest: string;
    signature: string | null;
    keyId: string | null;
    createdAt: string;
    deliveries: number;
    deliveredAt: string | null;
    lastError: string | null;
  }): KnotriPeerNotice {
    return { ...row, topic: row.topic };
  }

  async function listFor(spaceId: string): Promise<KnotriPeerNoticeList> {
    const rows = await listPeerNotifications(prisma, { spaceId, limit: 50 });
    return {
      items: rows.map(toNotice),
      pending: rows.filter((row) => row.deliveredAt === null).length,
    };
  }

  /** A held worker is somebody's: every deployment whose card mentions it gets the notice. */
  async function notifyWorker(input: {
    spaceId: string;
    nodeId: string;
    topic: "worker.held" | "worker.released";
    reason: string;
  }): Promise<void> {
    for (const issuer of await issuersBehindWorker(prisma, input.spaceId, input.nodeId)) {
      await notify({
        spaceId: input.spaceId,
        issuer,
        topic: input.topic,
        subjectId: input.nodeId,
        detail: { reason: input.reason },
      });
    }
  }

  return {
    notify,

    /** Every notice this Space has decided to send, newest first. */
    list: listFor,

    /**
     * Retries what is still owed. Called from the workbench and from the sweep, so a peer that came
     * back gets told without anybody reopening the screen that made the decision.
     */
    async flush(input: { spaceId?: string } = {}): Promise<KnotriPeerNoticeList> {
      const pending = input.spaceId
        ? (await listPeerNotifications(prisma, { spaceId: input.spaceId, limit: 200 })).filter(
            (row) => row.deliveredAt === null,
          )
        : await listPendingPeerNotifications(prisma, { limit: 200 });
      for (const row of pending) await deliver(row.id);
      return listFor(input.spaceId ?? pending[0]?.spaceId ?? "");
    },

    /**
     * Notices for vouches that lapse within the window. A peer has to be told before the clock
     * runs out, not after its cards silently stop counting. Already-noticed (or already revoked)
     * rows are skipped by the notice's own unique key.
     */
    async attestationsExpiring(input: { spaceId: string; withinDays?: number }): Promise<number> {
      const withinDays = input.withinDays ?? 7;
      const rows = await listReputationAttestations(prisma, { spaceId: input.spaceId });
      const cutoff = Date.parse(now()) + withinDays * 86_400_000;
      let queued = 0;
      for (const row of rows) {
        if (row.revokedAt) continue;
        const expiresAt = Date.parse(row.expiresAt);
        if (Number.isNaN(expiresAt) || expiresAt > cutoff) continue;
        await notify({
          spaceId: input.spaceId,
          // The peer that will stop being trusted is the subject; when we are the subject, the
          // attester is the one whose vouch is about to stop counting on our side.
          issuer: row.attesterIssuer === signer.issuer ? row.subjectIssuer : row.attesterIssuer,
          topic: "attestation.expiring",
          subjectId: row.subjectKeyId,
          detail: { expiresAt: row.expiresAt, scope: row.scope },
        });
        queued += 1;
      }
      return queued;
    },

    workerHeld: (input: { spaceId: string; nodeId: string; reason: string }) =>
      notifyWorker({ ...input, topic: "worker.held" }),
    workerReleased: (input: { spaceId: string; nodeId: string; reason: string }) =>
      notifyWorker({ ...input, topic: "worker.released" }),
    cardRevoked: (input: { spaceId: string; issuer: string; digest: string; reason: string }) =>
      notify({
        spaceId: input.spaceId,
        issuer: input.issuer,
        topic: "reputation.revoked",
        subjectId: input.digest,
        detail: { reason: input.reason },
      }),
    attestationRevoked: (input: {
      spaceId: string;
      issuer: string;
      digest: string;
      reason: string;
    }) =>
      notify({
        spaceId: input.spaceId,
        issuer: input.issuer,
        topic: "attestation.revoked",
        subjectId: input.digest,
        detail: { reason: input.reason },
      }),
  };
}

/**
 * The cross-Space half of "your vouch is about to lapse": which Spaces hold vouches at all, then
 * one pass for each. Only unsettled vouches are read, so a deployment with none pays one indexed
 * query.
 */
export async function notifyExpiringAttestations(options: {
  prisma: KnotriClient;
  service: { notifications: { attestationsExpiring(input: { spaceId: string }): Promise<number> } };
  withinDays?: number;
}): Promise<number> {
  return runAsSystem("knotri: notify expiring vouches", async () => {
    const rows = await options.prisma.knotriReputationAttestation.findMany({
      where: { revokedAt: null },
      select: { spaceId: true },
    });
    let queued = 0;
    for (const spaceId of [...new Set(rows.map((row) => row.spaceId))]) {
      queued += await options.service.notifications.attestationsExpiring({
        spaceId,
        ...(options.withinDays ? { withinDays: options.withinDays } : {}),
      });
    }
    return queued;
  });
}

/** The deployments whose cards mention this worker. Local workers yield nobody, which is right. */
async function issuersBehindWorker(
  prisma: KnotriClient,
  spaceId: string,
  nodeId: string,
): Promise<string[]> {
  const cards = await prisma.knotriReputationCard.findMany({
    where: { spaceId, revokedAt: null },
    select: { issuer: true, body: true },
  });
  const issuers = new Set<string>();
  for (const card of cards) {
    const body = card.body;
    if (typeof body !== "object" || body === null || !("workers" in body)) continue;
    const workers = body.workers;
    if (!Array.isArray(workers)) continue;
    if (workers.some((worker) => isNode(worker, nodeId))) issuers.add(card.issuer);
  }
  return [...issuers].sort();
}

function isNode(worker: unknown, nodeId: string): boolean {
  return (
    typeof worker === "object" && worker !== null && "nodeId" in worker && worker.nodeId === nodeId
  );
}

/**
 * HTTP delivery, when a deployment has said where its peers are. The signature travels in a header
 * so the body can be checked without parsing anything twice.
 */
export function createHttpPeerDelivery(
  endpoints: ReadonlyMap<string, string>,
  fetchImpl: typeof fetch = fetch,
): PeerDelivery {
  return async (input) => {
    const url = endpoints.get(input.issuer);
    if (!url) throw new Error(`No webhook configured for ${input.issuer}`);
    const response = await fetchImpl(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-knotri-key-id": input.keyId ?? "",
        "x-knotri-signature": input.signature ?? "",
      },
      body: JSON.stringify(input.body),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error(`Peer answered ${response.status}`);
  };
}
