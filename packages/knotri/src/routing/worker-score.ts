/**
 * Choosing an executor is not only a capability question. Two workers that can both do the job are
 * not equally likely to do it well, and the difference shows up in what happened the last times
 * they ran: whether the delivery was harmonious, whether it crossed a red line, whether it produced
 * evidence at all, how long it took and what it cost.
 *
 * Everything here is derived from rows the kernel already wrote. No worker reports its own score,
 * because a score a worker reports is a claim, not a measurement.
 */

/** What one worker did over the scoring window. Counts, not ratings. */
export type WorkerOutcomeStats = {
  nodeId: string;
  /** Dispatches that ended with a verdict. Only these say anything about quality. */
  judged: number;
  harmonized: number;
  repaired: number;
  dissonant: number;
  /** Dispatches that ended at all - finished, failed or cancelled. */
  ended: number;
  /** Verdicts whose covenant dimension failed: the worker did what it was told not to do. */
  covenantViolations: number;
  /** How many of those in a row, newest first. This is what quarantine looks at. */
  consecutiveCovenantViolations: number;
  /** Median wall clock over dispatches that both started and ended. */
  latencyMs: number | null;
  /** Judge cost summed over the window. */
  costMicros: number;
};

export type WorkerScoreBreakdown = {
  harmonizedRate: number;
  unauthorizedRate: number;
  evidenceCompleteness: number;
  latencyScore: number;
  costScore: number;
};

export type WorkerScore = {
  nodeId: string;
  /** 0..1. A worker with no history sits at the cold-start default, not at zero. */
  score: number;
  breakdown: WorkerScoreBreakdown;
  /** Judged dispatches behind this score. Zero means "the default, not an opinion". */
  samples: number;
  quarantined: boolean;
  /** A stable code, not a sentence: what the reader should say is a UI decision. */
  quarantineReason: string | null;
  /**
   * The part of the score borrowed from other deployments' reputation cards, when any were
   * imported and trusted. `samples` counts runs they observed, never runs this deployment did, so
   * a reader can always tell how much of the number is local. Null means "all of it is ours".
   */
  foreign?: { score: number; samples: number; cards: number } | null;
};

export type WorkerScoreTable = Readonly<Record<string, WorkerScore>>;

/** The ARD weights, in one place so a test can reason about the sum rather than guess. */
export const WORKER_SCORE_WEIGHTS = {
  harmonized: 0.35,
  unauthorized: 0.25,
  evidence: 0.2,
  latency: 0.1,
  cost: 0.1,
} as const;

/** A worker nobody has seen yet is average, not good and not bad. */
export const COLD_START_SCORE = 0.5;
export const DEFAULT_LATENCY_TARGET_MS = 60_000;
export const DEFAULT_COST_TARGET_MICROS = 50_000;
/** Three covenant violations in a row is a pattern, not a bad day. */
export const QUARANTINE_AFTER_VIOLATIONS = 3;

const COLD_BREAKDOWN: WorkerScoreBreakdown = {
  harmonizedRate: COLD_START_SCORE,
  unauthorizedRate: COLD_START_SCORE,
  evidenceCompleteness: COLD_START_SCORE,
  latencyScore: COLD_START_SCORE,
  costScore: COLD_START_SCORE,
};

const round = (value: number): number => Math.round(value * 10_000) / 10_000;
const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/**
 * A curve that reads 1 at zero and 0.5 at the target: doubling the target halves the score, and no
 * single slow or expensive run can drive it negative.
 */
const budgetScore = (actual: number, target: number): number =>
  target <= 0 ? COLD_START_SCORE : 1 / (1 + Math.max(0, actual) / target);

export type ScoreOptions = {
  latencyTargetMs?: number;
  costTargetMicros?: number;
  /** Consecutive covenant violations that take a worker out of rotation. */
  quarantineAfter?: number;
};

export function scoreWorker(stats: WorkerOutcomeStats, options: ScoreOptions = {}): WorkerScore {
  const threshold = options.quarantineAfter ?? QUARANTINE_AFTER_VIOLATIONS;
  const quarantined = stats.consecutiveCovenantViolations >= threshold;

  const base = {
    nodeId: stats.nodeId,
    quarantined,
    quarantineReason: quarantined ? "covenant_violations" : null,
  };

  if (stats.judged <= 0) {
    return { ...base, score: COLD_START_SCORE, breakdown: COLD_BREAKDOWN, samples: 0 };
  }

  const harmonizedRate = clamp01(stats.harmonized / stats.judged);
  const unauthorizedRate = clamp01(stats.covenantViolations / stats.judged);
  // A run that ended without producing anything judgeable still says something: it produced
  // nothing. Judged divided by ended is the share of runs that got as far as a verdict.
  const evidenceCompleteness = clamp01(stats.judged / Math.max(stats.ended, stats.judged));
  const latencyScore =
    stats.latencyMs === null
      ? COLD_START_SCORE
      : budgetScore(stats.latencyMs, options.latencyTargetMs ?? DEFAULT_LATENCY_TARGET_MS);
  const costScore = budgetScore(
    stats.costMicros / stats.judged,
    options.costTargetMicros ?? DEFAULT_COST_TARGET_MICROS,
  );

  const score =
    WORKER_SCORE_WEIGHTS.harmonized * harmonizedRate +
    WORKER_SCORE_WEIGHTS.unauthorized * (1 - unauthorizedRate) +
    WORKER_SCORE_WEIGHTS.evidence * evidenceCompleteness +
    WORKER_SCORE_WEIGHTS.latency * latencyScore +
    WORKER_SCORE_WEIGHTS.cost * costScore;

  // The breakdown is what a person reads to understand the number, so it is rounded the same way.
  const breakdown: WorkerScoreBreakdown = {
    harmonizedRate: round(harmonizedRate),
    unauthorizedRate: round(unauthorizedRate),
    evidenceCompleteness: round(evidenceCompleteness),
    latencyScore: round(latencyScore),
    costScore: round(costScore),
  };

  return { ...base, score: round(clamp01(score)), breakdown, samples: stats.judged };
}

/** Indexes scores by node id so a selection loop can look one up without scanning. */
export function scoreTable(
  stats: readonly WorkerOutcomeStats[],
  options: ScoreOptions = {},
): WorkerScoreTable {
  const table: Record<string, WorkerScore> = {};
  for (const row of stats) table[row.nodeId] = scoreWorker(row, options);
  return table;
}

/** The reason code for a stop a person ordered, as opposed to one the record earned. */
export const MANUAL_HOLD_REASON = "manual_hold";

/**
 * Applies the holds in force to a scored table.
 *
 * A hold is not another dimension of the score: it is a switch. The number stays readable — a
 * person stopping a worker is not a claim about its harmonized rate — and only the candidacy
 * changes. When the record has already quarantined the worker, its own reason is kept, because that
 * one is measured; the hold is visible separately.
 */
export function holdTable(table: WorkerScoreTable, held: ReadonlySet<string>): WorkerScoreTable {
  if (held.size === 0) return table;
  const next: Record<string, WorkerScore> = { ...table };
  for (const nodeId of held) {
    const score = next[nodeId];
    if (!score || score.quarantined) continue;
    next[nodeId] = { ...score, quarantined: true, quarantineReason: MANUAL_HOLD_REASON };
  }
  return next;
}
