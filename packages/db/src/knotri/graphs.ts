import type { KnotriGraph } from "@rakazo/contracts";
import type { KnotriClient } from "./store.js";
import { toGraph } from "./store.js";

/**
 * Every revision of one task's plan, oldest first.
 *
 * The newest revisions are the ones worth having: a plan that was rewritten five times is read to
 * see how it got here, not how it started. Rows are therefore taken from the tail and flipped, so
 * the caller always gets the last `limit` revisions in reading order.
 */
export async function listGraphs(
  client: KnotriClient,
  input: { taskId: string; limit?: number },
): Promise<KnotriGraph[]> {
  const rows = await client.knotriGraph.findMany({
    where: { taskId: input.taskId },
    orderBy: { revision: "desc" },
    take: input.limit ?? 50,
  });
  return rows.reverse().map(toGraph);
}
