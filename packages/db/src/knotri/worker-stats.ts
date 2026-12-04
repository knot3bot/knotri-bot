import { z } from "zod";
import type { KnotriClient } from "./store.js";
import type { WorkerClearanceMap } from "./worker-clearances.js";

/**
 * What each worker actually did, over a window, inside one Space.
 *
 * Aggregated from dispatches and verdicts the kernel already wrote. Nothing here is reported by the
 * worker itself: a worker that grades its own work is not a measurement, it is a claim. The window
 * and the Space are the caller's, because a track record from one tenant must never move a
 * dispatch decision in another.
 *
 * A clearance does not remove rows from the window: the score is the whole record. It only stops
 * the quarantine streak at the moment a person released the worker, which is the one number that
 * has to be able to move again.
 */

export type WorkerOutcomeStats = {
  nodeId: string;
  /** Dispatches that ended with a verdict; the only runs that say anything about quality. */
  judged: number;
  harmonized: number;
  repaired: number;
  dissonant: number;
  /** Dispatches that ended at all, whatever the ending. */
  ended: number;
  covenantViolations: number;
  consecutiveCovenantViolations: number;
  latencyMs: number | null;
  costMicros: number;
};

/** Only the `ok` flag matters here; the reasons belong to the verdict, not to a score. */
const DimensionOkSchema = z.object({ ok: z.boolean() });

type Bucket = {
  judged: number;
  harmonized: number;
  repaired: number;
  dissonant: number;
  ended: number;
  violations: number;
  latencies: number[];
  costMicros: number;
  /** Verdicts newest first, so quarantine can count the run at the end of the window. */
  covenantFlags: { violated: boolean; at: number }[];
};

function bucketOf(): Bucket {
  return {
    judged: 0,
    harmonized: 0,
    repaired: 0,
    dissonant: 0,
    ended: 0,
    violations: 0,
    latencies: [],
    costMicros: 0,
    covenantFlags: [],
  };
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? null;
  const lower = sorted[middle - 1];
  const upper = sorted[middle];
  if (lower === undefined || upper === undefined) return null;
  return Math.round((lower + upper) / 2);
}

function covenantFailed(value: unknown): boolean {
  const parsed = DimensionOkSchema.safeParse(value);
  return parsed.success && !parsed.data.ok;
}

export async function listWorkerStats(
  client: KnotriClient,
  input: { spaceId: string; since: string; clearances?: WorkerClearanceMap },
): Promise<WorkerOutcomeStats[]> {
  const since = new Date(input.since);

  // Dispatches first: they carry the worker, and a verdict only means something attributed to one.
  const dispatches = await client.knotriDispatch.findMany({
    where: { task: { spaceId: input.spaceId }, startedAt: { gte: since } },
    select: { id: true, workerNodeId: true, startedAt: true, endedAt: true },
  });
  if (dispatches.length === 0) return [];

  const buckets = new Map<string, Bucket>();
  const workerOf = new Map<string, string>();
  for (const dispatch of dispatches) {
    workerOf.set(dispatch.id, dispatch.workerNodeId);
    const bucket = buckets.get(dispatch.workerNodeId) ?? bucketOf();
    if (dispatch.endedAt) {
      bucket.ended += 1;
      bucket.latencies.push(dispatch.endedAt.getTime() - dispatch.startedAt.getTime());
    }
    buckets.set(dispatch.workerNodeId, bucket);
  }

  const verdicts = await client.knotriVerdict.findMany({
    where: {
      task: { spaceId: input.spaceId },
      dispatchId: { in: [...workerOf.keys()] },
      decidedAt: { gte: since },
    },
    select: { dispatchId: true, verdict: true, costMicros: true, covenant: true, decidedAt: true },
    orderBy: { decidedAt: "desc" },
  });

  for (const verdict of verdicts) {
    const nodeId = workerOf.get(verdict.dispatchId);
    if (!nodeId) continue;
    const bucket = buckets.get(nodeId) ?? bucketOf();
    bucket.judged += 1;
    bucket.costMicros += verdict.costMicros;
    if (verdict.verdict === "harmonized") bucket.harmonized += 1;
    else if (verdict.verdict === "repaired") bucket.repaired += 1;
    else bucket.dissonant += 1;

    const violated = covenantFailed(verdict.covenant);
    if (violated) bucket.violations += 1;
    bucket.covenantFlags.push({ violated, at: verdict.decidedAt.getTime() });
    buckets.set(nodeId, bucket);
  }

  return [...buckets.entries()]
    .map(([nodeId, bucket]) => {
      // A clearance says the streak starts again from the moment a person released the worker, so
      // anything decided at or before it is behind the line.
      const releasedAt = input.clearances?.[nodeId]?.at;
      const cutoff = releasedAt === undefined ? Number.NEGATIVE_INFINITY : Date.parse(releasedAt);
      let consecutive = 0;
      for (const flag of bucket.covenantFlags) {
        if (flag.at <= cutoff) break;
        if (!flag.violated) break;
        consecutive += 1;
      }
      return {
        nodeId,
        judged: bucket.judged,
        harmonized: bucket.harmonized,
        repaired: bucket.repaired,
        dissonant: bucket.dissonant,
        ended: bucket.ended,
        covenantViolations: bucket.violations,
        consecutiveCovenantViolations: consecutive,
        latencyMs: median(bucket.latencies),
        costMicros: bucket.costMicros,
      } satisfies WorkerOutcomeStats;
    })
    .sort((left, right) => (left.nodeId < right.nodeId ? -1 : left.nodeId > right.nodeId ? 1 : 0));
}
