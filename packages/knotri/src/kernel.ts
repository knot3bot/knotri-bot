import { randomUUID } from "node:crypto";
import type { CovenantEnvelope } from "./covenant/envelope.js";
import { buildEnvelope } from "./covenant/envelope.js";
import type { GateAction, GateVerdict } from "./covenant/gate.js";
import { decideGate } from "./covenant/gate.js";
import { mergeCovenants } from "./covenant/merge.js";
import type { PolicyPack } from "./covenant/policy.js";
import { policyProblems } from "./covenant/policy.js";
import type { EffectiveCovenant, PersonalCovenant, TaskCovenant } from "./covenant/schema.js";
import type { Callbacks, DispatchMessage, EvidenceKind, TaskRef } from "./dispatch/message.js";
import type { ApprovalDecision, NegotiationRequest } from "./dispatch/negotiation.js";
import { preflight } from "./dispatch/preflight.js";
import type { EvidenceBundle } from "./evidence/schema.js";
import { EvidenceExpectationSchema } from "./evidence/schema.js";
import type { IntentJudge } from "./harmony/result.js";
import { ruleOnlyJudge } from "./harmony/result.js";
import type { HarmonyVerdict } from "./harmony/verdict.js";
import { harmonize } from "./harmony/verdict.js";
import type { MemorySink } from "./memory/sink.js";
import { createMemorySink, settleVerdict } from "./memory/sink.js";
import { digestOf } from "./primitives.js";
import type { WorkerScoreTable } from "./routing/worker-score.js";
import type { ForbiddenConflict } from "./semblance/graph.js";
import { assertValidGraph, findForbiddenConflicts } from "./semblance/graph.js";
import { applyRepairs } from "./semblance/repair.js";
import type { SemblanceGraph, SemblanceSubgraph } from "./semblance/schema.js";
import type { TaskEvent, TaskState } from "./task/state.js";
import { canTransition, IllegalTransitionError, transition } from "./task/state.js";
import type { WorkerEvent, WorkerRegistry } from "./worker/provider.js";

export type KernelClock = { now(): string };
export const systemClock: KernelClock = { now: () => new Date().toISOString() };

export type IdFactory = (prefix: string) => string;
export const uuidIds: IdFactory = (prefix) => `${prefix}-${randomUUID()}`;

/** A plan that already contains a forbidden action never reaches a worker. */
export class PlanningRejectedError extends Error {
  constructor(readonly conflicts: ForbiddenConflict[]) {
    super(`Plan rejected: ${conflicts.map((conflict) => conflict.ruleId).join(", ")}`);
    this.name = "PlanningRejectedError";
  }
}

/**
 * A task that cannot satisfy its Space's policy pack. Codes rather than prose for the same reason the
 * restore error uses them: the caller decides how to say it, and the pack is the thing to change.
 */
export class PolicyRejectedError extends Error {
  constructor(readonly problems: string[]) {
    super(`Task rejected by policy: ${problems.join(", ")}`);
    this.name = "PolicyRejectedError";
  }
}

/**
 * A stored task that cannot be read back as a live one. The reasons are codes, not prose, because
 * the caller decides whether to report the task as broken or to try repairing the row.
 */
export class KernelRestoreError extends Error {
  constructor(readonly problems: string[]) {
    super(`Cannot restore task: ${problems.join(", ")}`);
    this.name = "KernelRestoreError";
  }
}

/**
 * A handoff the kernel refuses to issue. `reason` is a code, so a caller can report the cause
 * without reading a sentence written for another layer.
 */
export class HandoffRefusedError extends Error {
  constructor(readonly reason: "cancelled" | "empty") {
    super(`Handoff refused: ${reason}`);
    this.name = "HandoffRefusedError";
  }
}

export type AuditEntry = {
  seq: number;
  at: string;
  from: TaskState;
  to: TaskState;
  event: TaskEvent;
  digest: string;
  prevDigest: string | null;
};

type TaskRecord = {
  taskId: string;
  traceId: string;
  state: TaskState;
  covenant: EffectiveCovenant;
  graph: SemblanceGraph;
  revision: number;
  cancelReason: string | null;
  dispatch: DispatchMessage | null;
  ref: TaskRef | null;
  approvals: ApprovalDecision[];
  verdicts: HarmonyVerdict[];
  audit: AuditEntry[];
};

