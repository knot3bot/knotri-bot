import * as z from "zod";
import { digestOf, Id, IsoDate, riskExceeds } from "../primitives.js";
import { subgraphFor } from "../semblance/graph.js";
import type { SemblanceGraph } from "../semblance/schema.js";
import { SemblanceGraphSchema, SemblanceSubgraphSchema } from "../semblance/schema.js";
import type { TrustedEnvelopeKey } from "./envelope-signature.js";
import { EnvelopeSignatureSchema, verifyEnvelopeSignature } from "./envelope-signature.js";
import type { EffectiveCovenant, ForbiddenRule, PersonalCovenant, TaskCovenant } from "./schema.js";
import {
  ApprovalPolicySchema,
  CovenantSnippetSchema,
  ForbiddenRuleSchema,
  toSnippet,
} from "./schema.js";

/**
 * A rule as the child's kernel enforces it. The `reason` is left behind: it explains a red line to
 * the person who wrote it, and a handoff only needs the boundary, not the argument behind it.
 */
export const EnforcedRuleSchema = ForbiddenRuleSchema.omit({ reason: true });
export type EnforcedRule = z.infer<typeof EnforcedRuleSchema>;

/**
 * What a parent hands to a child. It is deliberately a document, not a prompt: a child reads the
 * same boundaries the parent ran under, the part of the plan it may follow, and what it inherits.
 *
 * The digest covers every field, so a receiver can tell an edited envelope from the one that was
 * issued without trusting the channel it arrived through.
 */
export const CovenantEnvelopeSchema = z.object({
  version: z.literal("knotri.envelope/1"),
  envelopeId: Id,
  /** The Space both tasks belong to. A cross-Space handoff is refused, never merged. */
  spaceId: Id,
  parentTaskId: Id,
  /** The parent covenant the child was cut from. A receiver compares it with its own copy. */
  parentCovenantDigest: z.string().min(1),
  childObjective: z.string().min(1),
  /** What may cross the trust boundary: boundaries without the parent's reasoning. */
  covenant: CovenantSnippetSchema,
  /** The same red lines with their match sets, so the child can enforce them on its own. */
  enforcedForbidden: z.array(EnforcedRuleSchema),
  subgraph: SemblanceSubgraphSchema,
  /** Digests of evidence the child may cite as already established. Never the evidence itself. */
  inheritedEvidence: z.array(z.string().min(1)),
  constraints: z.object({
    forbidden: z.array(Id),
    approval: ApprovalPolicySchema,
  }),
  issuedAt: IsoDate,
  expiresAt: IsoDate,
  digest: z.string().min(1),
  /**
   * Who vouches for this document. Optional because an envelope can be cut by a process that holds
   * no key; a receiver that has trusted keys treats that as a refusal rather than a detail.
   */
  signature: EnvelopeSignatureSchema.nullable().optional(),
});
export type CovenantEnvelope = z.infer<typeof CovenantEnvelopeSchema>;

export type EnvelopeBuildInput = {
  envelopeId: string;
  spaceId: string;
  parentTaskId: string;
  parentCovenant: EffectiveCovenant;
  graph: SemblanceGraph;
  /** The steps the child takes over; closed over `requires` before it is written down. */
  stepIds: readonly string[];
  childObjective: string;
  ttlMs: number;
  now: string;
  inheritedEvidence?: string[];
};

/**
 * The body a digest is taken over: everything but the digest and the signature. Keeping the
 * signature out is what lets the same delegation be re-signed without becoming a different one,
 * and it stops a signature from certifying itself.
 */
function bodyOf(envelope: Omit<CovenantEnvelope, "digest">): Record<string, unknown> {
  const { signature: _signature, ...body } = envelope;
  return { ...body, digest: undefined };
}

export function envelopeDigest(envelope: Omit<CovenantEnvelope, "digest">): string {
  return digestOf(bodyOf(envelope));
}

/**
 * Cuts a child's contract out of a parent's. The subgraph is closed over `requires` first, so a
 * child that inherits step three also inherits whatever step three waits for.
 */
