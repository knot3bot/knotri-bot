import type { KnotriClient } from "./store.js";

/**
 * A person stopping a worker by hand.
 *
 * Quarantine is derived: the router counts covenant failures and stops offering a worker after the
 * third in a row. That rule is right for a pattern and too slow for the case somebody actually
 * complains about — a run that visibly did the wrong thing, right now, once. Waiting for two more
 * failures means two more runs go to a worker a person already distrusts.
 *
 * A hold is the missing input, and it is deliberately not derived from anything: it is in force
 * until the same row records who lifted it. Nothing here erases history either. The score, the
 * streak and the verdicts stay exactly as they were; the worker is simply not a candidate.
 */

export type WorkerHold = {
  nodeId: string;
  /** When a person stopped it. */
  at: string;
  by: string;
  reason: string;
};

export type WorkerHoldMap = Readonly<Record<string, WorkerHold>>;

const EMPTY: WorkerHoldMap = {};

/**
 * Holds in force right now, one per worker.
 *
 * Released rows are not returned: they are the record of a decision that no longer applies, and the
 * audit log already carries it. The partial unique index in the migration guarantees the map has
 * one entry per worker even under a race.
 */
export async function activeWorkerHolds(
  client: KnotriClient,
  input: { spaceId: string },
): Promise<WorkerHoldMap> {
  const rows = await client.knotriWorkerHold.findMany({
    where: { spaceId: input.spaceId, releasedAt: null },
    orderBy: { heldAt: "desc" },
    select: { workerNodeId: true, heldAt: true, heldBy: true, reason: true },
  });
  if (rows.length === 0) return EMPTY;

  const map: Record<string, WorkerHold> = {};
  for (const row of rows) {
    if (map[row.workerNodeId]) continue;
    map[row.workerNodeId] = {
      nodeId: row.workerNodeId,
      at: row.heldAt.toISOString(),
      by: row.heldBy,
      reason: row.reason,
    };
  }
  return map;
}

export async function insertWorkerHold(
  client: KnotriClient,
  input: {
    id: string;
    spaceId: string;
    nodeId: string;
    reason: string;
    heldBy: string;
    heldAt: string;
  },
): Promise<void> {
  await client.knotriWorkerHold.create({
    data: {
      id: input.id,
      spaceId: input.spaceId,
      workerNodeId: input.nodeId,
      reason: input.reason,
      heldBy: input.heldBy,
      heldAt: new Date(input.heldAt),
    },
  });
}

/**
 * Lifts a hold. Returns how many were in force, so the caller can tell "released it" from "somebody
 * else already had" instead of writing a second release over the first.
 *
 * `updateMany` rather than `update`: the filter is the state, and a concurrent release must come
 * back as zero rather than as a second decision on the same row.
 */
export async function releaseWorkerHold(
  client: KnotriClient,
  input: { spaceId: string; nodeId: string; releasedBy: string; releasedAt: string },
): Promise<number> {
  const result = await client.knotriWorkerHold.updateMany({
    where: { spaceId: input.spaceId, workerNodeId: input.nodeId, releasedAt: null },
    data: { releasedBy: input.releasedBy, releasedAt: new Date(input.releasedAt) },
  });
  return result.count;
}