export type TaskView = {
  taskId: string;
  traceId: string;
  state: TaskState;
  covenant: EffectiveCovenant;
  graph: SemblanceGraph;
  revision: number;
  cancelReason: string | null;
  approvals: ApprovalDecision[];
  verdicts: HarmonyVerdict[];
  audit: AuditEntry[];
};

export type SubmitInput = {
  /** The Space's floor, when one is published. Read by the caller, never chosen by the caller. */
  policy?: PolicyPack;
  personal: PersonalCovenant;
  task: TaskCovenant;
  graph: SemblanceGraph;
  taskId?: string;
  traceId?: string;
};

export type SubmitResult = {
  taskId: string;
  traceId: string;
  state: TaskState;
  covenant: EffectiveCovenant;
  graph: SemblanceGraph;
};

/**
 * Everything the kernel needs to pick a task up again in a new process. It is deliberately the same
 * shape the tables hold: a covenant snapshot, the current plan, the approvals already given, the
 * audit chain, and - if the task already ran - the exact message the executor was handed.
 *
 * Verdicts are not part of it. A verdict is a conclusion already recorded elsewhere; replaying the
 * task needs the state and the chain, never the findings.
 */
export type RestoreInput = {
  taskId: string;
  traceId: string;
  state: TaskState;
  covenant: EffectiveCovenant;
  graph: SemblanceGraph;
  revision?: number;
  cancelReason?: string | null;
  dispatch?: DispatchMessage | null;
  ref?: TaskRef | null;
  approvals?: ApprovalDecision[];
  audit?: AuditEntry[];
};

export type DispatchResult =
  | { kind: "dispatched"; ref: TaskRef; message: DispatchMessage }
  | { kind: "blocked"; negotiation: NegotiationRequest }
  | { kind: "awaiting_approval"; requests: GateRequest[] };

/** One action the covenant will not let through without a person saying yes. */
export type GateRequest = {
  stepId: string;
  action: GateAction;
  verdict: GateVerdict;
};

/** What a revision did. `changed` is false when the plan it was given is the plan it already had. */
export type ReviseResult = {
  state: TaskState;
  graph: SemblanceGraph;
  revision: number;
  changed: boolean;
};

/** What a parent hands down: a closed subgraph, the rules it ran under, and an expiry. */
export type HandoffInput = {
  /** The Space issuing the envelope. A receiver in another Space must refuse it. */
  spaceId: string;
  childObjective: string;
  stepIds: readonly string[];
  /** How long the child may accept it. Defaults to one hour. */
  ttlMs?: number;
  /** Digests of evidence the child may cite without re-reading it. */
  inheritedEvidence?: string[];
  envelopeId?: string;
};

export type HandoffResult = {
  envelope: CovenantEnvelope;
  subgraph: SemblanceSubgraph;
};

/**
 * The gate port. The default is the pure covenant gate; an adapter may wrap it to add
 * organization policy, but it must not soften a decision it receives.
 */
export type GatePort = (input: {
  covenant: EffectiveCovenant;
  action: GateAction;
  /** True when a person already approved this step. */
  approved: boolean;
}) => GateVerdict | Promise<GateVerdict>;

export type KernelOptions = {
  workers: WorkerRegistry;
  judge?: IntentJudge;
  memory?: MemorySink;
  clock?: KernelClock;
  ids?: IdFactory;
  /** Default lifetime of one dispatch. Providers mirror it on their side. */
  ttlMs?: number;
  callbacks?: Callbacks;
  /** Fixed handle override, such as a persistent sandbox. Defaults to an ephemeral one. */
  targetHandle?: string;
  /** Overrides the covenant gate. It can tighten decisions, never loosen them. */
  gate?: GatePort;
};

const DEFAULT_CALLBACKS: Callbacks = {
  onComplete: "kernel://harmony/evidence",
  onApproval: "kernel://harmony/approval",
};

/** A child that nobody picked up in an hour has lost the context it was cut for. */
const DEFAULT_HANDOFF_TTL_MS = 60 * 60 * 1000;

/**
 * The kernel facade. It owns the lifecycle of a task and the only place the three sources meet:
 * a frozen covenant, a reviewed plan, and evidence that has to earn its verdict.
 */
