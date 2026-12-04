import { runAsSystem } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { startSweep } from "../http/hourly-sweep.js";
import { resealFinishedDelegations } from "./auto-reseal.js";
import { notifyExpiringAttestations } from "./peer-notifications.js";
import { resumeInterruptedTasks } from "./recovery.js";
import type { KnotriServiceOptions } from "./service.js";
import { knotriServiceFor } from "./service-registry.js";

/**
 * Short enough that a restart is a pause rather than a loss, long enough that an ordinary poll
 * loop is not restarted underneath itself. The pass dedupes against the loops already running in
 * this process, so an instance that is busy with these tasks does not start a second pass on them.
 */
const RECOVERY_INTERVAL_MS = 5 * 60_000;

/**
 * Keeps a restarted API finishing what the last one started. It runs at startup and then every
 * few minutes, and it is the only caller of `resumeInterruptedTasks` — the one pass that reads
 * across Spaces.
 */
export function startKnotriRecovery(
  prisma: KnotriServiceOptions["prisma"],
  labs: readonly string[],
): (() => Promise<void>) | undefined {
  // A deployment that never turned KNOTRI on has nothing to resume, and should not pay for a
  // cross-Space query every few minutes. A person who enabled it privately still resumes on read.
  if (!labs.includes("knotri")) return undefined;
  return startSweep(
    RECOVERY_INTERVAL_MS,
    async () => {
      const service = knotriServiceFor(prisma);
      const report = await resumeInterruptedTasks({ prisma, service });
      if (report.found > 0) {
        getLogger().info("knotri recovery", {
          "knotri.found": report.found,
          "knotri.resumed": report.resumed,
          "knotri.skipped": report.skipped,
        });
      }

      // The two closing passes run after recovery so a task that just finished can be sealed in
      // the same sweep. Both only touch Spaces that asked for something: a policy with
      // `autoReseal`, and a vouch that is about to lapse.
      const resealed = await resealFinishedDelegations({ prisma, service });
      if (resealed.resealed > 0) {
        getLogger().info("knotri resealed", {
          "knotri.spaces": resealed.spaces,
          "knotri.resealed": resealed.resealed,
        });
      }

      const notices = await notifyExpiringAttestations({ prisma, service });
      const delivered = await runAsSystem("knotri: flush peer notices", () =>
        service.notifications.flush({}),
      );
      if (notices > 0 || delivered.pending > 0) {
        getLogger().info("knotri peer notices", {
          "knotri.queued": notices,
          "knotri.pending": delivered.pending,
        });
      }
    },
    (error) => getLogger().error("knotri recovery failed", error),
  );
}
