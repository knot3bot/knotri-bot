import type { KnotriPolicyImpactTask } from "@rakazo/contracts";
import { KnotriTaskState } from "@rakazo/contracts";
import type { KnotriClient } from "@rakazo/db";
import type { PolicyPack } from "@rakazo/knotri";
import { EffectiveCovenantSchema, policyImpactOf, SemblanceGraphSchema } from "@rakazo/knotri";

/**
 * Reads the tasks that are still moving and asks the candidate floor what it would do to them.
 *
 * Two batches, not two queries per task: a Space with two hundred running tasks should not make
 * four hundred round trips to answer one preview. The rows are read in the Space's own context, so
 * a preview cannot look into another tenant's work.
 *
 * A task whose frozen covenant cannot be read is reported rather than skipped. It is exactly the
 * kind of task a stricter floor would hurt, and silence about it would look like "nothing changes".
 */
const RUNNING_STATES = [
  "drafted",
  "planned",
  "blocked",
  "dispatched",
  "executing",
  "awaiting_human",
  "verifying",
] as const;

export type PolicyImpactRead = {
  /** Tasks in a running state this preview looked at. */
  running: number;
  tasks: KnotriPolicyImpactTask[];
};

export function createPolicyImpact(options: { prisma: KnotriClient; limit?: number }) {
  const { prisma } = options;
  const limit = options.limit ?? 200;

  return async function impact(spaceId: string, policy: PolicyPack): Promise<PolicyImpactRead> {
    const rows = await prisma.knotriTask.findMany({
      where: { spaceId, state: { in: [...RUNNING_STATES] } },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: { id: true, objective: true, state: true, covenantId: true },
    });
    if (rows.length === 0) return { running: 0, tasks: [] };

    const [covenants, graphs] = await Promise.all([
      prisma.knotriCovenant.findMany({
        where: { id: { in: [...new Set(rows.map((row) => row.covenantId))] } },
        select: { id: true, body: true },
      }),
      prisma.knotriGraph.findMany({
        where: { taskId: { in: rows.map((row) => row.id) } },
        orderBy: [{ taskId: "asc" }, { revision: "desc" }],
        select: { taskId: true, body: true },
      }),
    ]);
    const covenantById = new Map(covenants.map((row) => [row.id, row.body]));
    // Sorted by revision descending, so the first row seen for a task is its current plan.
    const graphByTask = new Map<string, unknown>();
    for (const row of graphs)
      if (!graphByTask.has(row.taskId)) graphByTask.set(row.taskId, row.body);

    const tasks: KnotriPolicyImpactTask[] = [];
    for (const row of rows) {
      const state = KnotriTaskState.parse(row.state);
      const covenant = EffectiveCovenantSchema.safeParse(covenantById.get(row.covenantId));
      if (!covenant.success) {
        tasks.push({
          taskId: row.id,
          objective: row.objective,
          state,
          problems: ["covenant_unreadable"],
          rules: [],
          steps: [],
        });
        continue;
      }
      const graph = SemblanceGraphSchema.safeParse(graphByTask.get(row.id));
      if (!graph.success) continue;
      const [hit] = policyImpactOf(policy, [
        {
          taskId: row.id,
          objective: row.objective,
          covenant: covenant.data,
          steps: graph.data.steps.map((step) => ({
            id: step.id,
            action: step.action,
            target: step.target,
          })),
        },
      ]);
      if (!hit) continue;
      tasks.push({
        taskId: hit.taskId,
        objective: hit.objective,
        state,
        problems: hit.problems,
        rules: hit.rules,
        steps: hit.steps,
      });
    }

    return { running: rows.length, tasks };
  };
}
