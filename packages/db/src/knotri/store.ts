import type {
  KnotriApproval,
  KnotriApprovalDecision,
  KnotriApprovalKind,
  KnotriApprovalState,
  KnotriAuditEntry,
  KnotriCovenantScope,
  KnotriCovenantStatus,
  KnotriCovenantVersion,
  KnotriDimensionCheck,
  KnotriDispatch,
  KnotriDispatchState,
  KnotriEvidenceRecord,
  KnotriGraph,
  KnotriGraphSource,
  KnotriPlanRepair,
  KnotriReceipt,
  KnotriTaskDetail,
  KnotriTaskState,
  KnotriTaskSummary,
  KnotriVerdict,
  KnotriVerdictKind,
} from "@rakazo/contracts";
import {
  KnotriApprovalDecision as ApprovalDecisionSchema,
  KnotriApprovalKind as ApprovalKindSchema,
  KnotriApprovalState as ApprovalStateSchema,
  KnotriCovenantScope as CovenantScopeSchema,
  KnotriCovenantStatus as CovenantStatusSchema,
  KnotriDimensionCheck as DimensionCheckSchema,
  KnotriDispatchMode as DispatchModeSchema,
  KnotriDispatchState as DispatchStateSchema,
  KnotriDissonanceReport as DissonanceReportSchema,
  KnotriEvidenceFidelity as EvidenceFidelitySchema,
  KnotriGraphSource as GraphSourceSchema,
  KnotriPlanRepair as PlanRepairSchema,
  KnotriTaskState as TaskStateSchema,
  KnotriVerdictKind as VerdictKindSchema,
} from "@rakazo/contracts";
import { z } from "zod";
import { readJsonColumn } from "../database/json-column.js";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";

/**
 * A plan repair is advisory: a row in another shape costs the reader its annotations, not the
 * verdict, so the fallback is "no repairs" rather than a rejection.
 */
const PlanRepairs = z.array(PlanRepairSchema);

/**
 * Dissonance decides whether a task blocks and why, so a row in another shape is rejected instead
 * of read as "no dissonance" - the one fallback that would silently clear a real finding.
 */
const Dissonance = DissonanceReportSchema;

/** The audit chain's own frame, written by `appendAudit`. A row in another shape breaks the chain. */
const AuditPayload = z.object({
  at: z.string().optional(),
  from: TaskStateSchema,
  to: TaskStateSchema,
  event: z.string(),
});

/**
 * Persistence for KNOTRI. Every function takes the client so a caller can pass a transaction, and
 * every read returns the wire shape from `@rakazo/contracts` rather than a Prisma row: the kernel
 * and the API should never see database column names.
 *
 * Stored strings are parsed on the way out. A row written by a newer release with a state this
 * build does not know fails loudly instead of being silently coerced into a wrong verdict.
 */

export type KnotriClient = Pick<
  PrismaClient,
  | "knotriCovenant"
  | "knotriTask"
  | "knotriGraph"
  | "knotriDispatch"
  | "knotriEvidence"
  | "knotriVerdict"
  | "knotriReceipt"
  | "knotriApproval"
  | "knotriAuditEntry"
  | "knotriHandoff"
  | "knotriWorkerClearance"
  | "knotriWorkerHold"
  | "knotriReputationCard"
  | "knotriReputationAttestation"
  | "knotriOrgPolicy"
  | "knotriPeerNotification"
>;

/** A client that can also open a transaction, for callers that need several writes to be atomic. */
export type KnotriTransactionalClient = KnotriClient & Pick<PrismaClient, "$transaction">;

const iso = (value: Date | null): string | null => (value ? value.toISOString() : null);
const isoRequired = (value: Date): string => value.toISOString();
const json = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;
/**
 * The same JSON-column narrowing, shared with the stores that write documents of their own. One
 * helper means one place where "opaque to the database" is spelled out.
 */
export const jsonColumn = json;

