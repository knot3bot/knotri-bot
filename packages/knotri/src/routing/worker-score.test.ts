import { describe, expect, it } from "vitest";
import type { WorkerOutcomeStats } from "./worker-score.js";
import {
  COLD_START_SCORE,
  DEFAULT_COST_TARGET_MICROS,
  DEFAULT_LATENCY_TARGET_MS,
  holdTable,
  MANUAL_HOLD_REASON,
  scoreTable,
  scoreWorker,
} from "./worker-score.js";

function stats(overrides: Partial<WorkerOutcomeStats> = {}): WorkerOutcomeStats {
  return {
    nodeId: "worker-1",
    judged: 0,
    harmonized: 0,
    repaired: 0,
    dissonant: 0,
    ended: 0,
    covenantViolations: 0,
    consecutiveCovenantViolations: 0,
    latencyMs: null,
    costMicros: 0,
    ...overrides,
  };
}

/** Ten runs, all judged, all harmonious, fast and cheap: the best a worker can look. */
const CLEAN = stats({
  judged: 10,
  harmonized: 10,
  ended: 10,
  latencyMs: 5_000,
  costMicros: 10_000,
});

describe("worker score", () => {
  it("treats a worker nobody has watched as average, not as good or bad", () => {
    const score = scoreWorker(stats());

    expect(score.score).toBe(COLD_START_SCORE);
    expect(score.samples).toBe(0);
    expect(score.breakdown.harmonizedRate).toBe(COLD_START_SCORE);
    expect(score.quarantined).toBe(false);
  });

  it("scores a clean record near the top, with each dimension visible", () => {
    const score = scoreWorker(CLEAN);

    // 0.35 + 0.25 + 0.20 + 0.10*(12/13) + 0.10*(50/51)
    expect(score.score).toBe(0.9903);
    expect(score.samples).toBe(10);
    expect(score.breakdown).toEqual({
      harmonizedRate: 1,
      unauthorizedRate: 0,
      evidenceCompleteness: 1,
      latencyScore: 0.9231,
      costScore: 0.9804,
    });
  });

  it("ranks a worker that keeps missing the goal below one that keeps hitting it", () => {
    const misses = scoreWorker(
      stats({ judged: 10, dissonant: 10, ended: 10, latencyMs: 60_000, costMicros: 500_000 }),
    );

    expect(misses.score).toBeLessThan(scoreWorker(CLEAN).score);
    expect(misses.breakdown.harmonizedRate).toBe(0);
  });

  it("counts crossing a red line as worse than merely failing", () => {
    const failing = scoreWorker(stats({ judged: 10, dissonant: 10, ended: 10 }));
    const violating = scoreWorker(
      stats({ judged: 10, dissonant: 10, ended: 10, covenantViolations: 5 }),
    );

    expect(violating.score).toBeLessThan(failing.score);
    expect(violating.breakdown.unauthorizedRate).toBe(0.5);
  });

  it("counts runs that ended without a verdict against the evidence score", () => {
    const half = scoreWorker(
      stats({ judged: 5, harmonized: 5, ended: 10, latencyMs: 1, costMicros: 0 }),
    );

    expect(half.breakdown.evidenceCompleteness).toBe(0.5);
  });

  it("quarantines after three covenant violations in a row, and only after three", () => {
    const twice = scoreWorker(stats({ judged: 2, dissonant: 2, consecutiveCovenantViolations: 2 }));
    const thrice = scoreWorker(
      stats({ judged: 3, dissonant: 3, consecutiveCovenantViolations: 3 }),
    );

    expect(twice.quarantined).toBe(false);
    expect(thrice.quarantined).toBe(true);
    expect(thrice.quarantineReason).toBe("covenant_violations");
  });

  it("reads latency and cost against their targets, and 0.5 at the target itself", () => {
    const atTarget = scoreWorker(
      stats({
        judged: 1,
        harmonized: 1,
        ended: 1,
        latencyMs: DEFAULT_LATENCY_TARGET_MS,
        costMicros: DEFAULT_COST_TARGET_MICROS,
      }),
    );

    expect(atTarget.breakdown.latencyScore).toBe(0.5);
    expect(atTarget.breakdown.costScore).toBe(0.5);
  });

  it("lets a deployment move the targets without touching the weights", () => {
    const fastTarget = scoreWorker(
      stats({ judged: 1, harmonized: 1, ended: 1, latencyMs: 1_000 }),
      { latencyTargetMs: 1_000 },
    );

    expect(fastTarget.breakdown.latencyScore).toBe(0.5);
  });

  it("keeps the score inside 0..1 even when the counts do not add up", () => {
    const impossible = scoreWorker(
      stats({
        judged: 2,
        harmonized: 50,
        ended: 1,
        covenantViolations: 9,
        latencyMs: -5,
        costMicros: -100,
      }),
    );

    expect(impossible.score).toBeGreaterThanOrEqual(0);
    expect(impossible.score).toBeLessThanOrEqual(1);
  });

  it("indexes a batch by node id", () => {
    const table = scoreTable([
      stats({ nodeId: "a", judged: 1, harmonized: 1, ended: 1 }),
      stats({ nodeId: "b" }),
    ]);

    expect(Object.keys(table).sort()).toEqual(["a", "b"]);
    expect(table.b?.samples).toBe(0);
  });
});

describe("a stop a person ordered", () => {
  it("takes the worker out of rotation without touching the number", () => {
    const table = scoreTable([stats({ nodeId: "steady", judged: 10, harmonized: 9, ended: 10 })]);
    const held = holdTable(table, new Set(["steady"]));

    expect(held.steady?.quarantined).toBe(true);
    expect(held.steady?.quarantineReason).toBe(MANUAL_HOLD_REASON);
    // The record is not rewritten by a decision: the score, its samples and its parts stay.
    expect(held.steady?.score).toBe(table.steady?.score);
    expect(held.steady?.samples).toBe(table.steady?.samples);
    expect(held.steady?.breakdown).toEqual(table.steady?.breakdown);
  });

  it("keeps the measured reason when the record had already quarantined it", () => {
    const table = scoreTable([
      stats({
        nodeId: "burned",
        judged: 4,
        covenantViolations: 3,
        consecutiveCovenantViolations: 3,
      }),
    ]);
    const held = holdTable(table, new Set(["burned"]));

    expect(held.burned?.quarantineReason).toBe("covenant_violations");
  });

  it("does not invent an entry for a worker nobody scored", () => {
    const table = scoreTable([stats({ nodeId: "a" })]);
    const held = holdTable(table, new Set(["a", "ghost"]));

    expect(Object.keys(held).sort()).toEqual(["a"]);
  });

  it("is a no-op when nothing is held", () => {
    const table = scoreTable([stats({ nodeId: "a" })]);
    expect(holdTable(table, new Set())).toBe(table);
  });
});