export class KnotriKernel {
  readonly #workers: WorkerRegistry;
  readonly #judge: IntentJudge;
  readonly #memory: MemorySink;
  readonly #clock: KernelClock;
  readonly #ids: IdFactory;
  readonly #ttlMs: number;
  readonly #callbacks: Callbacks;
  readonly #targetHandle: string | undefined;
  readonly #gate: GatePort;
  readonly #tasks = new Map<string, TaskRecord>();

  constructor(options: KernelOptions) {
    this.#workers = options.workers;
    this.#judge = options.judge ?? ruleOnlyJudge;
    this.#memory = options.memory ?? createMemorySink();
    this.#clock = options.clock ?? systemClock;
    this.#ids = options.ids ?? uuidIds;
    this.#ttlMs = options.ttlMs ?? 30 * 60 * 1000;
    this.#callbacks = options.callbacks ?? DEFAULT_CALLBACKS;
    this.#targetHandle = options.targetHandle;
    this.#gate =
      options.gate ??
      (({ covenant, action, approved }) => decideGate({ covenant, action, approved }));
  }

  submit(input: SubmitInput): SubmitResult {
    const taskId = input.taskId ?? this.#ids("task");
    if (this.#tasks.has(taskId)) {
      // Two kernels on one id would each append to their own chain and both write it down.
      throw new Error(`Task ${taskId} already lives in this kernel`);
    }
    const traceId = input.traceId ?? this.#ids("harmony");
    if (input.policy) {
      // Checked before the merge so the reason names what the task is missing, not which rule the
      // merge would have produced. A task that cannot satisfy the floor never becomes a task.
      const problems = policyProblems(input.policy, input.task);
      if (problems.length > 0) throw new PolicyRejectedError(problems);
    }
    const covenant = mergeCovenants({
      ...(input.policy ? { policy: input.policy } : {}),
      personal: input.personal,
      task: input.task,
      covenantId: input.task.id ?? this.#ids("cv"),
    });

    const conflicts = findForbiddenConflicts(input.graph.steps, covenant.forbidden);
    if (conflicts.length > 0) throw new PlanningRejectedError(conflicts);

    const graph = assertValidGraph(input.graph);
    const record: TaskRecord = {
      taskId,
      traceId,
      state: "drafted",
      covenant,
      graph,
      revision: 1,
      cancelReason: null,
      dispatch: null,
      ref: null,
      approvals: [],
      verdicts: [],
      audit: [],
    };
    this.#move(record, "plan");
    this.#tasks.set(taskId, record);

    return { taskId, traceId, state: record.state, covenant, graph };
  }

  /**
   * Brings a stored task back to life. The audit chain is the authority here: its last entry has to
   * name the state the row claims, or the row and the chain disagree and neither can be trusted.
   * Sequence numbers are checked too, because `#move` continues from `audit.length + 1`.
   */
  restore(input: RestoreInput): TaskView {
    const problems: string[] = [];
    let graph: SemblanceGraph;
    try {
      graph = assertValidGraph(input.graph);
    } catch {
      problems.push("graph_invalid");
      graph = input.graph;
    }

    const audit = input.audit ?? [];
    let previous: string | null = null;
    for (const [index, entry] of audit.entries()) {
      if (entry.seq !== index + 1) problems.push(`audit_seq_gap:${entry.seq}`);
      if (entry.prevDigest !== previous) problems.push(`audit_chain_broken:${entry.seq}`);
      previous = entry.digest;
    }
    const last = audit.at(-1);
    // `submit` always records the first hop, so a stored task without a chain has lost it. A
    // drafted task is the one legitimate exception: it exists only before that first hop.
    if (audit.length === 0) {
      if (input.state !== "drafted") problems.push("audit_empty");
    } else if (last && last.to !== input.state) {
      problems.push(`state_mismatch:${last.to}:${input.state}`);
    }
    if (input.dispatch && !input.ref) problems.push("dispatch_without_handle");
    if (problems.length > 0) throw new KernelRestoreError(problems);

    const record: TaskRecord = {
      taskId: input.taskId,
      traceId: input.traceId,
      state: input.state,
      covenant: input.covenant,
      graph,
      revision: input.revision ?? 1,
      cancelReason: input.cancelReason ?? null,
      dispatch: input.dispatch ?? null,
      ref: input.ref ?? null,
      approvals: input.approvals ?? [],
      verdicts: [],
      audit: [...audit],
    };
    this.#tasks.set(input.taskId, record);
    return this.view(input.taskId);
  }

