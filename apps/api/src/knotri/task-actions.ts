import type {
  KnotriDispatchOutput,
  KnotriReceipt,
  KnotriTaskState,
  KnotriVerdict,
} from "@rakazo/contracts";
import type { KnotriClient } from "@rakazo/db";
import {
  decideApproval,
  getReceiptForTask,
  listApprovals,
  listVerdicts,
  readAudit,
  setTaskState,
  updateDispatch,
} from "@rakazo/db";
import type { KnotriKernel } from "@rakazo/knotri";
import { bestEffort } from "@rakazo/logging";
import { appendWithAudit, mirrorTaskAudit } from "./audit-journal.js";
import { IN_FLIGHT, settledState } from "./task-states.js";

/**
 * What a person does to a task that has stopped: either wave through everything it is waiting on, or
 * put a failed plan back in motion. Both end the same way - the task is dispatched again - so they
 * live together instead of in the middle of the service's read paths.
 */

type Actor = { userId: string; spaceId: string };

export type TaskActionOptions = {
  prisma: KnotriClient;
  now: () => string;
  requireTask: (actor: Actor, taskId: string) => Promise<{ state: KnotriTaskState }>;
  loadKernel: (spaceId: string, taskId: string) => Promise<KnotriKernel>;
  dispatch: (actor: Actor, taskId: string) => Promise<KnotriDispatchOutput>;
  /** The receipt writer. On replay it is asked for a receipt the dead pass never got to write. */
  issueReceipt: (
    spaceId: string,
    taskId: string,
    view: ReturnType<KnotriKernel["view"]>,
    verdict: KnotriVerdict,
  ) => Promise<KnotriReceipt>;
};

export function createTaskActions(options: TaskActionOptions) {
  const { prisma, now } = options;

  return {
    /**
     * A run that already has a verdict. Two things get here: a second replica reading the same
     * finished run, which must change nothing, and a process that died between writing the verdict
     * and settling the task. The second is finished here rather than left in flight forever.
     */
    async settleDecidedRun(
      actor: Actor,
      taskId: string,
      dispatchId: string,
    ): Promise<{ state: KnotriTaskState; verdict: KnotriVerdict | null }> {
      const current = await options.requireTask(actor, taskId);
      if (!IN_FLIGHT.includes(current.state)) return { state: current.state, verdict: null };

      const decided = (
        await listVerdicts(prisma, { spaceId: actor.spaceId, taskId, limit: 200 })
      ).find((entry) => entry.dispatchId === dispatchId);
      if (!decided) return { state: current.state, verdict: null };

      const settled = settledState(decided.verdict);
      if (
        settled === "harmonized" &&
        !(await getReceiptForTask(prisma, { spaceId: actor.spaceId, taskId }))
      ) {
        const kernel = await options.loadKernel(actor.spaceId, taskId);
        await options.issueReceipt(actor.spaceId, taskId, kernel.view(taskId), decided);
      }
      await setTaskState(prisma, { taskId, state: settled });
      await updateDispatch(prisma, { dispatchId, state: "finished", endedAt: now() });
      // The process that reached this verdict may have died before the organization's log heard
      // about it. Reading the chain back and mirroring it closes that gap; every hop it already
      // wrote is dropped by its id, so the common case here is a reader and no new rows.
      const audit = await bestEffort(`knotri: read audit of ${taskId}`, readAudit(prisma, taskId));
      if (audit) await mirrorTaskAudit(actor, taskId, audit);
      return { state: settled, verdict: null };
    },

    /** Approves every pending covenant question on a task, then dispatches it again. */
    async approveTask(
      actor: Actor,
      input: { taskId: string; comment?: string },
    ): Promise<KnotriDispatchOutput> {
      await options.requireTask(actor, input.taskId);
      const kernel = await options.loadKernel(actor.spaceId, input.taskId);

      for (const approval of await listApprovals(prisma, {
        spaceId: actor.spaceId,
        taskId: input.taskId,
        state: "pending",
      })) {
        await decideApproval(prisma, {
          id: approval.id,
          decision: "allow",
          decidedByUserId: actor.userId,
          decidedAt: now(),
          comment: input.comment ?? null,
        });
      }

      // One task-wide approval covers every step; the kernel keeps the per-step answers too, so the
      // receipt can show exactly what a person waved through.
      kernel.recordApproval(input.taskId, {
        traceId: kernel.view(input.taskId).traceId,
        decision: "allow",
        ...(input.comment ? { comment: input.comment } : {}),
      });
      await appendWithAudit(prisma, actor, {
        taskId: input.taskId,
        entries: kernel.view(input.taskId).audit,
      });
      return options.dispatch(actor, input.taskId);
    },

    /** Puts a failed or dissonant task back on its plan and dispatches it again. */
    async retry(actor: Actor, input: { taskId: string }): Promise<KnotriDispatchOutput> {
      await options.requireTask(actor, input.taskId);
      const kernel = await options.loadKernel(actor.spaceId, input.taskId);
      const state = kernel.retry(input.taskId);
      await setTaskState(prisma, { taskId: input.taskId, state });
      await appendWithAudit(prisma, actor, {
        taskId: input.taskId,
        entries: kernel.view(input.taskId).audit,
      });
      return options.dispatch(actor, input.taskId);
    },
  };
}
