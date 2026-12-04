import type { KnotriSubmitInput, KnotriSubmitOutput } from "@rakazo/contracts";
import type { KnotriClient } from "@rakazo/db";
import { getCovenantVersion, insertCovenantVersion, insertGraph, insertTask } from "@rakazo/db";
import type { KnotriKernel } from "@rakazo/knotri";
import {
  digestOf,
  PersonalCovenantSchema,
  PlanningRejectedError,
  PolicyRejectedError,
  TaskCovenantSchema,
} from "@rakazo/knotri";
import { appendWithAudit } from "./audit-journal.js";
import { KnotriConflictError, KnotriNotFoundError } from "./errors.js";
import { toSemblanceGraph } from "./plan-mapping.js";
import type { createPolicies } from "./policies.js";

/**
 * How a task is born: read the person's covenant, freeze it against the Space floor, ask the kernel
 * to accept the plan, then write the four rows a restart needs.
 *
 * It lives outside the service because it is the one place where a task is created and the file it
 * used to sit in had no room left. The policy read is here rather than in the request handler for a
 * reason worth stating: the floor is not an input. A caller cannot choose which rules apply to them,
 * and a Space without a pack behaves exactly as it did before packs existed.
 */

type Actor = { userId: string; spaceId: string };

export type TaskSubmitOptions = {
  prisma: KnotriClient;
  ids: (prefix: string) => string;
  /** A kernel for this submit. The service keeps one per process and hands the same one back. */
  kernelFor: () => KnotriKernel;
  /** The Space's policy port, asked for the pack in force at this moment. */
  policies: ReturnType<typeof createPolicies>;
  /** Keeps the kernel that just accepted the plan, so the next call does not rebuild it. */
  remember: (taskId: string, kernel: KnotriKernel) => void;
};

export function createTaskSubmit(options: TaskSubmitOptions) {
  const { prisma, ids } = options;

  return {
    async submit(actor: Actor, input: KnotriSubmitInput): Promise<KnotriSubmitOutput> {
      const personalRow = await getCovenantVersion(prisma, input.personalCovenantId);
      if (!personalRow || personalRow.spaceId !== actor.spaceId) {
        throw new KnotriNotFoundError(`Covenant ${input.personalCovenantId}`);
      }
      const personal = PersonalCovenantSchema.parse(personalRow.body);
      const task = TaskCovenantSchema.parse({
        id: input.taskCovenant.id,
        objective: input.taskCovenant.objective,
        successCriteria: input.taskCovenant.successCriteria,
        forbidden: input.taskCovenant.forbiddenLabels.map((label, index) => ({
          id: `task-forbidden-${index + 1}`,
          label,
        })),
      });
      const graph = toSemblanceGraph(input.graph);
      const policy = await options.policies.inForce(actor.spaceId);

      const kernel = options.kernelFor();
      let submitted: ReturnType<KnotriKernel["submit"]>;
      try {
        submitted = kernel.submit({
          ...(policy ? { policy } : {}),
          personal,
          task,
          graph,
          taskId: ids("task"),
        });
      } catch (error) {
        // Both refusals are about the request, not about this process. A code the person can act on
        // beats a stack trace: the pack is the thing to change, or the plan is.
        if (error instanceof PolicyRejectedError) {
          throw new KnotriConflictError(
            `This task cannot run under the Space policy: ${error.problems.join(", ")}`,
          );
        }
        if (error instanceof PlanningRejectedError) {
          throw new KnotriConflictError(
            `Plan contains forbidden actions: ${error.conflicts.map((c) => c.ruleId).join(", ")}`,
          );
        }
        throw error;
      }

      const view = kernel.view(submitted.taskId);
      const taskCovenant = await insertCovenantVersion(prisma, {
        id: ids("cv-task"),
        spaceId: actor.spaceId,
        scope: "task",
        ownerUserId: actor.userId,
        botId: input.botId ?? null,
        name: `task:${submitted.taskId}`,
        version: 1,
        digest: submitted.covenant.digest,
        status: "active",
        body: submitted.covenant,
        createdBy: actor.userId,
      });
      await insertTask(prisma, {
        id: submitted.taskId,
        spaceId: actor.spaceId,
        botId: input.botId ?? null,
        threadId: input.threadId ?? null,
        userId: actor.userId,
        traceId: submitted.traceId,
        objective: submitted.covenant.objective,
        state: submitted.state,
        covenantId: taskCovenant.id,
        covenantVersion: taskCovenant.version,
        covenantDigest: submitted.covenant.digest,
        deadlineAt: input.deadlineAt ?? null,
      });
      await insertGraph(prisma, {
        id: ids("graph"),
        taskId: submitted.taskId,
        revision: 1,
        digest: digestOf(submitted.graph),
        source: "user",
        body: submitted.graph,
      });
      await appendWithAudit(prisma, actor, { taskId: submitted.taskId, entries: view.audit });
      options.remember(submitted.taskId, kernel);

      return {
        taskId: submitted.taskId,
        state: submitted.state,
        covenantDigest: submitted.covenant.digest,
        graphDigest: digestOf(submitted.graph),
        // The kernel rejects a plan it cannot run rather than returning warnings; kept for the
        // planner that arrives in M4.
        warnings: [],
      };
    },
  };
}