export function buildEnvelope(input: EnvelopeBuildInput): CovenantEnvelope {
  const subgraph = subgraphFor(input.graph, input.stepIds);
  const snippet = toSnippet(input.parentCovenant);
  const issuedAt = input.now;
  const expiresAt = new Date(new Date(input.now).getTime() + input.ttlMs).toISOString();

  const body = {
    version: "knotri.envelope/1" as const,
    envelopeId: input.envelopeId,
    spaceId: input.spaceId,
    parentTaskId: input.parentTaskId,
    parentCovenantDigest: input.parentCovenant.digest,
    childObjective: input.childObjective,
    covenant: snippet,
    enforcedForbidden: input.parentCovenant.forbidden.map(
      ({ id, label, actionKinds, targets }) => ({
        id,
        label,
        actionKinds,
        targets,
      }),
    ),
    subgraph,
    inheritedEvidence: input.inheritedEvidence ?? [],
    constraints: {
      forbidden: input.parentCovenant.forbidden.map((rule) => rule.id),
      approval: input.parentCovenant.approval,
    },
    issuedAt,
    expiresAt,
  };

  return CovenantEnvelopeSchema.parse({ ...body, digest: envelopeDigest(body) });
}

export type EnvelopeVerdict = {
  ok: boolean;
  /** Stable codes, so a caller can report them and a test can name them. */
  problems: string[];
  /**
   * Things the receiver could not check rather than things that failed. An unsigned envelope when
   * no key is configured belongs here: it is not proof of mischief, only proof of nothing.
   */
  warnings: string[];
};

export type EnvelopeContext = {
  /** The Space the receiver acts in. Required to check H5. */
  spaceId?: string;
  /** The receiver's copy of the parent covenant, when it has one. */
  parentCovenant?: EffectiveCovenant;
  /** The parent's plan, when the receiver holds it. */
  parentGraph?: SemblanceGraph;
  /**
   * Keys this deployment accepts envelopes from. Empty means "signatures cannot be checked here":
   * a signed envelope is then reported as unverified instead of accepted as vouched-for.
   */
  envelopeKeys?: readonly TrustedEnvelopeKey[];
  now?: string;
};

/** The signature verdict, or null when this receiver has no key to check it against. */
export function checkEnvelopeSignature(
  envelope: CovenantEnvelope,
  keys: readonly TrustedEnvelopeKey[] | undefined,
): ReturnType<typeof verifyEnvelopeSignature> | null {
  if (!keys || keys.length === 0) return null;
  return verifyEnvelopeSignature(envelope, keys);
}

function coversRule(envelopeRule: EnforcedRule, parentRule: ForbiddenRule): boolean {
  const kinds = parentRule.actionKinds.every((kind) => envelopeRule.actionKinds.includes(kind));
  const targets = parentRule.targets.every((target) => envelopeRule.targets.includes(target));
  return kinds && targets;
}

/**
 * Checks an envelope a receiver was handed. The rules encode the product promise: a handoff may
 * narrow what a child may do, never widen it, and it may never outlive the moment it was cut for.
 */