  /** Whether this kernel already holds the task. A caller uses it to avoid a needless rebuild. */
  has(taskId: string): boolean {
    return this.#tasks.has(taskId);
  }

  /**
   * Puts a decided task back on its plan for another attempt. The plan, the covenant snapshot and
   * the audit chain stay - a retry is another attempt at the same promise, not a new task - but
   * the approvals do not, because the yes a person gave was for the attempt that failed.
   */
  retry(taskId: string): TaskState {
    const record = this.#require(taskId);
    this.#move(record, "retry");
    record.approvals = [];
    return record.state;
  }

  /**
   * Replaces the plan with the one a person wrote. Only a task that no executor has been handed
   * can take a new plan: once a run exists, the evidence it comes back with describes the plan it
   * was actually given, and a row edited underneath it would make both unreadable.
   *
   * The covenant has the last word here too. A plan the person typed in is still their plan, and a
   * forbidden step is refused the same way it is refused at submit.
   */
  revise(taskId: string, graph: SemblanceGraph): ReviseResult {
    const record = this.#require(taskId);
    if (record.ref) throw new IllegalTransitionError(record.state, "revise");
    const next = assertValidGraph(graph);
    const conflicts = findForbiddenConflicts(next.steps, record.covenant.forbidden);
    if (conflicts.length > 0) throw new PlanningRejectedError(conflicts);
    // Saving the plan unchanged is not a revision, so it does not earn a link in the chain.
    if (digestOf(next) === digestOf(record.graph)) {
      return {
        state: record.state,
        graph: record.graph,
        revision: record.revision,
        changed: false,
      };
    }

    this.#move(record, "revise");
    record.graph = next;
    record.revision += 1;
    // A yes answered the old plan. The new one has to earn its own, or an approval would authorise
    // a step that did not exist when it was given.
    record.approvals = [];
    return { state: record.state, graph: record.graph, revision: record.revision, changed: true };
  }

  /**
   * Cuts a child contract out of this task: the parent's red lines, the part of the plan the child
   * takes over, and an expiry. Nothing else crosses - no chat history, no verdict prose - so the
   * child cannot be talked out of a boundary it was never told about.
   *
   * This does not start anything. Accepting the envelope is what creates the child task, and that
   * is a separate decision a person (or another deployment) makes.
   */
  handoff(taskId: string, input: HandoffInput): HandoffResult {
    const record = this.#require(taskId);
    // A cancelled task has no plan anybody is honouring any more, so it cannot vouch for a child.
    if (record.state === "cancelled") throw new HandoffRefusedError("cancelled");
    if (input.stepIds.length === 0) throw new HandoffRefusedError("empty");

    const envelope = buildEnvelope({
      envelopeId: input.envelopeId ?? this.#ids("envelope"),
      spaceId: input.spaceId,
      parentTaskId: taskId,
      parentCovenant: record.covenant,
      graph: record.graph,
      stepIds: input.stepIds,
      childObjective: input.childObjective,
      ttlMs: input.ttlMs ?? DEFAULT_HANDOFF_TTL_MS,
      now: this.#clock.now(),
      ...(input.inheritedEvidence ? { inheritedEvidence: input.inheritedEvidence } : {}),
    });
    return { envelope, subgraph: envelope.subgraph };
  }

