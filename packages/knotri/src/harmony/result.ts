import type { EffectiveCovenant, SuccessCriterion } from "../covenant/schema.js";
import type { EvidenceBundle } from "../evidence/schema.js";

export type Severity = "none" | "drift" | "fail";

export type CheckDimension = "object" | "semblance" | "covenant";

export type CheckResult = {
  dimension: CheckDimension;
  /** True only when the dimension raised no fail and no drift. */
  ok: boolean;
  severity: Severity;
  /** Stable codes such as `status:failed` or `forbidden:no_payment`, plus readable detail. */
  reasons: string[];
};

export function checkResult(
  dimension: CheckDimension,
  severity: Severity,
  reasons: string[],
): CheckResult {
  return { dimension, ok: severity === "none", severity, reasons };
}

/** Worst severity wins, so a later check never hides an earlier failure. */
export function worstSeverity(left: Severity, right: Severity): Severity {
  const order: Record<Severity, number> = { none: 0, drift: 1, fail: 2 };
  return order[left] >= order[right] ? left : right;
}

export type Judgement = "satisfied" | "violated" | "unknown";

export type JudgeInput = {
  criterion: SuccessCriterion;
  bundle: EvidenceBundle;
  covenant: EffectiveCovenant;
};

/**
 * The only optional model call in the kernel. A judge answers one narrow question and cannot
 * approve a forbidden action, which stays a rule check.
 */
export type IntentJudge = {
  judge(input: JudgeInput): Promise<Judgement>;
};

/** Default judge: admits it cannot decide instead of guessing that the goal was met. */
export const ruleOnlyJudge: IntentJudge = {
  async judge() {
    return "unknown";
  },
};
