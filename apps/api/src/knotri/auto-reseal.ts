import { KNOTRI_TERMINAL_STATES } from "@rakazo/contracts";
import type { KnotriClient, KnotriTransactionalClient } from "@rakazo/db";
import { runAsSystem } from "@rakazo/db";
import { PolicyPackSchema } from "@rakazo/knotri";
import { bestEffort } from "@rakazo/logging";
import { KnotriConflictError } from "./errors.js";
import type { createPolicies } from "./policies.js";
import type { createKnotriReceipts } from "./receipts.js";

/**
 * Sealing again, without being asked.
 *
 * A parent often finishes before the task it delegated: the delegate is still working when the
 * parent's verdict lands, so the parent's receipt names it as pending and cannot vouch for work
 * that did not exist yet. When the delegate does land, the receipt is out of date, and until
 * somebody opens the receipt screen and presses "seal again" the parent's document keeps telling
 * the truth about a moment that has passed.
 *
 * Doing it automatically is a decision, not a cleanup: it writes a new signed document. That is why
 * it only happens where the Space's policy says it may (`autoReseal`), and why the new seal still
 * names the one it replaces. The old document is never touched.
 */
export function createAutoReseal(options: {
  prisma: KnotriTransactionalClient;
  receipts: ReturnType<typeof createKnotriReceipts>;
  policies: ReturnType<typeof createPolicies>;
}) {
  const { prisma, receipts, policies } = options;

  return async function reseal(input: {
    spaceId: string;
    limit?: number;
  }): Promise<{ considered: number; resealed: number }> {
    const pack = await policies.inForce(input.spaceId);
    if (!pack?.autoReseal) return { considered: 0, resealed: 0 };

    const tasks = await prisma.knotriTask.findMany({
      where: {
        spaceId: input.spaceId,
        state: { in: [...KNOTRI_TERMINAL_STATES] },
        userId: { not: null },
      },
      orderBy: { updatedAt: "desc" },
      take: input.limit ?? 20,
      select: { id: true, userId: true },
    });

    let resealed = 0;
    for (const task of tasks) {
      if (!task.userId) continue;
      const history = await bestEffort(
        `knotri: read seal history for ${task.id}`,
        receipts.history(input.spaceId, task.id),
      );
      if (!history || history.seals.length === 0) continue;
      // `finishedSince` is the only reason to seal again: a delegate that was pending at the last
      // seal and has a receipt now. Without it a re-seal would write a document identical in
      // substance, which is churn, not evidence.
      if (history.finishedSince.length === 0) continue;
      try {
        await receipts.reseal(
          { userId: task.userId, spaceId: input.spaceId },
          { taskId: task.id, reason: "auto: delegated tasks finished after the seal" },
        );
        resealed += 1;
      } catch (error) {
        // Two replicas can reach the same task in one pass. The loser's refusal means the seal it
        // wanted already exists, which is the outcome it asked for. Anything else is a real error.
        if (!(error instanceof KnotriConflictError)) throw error;
      }
    }
    return { considered: tasks.length, resealed };
  };
}

/**
 * The cross-Space half: which Spaces asked for automatic re-sealing, then one pass for each.
 *
 * Only Spaces with an active policy row are candidates, so a deployment that never published a
 * policy pays one indexed read and nothing else. Runs under the system context because it has no
 * request; every write is still scoped by the Space that owns the task.
 */
export async function resealFinishedDelegations(options: {
  prisma: KnotriClient;
  service: {
    resealFinished(input: { spaceId: string; limit?: number }): Promise<{ resealed: number }>;
  };
  limit?: number;
}): Promise<{ spaces: number; resealed: number }> {
  return runAsSystem("knotri: reseal finished delegations", async () => {
    const rows = await options.prisma.knotriCovenant.findMany({
      where: { scope: "org", status: "active", name: "space-policy" },
      select: { spaceId: true, body: true },
    });
    let resealed = 0;
    let spaces = 0;
    for (const row of rows) {
      const parsed = PolicyPackSchema.safeParse(row.body);
      if (!parsed.success || !parsed.data.autoReseal) continue;
      spaces += 1;
      const result = await options.service.resealFinished({
        spaceId: row.spaceId,
        limit: options.limit ?? 5,
      });
      resealed += result.resealed;
    }
    return { spaces, resealed };
  });
}

export type AutoReseal = ReturnType<typeof createAutoReseal>;
