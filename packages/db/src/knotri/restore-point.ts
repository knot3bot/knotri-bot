import type {
  KnotriApproval,
  KnotriAuditEntry,
  KnotriGraph,
  KnotriTaskState,
} from "@rakazo/contracts";
import { KnotriTaskState as TaskStateSchema } from "@rakazo/contracts";
import type { KnotriClient } from "./store.js";
import { toApproval, toAuditEntry, toGraph } from "./store.js";

export type TaskRestorePoint = {
  task: {
    id: string;
    spaceId: string;
    userId: string | null;
    state: KnotriTaskState;
    traceId: string | null;
    covenantId: string;
  };
  /** The covenant as it was frozen for this task. Null when the row is gone or from another Space. */
  covenantBody: unknown | null;
  graph: KnotriGraph | null;
  dispatch: {
    id: string;
    workerNodeId: string;
    rakazoRunId: string | null;
    body: unknown;
  } | null;
  approvals: KnotriApproval[];
  audit: KnotriAuditEntry[];
};

/**
 * Everything a restarted process needs to bring one task back, in a single read of the task and a
 * second for its covenant. Kept together on purpose: a rebuild that read these apart could pair a
 * new graph with an old approval list and produce a task that never existed.
 */
export async function getTaskRestorePoint(
  client: KnotriClient,
  input: { spaceId: string; taskId: string },
): Promise<TaskRestorePoint | null> {
  const row = await client.knotriTask.findFirst({
    where: { id: input.taskId, spaceId: input.spaceId },
    include: {
      graphs: { orderBy: { revision: "desc" }, take: 1 },
      dispatches: { orderBy: { startedAt: "desc" }, take: 1 },
      approvals: { orderBy: { createdAt: "asc" } },
      audit: { orderBy: { seq: "asc" } },
    },
  });
  if (!row) return null;

  const covenant = await client.knotriCovenant.findUnique({
    where: { id: row.covenantId },
    select: { body: true, spaceId: true },
  });
  const [graph] = row.graphs;
  const [dispatch] = row.dispatches;

  return {
    task: {
      id: row.id,
      spaceId: row.spaceId,
      userId: row.userId,
      state: TaskStateSchema.parse(row.state),
      traceId: row.traceId,
      covenantId: row.covenantId,
    },
    covenantBody: covenant && covenant.spaceId === row.spaceId ? covenant.body : null,
    graph: graph ? toGraph(graph) : null,
    dispatch: dispatch
      ? {
          id: dispatch.id,
          workerNodeId: dispatch.workerNodeId,
          rakazoRunId: dispatch.rakazoRunId,
          body: dispatch.body,
        }
      : null,
    approvals: row.approvals.map(toApproval),
    audit: row.audit.map(toAuditEntry),
  };
}