export function verifyEnvelope(
  envelope: CovenantEnvelope,
  context: EnvelopeContext = {},
): EnvelopeVerdict {
  const problems: string[] = [];
  const warnings: string[] = [];
  const { digest, ...body } = envelope;
  if (digest !== envelopeDigest(body)) problems.push("envelope_digest_mismatch");

  // A digest says the document is intact; only a signature says who cut it. When this deployment
  // has keys, an unsigned envelope is a refusal: it may be honest, but nobody vouched for it.
  const signature = checkEnvelopeSignature(envelope, context.envelopeKeys);
  if (signature) problems.push(...signature.problems);
  else warnings.push(envelope.signature ? "envelope_signature_unchecked" : "envelope_unsigned");

  // A receiver that never held the parent's rows can still check the document against itself: the
  // rules it promises to enforce have to be the rules the envelope says it inherited. Without this,
  // an envelope could carry an empty enforcement list and only a receiver with a local copy would
  // notice - which is exactly the receiver a cross-deployment handoff does not have.
  const enforced = new Map(envelope.enforcedForbidden.map((rule) => [rule.id, rule]));
  for (const id of envelope.constraints.forbidden) {
    if (!enforced.has(id)) problems.push(`enforced_rule_missing:${id}`);
  }
  for (const rule of envelope.covenant.forbidden) {
    if (!enforced.has(rule.id)) problems.push(`enforced_rule_missing:${rule.id}`);
  }
  // The snippet is the parent's own contract, so the digest it quotes is the one it was cut from.
  if (envelope.covenant.digest !== envelope.parentCovenantDigest) {
    problems.push("envelope_covenant_digest_mismatch");
  }

  if (context.spaceId !== undefined && envelope.spaceId !== context.spaceId) {
    problems.push("envelope_space_mismatch");
  }

  const now = context.now ?? new Date().toISOString();
  if (Date.parse(envelope.expiresAt) <= Date.parse(now)) problems.push("envelope_expired");

  const parent = context.parentCovenant;
  if (parent) {
    if (parent.digest !== envelope.parentCovenantDigest) problems.push("parent_covenant_mismatch");

    for (const rule of parent.forbidden) {
      const carried = envelope.enforcedForbidden.find((candidate) => candidate.id === rule.id);
      if (!carried) problems.push(`forbidden_rule_missing:${rule.id}`);
      else if (!coversRule(carried, rule)) problems.push(`forbidden_rule_narrowed:${rule.id}`);
    }

    if (!parent.approval.autoApprove && envelope.covenant.approval.autoApprove) {
      problems.push("approval_loosened");
    }
    if (riskExceeds(envelope.covenant.approval.riskClass, parent.approval.riskClass)) {
      problems.push("approval_ceiling_raised");
    }
    for (const trigger of parent.approval.riskTriggers) {
      if (!envelope.covenant.approval.riskTriggers.includes(trigger)) {
        problems.push(`approval_trigger_dropped:${trigger}`);
      }
    }

    // A success criterion left behind is a weaker promise, whichever way the child words the rest.
    const inherited = new Set(envelope.covenant.successCriteria.map((item) => digestOf(item)));
    for (const criterion of parent.successCriteria) {
      if (!inherited.has(digestOf(criterion))) problems.push("success_criterion_dropped");
    }
  }

  const closure = new Set(envelope.subgraph.steps.map((step) => step.id));
  if (!closure.has(envelope.subgraph.rollbackPoint)) problems.push("subgraph_rollback_missing");
  for (const step of envelope.subgraph.steps) {
    for (const required of step.requires) {
      if (!closure.has(required)) problems.push(`subgraph_not_closed:${step.id}`);
    }
  }

  // The subgraph is the parent's plan, not a new one. A step that does not match the parent's is
  // a child being given work the parent never agreed to.
  const parentGraph = context.parentGraph;
  if (parentGraph) {
    const byId = new Map(parentGraph.steps.map((step) => [step.id, step]));
    for (const step of envelope.subgraph.steps) {
      const original = byId.get(step.id);
      if (!original) problems.push(`subgraph_step_unknown:${step.id}`);
      else if (digestOf(original) !== digestOf(step))
        problems.push(`subgraph_step_altered:${step.id}`);
    }
    if (envelope.subgraph.rootGoal !== parentGraph.rootGoal) problems.push("subgraph_goal_changed");
  }

  return { ok: problems.length === 0, problems: [...new Set(problems)], warnings };
}

/**
 * Turns an envelope into the three things the child's kernel needs. The parent's full red lines are
 * used when the receiver has them; the envelope's own copy is the fallback for a receiver that
 * only has the document. Its rules carry match sets, so a fallback still denys what it must.
 */
export function envelopeToSubmit(
  envelope: CovenantEnvelope,
  options: { parentCovenant?: EffectiveCovenant } = {},
): { personal: PersonalCovenant; task: TaskCovenant; graph: SemblanceGraph } {
  const parsed = CovenantEnvelopeSchema.parse(envelope);
  const rules: ForbiddenRule[] = parsed.enforcedForbidden.map((rule) => ({ ...rule }));

  // A rule the receiver only knows from the envelope has no reason to leak, but a rule it also
  // holds locally keeps the wording a person wrote.
  if (options.parentCovenant) {
    for (const rule of options.parentCovenant.forbidden) {
      const index = rules.findIndex((candidate) => candidate.id === rule.id);
      if (index >= 0) rules[index] = rule;
    }
  }

  const personal: PersonalCovenant = {
    id: `envelope-${parsed.envelopeId}`,
    version: 1,
    forbidden: rules,
    approval: parsed.covenant.approval,
    valuePriority: parsed.covenant.valuePriority,
  };
  const task: TaskCovenant = {
    id: `handoff-${parsed.envelopeId}`,
    objective: parsed.childObjective,
    successCriteria: parsed.covenant.successCriteria,
    // The floor carries the red lines; a task covenant with its own would only duplicate them.
    forbidden: [],
  };
  return { personal, task, graph: SemblanceGraphSchema.parse(parsed.subgraph) };
}
