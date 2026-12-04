import type { KnotriRunGateway, WorkerTarget } from "@rakazo/adapters";
import { createInProcessWorker, createRakazoRunGateway } from "@rakazo/adapters";
import type {
  KnotriApproval,
  KnotriApprovalDecisionInput,
  KnotriApprovalListFilter,
  KnotriAuditExport,
  KnotriCovenantScope,
  KnotriCovenantVersion,
  KnotriDispatchOutput,
  KnotriGraph,
  KnotriReceipt,
  KnotriStats,
  KnotriSubmitInput,
  KnotriTaskDetail,
  KnotriTaskState,
  KnotriTaskSummary,
  KnotriTemplate,
  KnotriVerdict,
  KnotriVerdictListFilter,
} from "@rakazo/contracts";
import { pollUntil } from "@rakazo/core";
import type { Db, KnotriClient } from "@rakazo/db";
import {
  decideApproval as decideApprovalRow,
  expireOrphanApprovals,
  getCovenantVersion,
  getLatestGraph,
  getTask,
  getTaskByRunId,
  getTaskRestorePoint,
  insertApproval,
  insertCovenantVersion,
  insertDispatch,
  insertEvidence,
  insertGraph,
  insertVerdict,
  listApprovals,
  listCovenantVersions,
  listGraphs,
  listTasks,
  listVerdicts,
  organizationRole,
  readAudit,
  setTaskState,
  supersedeCovenant,
  updateDispatch,
} from "@rakazo/db";
import type {
  AuditEntry,
  KnotriKernel,
  ReceiptSigner,
  TrustedEnvelopeKey,
  TrustedReputationKey,
} from "@rakazo/knotri";
import {
  createKernel,
  DispatchMessageSchema,
  digestOf,
  EffectiveCovenantSchema,
  IllegalTransitionError,
  KernelRestoreError,
  PlanningRejectedError,
  SemblanceGraphSchema,
  TaskEventSchema,
  WorkerRegistry,
} from "@rakazo/knotri";
import { bestEffort } from "@rakazo/logging";
import { appendWithAudit, mirrorTaskAudit } from "./audit-journal.js";
import { createAutoReseal } from "./auto-reseal.js";
import { KnotriConflictError, KnotriNotFoundError } from "./errors.js";
import { createWorkerFleet } from "./fleet.js";
import type { HandoffRequest } from "./handoff.js";
import { createHandoff } from "./handoff.js";
import { createHttpPeerDelivery } from "./peer-notifications.js";
import { toSemblanceGraph } from "./plan-mapping.js";
import { createPolicies } from "./policies.js";
import { createPolicyImpact } from "./policy-impact.js";
import { createReceiptPort } from "./receipt-port.js";
import { createKnotriReceipts } from "./receipts.js";
import { resolveDeploymentKeys, resolvePeerEndpoints } from "./signing.js";
import { createTaskActions } from "./task-actions.js";
import { createTaskReads } from "./task-reads.js";
import { decisionsOf, IN_FLIGHT } from "./task-states.js";
import { readTaskStats } from "./task-stats.js";
import { createTaskSubmit } from "./task-submit.js";
import { KNOTRI_TEMPLATES } from "./templates.js";

/**
 * The KNOTRI service: the only place where the pure kernel meets Rakazo. It owns three things the
 * kernel deliberately does not: persistence, the worker registry, and turning a terminal run into
 * a verdict plus a receipt draft.
 *
 * A task outlives the kernel that holds it. Every entry point that touches a live task rebuilds it
 * from its rows when this process has not seen it yet, so a restart costs a task its place in memory
 * and nothing else. Supervision is the other half: a dispatched task is polled until its evidence
 * arrives, and a task caught mid-flight by a restart is picked up again the next time anybody looks
 * at it.
 */

export type KnotriActor = { userId: string; spaceId: string };

export type KnotriServiceOptions = {
  /**
   * The full client, not just the `knotri_*` slice: a policy is published by an organization admin,
   * and resolving that role means reading `spaces` and `member` as well.
   */
  prisma: Db & Parameters<typeof createRakazoRunGateway>[0];
  /** Injected in tests; defaults to the in-process Rakazo worker. */
  workers?: WorkerRegistry;
  gateway?: KnotriRunGateway;
  /** Signs receipts. Defaults to the deployment key from env, or an ephemeral one. */
  signer?: ReceiptSigner;
  /** Keys a handoff envelope may be signed with. Defaults to env, then to this deployment's own. */
  handoffKeys?: readonly TrustedEnvelopeKey[];
  /** Keys a reputation card may be signed with. Defaults to env, then to this deployment's own. */
  reputationKeys?: readonly TrustedReputationKey[];
  now?: () => string;
  ids?: (prefix: string) => string;
  /**
   * Reads a dispatched task's run until it finishes. Off by default so a test that drives `collect`
   * itself stays deterministic; the router turns it on.
   */
  autoCollect?: boolean;
  collectIntervalMs?: number;
  /** How many times one supervision pass polls before giving up. A later reader starts a new one. */
  maxCollectAttempts?: number;
};

