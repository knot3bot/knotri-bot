import type { KnotriFleetRollup } from "@rakazo/contracts";
import type { KnotriClient } from "@rakazo/db";
import { listReputationCards } from "@rakazo/db";
import type { ReputationSigner, TrustedReputationKey, WorkerDescriptor } from "@rakazo/knotri";
import { ReputationCardSchema } from "@rakazo/knotri";
import { createAttestations, resolveTrust } from "./attestations.js";
import type { FleetCardBody } from "./fleet-rollup.js";
import { fleetRollupOf } from "./fleet-rollup.js";
import type { PeerDelivery } from "./peer-notifications.js";
import { createPeerNotifications } from "./peer-notifications.js";
import { createReputation } from "./reputation.js";
import { createWorkerPolicy, WORKER_WINDOW_DAYS } from "./workers.js";

/**
 * The ports that answer questions about executors.
 *
 * They are wired together because they read the same counted outcomes: the router ranks by this
 * Space's own record, and a reputation card is a window over exactly that record. Splitting them
 * would mean two reads, two windows, and eventually two answers to "how did this worker do".
 *
 * The trust list is the third thing they share: which keys may vouch for a card is one decision, and
 * the ranking and the card list must not disagree about it.
 *
 * The fourth is the way out: every decision that changes what a peer's record is worth — a hold, a
 * refusal, a withdrawn vouch — produces a notice through the same port, so "we stopped trusting it"
 * and "we told them" are one call rather than four call sites that can drift.
 */
export function createWorkerFleet(options: {
  prisma: KnotriClient;
  now: () => string;
  ids: (prefix: string) => string;
  workers: { list(): WorkerDescriptor[] };
  signer: ReputationSigner;
  reputationKeys: readonly TrustedReputationKey[];
  /** Absent when no peer endpoints are configured; notices then queue until a flush. */
  deliver?: PeerDelivery;
}) {
  const trust = (spaceId: string) =>
    resolveTrust(
      options.prisma,
      { configured: options.reputationKeys, now: options.now() },
      spaceId,
    );
  const notifications = createPeerNotifications({
    prisma: options.prisma,
    now: options.now,
    ids: options.ids,
    signer: options.signer,
    ...(options.deliver ? { deliver: options.deliver } : {}),
  });

  const workerPolicy = createWorkerPolicy({
    prisma: options.prisma,
    now: options.now,
    ids: options.ids,
    workers: options.workers,
    resolveTrust: trust,
    notify: notifications,
  });
  const reputation = createReputation({
    prisma: options.prisma,
    now: options.now,
    ids: options.ids,
    signer: options.signer,
    resolveTrust: trust,
    loadStats: (spaceId, windowDays) => workerPolicy.stats(spaceId, windowDays),
    defaultWindowDays: WORKER_WINDOW_DAYS,
    notify: notifications,
  });
  const attestations = createAttestations({
    prisma: options.prisma,
    now: options.now,
    ids: options.ids,
    signer: options.signer,
    roots: options.reputationKeys,
    notify: notifications,
  });

  /**
   * The accounting behind a borrowed score: local counts, which cards contributed the rest, and
   * which of them stopped counting. The arithmetic lives in its own module so it can be read (and
   * tested) without a database.
   */
  async function rollup(spaceId: string): Promise<KnotriFleetRollup> {
    const [policy, cards, vouches, rows] = await Promise.all([
      workerPolicy.list(spaceId, {}),
      reputation.list(spaceId),
      attestations.list(spaceId),
      listReputationCards(options.prisma, { spaceId }),
    ]);

    const bodies: FleetCardBody[] = [];
    for (const row of rows) {
      const parsed = ReputationCardSchema.safeParse(row.body);
      if (!parsed.success) continue;
      bodies.push({
        issuer: row.issuer,
        keyId: row.keyId,
        digest: row.digest,
        workers: parsed.data.workers.map((worker) => ({
          nodeId: worker.nodeId,
          judged: worker.judged,
        })),
      });
    }

    return fleetRollupOf({
      workers: policy.items,
      cards: cards.items,
      bodies,
      vouches: vouches.items,
      at: options.now(),
    });
  }

  return { workerPolicy, reputation, attestations, notifications, rollup };
}
