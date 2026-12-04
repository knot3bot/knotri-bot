import type { RiskClass } from "../primitives.js";
import { digestOf, maxRisk } from "../primitives.js";
import type { PolicyPack } from "./policy.js";
import { PolicyPackSchema, policyDigestOf } from "./policy.js";
import type {
  ApprovalPolicy,
  EffectiveCovenant,
  ForbiddenRule,
  PersonalCovenant,
  TaskCovenant,
} from "./schema.js";
import { EffectiveCovenantSchema, PersonalCovenantSchema, TaskCovenantSchema } from "./schema.js";

/**
 * Three layers, one contract: the Space's floor, the person's covenant, the task's own rules.
 *
 * It lives apart from `schema.ts` because it is the only place that needs both the covenant shapes
 * and the policy shape. Keeping the merge out of the schema file is what stops the two modules from
 * importing each other.
 */

export type CovenantMergeInput = {
  /** The Space's floor, when one has been published. Absent means nobody has set one. */
  policy?: PolicyPack;
  personal: PersonalCovenant;
  task: TaskCovenant;
  covenantId: string;
};

/**
 * The same red line named by two layers is one rule. Its wording comes from the floor, because a
 * narrower layer may add actions and targets but may not rename what the team banned.
 */
function mergeForbidden(...layers: ForbiddenRule[][]): ForbiddenRule[] {
  const merged = new Map<string, ForbiddenRule>();
  for (const rule of layers.flat()) {
    const existing = merged.get(rule.id);
    if (!existing) {
      merged.set(rule.id, rule);
      continue;
    }
    merged.set(rule.id, {
      id: rule.id,
      label: existing.label,
      actionKinds: [...new Set([...existing.actionKinds, ...rule.actionKinds])],
      targets: [...new Set([...existing.targets, ...rule.targets])],
      ...(existing.reason || rule.reason ? { reason: existing.reason ?? rule.reason } : {}),
    });
  }
  return [...merged.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Freeze the contract a task runs under. Each layer above the floor may only narrow: `autoApprove`
 * is an AND and `riskClass` takes the maximum, so a task cannot wave through a line a person drew,
 * and neither can a person wave through a line their Space drew.
 */
export function mergeCovenants(input: CovenantMergeInput): EffectiveCovenant {
  const policy = input.policy ? PolicyPackSchema.parse(input.policy) : null;
  const personal = PersonalCovenantSchema.parse(input.personal);
  const task = TaskCovenantSchema.parse(input.task);
  const taskApproval = task.approval;
  const floors = [policy?.approval, personal.approval].filter(
    (entry): entry is ApprovalPolicy => entry !== undefined,
  );

  const approval: ApprovalPolicy = {
    autoApprove: floors.every((floor) => floor.autoApprove) && (taskApproval?.autoApprove ?? true),
    riskTriggers: [
      ...new Set([
        ...floors.flatMap((floor) => floor.riskTriggers),
        ...(taskApproval?.riskTriggers ?? []),
      ]),
    ],
    riskClass: floors.reduce<RiskClass>(
      (highest, floor) => maxRisk(highest, floor.riskClass),
      taskApproval?.riskClass ?? "low",
    ),
  };

  // A priority order is a preference rather than a floor, so the most specific layer that states one
  // wins: the task's own, then the person's, then the Space default.
  const valuePriority =
    task.valuePriority ??
    (personal.valuePriority.length > 0
      ? personal.valuePriority
      : (policy?.valuePriority ?? personal.valuePriority));

  const body = {
    covenantId: input.covenantId,
    version: personal.version,
    objective: task.objective,
    successCriteria: task.successCriteria,
    forbidden: mergeForbidden(policy?.forbidden ?? [], personal.forbidden, task.forbidden),
    approval,
    valuePriority,
    policyDigest: policy ? policyDigestOf(policy) : null,
  };

  const redacted = new Set<string>();
  if (body.forbidden.some((rule) => rule.reason)) redacted.add("forbidden.reason");
  if (task.valuePriority) redacted.add("valuePriority");

  return EffectiveCovenantSchema.parse({
    ...body,
    digest: digestOf({ ...body, digest: undefined }),
    redactedFromSnippet: [...redacted].sort(),
  });
}

/**
 * The floor a task actually inherits: the organization's pack, narrowed by the Space's own.
 *
 * A Space belongs to an organization, and an organization that has published red lines expects them
 * to hold in every Space it owns. It is the same rule as the layers above it: the more specific
 * document may only tighten. `autoApprove` is an AND and `riskClass` the maximum, so a Space cannot
 * wave through what its organization stopped, and `requireEvidence` is an OR for the same reason.
 *
 * The result is not a stored document. Its digest covers the combined rules, which is what a
 * receipt needs to name, and `sources` names the two versions it was built from so a reader can go
 * and check either one.
 */
export function composePolicies(input: {
  organization?: PolicyPack | null;
  space?: PolicyPack | null;
}): PolicyPack | null {
  const layers = [
    ...(input.organization ? [{ scope: "organization" as const, pack: input.organization }] : []),
    ...(input.space ? [{ scope: "space" as const, pack: input.space }] : []),
  ];
  if (layers.length === 0) return null;
  if (layers.length === 1) {
    const only = layers[0];
    if (!only) return null;
    const pack = PolicyPackSchema.parse(only.pack);
    return PolicyPackSchema.parse({
      ...pack,
      sources: [{ scope: only.scope, version: pack.version, digest: policyDigestOf(pack) }],
    });
  }
  const floor = layers[0];
  const narrower = layers[1];
  if (!floor || !narrower) return null;

  const composed = PolicyPackSchema.parse({
    // The id names the composition, not either document: no row carries this id, and pretending
    // one does would make a lookup that must fail look like it should succeed.
    id: `policy-composed:${input.organization?.id ?? "-"}:${input.space?.id ?? "-"}`,
    version: input.space?.version ?? floor.pack.version,
    // Rule ids are namespaced by the document they came from. Two packs both start numbering at
    // `policy-forbidden-1`, and merging them by that id would silently drop the Space's rule in
    // favour of the organization's: two different red lines would look like one.
    forbidden: mergeForbidden(
      floor.pack.forbidden.map((rule) => ({ ...rule, id: `${floor.scope}:${rule.id}` })),
      narrower.pack.forbidden.map((rule) => ({ ...rule, id: `${narrower.scope}:${rule.id}` })),
    ),
    approval: {
      autoApprove: floor.pack.approval.autoApprove && narrower.pack.approval.autoApprove,
      riskTriggers: [
        ...new Set([...floor.pack.approval.riskTriggers, ...narrower.pack.approval.riskTriggers]),
      ],
      riskClass: maxRisk(floor.pack.approval.riskClass, narrower.pack.approval.riskClass),
    },
    valuePriority:
      narrower.pack.valuePriority.length > 0
        ? narrower.pack.valuePriority
        : floor.pack.valuePriority,
    requireEvidence: floor.pack.requireEvidence || narrower.pack.requireEvidence,
    autoReseal: floor.pack.autoReseal || narrower.pack.autoReseal,
    sources: [
      {
        scope: floor.scope,
        version: floor.pack.version,
        digest: policyDigestOf(floor.pack),
      },
      {
        scope: narrower.scope,
        version: narrower.pack.version,
        digest: policyDigestOf(narrower.pack),
      },
    ],
    ...(narrower.pack.note ? { note: narrower.pack.note } : {}),
  });
  return composed;
}
