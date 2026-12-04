import type { KnotriStats, KnotriTaskState } from "@rakazo/contracts";
import type { KnotriClient } from "@rakazo/db";

/**
 * Board metrics for one Space. Counts and reason codes only; no task text leaves this call, so the
 * numbers can be shown on a shared screen without leaking what anybody asked for.
 */

const IN_FLIGHT: KnotriTaskState[] = [
  "drafted",
  "planned",
  "blocked",
  "dispatched",
  "executing",
  "awaiting_human",
  "verifying",
  "repaired",
];

/** How many recent verdicts are mined for reason codes. Older ones only move the totals. */
const RECENT_VERDICTS = 200;

export async function readTaskStats(prisma: KnotriClient, spaceId: string): Promise<KnotriStats> {
  const where = { spaceId };
  const inSpace = { task: { spaceId } };

  const [
    total,
    harmonized,
    dissonant,
    repaired,
    inFlight,
    verdictTotals,
    receiptsIssued,
    receiptsSigned,
    approvalsPending,
    recent,
  ] = await Promise.all([
    prisma.knotriTask.count({ where }),
    prisma.knotriTask.count({ where: { ...where, state: "harmonized" } }),
    prisma.knotriTask.count({ where: { ...where, state: "dissonant" } }),
    prisma.knotriTask.count({ where: { ...where, state: "repaired" } }),
    prisma.knotriTask.count({ where: { ...where, state: { in: IN_FLIGHT } } }),
    prisma.knotriVerdict.groupBy({
      by: ["verdict"],
      where: inSpace,
      _count: { _all: true },
    }),
    prisma.knotriReceipt.count({ where: inSpace }),
    prisma.knotriReceipt.count({ where: { ...inSpace, signature: { not: null } } }),
    prisma.knotriApproval.count({ where: { ...inSpace, state: "pending" } }),
    prisma.knotriVerdict.findMany({
      where: inSpace,
      orderBy: { decidedAt: "desc" },
      take: RECENT_VERDICTS,
      select: { verdict: true, object: true, semblance: true, covenant: true },
    }),
  ]);

  const byVerdict = new Map(verdictTotals.map((row) => [row.verdict, row._count._all]));
  const verdictTotal = verdictTotals.reduce((sum, row) => sum + row._count._all, 0);

  const reasonCounts = new Map<string, number>();
  for (const verdict of recent) {
    for (const dimension of [verdict.object, verdict.semblance, verdict.covenant]) {
      const reasons = (dimension as { reasons?: unknown } | null)?.reasons;
      if (!Array.isArray(reasons)) continue;
      for (const reason of reasons) {
        // `skipped:` reasons say a check did not run, which is not a finding.
        if (typeof reason !== "string" || reason.startsWith("skipped:")) continue;
        reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
      }
    }
  }
  const topReasons = [...reasonCounts.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((left, right) => right.count - left.count || (left.reason < right.reason ? -1 : 1))
    .slice(0, 5);

  const harmonizedVerdicts = byVerdict.get("harmonized") ?? 0;
  const dissonantVerdicts = byVerdict.get("dissonant") ?? 0;
  const decided = harmonizedVerdicts + dissonantVerdicts;

  return {
    tasks: { total, harmonized, dissonant, repaired, inFlight },
    verdicts: {
      total: verdictTotal,
      harmonized: harmonizedVerdicts,
      dissonant: dissonantVerdicts,
      repaired: byVerdict.get("repaired") ?? 0,
    },
    receipts: { issued: receiptsIssued, signed: receiptsSigned },
    approvals: { pending: approvalsPending },
    topReasons,
    // A board with nothing decided has no rate. Zero would read as "everything failed".
    harmonyRate: decided === 0 ? null : harmonizedVerdicts / decided,
  };
}
