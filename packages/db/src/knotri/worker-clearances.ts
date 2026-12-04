import type { KnotriClient } from "./store.js";

/**
 * Bringing a worker back into rotation.
 *
 * Quarantine is derived, not stored: three covenant failures in a row and the router stops offering
 * the worker. A derived state needs an explicit input to be undone, otherwise the only way back is
 * to edit rows by hand, and nobody can tell afterwards who decided that or why. A clearance is that
 * input, and the row itself is the record.
 *
 * It does not erase the history. The score still counts every verdict in the window, so a released
 * worker ranks where its record says it should; what restarts is the streak the quarantine watches.
 */

export type WorkerClearance = {
  nodeId: string;
  /** When a person released it. Verdicts decided at or before this instant no longer count. */
  at: string;
  by: string;
  reason: string;
  /** Consecutive covenant violations at the moment it was released, for the record. */
  violations: number;
};

export type WorkerClearanceMap = Readonly<Record<string, WorkerClearance>>;

const EMPTY: WorkerClearanceMap = {};

/**
 * The newest clearance per worker inside one Space. Older ones stay in the table: a repeated
 * clearance is worth reading as a pattern, and dropping them would lose exactly that.
 */
export async function latestWorkerClearances(
  client: KnotriClient,
  input: { spaceId: string },
): Promise<WorkerClearanceMap> {
  const rows = await client.knotriWorkerClearance.findMany({
    where: { spaceId: input.spaceId },
    orderBy: { clearedAt: "desc" },
    select: {
      workerNodeId: true,
      clearedAt: true,
      clearedBy: true,
      reason: true,
      violations: true,
    },
  });
  if (rows.length === 0) return EMPTY;

  const map: Record<string, WorkerClearance> = {};
  for (const row of rows) {
    // Ordered newest first, so the first row seen for a worker is the one in force.
    if (map[row.workerNodeId]) continue;
    map[row.workerNodeId] = {
      nodeId: row.workerNodeId,
      at: row.clearedAt.toISOString(),
      by: row.clearedBy,
      reason: row.reason,
      violations: row.violations,
    };
  }
  return map;
}

export async function insertWorkerClearance(
  client: KnotriClient,
  input: {
    id: string;
    spaceId: string;
    nodeId: string;
    reason: string;
    clearedBy: string;
    clearedAt: string;
    violations: number;
  },
): Promise<void> {
  await client.knotriWorkerClearance.create({
    data: {
      id: input.id,
      spaceId: input.spaceId,
      workerNodeId: input.nodeId,
      reason: input.reason,
      clearedBy: input.clearedBy,
      clearedAt: new Date(input.clearedAt),
      violations: input.violations,
    },
  });
}
