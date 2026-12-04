import type { KnotriWorkerPolicy } from "@rakazo/contracts";
import type { KnotriClient, WorkerClearanceMap, WorkerHoldMap } from "@rakazo/db";
import {
  activeWorkerHolds,
  insertWorkerClearance,
  insertWorkerHold,
  latestWorkerClearances,
  listWorkerStats,
  releaseWorkerHold,
} from "@rakazo/db";
import type {
  WorkerDescriptor,
  WorkerOutcomeStats,
  WorkerScore,
  WorkerScoreTable,
} from "@rakazo/knotri";
import { blendWithReputation, holdTable, scoreTable, scoreWorker } from "@rakazo/knotri";
import type { EffectiveTrust } from "./attestations.js";
import { noteKnotriAudit } from "./audit-journal.js";
import { KnotriConflictError, KnotriNotFoundError } from "./errors.js";
import type { PeerNotifier } from "./peer-notifications.js";
import { foreignScores } from "./reputation.js";

/**
 * How this deployment decides which worker gets a run, and how a person puts one back.
 *
 * The formula lives in the kernel (`routing/worker-score.ts`) because it is policy, not I/O. This
 * module is the other half: it reads the rows, scopes them to one Space, and hands the kernel a
 * table it can sort by. Nothing here is cached: a dispatch is rare and slow enough that one indexed
 * read is cheaper than being wrong about a worker that just started failing.
 */

/** The ARD window. Short enough to notice a regression, long enough to have samples. */
export const WORKER_WINDOW_DAYS = 7;
const DAY_MS = 86_400_000;

export type WorkerPolicyInput = { windowDays?: number };

const EMPTY_STATS: Omit<WorkerOutcomeStats, "nodeId"> = {
  judged: 0,
  harmonized: 0,
  repaired: 0,
  dissonant: 0,
  ended: 0,
  covenantViolations: 0,
  consecutiveCovenantViolations: 0,
  latencyMs: null,
  costMicros: 0,
};