export type KnotriService = ReturnType<typeof createKnotriService>;

export function createKnotriService(options: KnotriServiceOptions) {
  const { prisma } = options;
  const now = options.now ?? (() => new Date().toISOString());
  const ids = options.ids ?? ((prefix: string) => `${prefix}-${crypto.randomUUID()}`);
  const kernels = new Map<string, KnotriKernel>();
  const { signer, handoffKeys, reputationKeys } = resolveDeploymentKeys(options);
  const receipts = createKnotriReceipts({ prisma, signer, now, ids });
  const receiptPort = createReceiptPort(receipts);
  const autoCollect = options.autoCollect ?? false;
  const collectIntervalMs = options.collectIntervalMs ?? 2000;
  /** 900 looks at two seconds apart: the default dispatch TTL, with room for one slow run. */
  const maxCollectAttempts = options.maxCollectAttempts ?? 900;
  /** Tasks with a supervision loop already running in this process. */
  const supervised = new Set<string>();

  const workers =
    options.workers ??
    (() => {
      const registry = new WorkerRegistry();
      const gateway =
        options.gateway ??
        createRakazoRunGateway(prisma as Parameters<typeof createRakazoRunGateway>[0]);
      registry.register(
        createInProcessWorker({
          gateway,
          resolveTarget: async (taskId) => {
            const row = await prisma.knotriTask.findUnique({
              where: { id: taskId },
              select: { spaceId: true, botId: true, threadId: true, userId: true },
            });
            if (!row?.botId || !row.threadId || !row.userId) return null;
            return {
              spaceId: row.spaceId,
              botId: row.botId,
              threadId: row.threadId,
              userId: row.userId,
            } satisfies WorkerTarget;
          },
          now,
        }),
      );
      return registry;
    })();

  /** Ranking from this Space's own record, the cards that carry it across deployments, and the
   * vouches that let a card be checked without a redeploy. `deliver` is set only when the deployment
   * has said where its peers are; until then notices queue instead of being lost. */
  const peerEndpoints = resolvePeerEndpoints();
  const { workerPolicy, reputation, attestations, notifications, rollup } = createWorkerFleet({
    prisma,
    now,
    ids,
    workers,
    signer,
    reputationKeys,
    ...(peerEndpoints.size > 0 ? { deliver: createHttpPeerDelivery(peerEndpoints) } : {}),
  });

  function kernelFor(): KnotriKernel {
    return createKernel({ workers, clock: { now } });
  }

  /** Tasks whose dispatch predates stored messages: there is no coordinate to poll. */
  const noHandle = new Set<string>();

  /**
   * The kernel that owns a task, rebuilt from its rows when this process has not seen it. Callers
   * treat the result as live: dispatching, polling and approving all work on a restored task.
   */
  async function loadKernel(spaceId: string, taskId: string): Promise<KnotriKernel> {
    const live = kernels.get(taskId);
    if (live) return live;

    const point = await getTaskRestorePoint(prisma, { spaceId, taskId });
    if (!point) throw new KnotriNotFoundError(`Task ${taskId}`);

    const covenant = EffectiveCovenantSchema.safeParse(point.covenantBody);
    if (!covenant.success) {
      throw new KnotriConflictError(
        "This task's covenant snapshot is missing, so it cannot be resumed. Submit it again.",
      );
    }
    const graph = point.graph ? SemblanceGraphSchema.safeParse(point.graph.body) : null;
    if (!graph?.success) {
      throw new KnotriConflictError("This task has no readable plan, so it cannot be resumed.");
    }

    // The message is the coordinate the executor was given. Without it there is nothing to poll,
    // so a task from before dispatch bodies were stored comes back without a handle, not broken.
    const message = point.dispatch ? DispatchMessageSchema.safeParse(point.dispatch.body) : null;
    const runId = point.dispatch?.rakazoRunId ?? null;
    const ref =
      point.dispatch && message?.success && runId !== null
        ? {
            dispatchId: point.dispatch.id,
            traceId: message.data.traceId,
            nodeId: point.dispatch.workerNodeId,
            handle: `run:${runId}`,
          }
        : null;

    const traceId =
      point.task.traceId ?? (message?.success ? message.data.traceId : null) ?? `trace-${taskId}`;
    // The chain is replayed, so every stored hop has to name a transition the machine knows. An
    // unknown one means the row was edited, and a replayed chain from edited rows proves nothing.
    const audit: AuditEntry[] = [];
    for (const entry of point.audit) {
      const event = TaskEventSchema.safeParse(entry.event);
      if (!event.success) {
        throw new KnotriConflictError(
          `Audit entry #${entry.seq} records an unknown transition (${entry.event}), so this task cannot be resumed.`,
        );
      }
      audit.push({ ...entry, event: event.data });
    }

    const kernel = kernelFor();
    try {
      kernel.restore({
        taskId,
        traceId,
        state: point.task.state,
        covenant: covenant.data,
        graph: graph.data,
        // The plan's version travels with it. A rebuild that started counting from one would let
        // the next revision collide with a row that already exists.
        revision: point.graph?.revision ?? 1,
        approvals: decisionsOf(point.approvals, traceId),
        audit,
        dispatch: message?.success ? message.data : null,
        ref,
      });
    } catch (error) {
      if (error instanceof KernelRestoreError) {
        throw new KnotriConflictError(`This task cannot be resumed: ${error.problems.join(", ")}`);
      }
      throw error;
    }

    // A provider that only answers for runs it started itself would leave this task unpollable.
    if (ref && message?.success) {
      await workers.get(ref.nodeId)?.resume?.(ref, message.data);
    } else if (!ref && point.dispatch) {
      noHandle.add(taskId);
    }

    kernels.set(taskId, kernel);
    return kernel;
  }

  const { requireTask, readDetail } = createTaskReads(prisma);

  /**
   * Dispatch, and record what the gate decided. An approval request becomes a row so the approval
   * center can list it, and the task waits: nothing has been sent to an executor yet.
   */
  async function dispatchTask(actor: KnotriActor, taskId: string): Promise<KnotriDispatchOutput> {
    await requireTask(actor, taskId);
    const kernel = await loadKernel(actor.spaceId, taskId);

    // Dispatching twice would start a second run under the same task, so a task that is already
    // moving or already decided is refused here rather than by an illegal transition deep inside.
    const state = kernel.view(taskId).state;
    if (IN_FLIGHT.includes(state)) {
      throw new KnotriConflictError(`This task is already ${state.replace(/_/g, " ")}`);
    }
    if (state === "harmonized" || state === "cancelled") {
      throw new KnotriConflictError(`This task is ${state} and will not run again`);
    }

    // How each worker has behaved in this Space, measured from verdicts already on disk. The
    // kernel orders candidates by it; it never overrules a clearance or a red line. Kept in scope so
    // the audit row can say what the winning score was at the moment the choice was made.
    const workerScores = await workerPolicy.scores(actor.spaceId);
    let outcome: Awaited<ReturnType<KnotriKernel["dispatch"]>>;
    try {
      outcome = await kernel.dispatch(taskId, { workerScores });
    } catch (error) {
      // The state guard above covers the states a person can reach from the UI. This covers the
      // rest: a stale client pressing dispatch twice must get a conflict, not a server failure.
      if (error instanceof IllegalTransitionError) {
        throw new KnotriConflictError(`This task cannot be dispatched from ${error.from}`);
      }
      throw error;
    }

    if (outcome.kind === "awaiting_approval") {
      const approvalIds: string[] = [];
      for (const request of outcome.requests) {
        const existing = await prisma.knotriApproval.findFirst({
          where: { taskId, actionKey: request.stepId, state: "pending" },
          select: { id: true },
        });
        if (existing) {
          approvalIds.push(existing.id);
          continue;
        }
        const row = await insertApproval(prisma, {
          id: ids("approval"),
          taskId,
          kind: "covenant",
          actionKey: request.stepId,
        });
        approvalIds.push(row.id);
      }
      await setTaskState(prisma, { taskId, state: "awaiting_human" });
      await appendWithAudit(prisma, actor, { taskId, entries: kernel.view(taskId).audit });
      return {
        kind: "awaiting_approval",
        dispatchId: null,
        runId: null,
        blockReasons: outcome.requests.flatMap((request) => request.verdict.reasons),
        approvalIds,
      };
    }

    if (outcome.kind === "blocked") {
      await setTaskState(prisma, { taskId, state: "blocked" });
      await appendWithAudit(prisma, actor, { taskId, entries: kernel.view(taskId).audit });
      return {
        kind: "blocked",
        dispatchId: null,
        runId: null,
        blockReasons: [
          outcome.negotiation.reason,
          outcome.negotiation.detail,
          ...outcome.negotiation.suggest,
        ],
        approvalIds: [],
      };
    }

    await insertDispatch(prisma, {
      id: outcome.message.msgId,
      taskId,
      workerNodeId: outcome.ref.nodeId,
      provider: "rakazo",
      mode: "in_process",
      rakazoRunId: outcome.ref.handle.replace(/^run:/, ""),
      subgraph: outcome.message.subgraph,
      body: outcome.message,
      requestDigest: digestOf(outcome.message),
      state: "dispatched",
      ttlMs: outcome.message.output.ttlMs,
    });
    noHandle.delete(taskId);
    await setTaskState(prisma, { taskId, state: "dispatched" });
    const chosen = workerScores[outcome.ref.nodeId];
    await appendWithAudit(prisma, actor, {
      taskId,
      entries: kernel.view(taskId).audit,
      // The score never becomes an event of its own — it is derived, and a log of derived numbers
      // is a log nobody can audit. The decision is the event, and this is the number behind it.
      details: {
        dispatch: {
          worker: outcome.ref.nodeId,
          score: chosen ? Math.round(chosen.score * 1000) / 1000 : null,
          samples: chosen?.samples ?? 0,
          candidates: Object.values(workerScores).filter(
            (entry) => !entry.quarantined && entry.samples > 0,
          ).length,
        },
      },
    });
    // Nothing else is watching the run. Start the loop that turns it into a verdict.
    supervise(actor, taskId);
    return {
      kind: "dispatched",
      dispatchId: outcome.message.msgId,
      runId: outcome.ref.handle.replace(/^run:/, ""),
      blockReasons: [],
      approvalIds: [],
    };
  }

  /**
   * Reads a dispatched task's run until it settles. Fire-and-forget on purpose: `dispatch` must
   * answer as soon as the run exists, and a task whose pass dies is picked up again by the next
   * reader instead of being lost.
   */
  function supervise(actor: KnotriActor, taskId: string): void {
    if (!autoCollect || supervised.has(taskId)) return;
    supervised.add(taskId);
    const pass = pollUntil(
      async () => {
        const result = await collectTask(actor, taskId);
        return IN_FLIGHT.includes(result.state) ? null : result;
      },
      {
        intervalMs: collectIntervalMs,
        // A pass that runs out is not a failure: the task keeps its state and the next reader
        // starts another one.
        timeoutMs: collectIntervalMs * maxCollectAttempts,
        onTimeout: () => null,
      },
    ).finally(() => supervised.delete(taskId));
    void bestEffort(`knotri: supervise ${taskId}`, pass);
  }

  /**
   * Polls once and, when the run is finished, stores its evidence and verdict. Separate from
   * `supervise` so the same path serves a person pressing refresh.
   */
  async function collectTask(
    actor: KnotriActor,
    taskId: string,
  ): Promise<{ state: KnotriTaskState; verdict: KnotriVerdict | null }> {
    const kernel = await loadKernel(actor.spaceId, taskId);
    if (noHandle.has(taskId)) {
      throw new KnotriConflictError(
        "This run was dispatched before KNOTRI kept its dispatch record, so it cannot be read back. Cancel it and dispatch again.",
      );
    }

    const events = await kernel.poll(taskId);
    const completed = events.find((event) => event.kind === "completed");
    if (completed?.kind !== "completed") {
      const state = kernel.view(taskId).state;
      await setTaskState(prisma, { taskId, state });
      return { state, verdict: null };
    }

    const bundle = completed.bundle;
    // Two API replicas can read the same run. One completion earns one verdict, so whichever gets
    // here second leaves the tables alone instead of writing a second opinion of the same run.
    const judged = await prisma.knotriVerdict.findFirst({
      where: { dispatchId: bundle.dispatchId },
      select: { id: true },
    });
    if (judged) return actions.settleDecidedRun(actor, taskId, bundle.dispatchId);

    await insertEvidence(prisma, {
      id: ids("evidence"),
      dispatchId: bundle.dispatchId,
      digest: digestOf(bundle),
      fidelity: "full",
      body: bundle,
      artifactRefs: [
        ...bundle.artifact.screenshots.map((artifact) => artifact.ref),
        ...bundle.artifact.files.map((artifact) => artifact.ref),
      ],
    });

    const verdict = await kernel.ingest(bundle);
    const view = kernel.view(taskId);
    const stored = await insertVerdict(prisma, {
      id: ids("verdict"),
      taskId,
      dispatchId: bundle.dispatchId,
      traceId: verdict.traceId,
      verdict: verdict.verdict,
      object: verdict.object,
      semblance: verdict.semblance,
      covenant: verdict.covenant,
      confidence: null,
      disposition: verdict.verdict === "harmonized" ? "archived" : "awaiting_human",
      repairs: verdict.repairs,
      dissonance: verdict.dissonance ?? null,
      decidedAt: now(),
    });
    await updateDispatch(prisma, {
      dispatchId: bundle.dispatchId,
      state: "finished",
      endedAt: now(),
    });
    // The receipt commits to the audit head, so the chain has to be written first...
    await appendWithAudit(prisma, actor, { taskId, entries: view.audit });

    let receipt: KnotriReceipt | null = null;
    if (verdict.verdict === "harmonized") {
      receipt = await receipts.issue(actor.spaceId, taskId, view, stored);
    }

    // ...and the state is written last, so a task that reads as harmonized always has its receipt.
    // A process that dies in between leaves a task in flight with a decided verdict, which
    // `settleDecidedRun` finishes on the next pass.
    await setTaskState(prisma, { taskId, state: view.state });

    // A repair is a new plan, so it gets a row like any other revision. Without it a restart would
    // rebuild the task with the plan the evidence already showed was wrong.
    if (verdict.verdict === "repaired") {
      await insertGraph(prisma, {
        id: ids("graph"),
        taskId,
        revision: view.revision,
        digest: digestOf(view.graph),
        source: "repair",
        body: view.graph,
      });
    }

    return { state: view.state, verdict: { ...stored, receiptId: receipt?.id ?? null } };
  }

  const handoffPort = createHandoff({
    prisma,
    now,
    ids,
    requireTask,
    loadKernel,
    readDetail,
    newKernel: kernelFor,
    signer,
    envelopeKeys: handoffKeys,
  });
  const policies = createPolicies({
    prisma,
    now,
    ids,
    organizationOf: async (spaceId) => {
      const space = await prisma.space.findUnique({
        where: { id: spaceId },
        select: { organizationId: true },
      });
      return space?.organizationId ?? null;
    },
    roleOf: async (actor) => {
      const space = await prisma.space.findUnique({
        where: { id: actor.spaceId },
        select: { organizationId: true },
      });
      if (!space) return null;
      const member = await prisma.member.findFirst({
        where: { organizationId: space.organizationId, userId: actor.userId },
        select: { role: true },
      });
      return member ? organizationRole(member.role) : null;
    },
    impact: createPolicyImpact({ prisma }),
  });
  const autoReseal = createAutoReseal({ prisma, receipts, policies });
  const taskSubmit = createTaskSubmit({
    prisma,
    ids,
    kernelFor,
    policies,
    remember: (taskId, kernel) => kernels.set(taskId, kernel),
  });
  const actions = createTaskActions({
    prisma,
    now,
    requireTask,
    loadKernel,
    dispatch: dispatchTask,
    issueReceipt: (spaceId, taskId, view, verdict) =>
      receipts.issue(spaceId, taskId, view, verdict),
  });

  return {
    policies,

    async listCovenants(
      actor: KnotriActor,
      input: { scope?: KnotriCovenantScope },
    ): Promise<{ items: KnotriCovenantVersion[] }> {
      return { items: await listCovenantVersions(prisma, { spaceId: actor.spaceId, ...input }) };
    },

    /**
     * Saves a new version and supersedes the old one in a single read-modify-write. A caller that
     * edited a version somebody else already replaced is refused rather than silently overwritten.
     */
    async saveCovenant(
      actor: KnotriActor,
      input: {
        scope: KnotriCovenantScope;
        name: string;
        expectedVersion: number;
        body: unknown;
        botId?: string;
      },
    ): Promise<KnotriCovenantVersion> {
      const existing = await listCovenantVersions(prisma, {
        spaceId: actor.spaceId,
        scope: input.scope,
      });
      const current = existing.find((item) => item.name === input.name);
      const currentVersion = current?.version ?? 0;
      if (currentVersion !== input.expectedVersion) {
        throw new KnotriConflictError(
          `Covenant ${input.name} is at version ${currentVersion}, not ${input.expectedVersion}`,
        );
      }
      // The old version has to stop being `active` first: a partial unique index allows only one
      // active personal covenant per user, so inserting before superseding would collide.
      const nextId = ids("cv");
      return prisma.$transaction(async (tx: KnotriClient) => {
        if (current) {
          await supersedeCovenant(tx, { previousId: current.id, nextId });
        }
        return insertCovenantVersion(tx, {
          id: nextId,
          spaceId: actor.spaceId,
          scope: input.scope,
          ownerUserId: actor.userId,
          botId: input.botId ?? null,
          name: input.name,
          version: currentVersion + 1,
          digest: digestOf(input.body),
          status: "active",
          supersedesId: current?.id ?? null,
          body: input.body,
          createdBy: actor.userId,
        });
      });
    },

    async covenantImpact(
      actor: KnotriActor,
      input: { id: string },
    ): Promise<{ affectedTasks: number; affectedTemplates: number }> {
      const covenant = await getCovenantVersion(prisma, input.id);
      if (!covenant || covenant.spaceId !== actor.spaceId) {
        throw new KnotriNotFoundError(`Covenant ${input.id}`);
      }
      // Tasks bound to an older version keep their frozen digest, so only the count matters here.
      const affectedTasks = await prisma.knotriTask.count({
        where: { spaceId: actor.spaceId, covenantId: input.id },
      });
      return { affectedTasks, affectedTemplates: 0 };
    },

    submit: taskSubmit.submit,

    async listTasks(
      actor: KnotriActor,
      input: { state?: KnotriTaskState; limit?: number },
    ): Promise<{ items: KnotriTaskSummary[] }> {
      const items = await listTasks(prisma, { spaceId: actor.spaceId, ...input });
      // The board is where a person looks first after a restart, so it restarts the loops too.
      for (const item of items) {
        if (IN_FLIGHT.includes(item.state)) supervise(actor, item.id);
      }
      return { items };
    },

    /** Which task, if any, a Rakazo run belongs to. A chat badge is one indexed read. */
    async taskByRun(
      actor: KnotriActor,
      input: { runId: string },
    ): Promise<{ task: KnotriTaskSummary | null }> {
      return {
        task: await getTaskByRunId(prisma, { spaceId: actor.spaceId, runId: input.runId }),
      };
    },

    async plan(
      actor: KnotriActor,
      input: { taskId: string },
    ): Promise<{
      graph: KnotriGraph;
      warnings: string[];
    }> {
      await requireTask(actor, input.taskId);
      const graph = await getLatestGraph(prisma, input.taskId);
      if (!graph) throw new KnotriNotFoundError(`Graph for task ${input.taskId}`);
      return { graph, warnings: [] };
    },

    /**
     * Every stored revision of this task's plan, oldest first. The workbench uses it to show what a
     * repair changed; the bodies are the same JSON the plan card already reads.
     */
    async graphHistory(
      actor: KnotriActor,
      input: { taskId: string },
    ): Promise<{ taskId: string; items: KnotriGraph[] }> {
      await requireTask(actor, input.taskId);
      return { taskId: input.taskId, items: await listGraphs(prisma, { taskId: input.taskId }) };
    },

    async dispatch(actor: KnotriActor, input: { taskId: string }): Promise<KnotriDispatchOutput> {
      return dispatchTask(actor, input.taskId);
    },

    /**
     * Replaces a plan nobody has run yet with the one the person edited. The revision they edited
     * is optional; when they send one, a plan somebody else already moved on is refused rather
     * than overwritten.
     */
    async revisePlan(
      actor: KnotriActor,
      input: { taskId: string; graph: KnotriSubmitInput["graph"]; expectedRevision?: number },
    ): Promise<KnotriTaskDetail> {
      await requireTask(actor, input.taskId);
      const kernel = await loadKernel(actor.spaceId, input.taskId);
      const before = kernel.view(input.taskId);
      if (input.expectedRevision !== undefined && input.expectedRevision !== before.revision) {
        throw new KnotriConflictError(
          `This plan is at revision ${before.revision}, not ${input.expectedRevision}. Reload it and edit again.`,
        );
      }

      let revised: ReturnType<KnotriKernel["revise"]>;
      try {
        revised = kernel.revise(input.taskId, toSemblanceGraph(input.graph));
      } catch (error) {
        if (error instanceof PlanningRejectedError) {
          throw new KnotriConflictError(
            `Plan contains forbidden actions: ${error.conflicts.map((c) => c.ruleId).join(", ")}`,
          );
        }
        if (error instanceof IllegalTransitionError) {
          throw new KnotriConflictError(
            `This task is ${error.from.replace(/_/g, " ")}, so its plan can no longer change`,
          );
        }
        throw error;
      }

      if (!revised.changed) return readDetail(actor, input.taskId);

      // The plan, the state it leaves the task in, and the hop that records both have to land
      // together: a graph row without its audit entry is a task that cannot be resumed.
      const stepIds = new Set(revised.graph.steps.map((step) => step.id));
      const removed = before.graph.steps.map((step) => step.id).filter((id) => !stepIds.has(id));
      await prisma.$transaction(async (tx: KnotriClient) => {
        await insertGraph(tx, {
          id: ids("graph"),
          taskId: input.taskId,
          revision: revised.revision,
          digest: digestOf(revised.graph),
          source: "user",
          body: revised.graph,
        });
        await setTaskState(tx, { taskId: input.taskId, state: revised.state });
        // The audit row is written by the composition root's client, so it waits for the commit:
        // a transaction that rolls back must not leave the organization told it happened.
        await appendWithAudit(tx, actor, {
          taskId: input.taskId,
          entries: kernel.view(input.taskId).audit,
          mirror: false,
        });
        // A pending card naming a step that no longer exists has nobody left to ask.
        await expireOrphanApprovals(tx, { taskId: input.taskId, removedStepIds: removed });
      });
      await mirrorTaskAudit(actor, input.taskId, kernel.view(input.taskId).audit);
      return readDetail(actor, input.taskId);
    },

    /**
     * Reads what the executor reported and, on completion, verifies it. Ingesting is separate from
     * polling so a caller can show "执行完成、验证中" instead of one long wait.
     */
    async collect(
      actor: KnotriActor,
      input: { taskId: string },
    ): Promise<{ state: KnotriTaskState; verdict: KnotriVerdict | null }> {
      await requireTask(actor, input.taskId);
      return collectTask(actor, input.taskId);
    },

    /**
     * Takes over a task this process never dispatched. The restart recovery pass calls it with an
     * actor built from the task row: rebuilding the kernel here, rather than inside the first
     * poll, is what turns an unreadable task into a reportable skip instead of a loop that fails
     * every few seconds for as long as the process lives.
     */
    async resume(
      actor: KnotriActor,
      input: { taskId: string },
    ): Promise<{ state: KnotriTaskState }> {
      const task = await getTask(prisma, { spaceId: actor.spaceId, taskId: input.taskId });
      if (!task) throw new KnotriNotFoundError(`Task ${input.taskId}`);
      if (!IN_FLIGHT.includes(task.state)) return { state: task.state };
      // Throws a conflict when the rows cannot rebuild a task; the caller counts it and moves on.
      await loadKernel(actor.spaceId, input.taskId);
      supervise(actor, input.taskId);
      return { state: task.state };
    },

    async get(actor: KnotriActor, input: { taskId: string }): Promise<KnotriTaskDetail> {
      const detail = await readDetail(actor, input.taskId);
      // The tables are the answer, not the kernel's memory. A task mid-ingest has already moved in
      // memory but not yet stored its verdict, and a reader must never see one without the other.
      if (IN_FLIGHT.includes(detail.state)) {
        // Opening a task that a restart caught mid-flight is how it gets moving again.
        supervise(actor, input.taskId);
      }
      return detail;
    },

    async cancel(
      actor: KnotriActor,
      input: { taskId: string; reason?: string },
    ): Promise<{ state: KnotriTaskState; cancelledAt: string }> {
      await requireTask(actor, input.taskId);
      // A cancel has to reach the executor, and the executor is named in the rebuilt kernel. When
      // the task cannot be rebuilt at all there is nothing running that this call could stop.
      let kernel: KnotriKernel | null = null;
      try {
        kernel = await loadKernel(actor.spaceId, input.taskId);
      } catch {
        kernel = null;
      }
      const state = kernel
        ? await kernel.cancel(input.taskId, input.reason)
        : ("cancelled" as const);
      await setTaskState(prisma, { taskId: input.taskId, state });
      if (kernel) {
        await appendWithAudit(prisma, actor, {
          taskId: input.taskId,
          entries: kernel.view(input.taskId).audit,
        });
      }
      supervised.delete(input.taskId);
      return { state, cancelledAt: now() };
    },

    async listVerdicts(
      actor: KnotriActor,
      filter: KnotriVerdictListFilter,
    ): Promise<{ items: KnotriVerdict[] }> {
      return {
        items: await listVerdicts(prisma, { spaceId: actor.spaceId, ...filter }),
      };
    },

    async listApprovals(
      actor: KnotriActor,
      filter: KnotriApprovalListFilter,
    ): Promise<{ items: KnotriApproval[] }> {
      return {
        items: await listApprovals(prisma, { spaceId: actor.spaceId, ...filter }),
      };
    },

    async decideApproval(
      actor: KnotriActor,
      input: KnotriApprovalDecisionInput,
    ): Promise<KnotriApproval> {
      const result = await decideApprovalRow(prisma, {
        id: input.id,
        decision: input.decision,
        decidedByUserId: actor.userId,
        decidedAt: now(),
        comment: input.comment ?? null,
        patchDigest: input.patchDigest ?? null,
      });
      if (!result.approval) throw new KnotriNotFoundError(`Approval ${input.id}`);
      if (!result.updated) {
        throw new KnotriConflictError(`Approval ${input.id} was already decided`);
      }

      // Feed the decision to the live kernel. A `revise` is deliberately not applied: it needs a
      // new covenant version, and a running task keeps the snapshot it was dispatched under.
      const approval = result.approval;
      if (approval.decision !== null && approval.decision !== "revise") {
        // The row is already decided at this point, so a rebuild that fails must not turn a
        // recorded decision into an error: it only leaves the kernel to learn it on restore.
        const kernel = await bestEffort(
          `knotri: record approval ${input.id} on ${approval.taskId}`,
          loadKernel(actor.spaceId, approval.taskId),
        );
        if (kernel) {
          const view = kernel.view(approval.taskId);
          kernel.recordApproval(approval.taskId, {
            traceId: view.traceId,
            decision: approval.decision === "allow" ? "allow" : "deny",
            ...(approval.actionKey ? { actionKey: approval.actionKey } : {}),
            ...(input.comment ? { comment: input.comment } : {}),
          });
          await appendWithAudit(prisma, actor, {
            taskId: approval.taskId,
            entries: kernel.view(approval.taskId).audit,
          });
        }
      }
      return approval;
    },

    /** Reading, verifying and re-sealing the document: see `receipt-port.ts`. */
    ...receiptPort,

    /** Waving through every pending question, or retrying a plan that failed; see `task-actions.ts`. */
    approveTask: actions.approveTask,
    retry: actions.retry,

    /** Cuts a child task out of this one's plan; see `handoff.ts` for the order of checks. */
    handoff(actor: KnotriActor, input: HandoffRequest) {
      return handoffPort.handoff(actor, input);
    },

    /** The children this task handed work to, newest first. */
    handoffs(actor: KnotriActor, input: { taskId: string }) {
      return handoffPort.handoffs(actor, input);
    },

    /** Takes an envelope cut by another deployment and starts the child task here. */
    acceptHandoff(actor: KnotriActor, input: { envelope: unknown }) {
      return handoffPort.acceptHandoff(actor, input);
    },

    /** Board metrics for one Space. Counts and reason codes only; no task text leaves this call. */
    async stats(actor: KnotriActor): Promise<KnotriStats> {
      return readTaskStats(prisma, actor.spaceId);
    },

    templates(): { items: KnotriTemplate[] } {
      return { items: KNOTRI_TEMPLATES };
    },

    /**
     * Worker routing: the scored list, and putting a quarantined worker back into rotation. It is
     * one object because those two are the same question asked in both directions.
     */
    workerPolicy,

    /** Reputation across deployments: cut a card, take one in, see what is held. */
    reputation,

    /** Vouches for other deployments' keys: issue one, take one in, withdraw one. */
    attestations,

    /** Notices owed to peers: what this Space decided that they have not heard yet. */
    notifications,

    /** The accounting behind a cross-deployment score: local counts and who supplied the rest. */
    fleet: { rollup },

    /** One automatic re-seal pass for a Space whose policy asked for it. Called by the sweep. */
    resealFinished: autoReseal,

    async exportAudit(actor: KnotriActor, input: { taskId: string }): Promise<KnotriAuditExport> {
      await requireTask(actor, input.taskId);
      const entries = await readAudit(prisma, input.taskId);
      return {
        taskId: input.taskId,
        entries,
        headDigest: entries.at(-1)?.digest ?? null,
        exportedAt: now(),
      };
    },
  };
}
