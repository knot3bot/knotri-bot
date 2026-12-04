import type { KnotriTaskDetail } from "@rakazo/contracts";
import type { KnotriClient } from "@rakazo/db";
import { getTask, getTaskDetail } from "@rakazo/db";
import { KnotriNotFoundError } from "./errors.js";

/**
 * The task as the tables hold it. Reads never consult the kernel: a task mid-ingest has already
 * moved in memory but not yet stored its verdict, and a reader must never see one without the other.
 *
 * Two reads, in their own module, because every write path in the service needs them to prove the
 * task exists in this Space before touching anything.
 */
export function createTaskReads(prisma: KnotriClient) {
  return {
    async requireTask(actor: { spaceId: string }, taskId: string) {
      const task = await getTask(prisma, { spaceId: actor.spaceId, taskId });
      if (!task) throw new KnotriNotFoundError(`Task ${taskId}`);
      return task;
    },

    async readDetail(actor: { spaceId: string }, taskId: string): Promise<KnotriTaskDetail> {
      const detail = await getTaskDetail(prisma, { spaceId: actor.spaceId, taskId });
      if (!detail) throw new KnotriNotFoundError(`Task ${taskId}`);
      return detail;
    },
  };
}
