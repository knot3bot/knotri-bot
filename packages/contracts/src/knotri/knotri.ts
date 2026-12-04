import * as z from "zod";
import { Id, IsoDate } from "../ids.js";

/**
 * KNOTRI's wire model. It mirrors the kernel's domain types without importing them: the kernel
 * package must stay free of `@rakazo/*`, so this file is the one place both sides agree on shape.
 * `packages/adapters/src/knotri` parses kernel output with these schemas in its tests, which is
 * what keeps the two definitions honest.
 */

/** The twelve lifecycle states of a KNOTRI task, identical to the kernel's transition table. */
export const KnotriTaskState = z.enum([
  "drafted",
  "planned",
  "blocked",
  "dispatched",
  "executing",
  "awaiting_human",
  "verifying",
  "harmonized",
  "repaired",
  "dissonant",
  "cancelled",
  "failed",
]);
export type KnotriTaskState = z.infer<typeof KnotriTaskState>;

/** A task only ends in one of these; nothing reaches `harmonized` without a verdict. */
export const KNOTRI_TERMINAL_STATES = ["harmonized", "cancelled", "failed", "dissonant"] as const;

export const KnotriVerdictKind = z.enum(["harmonized", "repaired", "dissonant"]);
export type KnotriVerdictKind = z.infer<typeof KnotriVerdictKind>;

export const KnotriSeverity = z.enum(["none", "drift", "fail"]);
export type KnotriSeverity = z.infer<typeof KnotriSeverity>;

export const KnotriCovenantScope = z.enum(["personal", "task", "template", "org"]);
export type KnotriCovenantScope = z.infer<typeof KnotriCovenantScope>;

export const KnotriCovenantStatus = z.enum(["draft", "active", "superseded", "archived"]);
export type KnotriCovenantStatus = z.infer<typeof KnotriCovenantStatus>;

export const KnotriDispatchMode = z.enum(["in_process", "remote"]);
export type KnotriDispatchMode = z.infer<typeof KnotriDispatchMode>;

export const KnotriDispatchState = z.enum([
  "pending",
  "dispatched",
  "awaiting_human",
  "finished",
  "failed",
  "cancelled",
]);
export type KnotriDispatchState = z.infer<typeof KnotriDispatchState>;

/** `full` reads Rakazo's own tables; `remote` only has what the callback carried. */
export const KnotriEvidenceFidelity = z.enum(["full", "remote"]);
export type KnotriEvidenceFidelity = z.infer<typeof KnotriEvidenceFidelity>;

export const KnotriApprovalKind = z.enum(["permission", "covenant"]);
export type KnotriApprovalKind = z.infer<typeof KnotriApprovalKind>;

export const KnotriApprovalDecision = z.enum(["allow", "deny", "revise"]);
export type KnotriApprovalDecision = z.infer<typeof KnotriApprovalDecision>;

export const KnotriApprovalState = z.enum(["pending", "decided", "expired"]);
export type KnotriApprovalState = z.infer<typeof KnotriApprovalState>;

/** `handoff` is a plan cut from a parent task rather than written by a person or the planner. */
export const KnotriGraphSource = z.enum(["planner", "user", "repair", "handoff"]);
export type KnotriGraphSource = z.infer<typeof KnotriGraphSource>;

/** What a dimension check found. Reasons are stable codes such as `forbidden:no_payment`. */
export const KnotriDimensionCheck = z.object({
  dimension: z.enum(["object", "semblance", "covenant"]),
  ok: z.boolean(),
  severity: KnotriSeverity,
  reasons: z.array(z.string()),
});
export type KnotriDimensionCheck = z.infer<typeof KnotriDimensionCheck>;

export const KnotriDissonanceReport = z.object({
  blocking: z.boolean(),
  summary: z.string().min(1),
  dimensions: z.object({
    object: KnotriSeverity,
    semblance: KnotriSeverity,
    covenant: KnotriSeverity,
  }),
  reasons: z.array(z.string()),
});
export type KnotriDissonanceReport = z.infer<typeof KnotriDissonanceReport>;