function toTask(row: {
  id: string;
  spaceId: string;
  botId: string | null;
  threadId: string | null;
  objective: string;
  state: string;
  covenantId: string;
  covenantVersion: number;
  covenantDigest: string;
  parentTaskId: string | null;
  deadlineAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): KnotriTaskSummary {
  return {
    id: row.id,
    spaceId: row.spaceId,
    botId: row.botId,
    threadId: row.threadId,
    state: TaskStateSchema.parse(row.state),
    objective: row.objective,
    covenantId: row.covenantId,
    covenantVersion: row.covenantVersion,
    covenantDigest: row.covenantDigest,
    parentTaskId: row.parentTaskId,
    deadlineAt: iso(row.deadlineAt),
    createdAt: isoRequired(row.createdAt),
    updatedAt: isoRequired(row.updatedAt),
  };
}

export function toCovenant(row: {
  id: string;
  spaceId: string;
  scope: string;
  ownerUserId: string | null;
  botId: string | null;
  name: string;
  version: number;
  digest: string;
  status: string;
  supersedesId: string | null;
  body: Prisma.JsonValue;
  createdBy: string;
  createdAt: Date;
}): KnotriCovenantVersion {
  return {
    id: row.id,
    spaceId: row.spaceId,
    scope: CovenantScopeSchema.parse(row.scope),
    ownerUserId: row.ownerUserId,
    botId: row.botId,
    name: row.name,
    version: row.version,
    digest: row.digest,
    status: CovenantStatusSchema.parse(row.status),
    supersedesId: row.supersedesId,
    body: row.body,
    createdBy: row.createdBy,
    createdAt: isoRequired(row.createdAt),
  };
}

export function toGraph(row: {
  id: string;
  taskId: string;
  revision: number;
  digest: string;
  source: string;
  body: Prisma.JsonValue;
  createdAt: Date;
}): KnotriGraph {
  return {
    id: row.id,
    taskId: row.taskId,
    revision: row.revision,
    digest: row.digest,
    source: GraphSourceSchema.parse(row.source),
    body: row.body,
    createdAt: isoRequired(row.createdAt),
  };
}

function toDispatch(row: {
  id: string;
  taskId: string;
  workerNodeId: string;
  provider: string;
  mode: string;
  rakazoRunId: string | null;
  requestDigest: string;
  state: string;
  ttlMs: number;
  startedAt: Date;
  endedAt: Date | null;
  error: string | null;
}): KnotriDispatch {
  return {
    id: row.id,
    taskId: row.taskId,
    workerNodeId: row.workerNodeId,
    provider: row.provider,
    mode: DispatchModeSchema.parse(row.mode),
    rakazoRunId: row.rakazoRunId,
    requestDigest: row.requestDigest,
    state: DispatchStateSchema.parse(row.state),
    ttlMs: row.ttlMs,
    startedAt: isoRequired(row.startedAt),
    endedAt: iso(row.endedAt),
    error: row.error,
  };
}

function toVerdict(row: {
  id: string;
  taskId: string;
  dispatchId: string;
  traceId: string;
  verdict: string;
  object: Prisma.JsonValue;
  semblance: Prisma.JsonValue;
  covenant: Prisma.JsonValue;
  confidence: number | null;
  repairs: Prisma.JsonValue;
  dissonance: Prisma.JsonValue | null;
  judgeModel: string | null;
  costMicros: number;
  decidedAt: Date;
  receiptId: string | null;
}): KnotriVerdict {
  return {
    id: row.id,
    taskId: row.taskId,
    dispatchId: row.dispatchId,
    traceId: row.traceId,
    verdict: VerdictKindSchema.parse(row.verdict),
    object: DimensionCheckSchema.parse(row.object),
    semblance: DimensionCheckSchema.parse(row.semblance),
    covenant: DimensionCheckSchema.parse(row.covenant),
    confidence: row.confidence,
    repairs: readJsonColumn(
      PlanRepairs,
      row.repairs,
      { table: "knotri_verdict", column: "repairs", id: row.id },
      { fallback: [] },
    ),
    dissonance:
      row.dissonance === null
        ? null
        : readJsonColumn(
            Dissonance,
            row.dissonance,
            { table: "knotri_verdict", column: "dissonance", id: row.id },
            "reject",
          ),
    judgeModel: row.judgeModel,
    costMicros: row.costMicros,
    decidedAt: isoRequired(row.decidedAt),
    receiptId: row.receiptId,
  };
}

export function toApproval(row: {
  id: string;
  taskId: string;
  dispatchId: string | null;
  kind: string;
  effectId: string | null;
  actionKey: string | null;
  state: string;
  decision: string | null;
  comment: string | null;
  decidedByUserId: string | null;
  decidedAt: Date | null;
  expiresAt: Date | null;
  patchDigest: string | null;
  createdAt: Date;
}): KnotriApproval {
  return {
    id: row.id,
    taskId: row.taskId,
    dispatchId: row.dispatchId,
    kind: ApprovalKindSchema.parse(row.kind),
    effectId: row.effectId,
    actionKey: row.actionKey,
    state: ApprovalStateSchema.parse(row.state),
    decision: row.decision ? ApprovalDecisionSchema.parse(row.decision) : null,
    comment: row.comment,
    decidedByUserId: row.decidedByUserId,
    decidedAt: iso(row.decidedAt),
    expiresAt: iso(row.expiresAt),
    patchDigest: row.patchDigest,
    createdAt: isoRequired(row.createdAt),
  };
}

function toReceipt(row: {
  id: string;
  taskId: string;
  version: number;
  merkleRoot: string;
  digest: string;
  signature: string | null;
  keyId: string | null;
  issuedAt: Date;
}): KnotriReceipt {
  return {
    id: row.id,
    taskId: row.taskId,
    version: row.version,
    merkleRoot: row.merkleRoot,
    digest: row.digest,
    signature: row.signature,
    keyId: row.keyId,
    issuedAt: isoRequired(row.issuedAt),
  };
}

export type NewCovenantVersion = {
  id: string;
  spaceId: string;
  scope: KnotriCovenantScope;
  ownerUserId?: string | null;
  botId?: string | null;
  name: string;
  version: number;
  digest: string;
  status?: KnotriCovenantStatus;
  supersedesId?: string | null;
  body: unknown;
  createdBy: string;
};

/** Writes one covenant version. Callers decide whether an older version is superseded. */
export async function insertCovenantVersion(
  client: KnotriClient,
  input: NewCovenantVersion,
): Promise<KnotriCovenantVersion> {
  const row = await client.knotriCovenant.create({
    data: {
      id: input.id,
      spaceId: input.spaceId,
      scope: input.scope,
      ownerUserId: input.ownerUserId ?? null,
      botId: input.botId ?? null,
      name: input.name,
      version: input.version,
      digest: input.digest,
      status: input.status ?? "active",
      supersedesId: input.supersedesId ?? null,
      body: json(input.body),
      createdBy: input.createdBy,
    },
  });
  return toCovenant(row);
}

export async function getCovenantVersion(
  client: KnotriClient,
  id: string,
): Promise<KnotriCovenantVersion | null> {
  const row = await client.knotriCovenant.findUnique({ where: { id } });
  return row ? toCovenant(row) : null;
}

/** The covenant in force for a person. A Space-scoped read: another Space's row is invisible. */
export async function getActivePersonalCovenant(
  client: KnotriClient,
  input: { spaceId: string; ownerUserId: string },
): Promise<KnotriCovenantVersion | null> {
  const row = await client.knotriCovenant.findFirst({
    where: {
      spaceId: input.spaceId,
      ownerUserId: input.ownerUserId,
      scope: "personal",
      status: "active",
    },
  });
  return row ? toCovenant(row) : null;
}

export async function listCovenantVersions(
  client: KnotriClient,
  input: { spaceId: string; scope?: KnotriCovenantScope; limit?: number },
): Promise<KnotriCovenantVersion[]> {
  const rows = await client.knotriCovenant.findMany({
    where: { spaceId: input.spaceId, ...(input.scope ? { scope: input.scope } : {}) },
    orderBy: [{ name: "asc" }, { version: "desc" }],
    take: input.limit ?? 50,
  });
  return rows.map(toCovenant);
}

/** Marks the previous active version superseded; the new row must already exist. */
export async function supersedeCovenant(
  client: KnotriClient,
  input: { previousId: string; nextId: string },
): Promise<void> {
  await client.knotriCovenant.updateMany({
    where: { id: input.previousId, status: "active" },
    data: { status: "superseded", supersedesId: input.nextId },
  });
}

export type NewTask = {
  id: string;
  spaceId: string;
  botId?: string | null;
  threadId?: string | null;
  userId?: string | null;
  traceId?: string | null;
  objective: string;
  state: KnotriTaskState;
  covenantId: string;
  covenantVersion: number;
  covenantDigest: string;
  priority?: number;
  rakazoTaskId?: string | null;
  parentTaskId?: string | null;
  /** The envelope this task was created from, when it was handed off rather than submitted. */
  handoffEnvelopeDigest?: string | null;
  deadlineAt?: string | null;
};

export async function insertTask(client: KnotriClient, input: NewTask): Promise<KnotriTaskSummary> {
  const row = await client.knotriTask.create({
    data: {
      id: input.id,
      spaceId: input.spaceId,
      botId: input.botId ?? null,
      threadId: input.threadId ?? null,
      userId: input.userId ?? null,
      traceId: input.traceId ?? null,
      objective: input.objective,
      state: input.state,
      covenantId: input.covenantId,
      covenantVersion: input.covenantVersion,
      covenantDigest: input.covenantDigest,
      priority: input.priority ?? 0,
      rakazoTaskId: input.rakazoTaskId ?? null,
      parentTaskId: input.parentTaskId ?? null,
      handoffEnvelopeDigest: input.handoffEnvelopeDigest ?? null,
      deadlineAt: input.deadlineAt ? new Date(input.deadlineAt) : null,
    },
  });
  return toTask(row);
}

export async function getTask(
  client: KnotriClient,
  input: { spaceId: string; taskId: string },
): Promise<KnotriTaskSummary | null> {
  const row = await client.knotriTask.findFirst({
    where: { id: input.taskId, spaceId: input.spaceId },
  });
  return row ? toTask(row) : null;
}

export async function listTasks(
  client: KnotriClient,
  input: { spaceId: string; state?: KnotriTaskState; limit?: number },
): Promise<KnotriTaskSummary[]> {
  const rows = await client.knotriTask.findMany({
    where: { spaceId: input.spaceId, ...(input.state ? { state: input.state } : {}) },
    orderBy: { createdAt: "desc" },
    take: input.limit ?? 50,
  });
  return rows.map(toTask);
}

/** What a recovery pass needs: the row's identity and the Space that scopes the rest of it. */
export type ResumableTask = { id: string; spaceId: string; userId: string | null };

/**
 * Every task nobody has decided yet, newest deadline first, across every Space. This is the one
 * query in the KNOTRI store that is not scoped to a Space: its caller runs at startup with no
 * request to scope to, and acts on each row through the row's own `spaceId`. Nothing else may use
 * it — a read that could return another tenant's task must not be reachable from a request.
 */
export async function listResumableTasks(
  client: KnotriClient,
  input: { states: KnotriTaskState[]; limit: number },
): Promise<ResumableTask[]> {
  const rows = await client.knotriTask.findMany({
    where: { state: { in: input.states } },
    // Oldest first: a task that has been waiting longest is the one closest to its deadline.
    orderBy: { updatedAt: "asc" },
    take: input.limit,
    select: { id: true, spaceId: true, userId: true },
  });
  return rows;
}

/**
 * The task a Rakazo run belongs to, if any. This is the only join a chat message needs: it lets a
 * reply carry its own verification badge without the caller knowing anything about dispatches.
 */
export async function getTaskByRunId(
  client: KnotriClient,
  input: { spaceId: string; runId: string },
): Promise<KnotriTaskSummary | null> {
  const dispatch = await client.knotriDispatch.findFirst({
    where: { rakazoRunId: input.runId, task: { spaceId: input.spaceId } },
    select: { taskId: true },
  });
  if (!dispatch) return null;
  return getTask(client, { spaceId: input.spaceId, taskId: dispatch.taskId });
}

/**
 * Applies the kernel's current state. `updatedAt` moves on its own, so two writers racing on the
 * same task leave the later row visible rather than a merged half-state.
 */
export async function setTaskState(
  client: KnotriClient,
  input: { taskId: string; state: KnotriTaskState; rakazoTaskId?: string | null },
): Promise<void> {
  await client.knotriTask.update({
    where: { id: input.taskId },
    data: {
      state: input.state,
      ...(input.rakazoTaskId !== undefined ? { rakazoTaskId: input.rakazoTaskId } : {}),
    },
  });
}

export type NewGraph = {
  id: string;
  taskId: string;
  revision: number;
  digest: string;
  source: KnotriGraphSource;
  body: unknown;
};

export async function insertGraph(client: KnotriClient, input: NewGraph): Promise<KnotriGraph> {
  const row = await client.knotriGraph.create({
    data: {
      id: input.id,
      taskId: input.taskId,
      revision: input.revision,
      digest: input.digest,
      source: input.source,
      body: json(input.body),
    },
  });
  return toGraph(row);
}

export async function getLatestGraph(
  client: KnotriClient,
  taskId: string,
): Promise<KnotriGraph | null> {
  const row = await client.knotriGraph.findFirst({
    where: { taskId },
    orderBy: { revision: "desc" },
  });
  return row ? toGraph(row) : null;
}

export type NewDispatch = {
  id: string;
  taskId: string;
  workerNodeId: string;
  provider: string;
  mode: KnotriDispatch["mode"];
  rakazoRunId?: string | null;
  subgraph: unknown;
  /** The message verbatim. Null only for dispatches recorded before resumable dispatch existed. */
  body?: unknown;
  requestDigest: string;
  state: KnotriDispatchState;
  ttlMs: number;
};

export async function insertDispatch(
  client: KnotriClient,
  input: NewDispatch,
): Promise<KnotriDispatch> {
  const row = await client.knotriDispatch.create({
    data: {
      id: input.id,
      taskId: input.taskId,
      workerNodeId: input.workerNodeId,
      provider: input.provider,
      mode: input.mode,
      rakazoRunId: input.rakazoRunId ?? null,
      subgraph: json(input.subgraph),
      ...(input.body === undefined ? {} : { body: json(input.body) }),
      requestDigest: input.requestDigest,
      state: input.state,
      ttlMs: input.ttlMs,
    },
  });
  return toDispatch(row);
}

export async function updateDispatch(
  client: KnotriClient,
  input: {
    dispatchId: string;
    state: KnotriDispatchState;
    rakazoRunId?: string | null;
    endedAt?: string | null;
    error?: string | null;
  },
): Promise<void> {
  await client.knotriDispatch.update({
    where: { id: input.dispatchId },
    data: {
      state: input.state,
      ...(input.rakazoRunId !== undefined ? { rakazoRunId: input.rakazoRunId } : {}),
      ...(input.endedAt !== undefined
        ? { endedAt: input.endedAt ? new Date(input.endedAt) : null }
        : {}),
      ...(input.error !== undefined ? { error: input.error } : {}),
    },
  });
}

export async function listDispatches(
  client: KnotriClient,
  taskId: string,
): Promise<KnotriDispatch[]> {
  const rows = await client.knotriDispatch.findMany({
    where: { taskId },
    orderBy: { startedAt: "asc" },
  });
  return rows.map(toDispatch);
}

export type NewEvidence = {
  id: string;
  dispatchId: string;
  digest: string;
  fidelity: KnotriEvidenceRecord["fidelity"];
  body: unknown;
  artifactRefs: string[];
};

/** Evidence is write-once: the same digest for a dispatch is ignored, never overwritten. */
export async function insertEvidence(
  client: KnotriClient,
  input: NewEvidence,
): Promise<{ created: boolean }> {
  const existing = await client.knotriEvidence.findUnique({
    where: { dispatchId_digest: { dispatchId: input.dispatchId, digest: input.digest } },
    select: { id: true },
  });
  if (existing) return { created: false };
  await client.knotriEvidence.create({
    data: {
      id: input.id,
      dispatchId: input.dispatchId,
      digest: input.digest,
      fidelity: EvidenceFidelitySchema.parse(input.fidelity),
      body: json(input.body),
      artifactRefs: input.artifactRefs,
    },
  });
  return { created: true };
}

export async function listEvidence(
  client: KnotriClient,
  dispatchId: string,
): Promise<KnotriEvidenceRecord[]> {
  const rows = await client.knotriEvidence.findMany({
    where: { dispatchId },
    orderBy: { receivedAt: "asc" },
  });
  return rows.map((row) => ({
    id: row.id,
    dispatchId: row.dispatchId,
    digest: row.digest,
    fidelity: EvidenceFidelitySchema.parse(row.fidelity),
    artifactRefs: row.artifactRefs,
    receivedAt: isoRequired(row.receivedAt),
  }));
}

export type NewVerdict = {
  id: string;
  taskId: string;
  dispatchId: string;
  traceId: string;
  verdict: KnotriVerdictKind;
  object: KnotriDimensionCheck;
  semblance: KnotriDimensionCheck;
  covenant: KnotriDimensionCheck;
  confidence?: number | null;
  disposition: string;
  repairs: KnotriPlanRepair[];
  dissonance?: KnotriVerdict["dissonance"];
  judgeModel?: string | null;
  costMicros?: number;
  decidedAt: string;
  receiptId?: string | null;
};

export async function insertVerdict(
  client: KnotriClient,
  input: NewVerdict,
): Promise<KnotriVerdict> {
  const row = await client.knotriVerdict.create({
    data: {
      id: input.id,
      taskId: input.taskId,
      dispatchId: input.dispatchId,
      traceId: input.traceId,
      verdict: input.verdict,
      object: json(input.object),
      semblance: json(input.semblance),
      covenant: json(input.covenant),
      confidence: input.confidence ?? null,
      disposition: input.disposition,
      repairs: json(input.repairs),
      ...(input.dissonance ? { dissonance: json(input.dissonance) } : {}),
      judgeModel: input.judgeModel ?? null,
      costMicros: input.costMicros ?? 0,
      decidedAt: new Date(input.decidedAt),
      receiptId: input.receiptId ?? null,
    },
  });
  return toVerdict(row);
}

export async function listVerdicts(
  client: KnotriClient,
  input: {
    spaceId: string;
    taskId?: string;
    verdict?: KnotriVerdictKind;
    since?: string;
    limit?: number;
  },
): Promise<KnotriVerdict[]> {
  const rows = await client.knotriVerdict.findMany({
    where: {
      task: { spaceId: input.spaceId },
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(input.verdict ? { verdict: input.verdict } : {}),
      ...(input.since ? { decidedAt: { gte: new Date(input.since) } } : {}),
    },
    orderBy: { decidedAt: "desc" },
    take: input.limit ?? 50,
  });
  return rows.map(toVerdict);
}

export type NewApproval = {
  id: string;
  taskId: string;
  dispatchId?: string | null;
  kind: KnotriApprovalKind;
  effectId?: string | null;
  actionKey?: string | null;
  expiresAt?: string | null;
};

export async function insertApproval(
  client: KnotriClient,
  input: NewApproval,
): Promise<KnotriApproval> {
  const row = await client.knotriApproval.create({
    data: {
      id: input.id,
      taskId: input.taskId,
      dispatchId: input.dispatchId ?? null,
      kind: input.kind,
      effectId: input.effectId ?? null,
      actionKey: input.actionKey ?? null,
      state: "pending",
      expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
    },
  });
  return toApproval(row);
}

/**
 * Records a decision once. A second decision loses the race and returns the stored row, so an
 * approval cannot be flipped after the action it authorised already ran.
 */
export async function decideApproval(
  client: KnotriClient,
  input: {
    id: string;
    decision: KnotriApprovalDecision;
    decidedByUserId: string;
    decidedAt: string;
    comment?: string | null;
    patchDigest?: string | null;
  },
): Promise<{ updated: boolean; approval: KnotriApproval | null }> {
  const result = await client.knotriApproval.updateMany({
    where: { id: input.id, state: "pending" },
    data: {
      state: "decided",
      decision: input.decision,
      decidedByUserId: input.decidedByUserId,
      decidedAt: new Date(input.decidedAt),
      comment: input.comment ?? null,
      patchDigest: input.patchDigest ?? null,
    },
  });
  const row = await client.knotriApproval.findUnique({ where: { id: input.id } });
  return { updated: result.count === 1, approval: row ? toApproval(row) : null };
}

/**
 * Retires the questions a replaced plan was asking. A pending approval names a step, so once that
 * step is gone the card in the approval center would answer a question nobody is asking any more.
 * Steps that survived the revision keep theirs: it is still the same question.
 */
export async function expireOrphanApprovals(
  client: KnotriClient,
  input: { taskId: string; removedStepIds: readonly string[] },
): Promise<number> {
  if (input.removedStepIds.length === 0) return 0;
  const result = await client.knotriApproval.updateMany({
    where: {
      taskId: input.taskId,
      state: "pending",
      actionKey: { in: [...input.removedStepIds] },
    },
    data: { state: "expired" },
  });
  return result.count;
}

export async function listApprovals(
  client: KnotriClient,
  input: {
    spaceId: string;
    kind?: KnotriApprovalKind;
    state?: KnotriApprovalState;
    taskId?: string;
    limit?: number;
  },
): Promise<KnotriApproval[]> {
  const rows = await client.knotriApproval.findMany({
    where: {
      task: { spaceId: input.spaceId },
      ...(input.kind ? { kind: input.kind } : {}),
      ...(input.state ? { state: input.state } : {}),
      ...(input.taskId ? { taskId: input.taskId } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: input.limit ?? 50,
  });
  return rows.map(toApproval);
}

export async function getApproval(
  client: KnotriClient,
  input: { spaceId: string; id: string },
): Promise<KnotriApproval | null> {
  const row = await client.knotriApproval.findFirst({
    where: { id: input.id, task: { spaceId: input.spaceId } },
  });
  return row ? toApproval(row) : null;
}

/** Appends audit entries in order. `seq` is the chain position, so a duplicate is a replay. */
export async function appendAudit(
  client: KnotriClient,
  input: { taskId: string; entries: KnotriAuditEntry[] },
): Promise<number> {
  if (input.entries.length === 0) return 0;
  const result = await client.knotriAuditEntry.createMany({
    data: input.entries.map((entry) => ({
      taskId: input.taskId,
      seq: entry.seq,
      prevDigest: entry.prevDigest,
      digest: entry.digest,
      payload: json({ at: entry.at, from: entry.from, to: entry.to, event: entry.event }),
      at: new Date(entry.at),
    })),
    skipDuplicates: true,
  });
  return result.count;
}

export async function readAudit(client: KnotriClient, taskId: string): Promise<KnotriAuditEntry[]> {
  const rows = await client.knotriAuditEntry.findMany({
    where: { taskId },
    orderBy: { seq: "asc" },
  });
  return rows.map(toAuditEntry);
}

export function toAuditEntry(row: {
  taskId: string;
  seq: number;
  prevDigest: string | null;
  digest: string;
  payload: unknown;
  at: Date;
}): KnotriAuditEntry {
  const payload = readJsonColumn(
    AuditPayload,
    row.payload,
    { table: "knotri_audit_entry", column: "payload", id: `${row.taskId}#${row.seq}` },
    "reject",
  );
  return {
    seq: row.seq,
    at: payload.at ?? isoRequired(row.at),
    from: payload.from,
    to: payload.to,
    event: payload.event,
    digest: row.digest,
    prevDigest: row.prevDigest,
  };
}

export type NewReceipt = {
  id: string;
  taskId: string;
  version: number;
  merkleRoot: string;
  digest: string;
  /** base64url Ed25519 signature over the receipt envelope; null on an unsigned draft. */
  signature?: string | null;
  keyId?: string | null;
  body: unknown;
};

/** Receipts are immutable; a second issue for the same task version is a caller bug. */
export async function insertReceipt(
  client: KnotriClient,
  input: NewReceipt,
): Promise<KnotriReceipt> {
  const row = await client.knotriReceipt.create({
    data: {
      id: input.id,
      taskId: input.taskId,
      version: input.version,
      merkleRoot: input.merkleRoot,
      digest: input.digest,
      signature: input.signature ?? null,
      keyId: input.keyId ?? null,
      body: json(input.body),
    },
  });
  return toReceipt(row);
}

export async function getReceiptForTask(
  client: KnotriClient,
  input: { spaceId: string; taskId: string },
): Promise<KnotriReceipt | null> {
  const row = await client.knotriReceipt.findFirst({
    where: { taskId: input.taskId, task: { spaceId: input.spaceId } },
    orderBy: { version: "desc" },
  });
  return row ? toReceipt(row) : null;
}

export async function getReceiptById(
  client: KnotriClient,
  input: { spaceId: string; id: string },
): Promise<KnotriReceipt | null> {
  const row = await client.knotriReceipt.findFirst({
    where: { id: input.id, task: { spaceId: input.spaceId } },
  });
  return row ? toReceipt(row) : null;
}

/** Everything the task page shows, assembled from one Space-scoped read per table. */
export async function getTaskDetail(
  client: KnotriClient,
  input: { spaceId: string; taskId: string },
): Promise<KnotriTaskDetail | null> {
  const task = await getTask(client, input);
  if (!task) return null;
  const [graph, dispatches, verdicts, approvals, receipt, audit] = await Promise.all([
    getLatestGraph(client, task.id),
    listDispatches(client, task.id),
    listVerdicts(client, { spaceId: input.spaceId, taskId: task.id, limit: 200 }),
    listApprovals(client, { spaceId: input.spaceId, taskId: task.id, limit: 200 }),
    getReceiptForTask(client, input),
    readAudit(client, task.id),
  ]);
  return { ...task, graph, dispatches, verdicts, approvals, receipt, audit };
}
