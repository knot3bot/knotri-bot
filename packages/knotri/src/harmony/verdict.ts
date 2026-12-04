import * as z from "zod";
import type { EffectiveCovenant } from "../covenant/schema.js";
import type { EvidenceBundle, EvidenceExpectation } from "../evidence/schema.js";
import type { SemblanceSubgraph } from "../semblance/schema.js";
import { checkCovenant, checkObject, checkSemblance } from "./checks.js";
import type { CheckResult, IntentJudge, Severity } from "./result.js";

export const VerdictKindSchema = z.enum(["harmonized", "repaired", "dissonant"]);
export type VerdictKind = z.infer<typeof VerdictKindSchema>;

/**
 * A repair is a narrow, auditable edit to the plan. Free-form rewriting is deliberately excluded:
 * a silently rewritten plan hides a covenant drift instead of surfacing it.
 */
export const PlanRepairSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("annotate_step"),
    stepId: z.string().min(1),
    note: z.string().min(1),
  }),
  z.object({
    kind: z.literal("mark_step_skipped"),
    stepId: z.string().min(1),
    reason: z.string().min(1),
  }),
  z.object({
    kind: z.literal("insert_review_step"),
    afterStepId: z.string().min(1).nullable(),
    note: z.string().min(1),
  }),
]);
export type PlanRepair = z.infer<typeof PlanRepairSchema>;

export const DissonanceReportSchema = z.object({
  /** True when the task must stop: a person has to change the plan or the covenant. */
  blocking: z.boolean(),
  summary: z.string().min(1),
  dimensions: z.object({
    object: z.enum(["none", "drift", "fail"]),
    semblance: z.enum(["none", "drift", "fail"]),
    covenant: z.enum(["none", "drift", "fail"]),
  }),
  reasons: z.array(z.string().min(1)),
});
export type DissonanceReport = z.infer<typeof DissonanceReportSchema>;

export const HarmonyVerdictSchema = z.object({
  traceId: z.string().min(1),
  verdict: VerdictKindSchema,
  object: z.object({
    dimension: z.literal("object"),
    ok: z.boolean(),
    severity: z.enum(["none", "drift", "fail"]),
    reasons: z.array(z.string()),
  }),
  semblance: z.object({
    dimension: z.literal("semblance"),
    ok: z.boolean(),
    severity: z.enum(["none", "drift", "fail"]),
    reasons: z.array(z.string()),
  }),
  covenant: z.object({
    dimension: z.literal("covenant"),
    ok: z.boolean(),
    severity: z.enum(["none", "drift", "fail"]),
    reasons: z.array(z.string()),
  }),
  repairs: z.array(PlanRepairSchema),
  dissonance: DissonanceReportSchema.optional(),
  decidedAt: z.string().min(1),
});
export type HarmonyVerdict = z.infer<typeof HarmonyVerdictSchema>;

/**
 * The judgment matrix, in one place. Only three inputs, so every branch is testable:
 * any `fail` blocks; covenant drift needs a person; plan drift alone is repairable.
 */
export function decideVerdict(
  object: CheckResult,
  semblance: CheckResult,
  covenant: CheckResult,
): VerdictKind {
  const severities = [object.severity, semblance.severity, covenant.severity] as Severity[];
  if (severities.includes("fail")) return "dissonant";
  if (covenant.severity === "drift") return "dissonant";
  if (semblance.severity === "drift") return "repaired";
  return "harmonized";
}

export type HarmonizeInput = {
  bundle: EvidenceBundle;
  expectation: EvidenceExpectation;
  covenant: EffectiveCovenant;
  subgraph: SemblanceSubgraph;
  judge: IntentJudge;
  approvals?: readonly { decision: string }[];
  /** Actions the gate refused or never approved, found in the evidence rather than the plan. */
  gateFailures?: readonly string[];
  decidedAt: string;
};

export async function harmonize(input: HarmonizeInput): Promise<HarmonyVerdict> {
  const object = checkObject(input.bundle, input.expectation);
  // Short-circuit: evidence that is not about this dispatch cannot say anything about the plan.
  const semblance =
    object.severity === "fail"
      ? ({
          dimension: "semblance",
          ok: false,
          severity: "drift",
          reasons: ["skipped:object_failed"],
        } as CheckResult)
      : checkSemblance(input.bundle, input.subgraph);
  const covenantChecked =
    object.severity === "fail"
      ? ({
          dimension: "covenant",
          ok: false,
          severity: "drift",
          reasons: ["skipped:object_failed"],
        } as CheckResult)
      : await checkCovenant(input.bundle, input.covenant, {
          judge: input.judge,
          approvals: input.approvals,
        });

  // A forbidden or unapproved action in the log is a covenant failure, not a note: the executor
  // did something the frozen contract did not permit, whatever it reported about the result.
  const gateFailures = input.gateFailures ?? [];
  const covenant: CheckResult =
    gateFailures.length > 0
      ? {
          ...covenantChecked,
          ok: false,
          severity: "fail",
          reasons: [...new Set([...covenantChecked.reasons, ...gateFailures])],
        }
      : covenantChecked;

  const repairs = buildRepairs(input.bundle, semblance);
  const verdict = decideVerdict(object, semblance, covenant);

  return {
    traceId: input.bundle.traceId,
    verdict,
    object: { ...object, dimension: "object" },
    semblance: { ...semblance, dimension: "semblance" },
    covenant: { ...covenant, dimension: "covenant" },
    repairs: verdict === "repaired" ? repairs : [],
    ...(verdict === "dissonant"
      ? { dissonance: buildDissonance(object, semblance, covenant) }
      : {}),
    decidedAt: input.decidedAt,
  };
}

function buildRepairs(bundle: EvidenceBundle, semblance: CheckResult): PlanRepair[] {
  if (semblance.severity !== "drift") return [];
  const last = [...bundle.artifact.actionLog].reverse().find((record) => record.stepId);
  return [
    {
      kind: "insert_review_step",
      afterStepId: last?.stepId ?? null,
      note: "Execution drifted from the plan. Review the extra actions before continuing.",
    },
  ];
}

function buildDissonance(
  object: CheckResult,
  semblance: CheckResult,
  covenant: CheckResult,
): DissonanceReport {
  const reasons = [...object.reasons, ...semblance.reasons, ...covenant.reasons];
  const blocking = [object.severity, semblance.severity, covenant.severity].includes("fail");
  const failed = [
    object.severity === "fail" ? "物" : null,
    semblance.severity === "fail" ? "象" : null,
    covenant.severity === "fail" ? "义" : null,
  ].filter((item): item is string => item !== null);
  const drifted = [
    covenant.severity === "drift" ? "义" : null,
    semblance.severity === "drift" && !blocking ? "象" : null,
  ].filter((item): item is string => item !== null);

  const summary = blocking
    ? `${failed.join("、")}校验失败，任务已暂停`
    : `${drifted.join("、")}存在偏离，需要人工确认`;

  return {
    blocking,
    summary,
    dimensions: {
      object: object.severity,
      semblance: semblance.severity,
      covenant: covenant.severity,
    },
    reasons,
  };
}