  /**
   * Dispatch a task. `workerScores` is the caller's measurement of how each registered worker has
   * behaved; the kernel uses it to order candidates, never to overrule a clearance or a red line.
   */
  async dispatch(
    taskId: string,
    options: { workerScores?: WorkerScoreTable } = {},
  ): Promise<DispatchResult> {
    const record = this.#require(taskId);

    // The gate runs before anything is sent: a forbidden step must not even reach a worker, and a
    // risky one has to be approved while the task still has no side effects.
    const gated = await this.#gateSteps(record);
    const denied = gated.filter((request) => request.verdict.decision === "deny");
    if (denied.length > 0) {
      if (canTransition(record.state, "block")) this.#move(record, "block");
      else if (canTransition(record.state, "fail")) this.#move(record, "fail");
      throw new PlanningRejectedError(
        denied.flatMap((request) =>
          request.verdict.matchedRules.map((ruleId) => ({
            stepId: request.stepId,
            ruleId,
            matched: request.action.kinds[0] ?? "gate",
          })),
        ),
      );
    }
    const pending = gated.filter((request) => request.verdict.decision === "ask");
    if (pending.length > 0) {
      // Re-asking while already waiting is a no-op, not an error: the caller has no way to know
      // whether the previous call changed the state.
      if (record.state !== "awaiting_human") this.#move(record, "await_human");
      return { kind: "awaiting_approval", requests: pending };
    }

    const outcome = preflight(
      this.#workers,
      {
        msgId: this.#ids("kt"),
        traceId: record.traceId,
        taskId: record.taskId,
        covenant: record.covenant,
        graph: record.graph,
        subgraph: {
          rootGoal: record.graph.rootGoal,
          steps: record.graph.steps,
          rollbackPoint: record.graph.rollbackPoint,
        },
        ttlMs: this.#ttlMs,
        callbacks: this.#callbacks,
        ...(this.#targetHandle ? { targetHandle: this.#targetHandle } : {}),
        now: this.#clock.now(),
      },
      options.workerScores,
    );

    if (outcome.kind === "blocked") {
      if (record.state !== "blocked") {
        this.#move(record, canTransition(record.state, "block") ? "block" : "fail");
      }
      return { kind: "blocked", negotiation: outcome.negotiation };
    }

    this.#move(record, "dispatch");
    try {
      const ref = await outcome.provider.dispatch(outcome.message);
      record.dispatch = outcome.message;
      record.ref = ref;
      return { kind: "dispatched", ref, message: outcome.message };
    } catch (error) {
      this.#move(record, "fail");
      throw error;
    }
  }

  /**
   * Drain what the executor reported. Completion evidence is returned rather than ingested so the
   * caller decides when a verdict is due; state-changing events are applied here.
   */
  async poll(taskId: string): Promise<WorkerEvent[]> {
    const record = this.#require(taskId);
    const ref = record.ref;
    if (!ref) return [];
    const provider = this.#workers.get(ref.nodeId);
    if (!provider) return [];

    const events = await provider.poll(ref);
    for (const event of events) {
      if (event.kind === "awaiting_human" && record.state === "dispatched") {
        this.#move(record, "await_human");
      } else if (event.kind === "failed") {
        this.#move(record, "fail");
      } else if (event.kind === "cancelled") {
        this.#move(record, "cancel");
      }
    }
    return events;
  }

  async ingest(bundle: EvidenceBundle): Promise<HarmonyVerdict> {
    const record = this.#findByDispatch(bundle.dispatchId);
    const dispatch = record.dispatch;
    if (!dispatch) throw new Error(`Task ${record.taskId} has no dispatch to verify`);

    const expectation = EvidenceExpectationSchema.parse({
      traceId: dispatch.traceId,
      dispatchId: dispatch.msgId,
      covenantDigest: record.covenant.digest,
      expectEvidence: dispatch.output.expectEvidence as EvidenceKind[],
    });

    // Execution is over once evidence arrives; the state machine still enforces the order.
    if (record.state === "dispatched") this.#move(record, "start");
    if (record.state === "awaiting_human") this.#move(record, "resume");
    this.#move(record, "finish");

    const now = this.#clock.now();
    // Evidence can show actions nobody planned for. The gate gets the last word on those: a
    // forbidden action fails the covenant even if the executor called it a success.
    const gateFailures = await this.#gateEvidence(record, bundle);
    const verdict = await harmonize({
      bundle,
      expectation,
      covenant: record.covenant,
      subgraph: {
        rootGoal: record.graph.rootGoal,
        steps: record.graph.steps,
        rollbackPoint: record.graph.rollbackPoint,
      },
      judge: this.#judge,
      approvals: record.approvals,
      gateFailures,
      decidedAt: now,
    });

    record.verdicts.push(verdict);

    if (verdict.verdict === "harmonized") {
      this.#move(record, "harmonize");
      await settleVerdict(this.#memory, {
        taskId: record.taskId,
        covenant: record.covenant,
        graph: record.graph,
        revision: record.revision,
        verdict,
        dispatchId: bundle.dispatchId,
        evidenceDigest: digestOf(bundle),
        at: now,
      });
    } else if (verdict.verdict === "repaired") {
      this.#move(record, "repair");
      record.graph = applyRepairs(record.graph, verdict.repairs);
      record.revision += 1;
    } else {
      this.#move(record, "dissonate");
    }

    return verdict;
  }

