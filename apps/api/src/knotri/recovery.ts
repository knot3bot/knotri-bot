import { listResumableTasks, runAsSystem } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import type { KnotriService, KnotriServiceOptions } from "./service.js";
import { IN_FLIGHT } from "./task-states.js";

/**
 * The restart pass. Before this existed, a task a restart caught mid-flight only moved again when
 * somebody happened to open it, so a run that finished overnight stayed "dispatched" until morning.
 *
 * The pass runs under an explicit system context because it has no request: it reads every Space's
 * unfinished tasks in one query, then hands each row back to the service scoped by that row's own
 * `spaceId`. That is why `listResumableTasks` is the only store function allowed to read across
 * tenancy, and why nothing on a request path calls it.
 */

export type KnotriRecoveryReport = {
  /** Unfinished tasks this pass found, up to its limit. */
  found: number;
  /** Tasks still in flight afterwards: this process, or another replica, is polling them. */
  resumed: number;
  /** Tasks left for a person: no owner, unreadable rows, or another replica already on it. */
  skipped: number;
};

export type KnotriRecoveryOptions = {
  prisma: KnotriServiceOptions["prisma"];
  service: KnotriService;
  /** How many tasks one pass picks up. A backlog larger than this is covered by the next pass. */
  limit?: number;
};

/** How a task was left: still running, already decided, or skipped for a named reason. */
type ResumeOutcome = "resumed" | "settled" | "skipped";

export async function resumeInterruptedTasks(
  options: KnotriRecoveryOptions,
): Promise<KnotriRecoveryReport> {
  const { prisma, service, limit = 100 } = options;

  return runAsSystem("knotri: resume tasks a restart interrupted", async () => {
    const tasks = await listResumableTasks(prisma, { states: IN_FLIGHT, limit });
    let resumed = 0;
    let skipped = 0;

    for (const task of tasks) {
      const outcome = await resumeOne(task);
      if (outcome === "resumed") resumed += 1;
      else if (outcome === "skipped") skipped += 1;
    }

    return { found: tasks.length, resumed, skipped };
  });

  async function resumeOne(task: {
    id: string;
    spaceId: string;
    userId: string | null;
  }): Promise<ResumeOutcome> {
    // Every service call is scoped by an actor, and the actor is a member of the Space. A task
    // without one cannot be read back without inventing a user, so it is left for the person who
    // opens it — the read path still resumes it there.
    const userId = task.userId;
    if (!userId) return "skipped";

    // One unreadable task must not stop the pass: it is logged and counted, and the next one goes
    // ahead. A task whose rows were edited will fail the same way every pass, which is the point —
    // the count is what an operator sees, not a silent retry loop.
    const result = await bestEffort(
      `knotri: resume ${task.id} after a restart`,
      service.resume({ userId, spaceId: task.spaceId }, { taskId: task.id }),
    );
    if (!result) return "skipped";
    return IN_FLIGHT.includes(result.state) ? "resumed" : "settled";
  }
}