export const KnotriPlanRepair = z.discriminatedUnion("kind", [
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
export type KnotriPlanRepair = z.infer<typeof KnotriPlanRepair>;

/** A decided verdict as stored in `knotri_verdicts` and shown in the harmony board. */
export const KnotriVerdict = z.object({
  id: Id,
  taskId: Id,
  dispatchId: Id,
  traceId: z.string().min(1),
  verdict: KnotriVerdictKind,
  object: KnotriDimensionCheck,
  semblance: KnotriDimensionCheck,
  covenant: KnotriDimensionCheck,
  /** Null went unmeasured: dimension checks carry severity, not a probability. */
  confidence: z.number().min(0).max(1).nullable(),
  repairs: z.array(KnotriPlanRepair),
  dissonance: KnotriDissonanceReport.nullable(),
  judgeModel: z.string().min(1).nullable(),
  costMicros: z.number().int().nonnegative(),
  decidedAt: IsoDate,
  receiptId: Id.nullable(),
});
export type KnotriVerdict = z.infer<typeof KnotriVerdict>;

export const KnotriTaskSummary = z.object({
  id: Id,
  spaceId: Id,
  botId: Id.nullable(),
  threadId: Id.nullable(),
  state: KnotriTaskState,
  objective: z.string().min(1),
  covenantId: Id,
  covenantVersion: z.number().int().positive(),
  covenantDigest: z.string().min(1),
  parentTaskId: Id.nullable(),
  deadlineAt: IsoDate.nullable(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
});
export type KnotriTaskSummary = z.infer<typeof KnotriTaskSummary>;

/** The plan as the user sees it. `body` is the graph itself, validated by the kernel on submit. */
export const KnotriGraph = z.object({
  id: Id,
  taskId: Id,
  revision: z.number().int().positive(),
  digest: z.string().min(1),
  source: KnotriGraphSource,
  body: z.unknown(),
  createdAt: IsoDate,
});
export type KnotriGraph = z.infer<typeof KnotriGraph>;

/**
 * A task's plan as it changed over time, oldest revision first. Version numbers are contiguous, so
 * a reader can put two neighbouring revisions side by side and say exactly what a repair did.
 */
export const KnotriPlanHistory = z.object({
  taskId: Id,
  items: z.array(KnotriGraph),
});
export type KnotriPlanHistory = z.infer<typeof KnotriPlanHistory>;

/**
 * One handoff, as the tables hold it. The envelope body stays server-side; a reader gets the
 * digest, the steps that travelled, and the window in which the child could accept it.
 */
export const KnotriHandoff = z.object({
  id: Id,
  spaceId: Id,
  parentTaskId: Id,
  childTaskId: Id,
  objective: z.string().min(1),
  stepIds: z.array(Id),
  envelopeDigest: z.string().min(1),
  createdAt: IsoDate,
  expiresAt: IsoDate,
});
export type KnotriHandoff = z.infer<typeof KnotriHandoff>;

/**
 * The result of taking an envelope from another deployment. `verifiedAgainstParent` says which
 * check of the document was possible; `signatureVerified` says whether the document also carried a
 * signature this deployment could check.
 */
export const KnotriHandoffAcceptance = z.object({
  taskId: Id,
  state: KnotriTaskState,
  parentTaskId: Id,
  envelopeDigest: z.string().min(1),
  covenantDigest: z.string().min(1),
  graphDigest: z.string().min(1),
  verifiedAgainstParent: z.boolean(),
  signatureVerified: z.boolean(),
  /** The key that signed, whether or not it was trusted. Null when the envelope is unsigned. */
  signedBy: z.string().min(1).nullable(),
  warnings: z.array(z.string()),
});
export type KnotriHandoffAcceptance = z.infer<typeof KnotriHandoffAcceptance>;

export const KnotriDispatch = z.object({
  id: Id,
  taskId: Id,
  workerNodeId: z.string().min(1),
  provider: z.string().min(1),
  mode: KnotriDispatchMode,
  rakazoRunId: Id.nullable(),
  requestDigest: z.string().min(1),
  state: KnotriDispatchState,
  ttlMs: z.number().int().positive(),
  startedAt: IsoDate,
  endedAt: IsoDate.nullable(),
  error: z.string().min(1).nullable(),
});
export type KnotriDispatch = z.infer<typeof KnotriDispatch>;

export const KnotriEvidenceRecord = z.object({
  id: Id,
  dispatchId: Id,
  digest: z.string().min(1),
  fidelity: KnotriEvidenceFidelity,
  artifactRefs: z.array(z.string()),
  receivedAt: IsoDate,
});
export type KnotriEvidenceRecord = z.infer<typeof KnotriEvidenceRecord>;

export const KnotriApproval = z.object({
  id: Id,
  taskId: Id,
  dispatchId: Id.nullable(),
  kind: KnotriApprovalKind,
  effectId: Id.nullable(),
  /** Which plan step this answers. Null means the whole task. */
  actionKey: Id.nullable(),
  state: KnotriApprovalState,
  decision: KnotriApprovalDecision.nullable(),
  comment: z.string().nullable(),
  decidedByUserId: Id.nullable(),
  decidedAt: IsoDate.nullable(),
  expiresAt: IsoDate.nullable(),
  patchDigest: z.string().min(1).nullable(),
  createdAt: IsoDate,
});
export type KnotriApproval = z.infer<typeof KnotriApproval>;

export const KnotriReceipt = z.object({
  id: Id,
  taskId: Id,
  version: z.number().int().positive(),
  merkleRoot: z.string().min(1),
  digest: z.string().min(1),
  /** Null until M3 signs receipts; the field exists so the wire shape never changes. */
  signature: z.string().min(1).nullable(),
  keyId: z.string().min(1).nullable(),
  issuedAt: IsoDate,
});
export type KnotriReceipt = z.infer<typeof KnotriReceipt>;

export const KnotriAuditEntry = z.object({
  seq: z.number().int().positive(),
  at: IsoDate,
  from: KnotriTaskState,
  to: KnotriTaskState,
  event: z.string().min(1),
  digest: z.string().min(1),
  prevDigest: z.string().min(1).nullable(),
});
export type KnotriAuditEntry = z.infer<typeof KnotriAuditEntry>;

export const KnotriTaskDetail = KnotriTaskSummary.extend({
  graph: KnotriGraph.nullable(),
  dispatches: z.array(KnotriDispatch),
  verdicts: z.array(KnotriVerdict),
  approvals: z.array(KnotriApproval),
  receipt: KnotriReceipt.nullable(),
  audit: z.array(KnotriAuditEntry),
});
export type KnotriTaskDetail = z.infer<typeof KnotriTaskDetail>;

/** A covenant version as the workbench lists it. `body` is opaque here: the kernel validates it. */
export const KnotriCovenantVersion = z.object({
  id: Id,
  spaceId: Id,
  scope: KnotriCovenantScope,
  ownerUserId: Id.nullable(),
  botId: Id.nullable(),
  name: z.string().min(1),
  version: z.number().int().positive(),
  digest: z.string().min(1),
  status: KnotriCovenantStatus,
  supersedesId: Id.nullable(),
  body: z.unknown(),
  createdBy: Id,
  createdAt: IsoDate,
});
export type KnotriCovenantVersion = z.infer<typeof KnotriCovenantVersion>;

/**
 * The plan a caller may submit. Steps are intentionally loose here: the kernel's graph schema is
 * the single validator, so tightening this copy would create a second, drifting truth.
 */
export const KnotriGraphInput = z.object({
  rootGoal: z.string().min(1),
  rollbackPoint: z.string().min(1).nullable(),
  steps: z
    .array(
      z.object({
        id: Id,
        intent: z.string().min(1),
        actionKind: z.string().min(1),
        target: z.string().min(1).optional(),
        dependsOn: z.array(Id).default([]),
        optional: z.boolean().default(false),
        /** How much damage this step could do. Above the covenant ceiling it needs a person. */
        risk: z.enum(["low", "medium", "high"]).optional(),
      }),
    )
    .min(1),
});
export type KnotriGraphInput = z.infer<typeof KnotriGraphInput>;

export const KnotriSubmitInput = z.object({
  /** Null for a task created from the workbench rather than from a chat. */
  botId: Id.optional(),
  threadId: Id.optional(),
  objective: z.string().min(1),
  personalCovenantId: Id,
  taskCovenant: z.object({
    id: Id,
    objective: z.string().min(1),
    successCriteria: z.array(z.unknown()).min(1),
    forbiddenLabels: z.array(z.string().min(1)).default([]),
  }),
  graph: KnotriGraphInput,
  deadlineAt: IsoDate.optional(),
});
export type KnotriSubmitInput = z.infer<typeof KnotriSubmitInput>;

export const KnotriSubmitOutput = z.object({
  taskId: Id,
  state: KnotriTaskState,
  covenantDigest: z.string().min(1),
  graphDigest: z.string().min(1),
  warnings: z.array(z.string()),
});
export type KnotriSubmitOutput = z.infer<typeof KnotriSubmitOutput>;

export const KnotriDispatchOutput = z.object({
  kind: z.enum(["dispatched", "blocked", "awaiting_approval"]),
  dispatchId: Id.nullable(),
  runId: Id.nullable(),
  blockReasons: z.array(z.string()),
  /** Approval ids created for this dispatch, one per step that needs a person. */
  approvalIds: z.array(Id).default([]),
});
export type KnotriDispatchOutput = z.infer<typeof KnotriDispatchOutput>;

export const KnotriVerdictListFilter = z.object({
  taskId: Id.optional(),
  verdict: KnotriVerdictKind.optional(),
  since: IsoDate.optional(),
  limit: z.number().int().min(1).max(200).optional(),
});
export type KnotriVerdictListFilter = z.infer<typeof KnotriVerdictListFilter>;

export const KnotriApprovalListFilter = z.object({
  kind: KnotriApprovalKind.optional(),
  state: KnotriApprovalState.optional(),
  taskId: Id.optional(),
  limit: z.number().int().min(1).max(200).optional(),
});
export type KnotriApprovalListFilter = z.infer<typeof KnotriApprovalListFilter>;

export const KnotriApprovalDecisionInput = z.object({
  id: Id,
  decision: KnotriApprovalDecision,
  comment: z.string().max(2000).optional(),
  /** Only a `revise` decision carries a patch; the kernel issues a new covenant version. */
  patchDigest: z.string().min(1).optional(),
  /** A revised task covenant body. Ignored unless `decision` is `revise`. */
  patchCovenant: z.unknown().optional(),
});
export type KnotriApprovalDecisionInput = z.infer<typeof KnotriApprovalDecisionInput>;

/** What a receipt says it stands for: the delegated work folded into its root, and the work still out. */
export const KnotriReceiptCoverage = z.object({
  /**
   * 1 for the seal issued when the task was verified; one more for each re-seal. A re-seal exists
   * because delegates can finish after the document was handed out, and a sealed receipt cannot be
   * edited — only succeeded, by a document that names it.
   */
  seal: z.number().int().positive(),
  /** The receipt this seal replaces, when it is a re-seal. */
  supersedes: Id.nullable(),
  /** Child receipts whose digests are part of this receipt's merkle root. */
  children: z.array(z.object({ taskId: Id, receiptDigest: z.string().min(1) })),
  /** Children named as still in flight when this receipt was sealed. */
  pending: z.array(Id),
});
export type KnotriReceiptCoverage = z.infer<typeof KnotriReceiptCoverage>;

/**
 * One seal in a task's receipt history.
 *
 * A re-seal never removes its predecessor: both stay readable, and this is the list that makes
 * "the history was extended, not rewritten" something a person can check on screen rather than
 * something they have to take on faith.
 */
export const KnotriReceiptSealRecord = z.object({
  receiptId: Id,
  version: z.number().int().positive(),
  seal: z.number().int().positive(),
  digest: z.string().min(1),
  merkleRoot: z.string().min(1),
  issuedAt: IsoDate,
  keyId: Id.nullable(),
  /** The seal this one replaced. Null for the first. */
  supersedes: Id.nullable(),
  /** Delegations folded into this seal's root. */
  children: z.number().int().nonnegative(),
  /** Delegations named as still in flight when this seal was issued. */
  pending: z.number().int().nonnegative(),
});
export type KnotriReceiptSealRecord = z.infer<typeof KnotriReceiptSealRecord>;

/** Every seal of one task's receipt, plus what could still be folded in. */
export const KnotriReceiptHistory = z.object({
  /** Newest first. */
  seals: z.array(KnotriReceiptSealRecord),
  /** The newest seal's coverage, so a page can say what it covers without a second call. */
  coverage: KnotriReceiptCoverage,
  /**
   * Delegations the newest seal named as pending that have produced a receipt since. Non-empty
   * means a re-seal would now cover more than the current document does.
   */
  finishedSince: z.array(Id),
});
export type KnotriReceiptHistory = z.infer<typeof KnotriReceiptHistory>;

/** One offline check: the receipt travels with the request, nothing is read from our tables. */
export const KnotriReceiptVerification = z.object({
  valid: z.boolean(),
  reasons: z.array(z.string()),
  /**
   * Things that did not invalidate the document but do limit what it proves — a child that finished
   * after this receipt was sealed, a delegation row this verifier could not see. Never silent.
   */
  warnings: z.array(z.string()),
  verifiedAt: IsoDate,
  /** Null when the receipt carries no signature. */
  keyId: Id.nullable(),
  bodyDigest: z.string().min(1).nullable(),
  /** True when the deployment's own key verified it, false when no key was configured to check. */
  signed: z.boolean(),
  coverage: KnotriReceiptCoverage,
});
export type KnotriReceiptVerification = z.infer<typeof KnotriReceiptVerification>;

/** The public half of the receipt key, so a third party can verify without our database. */
export const KnotriReceiptPublicKey = z.object({
  keyId: Id,
  issuer: z.string().min(1),
  publicKeyPem: z.string().min(1),
  algorithm: z.literal("Ed25519"),
});
export type KnotriReceiptPublicKey = z.infer<typeof KnotriReceiptPublicKey>;

/** Board metrics. Counts only; no reason text, so the query stays cheap. */
export const KnotriStats = z.object({
  tasks: z.object({
    total: z.number().int().nonnegative(),
    harmonized: z.number().int().nonnegative(),
    dissonant: z.number().int().nonnegative(),
    repaired: z.number().int().nonnegative(),
    inFlight: z.number().int().nonnegative(),
  }),
  verdicts: z.object({
    total: z.number().int().nonnegative(),
    harmonized: z.number().int().nonnegative(),
    dissonant: z.number().int().nonnegative(),
    repaired: z.number().int().nonnegative(),
  }),
  receipts: z.object({
    issued: z.number().int().nonnegative(),
    signed: z.number().int().nonnegative(),
  }),
  approvals: z.object({ pending: z.number().int().nonnegative() }),
  /** Top dissonance reasons with counts, already sorted descending. */
  topReasons: z.array(z.object({ reason: z.string().min(1), count: z.number().int().positive() })),
  /** Harmonized / (harmonized + dissonant). Null until at least one verdict exists. */
  harmonyRate: z.number().min(0).max(1).nullable(),
});
export type KnotriStats = z.infer<typeof KnotriStats>;

/** A built-in starting point. Bodies are covenant documents the kernel already accepts. */
export const KnotriTemplate = z.object({
  id: Id,
  name: z.string().min(1),
  description: z.string().min(1),
  objective: z.string().min(1),
  forbiddenLabels: z.array(z.string()),
  successCriteria: z.array(z.unknown()),
  suggestedSteps: z.array(z.object({ intent: z.string().min(1), actionKind: z.string().min(1) })),
});
export type KnotriTemplate = z.infer<typeof KnotriTemplate>;

export const KnotriAuditExport = z.object({
  taskId: Id,
  entries: z.array(KnotriAuditEntry),
  headDigest: z.string().min(1).nullable(),
  exportedAt: IsoDate,
});
export type KnotriAuditExport = z.infer<typeof KnotriAuditExport>;

/** The clearance ladder a worker is trusted with, identical to the kernel's. */
export const KnotriRiskClass = z.enum(["low", "medium", "high"]);
export type KnotriRiskClass = z.infer<typeof KnotriRiskClass>;

/** One red line as the policy editor shows it. `reason` never leaves the server. */
export const KnotriPolicyRule = z.object({
  id: Id,
  label: z.string().min(1),
  actionKinds: z.array(z.string()),
  targets: z.array(z.string()),
});
export type KnotriPolicyRule = z.infer<typeof KnotriPolicyRule>;

/**
 * The pack in force for a Space: the floor every task started in it inherits.
 *
 * `digest` names the rules alone, so two spaces holding the same rules hash the same, and a task's
 * frozen covenant can be compared against a version without also comparing when it was written.
 */
export const KnotriPolicySource = z.object({
  /** Which document this part of the floor came from. */
  scope: z.enum(["organization", "space"]),
  version: z.number().int().positive(),
  digest: z.string().min(1),
});
export type KnotriPolicySource = z.infer<typeof KnotriPolicySource>;

export const KnotriPolicyPack = z.object({
  id: Id,
  version: z.number().int().positive(),
  digest: z.string().min(1),
  forbidden: z.array(KnotriPolicyRule),
  approval: z.object({
    autoApprove: z.boolean(),
    riskTriggers: z.array(z.string()),
    riskClass: KnotriRiskClass,
  }),
  valuePriority: z.array(z.string()),
  /** Every task must carry a criterion the kernel can check on its own. */
  requireEvidence: z.boolean(),
  /** Close a finished task's receipt again when a late delegate lands. Off unless asked for. */
  autoReseal: z.boolean(),
  /** The documents this floor is made of. More than one means an organization was inherited. */
  sources: z.array(KnotriPolicySource),
  note: z.string().nullable(),
  publishedBy: Id.nullable(),
  publishedAt: IsoDate,
});
export type KnotriPolicyPack = z.infer<typeof KnotriPolicyPack>;

/**
 * What the policy screen reads. The Space's own pack, the organization's, and the one a task
 * submitted right now would inherit. They are shown apart because they are decided in different
 * places, and the composed one is what the kernel is actually handed.
 */
export const KnotriPolicyView = z.object({
  pack: KnotriPolicyPack.nullable(),
  organization: KnotriPolicyPack.nullable(),
  effective: KnotriPolicyPack.nullable(),
  /** False for a member: publishing is an organization admin decision, not a personal setting. */
  canPublish: z.boolean(),
});
export type KnotriPolicyView = z.infer<typeof KnotriPolicyView>;

/** One version chain, newest first. `current` is the version in force, if any. */
export const KnotriPolicyVersionSet = z.object({
  current: Id.nullable(),
  items: z.array(KnotriPolicyPack),
});
export type KnotriPolicyVersionSet = z.infer<typeof KnotriPolicyVersionSet>;

/** Both chains: the Space's own and the organization's it inherits from. */
export const KnotriPolicyHistory = z.object({
  space: KnotriPolicyVersionSet,
  organization: KnotriPolicyVersionSet,
});
export type KnotriPolicyHistory = z.infer<typeof KnotriPolicyHistory>;

/**
 * What a person edits to publish a version. Ids are optional: a rule that already exists keeps its
 * id so a new version can be told apart from a different rule, and a new one gets an id on write.
 */
export const KnotriPolicyDraft = z.object({
  forbidden: z
    .array(
      z.object({
        id: Id.optional(),
        label: z.string().trim().min(1).max(200),
        actionKinds: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
      }),
    )
    .max(50),
  approval: z.object({
    autoApprove: z.boolean(),
    riskClass: KnotriRiskClass,
    riskTriggers: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  }),
  requireEvidence: z.boolean(),
  /** Seal a finished task's receipt again when a late delegate lands. */
  autoReseal: z.boolean().default(false),
  valuePriority: z.array(z.string().trim().min(1).max(60)).max(10).default([]),
  /** Why this version exists. A policy change is a decision, and decisions carry a reason. */
  note: z.string().trim().min(4).max(500),
});
export type KnotriPolicyDraft = z.infer<typeof KnotriPolicyDraft>;

export const KnotriPolicyScope = z.enum(["space", "organization"]);
export type KnotriPolicyScope = z.infer<typeof KnotriPolicyScope>;

/**
 * Publishing says which floor is being decided. A Space pack is that Space's own decision; an
 * organization pack holds in every Space the organization owns, which is why the same request
 * carries a different audience.
 */
export const KnotriPolicyPublishInput = KnotriPolicyDraft.extend({
  scope: KnotriPolicyScope.default("space"),
});
export type KnotriPolicyPublishInput = z.infer<typeof KnotriPolicyPublishInput>;

/** One running task the candidate floor would stop, and where it would stop it. */
export const KnotriPolicyImpactTask = z.object({
  taskId: Id,
  objective: z.string().min(1),
  state: KnotriTaskState,
  /** Stable codes, such as `policy_requires_checkable_evidence`. */
  problems: z.array(z.string()),
  /** Newly forbidden rules that already match a step of this plan. */
  rules: z.array(z.string()),
  /** The steps a gate would refuse, so a reader can see where the work stops. */
  steps: z.array(Id),
});
export type KnotriPolicyImpactTask = z.infer<typeof KnotriPolicyImpactTask>;

/**
 * What publishing would do to the tasks already running. Publishing is not retroactive, so the
 * honest question is which of their next steps the new floor would refuse.
 */
export const KnotriPolicyImpact = z.object({
  /** The pack the preview was computed against: the draft when one was sent, else what is in force. */
  digest: z.string().min(1).nullable(),
  tasks: z.array(KnotriPolicyImpactTask),
  counts: z.object({
    running: z.number().int().nonnegative(),
    affected: z.number().int().nonnegative(),
    steps: z.number().int().nonnegative(),
  }),
});
export type KnotriPolicyImpact = z.infer<typeof KnotriPolicyImpact>;

export const KnotriPolicyImpactInput = z.object({
  /** A draft that has not been published. Without it the preview reads the pack in force. */
  draft: KnotriPolicyDraft.optional(),
});
export type KnotriPolicyImpactInput = z.infer<typeof KnotriPolicyImpactInput>;

/** The five dimensions behind a worker's score, each 0..1. Shown so a person can argue with it. */
export const KnotriWorkerScoreBreakdown = z.object({
  harmonizedRate: z.number(),
  unauthorizedRate: z.number(),
  evidenceCompleteness: z.number(),
  latencyScore: z.number(),
  costScore: z.number(),
});
export type KnotriWorkerScoreBreakdown = z.infer<typeof KnotriWorkerScoreBreakdown>;

/**
 * What the router knows about one registered worker. Nothing here is self-reported by the worker:
 * it is counted from the verdicts and dispatches already in this Space.
 */
export const KnotriWorkerPolicy = z.object({
  nodeId: Id,
  provider: z.string().min(1),
  capabilities: z.array(z.string().min(1)),
  riskClass: KnotriRiskClass,
  /** 0..1. A worker with no history sits at the cold-start default rather than at zero. */
  score: z.number().min(0).max(1),
  breakdown: KnotriWorkerScoreBreakdown,
  /** Judged dispatches behind the score. Zero means "the default", not "a judgement". */
  samples: z.number().int().nonnegative(),
  quarantined: z.boolean(),
  /** A stable code, so the reader decides the wording. */
  quarantineReason: z.string().min(1).nullable(),
  stats: z.object({
    judged: z.number().int().nonnegative(),
    harmonized: z.number().int().nonnegative(),
    repaired: z.number().int().nonnegative(),
    dissonant: z.number().int().nonnegative(),
    ended: z.number().int().nonnegative(),
    covenantViolations: z.number().int().nonnegative(),
    latencyMs: z.number().int().nonnegative().nullable(),
    costMicros: z.number().int().nonnegative(),
  }),
  /**
   * The most recent time a person put this worker back into rotation, and on what grounds. Null
   * means nobody has had to. The streak the quarantine watches starts again from `at`, so the same
   * rule that took the worker out can take it out again.
   */
  clearance: z
    .object({
      at: IsoDate,
      by: z.string().min(1),
      reason: z.string().min(1),
      violations: z.number().int().nonnegative(),
    })
    .nullable(),
  /**
   * The borrowed part of `score`: what imported cards say about this worker, their own counts, and
   * how many cards contributed. Null means the whole number came from this Space. A foreign record
   * can move the ranking and can never move `quarantined`.
   */
  foreign: z
    .object({
      score: z.number().min(0).max(1),
      samples: z.number().int().nonnegative(),
      cards: z.number().int().nonnegative(),
    })
    .nullable(),
  /**
   * A hold in force: a person stopped this worker without waiting for its record to do it. Null
   * means the candidacy is decided by the score and the quarantine rule alone. A hold does not
   * change any number, and it lifts only by being released, on the record.
   */
  hold: z
    .object({
      at: IsoDate,
      by: z.string().min(1),
      reason: z.string().min(1),
    })
    .nullable(),
});
export type KnotriWorkerPolicy = z.infer<typeof KnotriWorkerPolicy>;

/**
 * A worker's record as counted by another deployment. Counts, never content: no task, no objective,
 * no person. It is what lets a worker that is new here start from something measured.
 */
export const KnotriReputationWorker = z.object({
  nodeId: Id,
  judged: z.number().int().nonnegative(),
  harmonized: z.number().int().nonnegative(),
  repaired: z.number().int().nonnegative(),
  dissonant: z.number().int().nonnegative(),
  ended: z.number().int().nonnegative(),
  covenantViolations: z.number().int().nonnegative(),
  latencyMs: z.number().int().nonnegative().nullable(),
  costMicros: z.number().int().nonnegative(),
});
export type KnotriReputationWorker = z.infer<typeof KnotriReputationWorker>;

/**
 * The document two deployments exchange. `digest` is the claim's content address and `signature`
 * covers it, so a card that was edited in transit fails on the receiver's side rather than being
 * silently used. `minSamples` is the floor the issuer applied, and the receiver re-checks it.
 */
export const KnotriReputationCard = z.object({
  version: z.literal("knotri.reputation/1"),
  issuer: z.string().min(1),
  keyId: z.string().min(1),
  minSamples: z.number().int().positive(),
  window: z.object({ from: IsoDate, to: IsoDate }),
  generatedAt: IsoDate,
  workers: z.array(KnotriReputationWorker),
  digest: z.string().min(1),
  signature: z.object({ alg: z.literal("Ed25519"), value: z.string().min(1) }).nullable(),
});
export type KnotriReputationCard = z.infer<typeof KnotriReputationCard>;

/** One imported card, as this deployment recorded it. Problems are why it does or does not count. */
export const KnotriReputationCardSummary = z.object({
  id: Id,
  issuer: z.string().min(1),
  keyId: z.string().min(1),
  digest: z.string().min(1),
  /** True when a key on this deployment's list checked out. Only trusted cards enter scoring. */
  trusted: z.boolean(),
  workers: z.number().int().nonnegative(),
  window: z.object({ from: IsoDate, to: IsoDate }),
  generatedAt: IsoDate,
  importedBy: z.string().min(1),
  importedAt: IsoDate,
  /** Stable codes from the verification, empty when the card checked out completely. */
  problems: z.array(z.string()),
  /**
   * A withdrawal by a person in this Space. A revoked card is kept, shown, and never counted, and
   * importing the same claim again does not undo the refusal — that is the difference between
   * "unverified" and "refused".
   */
  revocation: z
    .object({
      at: IsoDate,
      by: z.string().min(1),
      reason: z.string().min(1),
    })
    .nullable(),
  /**
   * Set when this card counts only because a partner vouched for its key. `trusted` still says the
   * card counts; this says who made that possible, because "we checked" and "our partner says they
   * checked" are different sentences.
   */
  attestedBy: z
    .object({
      issuer: z.string().min(1),
      keyId: z.string().min(1),
      digest: z.string().min(1),
      expiresAt: IsoDate,
    })
    .nullable(),
});
export type KnotriReputationCardSummary = z.infer<typeof KnotriReputationCardSummary>;

export const KnotriReputationImport = z.object({
  /** False when this exact claim was already imported: one card is one vote. */
  added: z.boolean(),
  summary: KnotriReputationCardSummary,
});
export type KnotriReputationImport = z.infer<typeof KnotriReputationImport>;

/**
 * A vouch for another deployment's signing key. It carries the subject's public key, because "key K
 * is issuer I" is useless to a receiver that has no way to check what K signs.
 */
export const KnotriReputationAttestation = z.object({
  version: z.literal("knotri.attestation/1"),
  subject: z.object({
    issuer: z.string().min(1),
    keyId: z.string().min(1),
    publicKeyPem: z.string().min(1),
    algorithm: z.literal("Ed25519"),
  }),
  /** The key doing the vouching. It has to be one this deployment already trusts. */
  attestedBy: z.object({ issuer: z.string().min(1), keyId: z.string().min(1) }),
  scope: z.string().min(1),
  issuedAt: IsoDate,
  /** Required: a vouch is about a relationship at a time, not a permanent grant. */
  expiresAt: IsoDate,
  digest: z.string().min(1),
  signature: z.object({ alg: z.literal("Ed25519"), value: z.string().min(1) }).nullable(),
});
export type KnotriReputationAttestation = z.infer<typeof KnotriReputationAttestation>;

/** One vouch as this Space recorded it, with what it is worth right now. */
export const KnotriReputationAttestationSummary = z.object({
  id: Id,
  digest: z.string().min(1),
  subject: z.object({ issuer: z.string().min(1), keyId: z.string().min(1) }),
  attester: z.object({ issuer: z.string().min(1), keyId: z.string().min(1) }),
  scope: z.string().min(1),
  issuedAt: IsoDate,
  expiresAt: IsoDate,
  /** True when a configured key vouched for it, intact, and the expiry has not passed. */
  trusted: z.boolean(),
  /**
   * True when the vouch is still in force but lapses within the notice window. Renewing is a
   * decision to make before the cards it lets in stop counting, not after.
   */
  expiringSoon: z.boolean(),
  /** True when this Space signed the vouch, so it can issue the next one itself. */
  renewable: z.boolean(),
  /** Stable codes: why it does or does not currently add a key. */
  problems: z.array(z.string()),
  importedBy: Id,
  importedAt: IsoDate,
  revocation: z.object({ at: IsoDate, by: Id, reason: z.string().min(1) }).nullable(),
});
export type KnotriReputationAttestationSummary = z.infer<typeof KnotriReputationAttestationSummary>;

export const KnotriReputationAttestationImport = z.object({
  /** False when the same vouch was already here. One document, one row. */
  added: z.boolean(),
  summary: KnotriReputationAttestationSummary,
});
export type KnotriReputationAttestationImport = z.infer<typeof KnotriReputationAttestationImport>;

/** Error codes the API may return; see ARD 10.4. Kept in one place so clients can switch on them. */
export const KNOTRI_ERROR_CODES = [
  "KNOTRI_COVENANT_NOT_FOUND",
  "KNOTRI_COVENANT_CONFLICT",
  "KNOTRI_PLAN_REJECTED",
  "KNOTRI_PLAN_INVALID",
  "KNOTRI_TASK_NOT_FOUND",
  "KNOTRI_TASK_STATE",
  "KNOTRI_WORKER_UNAVAILABLE",
  "KNOTRI_EVIDENCE_INCOMPLETE",
  "KNOTRI_RECEIPT_INVALID",
  "KNOTRI_APPROVAL_NOT_FOUND",
  "KNOTRI_APPROVAL_DECIDED",
  "KNOTRI_SCOPE_DENIED",
] as const;
export const KnotriErrorCode = z.enum(KNOTRI_ERROR_CODES);
export type KnotriErrorCode = z.infer<typeof KnotriErrorCode>;