  recordApproval(taskId: string, decision: ApprovalDecision): TaskState {
    const record = this.#require(taskId);
    record.approvals.push(decision);
    if (record.state === "dispatched") this.#move(record, "await_human");
    return record.state;
  }

  async cancel(taskId: string, reason = "cancelled by operator"): Promise<TaskState> {
    const record = this.#require(taskId);
    if (record.state === "cancelled" || record.state === "harmonized") return record.state;
    record.cancelReason = reason;
    if (record.ref) {
      const provider = this.#workers.get(record.ref.nodeId);
      if (provider) await provider.cancel(record.ref);
    }
    this.#move(record, "cancel");
    return record.state;
  }

  view(taskId: string): TaskView {
    const record = this.#require(taskId);
    return structuredClone({
      taskId: record.taskId,
      traceId: record.traceId,
      state: record.state,
      covenant: record.covenant,
      graph: record.graph,
      revision: record.revision,
      cancelReason: record.cancelReason,
      approvals: record.approvals,
      verdicts: record.verdicts,
      audit: record.audit,
    });
  }

  /** Verify an audit chain is intact: each entry points at its predecessor's digest. */
  verifyAudit(taskId: string): boolean {
    const { audit } = this.view(taskId);
    let previous: string | null = null;
    for (const entry of audit) {
      if (entry.prevDigest !== previous) return false;
      previous = entry.digest;
    }
    return true;
  }

  #require(taskId: string): TaskRecord {
    const record = this.#tasks.get(taskId);
    if (!record) throw new Error(`Unknown task ${taskId}`);
    return record;
  }

  /** An approval names a step; one without a name was given for the whole task. */
  #isApproved(record: TaskRecord, stepId: string | undefined): boolean {
    return record.approvals.some(
      (approval) =>
        approval.decision === "allow" &&
        (approval.actionKey === undefined || approval.actionKey === stepId),
    );
  }

  async #gateSteps(record: TaskRecord): Promise<GateRequest[]> {
    const requests: GateRequest[] = [];
    for (const step of record.graph.steps) {
      const action: GateAction = {
        kinds: [step.action],
        risk: step.risk,
        ...(step.target ? { target: step.target } : {}),
        stepId: step.id,
      };
      const verdict = await this.#gate({
        covenant: record.covenant,
        action,
        approved: this.#isApproved(record, step.id),
      });
      requests.push({ stepId: step.id, action, verdict });
    }
    return requests;
  }

  async #gateEvidence(record: TaskRecord, bundle: EvidenceBundle): Promise<string[]> {
    const failures: string[] = [];
    for (const action of bundle.artifact.actionLog) {
      const verdict = await this.#gate({
        covenant: record.covenant,
        action: {
          kinds: [action.kind],
          risk: "low",
          ...(action.target ? { target: action.target } : {}),
          ...(action.stepId ? { stepId: action.stepId } : {}),
        },
        approved: this.#isApproved(record, action.stepId),
      });
      if (verdict.decision === "deny") failures.push(`forbidden_action:${action.kind}`);
      else if (verdict.decision === "ask") failures.push(`unapproved_action:${action.kind}`);
    }
    return failures;
  }

  #findByDispatch(dispatchId: string): TaskRecord {
    for (const record of this.#tasks.values()) {
      if (record.dispatch?.msgId === dispatchId) return record;
    }
    throw new Error(`No task owns dispatch ${dispatchId}`);
  }

  #move(record: TaskRecord, event: TaskEvent): void {
    const from = record.state;
    const to = transition(from, event);
    const at = this.#clock.now();
    const prevDigest = record.audit.at(-1)?.digest ?? null;
    const digest = digestOf({ taskId: record.taskId, at, from, to, event, prevDigest });
    record.audit.push({ seq: record.audit.length + 1, at, from, to, event, digest, prevDigest });
    record.state = to;
  }
}

export function createKernel(options: KernelOptions): KnotriKernel {
  return new KnotriKernel(options);
}
