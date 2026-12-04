import * as z from "zod";
import { Id, RiskClassSchema, riskExceeds } from "../primitives.js";
import type { EffectiveCovenant } from "./schema.js";

/**
 * One thing an executor is about to do, described in the kernel's vocabulary rather than any
 * particular product's tool names. `kinds` carries every label the action answers to, so a rule
 * can name `purchase` and still match a tool called `request_purchase`.
 *
 * `description` is for people reading the decision later. It never takes part in matching: a
 * forbidden rule must not be defeated by wording.
 */
export const GateActionSchema = z.object({
  kinds: z.array(z.string().min(1)).min(1),
  target: z.string().min(1).optional(),
  stepId: Id.optional(),
  risk: RiskClassSchema.default("low"),
  description: z.string().min(1).optional(),
});
export type GateAction = z.infer<typeof GateActionSchema>;
/** What a caller may pass: `risk` is optional and defaults to low. */
export type GateActionInput = z.input<typeof GateActionSchema>;

export const GateDecisionSchema = z.enum(["allow", "ask", "deny"]);
export type GateDecision = z.infer<typeof GateDecisionSchema>;

export const GateVerdictSchema = z.object({
  decision: GateDecisionSchema,
  /** Stable reason codes, safe to show and to count. */
  reasons: z.array(z.string().min(1)),
  /** Forbidden rules that matched, by id. A person cannot approve past these. */
  matchedRules: z.array(z.string().min(1)),
  /** Which input decided it: the covenant's red lines, its risk policy, or a human approval. */
  source: z.enum(["covenant", "risk_policy", "approval", "default"]),
});
export type GateVerdict = z.infer<typeof GateVerdictSchema>;

const STRICTNESS: Record<GateDecision, number> = { allow: 0, ask: 1, deny: 2 };

/** The stricter of two decisions. Used to merge a covenant gate with an upstream approval plan. */
export function stricter(left: GateDecision, right: GateDecision): GateDecision {
  return STRICTNESS[left] >= STRICTNESS[right] ? left : right;
}

function targetMatches(target: string | undefined, fragment: string): boolean {
  if (!target) return false;
  return target.toLowerCase().includes(fragment.toLowerCase());
}

/**
 * Does this red line name this action? Exported so the impact preview answers the same question as
 * the gate that will actually refuse the step: two matchers would drift, and a preview that says
 * "nothing changes" while the gate denies is worse than no preview.
 *
 * A rule with neither kinds nor targets matches nothing on purpose. An empty rule that denied every
 * action would make a typo into a total outage.
 */
export function actionMatchesRule(
  rule: { actionKinds: readonly string[]; targets: readonly string[] },
  action: { kinds: readonly string[]; target?: string | undefined },
): boolean {
  if (rule.actionKinds.length === 0 && rule.targets.length === 0) return false;
  const kindHit = rule.actionKinds.some((kind) => action.kinds.includes(kind));
  const targetHit = rule.targets.some((fragment) => targetMatches(action.target, fragment));
  return kindHit || targetHit;
}

/**
 * The covenant gate. It answers one question before (and during) execution: may this action
 * happen under the frozen covenant?
 *
 * The ordering is the whole point:
 *
 * 1. A forbidden match denies — and `approved` is never consulted on that path. A person may
 *    approve an unexpected action; nobody approves a red line, because a red line that can be
 *    clicked through is decoration.
 * 2. A risky action asks, and an approval can lift an `ask` to `allow` for that one action.
 * 3. Everything else is allowed only when the covenant itself allows automatic execution.
 */
export function decideGate(input: {
  covenant: EffectiveCovenant;
  action: GateActionInput;
  /** True when a person already approved this exact action. It can lift `ask`, never `deny`. */
  approved?: boolean;
}): GateVerdict {
  const action = GateActionSchema.parse(input.action);
  const { covenant } = input;

  const matched = covenant.forbidden.filter((rule) =>
    actionMatchesRule(rule, { kinds: action.kinds, target: action.target }),
  );
  if (matched.length > 0) {
    return {
      decision: "deny",
      reasons: matched.map((rule) => `covenant_forbidden:${rule.id}`),
      matchedRules: matched.map((rule) => rule.id),
      source: "covenant",
    };
  }

  const triggered = covenant.approval.riskTriggers.filter((trigger) =>
    action.kinds.includes(trigger),
  );
  // `riskClass` is the ceiling that may run unattended; anything above it needs a person.
  const riskThresholdMet = riskExceeds(action.risk, covenant.approval.riskClass);
  const needsPerson = triggered.length > 0 || riskThresholdMet;

  if (needsPerson) {
    if (input.approved) {
      return {
        decision: "allow",
        reasons: ["approved_by_human"],
        matchedRules: [],
        source: "approval",
      };
    }
    return {
      decision: "ask",
      reasons: [
        ...triggered.map((trigger) => `risk_trigger:${trigger}`),
        ...(riskThresholdMet ? [`risk_above:${covenant.approval.riskClass}`] : []),
      ],
      matchedRules: [],
      source: "risk_policy",
    };
  }

  if (!covenant.approval.autoApprove) {
    if (input.approved) {
      return {
        decision: "allow",
        reasons: ["approved_by_human"],
        matchedRules: [],
        source: "approval",
      };
    }
    return {
      decision: "ask",
      reasons: ["manual_approval_required"],
      matchedRules: [],
      source: "covenant",
    };
  }

  return { decision: "allow", reasons: ["covenant_allows"], matchedRules: [], source: "default" };
}

/**
 * Applies a gate verdict on top of a decision another layer already reached (an approval rule,
 * an approval mode). It can only tighten: an upstream `allow` becomes `ask` or `deny`, never the
 * reverse. This is what keeps a space's "always allow" rule from widening a task covenant.
 */
export function applyGate(upstream: GateDecision, gate: GateVerdict): GateDecision {
  return stricter(upstream, gate.decision);
}

/** Convenience for callers that only need the boolean form of the red-line check. */
export function isForbidden(
  covenant: EffectiveCovenant,
  action: GateActionInput,
): { forbidden: boolean; rules: string[] } {
  const verdict = decideGate({ covenant, action });
  return { forbidden: verdict.decision === "deny", rules: verdict.matchedRules };
}