export function createWorkerPolicy(options: {
  prisma: KnotriClient;
  now: () => string;
  ids: (prefix: string) => string;
  workers: { list(): WorkerDescriptor[] };
  /**
   * The keys a card may be checked against in one Space, resolved per read. Borrowed scores are part
   * of the same ranking the workbench shows, so both sides have to agree on who trusted whom.
   */
  resolveTrust: (spaceId: string) => Promise<EffectiveTrust>;
  /** Tells the deployments whose cards mention a worker that we stopped or restarted it. */
  notify?: PeerNotifier;
}) {
  const { prisma, now } = options;

  function sinceOf(windowDays: number): string {
    return new Date(Date.parse(now()) - windowDays * DAY_MS).toISOString();
  }

  async function load(
    spaceId: string,
    windowDays: number,
    clearances: WorkerClearanceMap,
  ): Promise<WorkerOutcomeStats[]> {
    return listWorkerStats(prisma, { spaceId, since: sinceOf(windowDays), clearances });
  }

  /**
   * Every registered worker's own score, with a cold start for the ones nobody has run.
   *
   * Building the whole table before holds are applied is what keeps the list and the dispatch
   * honest: the two views differ in what they add (borrowed scores, statistics), never in whether a
   * worker is a candidate.
   */
  function ownScores(stats: readonly WorkerOutcomeStats[]): WorkerScoreTable {
    const scored = scoreTable(stats);
    const table: Record<string, WorkerScore> = {};
    for (const descriptor of options.workers.list()) {
      table[descriptor.nodeId] =
        scored[descriptor.nodeId] ?? scoreWorker({ ...EMPTY_STATS, nodeId: descriptor.nodeId });
    }
    return table;
  }

  function heldOf(holds: WorkerHoldMap): Set<string> {
    return new Set(Object.keys(holds));
  }

  /** Every registered worker, scored, with the record behind the number. */
  async function policyRows(
    spaceId: string,
    windowDays: number,
  ): Promise<{
    items: KnotriWorkerPolicy[];
    since: string;
    streaks: Record<string, number>;
    holds: WorkerHoldMap;
  }> {
    const clearances = await latestWorkerClearances(prisma, { spaceId });
    const holds = await activeWorkerHolds(prisma, { spaceId });
    const stats = await load(spaceId, windowDays, clearances);
    const local = holdTable(ownScores(stats), heldOf(holds));
    // Cards this Space holds from deployments it chose to trust. Read once per policy build: the
    // same rows feed every worker, and a second query per worker would be the same answer again.
    const trust = await options.resolveTrust(spaceId);
    const foreign = await foreignScores(prisma, { spaceId, trust });
    const byNode = new Map(stats.map((row) => [row.nodeId, row]));
    // The streak each worker is on right now, with the previous release already applied: this is
    // the number the quarantine reads, so it is the number a release has to record.
    const streaks: Record<string, number> = {};
    for (const row of stats) streaks[row.nodeId] = row.consecutiveCovenantViolations;

    const items = options.workers.list().map((descriptor): KnotriWorkerPolicy => {
      const statsForNode = byNode.get(descriptor.nodeId);
      // Every descriptor has an entry: `ownScores` fills the ones with no runs at the cold start.
      const own =
        local[descriptor.nodeId] ?? scoreWorker({ ...EMPTY_STATS, nodeId: descriptor.nodeId });
      const score = blendWithReputation(
        own,
        foreign.scores[descriptor.nodeId] ?? null,
        foreign.cardCounts[descriptor.nodeId] ?? 0,
      );
      const clearance = clearances[descriptor.nodeId];
      const held = holds[descriptor.nodeId];
      return {
        nodeId: descriptor.nodeId,
        provider: descriptor.provider,
        capabilities: descriptor.capabilities,
        riskClass: descriptor.riskClass,
        score: score.score,
        breakdown: score.breakdown,
        samples: score.samples,
        quarantined: score.quarantined,
        quarantineReason: score.quarantineReason,
        foreign: score.foreign ?? null,
        hold: held ? { at: held.at, by: held.by, reason: held.reason } : null,
        clearance: clearance
          ? {
              at: clearance.at,
              by: clearance.by,
              reason: clearance.reason,
              violations: clearance.violations,
            }
          : null,
        stats: {
          judged: statsForNode?.judged ?? 0,
          harmonized: statsForNode?.harmonized ?? 0,
          repaired: statsForNode?.repaired ?? 0,
          dissonant: statsForNode?.dissonant ?? 0,
          ended: statsForNode?.ended ?? 0,
          covenantViolations: statsForNode?.covenantViolations ?? 0,
          latencyMs: statsForNode?.latencyMs ?? null,
          costMicros: statsForNode?.costMicros ?? 0,
        },
      };
    });

    items.sort((left, right) => {
      if (left.quarantined !== right.quarantined) return left.quarantined ? 1 : -1;
      if (left.score !== right.score) return right.score - left.score;
      return left.nodeId < right.nodeId ? -1 : left.nodeId > right.nodeId ? 1 : 0;
    });

    return { items, since: sinceOf(windowDays), streaks, holds };
  }

  return {
    /** The table `kernel.dispatch` orders candidates by. */
    async scores(spaceId: string): Promise<WorkerScoreTable> {
      const clearances = await latestWorkerClearances(prisma, { spaceId });
      const holds = await activeWorkerHolds(prisma, { spaceId });
      const local = ownScores(await load(spaceId, WORKER_WINDOW_DAYS, clearances));
      const foreign = await foreignScores(prisma, {
        spaceId,
        trust: await options.resolveTrust(spaceId),
      });

      const table: Record<string, WorkerScore> = {};
      for (const [nodeId, score] of Object.entries(local)) {
        table[nodeId] = blendWithReputation(
          score,
          foreign.scores[nodeId] ?? null,
          foreign.cardCounts[nodeId] ?? 0,
        );
      }
      for (const [nodeId, score] of Object.entries(foreign.scores)) {
        // A worker nobody here has run still has a record, just not ours. Leaving it out would
        // make the card pointless precisely where it is most useful.
        if (table[nodeId]) continue;
        const cold = scoreWorker({ ...EMPTY_STATS, nodeId });
        table[nodeId] = blendWithReputation(cold, score, foreign.cardCounts[nodeId] ?? 0);
      }
      // Last, so a hold covers a worker with no local runs too: the dispatch table and the list
      // must never disagree about who is a candidate.
      return holdTable(table, heldOf(holds));
    },

    /** Counted outcomes for one Space, for the card export and for anything else that needs them. */
    async stats(
      spaceId: string,
      windowDays: number,
    ): Promise<{ stats: WorkerOutcomeStats[]; since: string }> {
      const clearances = await latestWorkerClearances(prisma, { spaceId });
      return { stats: await load(spaceId, windowDays, clearances), since: sinceOf(windowDays) };
    },

    /**
     * A worker with no history is listed with the cold-start default and zero samples, so a reader
     * can tell "unproven" from "measured badly".
     */
    async list(
      spaceId: string,
      input: WorkerPolicyInput,
    ): Promise<{ items: KnotriWorkerPolicy[]; windowDays: number; since: string }> {
      const windowDays = input.windowDays ?? WORKER_WINDOW_DAYS;
      const { items, since } = await policyRows(spaceId, windowDays);
      return { items, windowDays, since };
    },

    /**
     * Stops a worker by hand, now.
     *
     * Holding a worker the record has already quarantined is refused: the stop is already in force,
     * and a second one would only make "who stopped this, and why" have two answers. Holding a
     * worker that is already held is refused for the same reason.
     */
    async hold(
      actor: { userId: string; spaceId: string },
      input: { nodeId: string; reason: string },
    ): Promise<KnotriWorkerPolicy> {
      const known = options.workers.list().some((descriptor) => descriptor.nodeId === input.nodeId);
      if (!known) throw new KnotriNotFoundError(`Worker ${input.nodeId}`);

      const before = await policyRows(actor.spaceId, WORKER_WINDOW_DAYS);
      const row = before.items.find((item) => item.nodeId === input.nodeId);
      if (!row) throw new KnotriNotFoundError(`Worker ${input.nodeId}`);
      if (row.hold) {
        throw new KnotriConflictError(`Worker ${input.nodeId} is already held`);
      }
      if (row.quarantined) {
        throw new KnotriConflictError(`Worker ${input.nodeId} is already out of rotation`);
      }

      const holdId = options.ids("kwh");
      await insertWorkerHold(prisma, {
        id: holdId,
        spaceId: actor.spaceId,
        nodeId: input.nodeId,
        reason: input.reason,
        heldBy: actor.userId,
        heldAt: now(),
      });
      await noteKnotriAudit(actor, {
        id: `knotri:hold:${holdId}`,
        action: "knotri.worker.held",
        target: { type: "knotri_worker", id: input.nodeId },
        metadata: { violations: before.streaks[input.nodeId] ?? 0, hold: holdId },
      });
      // The deployments whose cards mention this worker keep offering it until they hear. A notice
      // queued here is the difference between "we stopped trusting it" and "nobody else knows".
      await options.notify?.workerHeld({
        spaceId: actor.spaceId,
        nodeId: input.nodeId,
        reason: input.reason,
      });

      const after = await policyRows(actor.spaceId, WORKER_WINDOW_DAYS);
      const held = after.items.find((item) => item.nodeId === input.nodeId);
      if (!held) throw new KnotriNotFoundError(`Worker ${input.nodeId}`);
      return held;
    },

    /**
     * Puts a worker back into rotation, on the record — whichever of the two stops was in force.
     *
     * A person's hold is lifted by writing the release onto the same row; every release also lands
     * a clearance, because the clearance is what a later reader looks at to see who decided the
     * worker was fit to run again. Restarting a streak that was below the threshold changes nothing
     * and keeps one shape for "somebody released this".
     *
     * Refusing to clear a worker that is not out of rotation is deliberate: that row would still
     * read as "a person looked at this", and that is exactly the sentence a later reader must be
     * able to trust.
     */
    async clear(
      actor: { userId: string; spaceId: string },
      input: { nodeId: string; reason: string },
    ): Promise<KnotriWorkerPolicy> {
      const known = options.workers.list().some((descriptor) => descriptor.nodeId === input.nodeId);
      if (!known) throw new KnotriNotFoundError(`Worker ${input.nodeId}`);

      const before = await policyRows(actor.spaceId, WORKER_WINDOW_DAYS);
      const row = before.items.find((item) => item.nodeId === input.nodeId);
      if (!row) throw new KnotriNotFoundError(`Worker ${input.nodeId}`);
      if (!row.quarantined) {
        throw new KnotriConflictError(`Worker ${input.nodeId} is not out of rotation`);
      }

      const violations = before.streaks[input.nodeId] ?? 0;
      const held = before.holds[input.nodeId];
      if (held) {
        const released = await releaseWorkerHold(prisma, {
          spaceId: actor.spaceId,
          nodeId: input.nodeId,
          releasedBy: actor.userId,
          releasedAt: now(),
        });
        // Somebody else released it between the read and the write. Their reason stands.
        if (released === 0) {
          throw new KnotriConflictError(`Worker ${input.nodeId} is no longer held`);
        }
      }

      const clearanceId = options.ids("kwc");
      await insertWorkerClearance(prisma, {
        id: clearanceId,
        spaceId: actor.spaceId,
        nodeId: input.nodeId,
        reason: input.reason,
        clearedBy: actor.userId,
        clearedAt: now(),
        violations,
      });
      // Taking a worker out of rotation is derived, so the way back in is the only part of the loop
      // a person does. That is exactly the part an audit log has to hold.
      await noteKnotriAudit(actor, {
        id: `knotri:clearance:${clearanceId}`,
        action: "knotri.worker.quarantine_cleared",
        target: { type: "knotri_worker", id: input.nodeId },
        metadata: {
          violations,
          clearance: clearanceId,
          released_hold: Boolean(held),
        },
      });
      await options.notify?.workerReleased({
        spaceId: actor.spaceId,
        nodeId: input.nodeId,
        reason: input.reason,
      });

      const after = await policyRows(actor.spaceId, WORKER_WINDOW_DAYS);
      const cleared = after.items.find((item) => item.nodeId === input.nodeId);
      if (!cleared) throw new KnotriNotFoundError(`Worker ${input.nodeId}`);
      return cleared;
    },
  };
}
