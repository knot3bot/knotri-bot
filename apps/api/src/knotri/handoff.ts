import type { KnotriHandoff, KnotriTaskDetail, KnotriTaskState } from "@rakazo/contracts";
import type { KnotriClient, KnotriTransactionalClient } from "@rakazo/db";
import {
  getCovenantVersion,
  getLatestGraph,
  getTask,
  insertCovenantVersion,
  insertGraph,
  insertHandoff,
  insertTask,
  listHandoffs,
} from "@rakazo/db";
import type { EnvelopeSigner, KnotriKernel, TrustedEnvelopeKey } from "@rakazo/knotri";
import {
  CovenantEnvelopeSchema,
  checkEnvelopeSignature,
  digestOf,
  EffectiveCovenantSchema,
  envelopeToSubmit,
  HandoffRefusedError,
  PlanningRejectedError,
  SemblanceGraphError,
  SemblanceGraphSchema,
  signEnvelope,
  verifyEnvelope,
} from "@rakazo/knotri";
import { appendWithAudit, mirrorTaskAudit, noteKnotriAudit } from "./audit-journal.js";
import { KnotriConflictError } from "./errors.js";

/**
 * Handing part of a plan to another agent.
 *
 * The order matters more than the code: the envelope is cut by the parent's kernel, checked
 * against the parent's own covenant, and only then turned into a child task. A child that would
 * inherit fewer red lines than its parent, or a step the parent never planned, is refused before
 * a single row is written.
 */

type Actor = { userId: string; spaceId: string };
type ParentTask = { id: string; state: KnotriTaskState; botId: string | null };

export type HandoffOptions = {
  prisma: KnotriTransactionalClient;
  now: () => string;
  ids: (prefix: string) => string;
  requireTask: (actor: Actor, taskId: string) => Promise<ParentTask>;
  loadKernel: (spaceId: string, taskId: string) => Promise<KnotriKernel>;
  readDetail: (actor: Actor, taskId: string) => Promise<KnotriTaskDetail>;
  newKernel: () => KnotriKernel;
  /** Vouches for the envelopes this deployment cuts. */
  signer: EnvelopeSigner;
  /** Keys this deployment accepts envelopes from. Empty means signatures are not checked. */
  envelopeKeys: readonly TrustedEnvelopeKey[];
};

export type HandoffRequest = {
  taskId: string;
  objective: string;
  stepIds: string[];
  ttlMinutes?: number;
};

/**
 * What a receiver got out of an envelope. `verifiedAgainstParent` is the honest part: a deployment
 * that holds the parent's own rows checked the child against them, while one that only received the
 * document checked the document against itself.
 */
export type AcceptHandoffResult = {
  taskId: string;
  state: KnotriTaskState;
  parentTaskId: string;
  envelopeDigest: string;
  covenantDigest: string;
  graphDigest: string;
  verifiedAgainstParent: boolean;
  /** True only when a configured key checked the signature and it held. */
  signatureVerified: boolean;
  /** The key id that signed, whether or not this deployment trusted it. */
  signedBy: string | null;
  warnings: string[];
};

export function createHandoff(options: HandoffOptions) {
  const { prisma, now, ids } = options;

  async function handoff(
    actor: Actor,
    input: HandoffRequest,
  ): Promise<{ handoff: KnotriHandoff; childTaskId: string; state: KnotriTaskState }> {
    const parent = await options.requireTask(actor, input.taskId);
    if (parent.state === "cancelled") {
      throw new KnotriConflictError(
        "This task is cancelled, so it cannot hand work to another task",
      );
    }
    const kernel = await options.loadKernel(actor.spaceId, input.taskId);
    const view = kernel.view(input.taskId);
    const detail = await options.readDetail(actor, input.taskId);

    let cut: ReturnType<KnotriKernel["handoff"]>;
    try {
      cut = kernel.handoff(input.taskId, {
        spaceId: actor.spaceId,
        childObjective: input.objective,
        stepIds: input.stepIds,
        ttlMs: (input.ttlMinutes ?? 60) * 60_000,
        // A signed receipt is the one thing a child may cite without re-reading the evidence.
        ...(detail.receipt ? { inheritedEvidence: [detail.receipt.merkleRoot] } : {}),
      });
    } catch (error) {
      if (error instanceof SemblanceGraphError) {
        throw new KnotriConflictError(
          `This plan has no such steps to hand off: ${error.errors.join(", ")}`,
        );
      }
      if (error instanceof HandoffRefusedError) {
        throw new KnotriConflictError(
          error.reason === "empty"
            ? "Pick at least one step to hand off"
            : "This task is cancelled, so it cannot hand work to another task",
        );
      }
      throw error;
    }

    // The parent's own copy of the covenant is the authority, not the envelope's summary of it.
    const checked = verifyEnvelope(cut.envelope, {
      spaceId: actor.spaceId,
      parentCovenant: view.covenant,
      parentGraph: view.graph,
      now: now(),
    });
    if (!checked.ok) {
      throw new KnotriConflictError(
        `This handoff would widen the parent's contract: ${checked.problems.join(", ")}`,
      );
    }

    // Signed only after the parent's own check passed: a signature should never vouch for a
    // document its own issuer would have refused.
    const envelope = signEnvelope(cut.envelope, options.signer, now());

    const child = envelopeToSubmit(envelope, { parentCovenant: view.covenant });
    const childKernel = options.newKernel();
    let submitted: ReturnType<KnotriKernel["submit"]>;
    try {
      submitted = childKernel.submit({
        personal: child.personal,
        task: child.task,
        graph: child.graph,
        taskId: ids("task"),
      });
    } catch (error) {
      if (error instanceof PlanningRejectedError) {
        throw new KnotriConflictError(
          `The handed-off plan contains forbidden actions: ${error.conflicts
            .map((conflict) => conflict.ruleId)
            .join(", ")}`,
        );
      }
      throw error;
    }

    const createdAt = now();
    const record: KnotriHandoff = {
      id: ids("handoff"),
      spaceId: actor.spaceId,
      parentTaskId: input.taskId,
      childTaskId: submitted.taskId,
      objective: input.objective,
      // What actually travelled, which is more than was asked for when a step waits on another.
      stepIds: cut.subgraph.steps.map((step) => step.id),
      envelopeDigest: envelope.digest,
      createdAt,
      expiresAt: envelope.expiresAt,
    };

    // The child's contract, plan, parent link and envelope land together: a child without its
    // envelope is a task nobody can explain afterwards.
    await prisma.$transaction(async (tx: KnotriClient) => {
      const covenant = await insertCovenantVersion(tx, {
        id: ids("cv-task"),
        spaceId: actor.spaceId,
        scope: "task",
        ownerUserId: actor.userId,
        botId: parent.botId,
        name: `task:${submitted.taskId}`,
        version: 1,
        digest: submitted.covenant.digest,
        status: "active",
        body: submitted.covenant,
        createdBy: actor.userId,
      });
      await insertTask(tx, {
        id: submitted.taskId,
        spaceId: actor.spaceId,
        botId: parent.botId,
        userId: actor.userId,
        traceId: submitted.traceId,
        objective: submitted.covenant.objective,
        state: submitted.state,
        covenantId: covenant.id,
        covenantVersion: covenant.version,
        covenantDigest: submitted.covenant.digest,
        parentTaskId: input.taskId,
        handoffEnvelopeDigest: envelope.digest,
      });
      await insertGraph(tx, {
        id: ids("graph"),
        taskId: submitted.taskId,
        revision: 1,
        digest: digestOf(submitted.graph),
        source: "handoff",
        body: submitted.graph,
      });
      await insertHandoff(tx, {
        id: record.id,
        spaceId: actor.spaceId,
        parentTaskId: input.taskId,
        childTaskId: submitted.taskId,
        objective: record.objective,
        stepIds: record.stepIds,
        envelope,
        envelopeDigest: record.envelopeDigest,
        createdAt,
        expiresAt: record.expiresAt,
      });
      await appendWithAudit(tx, actor, {
        taskId: submitted.taskId,
        entries: childKernel.view(submitted.taskId).audit,
        mirror: false,
      });
    });

    // The child's chain is committed; now the organization's log may hear about it. A handoff is
    // two actions with one row each: this one, and the child accepting the work it was given.
    await mirrorTaskAudit(actor, submitted.taskId, childKernel.view(submitted.taskId).audit);
    await noteKnotriAudit(actor, {
      id: `knotri:handoff:${envelope.digest}`,
      action: "knotri.handoff.issued",
      target: { type: "knotri_task", id: submitted.taskId },
      metadata: {
        parent: input.taskId,
        steps: record.stepIds.length,
        envelope: envelope.digest,
      },
    });

    return { handoff: record, childTaskId: submitted.taskId, state: submitted.state };
  }

  async function handoffs(
    actor: Actor,
    input: { taskId: string },
  ): Promise<{ items: KnotriHandoff[] }> {
    await options.requireTask(actor, input.taskId);
    return {
      items: await listHandoffs(prisma, { spaceId: actor.spaceId, taskId: input.taskId }),
    };
  }

  /**
   * The parent's own rows, when this deployment happens to hold them. A receiver across deployments
   * usually does not, and then the envelope is the only thing it can be checked against. A row that
   * cannot be read as a covenant is treated as absent rather than as evidence.
   */
  async function localParentOf(spaceId: string, taskId: string) {
    const task = await getTask(prisma, { spaceId, taskId });
    if (!task) return null;
    const row = await getCovenantVersion(prisma, task.covenantId);
    if (!row || row.spaceId !== spaceId) return null;
    const covenant = EffectiveCovenantSchema.safeParse(row.body);
    if (!covenant.success) return null;
    const graphRow = await getLatestGraph(prisma, taskId);
    const graph = graphRow ? SemblanceGraphSchema.safeParse(graphRow.body) : null;
    return {
      covenant: covenant.data,
      ...(graph?.success ? { graph: graph.data } : {}),
    };
  }

  /**
   * Takes an envelope somebody else cut and starts the child task here.
   *
   * This is the other half of `handoff`: that one writes a child in the parent's own database, this
   * one writes it in a database that never saw the parent. The envelope is therefore re-checked from
   * the document, not trusted because it arrived - and when the parent's rows are present after all,
   * they are the authority and the check is the strict one.
   */
  async function acceptHandoff(
    actor: Actor,
    input: { envelope: unknown },
  ): Promise<AcceptHandoffResult> {
    const parsed = CovenantEnvelopeSchema.safeParse(input.envelope);
    if (!parsed.success) {
      throw new KnotriConflictError(
        `This is not a Knotri handoff envelope: ${parsed.error.issues[0]?.message ?? "unreadable"}`,
      );
    }
    const envelope = parsed.data;

    const local = await localParentOf(actor.spaceId, envelope.parentTaskId);
    // A same-id task from an unrelated history is not the parent; the frozen digest is what matches.
    const parentCovenant =
      local && local.covenant.digest === envelope.parentCovenantDigest ? local.covenant : null;

    const checked = verifyEnvelope(envelope, {
      spaceId: actor.spaceId,
      ...(parentCovenant ? { parentCovenant } : {}),
      ...(parentCovenant && local?.graph ? { parentGraph: local.graph } : {}),
      envelopeKeys: options.envelopeKeys,
      now: now(),
    });
    if (!checked.ok) {
      throw new KnotriConflictError(
        `This envelope cannot be accepted here: ${checked.problems.join(", ")}`,
      );
    }

    // Whether the document carries a signature this deployment could actually check. `ok` above
    // already refused the cases it could not; this is what the caller gets to show a person.
    const signature = checkEnvelopeSignature(envelope, options.envelopeKeys);
    const signedBy = envelope.signature?.keyId ?? null;
    const signatureVerified = signature?.valid === true;
    const warnings = checked.warnings;

    // The envelope digest is the identity of the delegation: accepting it twice is a retry, not a
    // second child. A caller that lost the answer to the first call gets the same task back.
    const seenRow = await prisma.knotriTask.findFirst({
      where: { spaceId: actor.spaceId, handoffEnvelopeDigest: envelope.digest },
      select: { id: true },
    });
    if (seenRow) {
      const seen = await getTask(prisma, { spaceId: actor.spaceId, taskId: seenRow.id });
      const graph = seen ? await getLatestGraph(prisma, seen.id) : null;
      if (!seen || !graph) {
        throw new KnotriConflictError(
          `Task ${seenRow.id} was accepted from this envelope but has no plan to show`,
        );
      }
      return {
        taskId: seen.id,
        state: seen.state,
        parentTaskId: envelope.parentTaskId,
        envelopeDigest: envelope.digest,
        covenantDigest: seen.covenantDigest,
        graphDigest: graph.digest,
        verifiedAgainstParent: parentCovenant !== null,
        signatureVerified,
        signedBy,
        warnings,
      };
    }

    const child = envelopeToSubmit(envelope, parentCovenant ? { parentCovenant } : {});
    const childKernel = options.newKernel();
    let submitted: ReturnType<KnotriKernel["submit"]>;
    try {
      submitted = childKernel.submit({
        personal: child.personal,
        task: child.task,
        graph: child.graph,
        taskId: ids("task"),
      });
    } catch (error) {
      if (error instanceof PlanningRejectedError) {
        throw new KnotriConflictError(
          `The handed-off plan contains forbidden actions: ${error.conflicts
            .map((conflict) => conflict.ruleId)
            .join(", ")}`,
        );
      }
      throw error;
    }

    const graphDigest = digestOf(submitted.graph);
    await prisma.$transaction(async (tx: KnotriClient) => {
      const covenant = await insertCovenantVersion(tx, {
        id: ids("cv-task"),
        spaceId: actor.spaceId,
        scope: "task",
        ownerUserId: actor.userId,
        botId: null,
        name: `task:${submitted.taskId}`,
        version: 1,
        digest: submitted.covenant.digest,
        status: "active",
        body: submitted.covenant,
        createdBy: actor.userId,
      });
      // No `knotri_handoffs` row: that table points at a parent task in this database, and the
      // parent lives somewhere else. The two columns below are the receipt of where this came from.
      await insertTask(tx, {
        id: submitted.taskId,
        spaceId: actor.spaceId,
        botId: null,
        userId: actor.userId,
        traceId: submitted.traceId,
        objective: submitted.covenant.objective,
        state: submitted.state,
        covenantId: covenant.id,
        covenantVersion: covenant.version,
        covenantDigest: submitted.covenant.digest,
        parentTaskId: envelope.parentTaskId,
        handoffEnvelopeDigest: envelope.digest,
      });
      await insertGraph(tx, {
        id: ids("graph"),
        taskId: submitted.taskId,
        revision: 1,
        digest: graphDigest,
        source: "handoff",
        body: submitted.graph,
      });
      await appendWithAudit(tx, actor, {
        taskId: submitted.taskId,
        entries: childKernel.view(submitted.taskId).audit,
        mirror: false,
      });
    });

    // Accepting is a decision this deployment made; it is on the record whether or not the parent
    // is reachable, and whether or not this deployment could check the signature.
    await mirrorTaskAudit(actor, submitted.taskId, childKernel.view(submitted.taskId).audit);
    await noteKnotriAudit(actor, {
      id: `knotri:accepted:${envelope.digest}`,
      action: "knotri.handoff.accepted",
      target: { type: "knotri_task", id: submitted.taskId },
      metadata: {
        parent: envelope.parentTaskId,
        checked_against_parent: parentCovenant !== null,
        signature_verified: signatureVerified,
      },
    });

    return {
      taskId: submitted.taskId,
      state: submitted.state,
      parentTaskId: envelope.parentTaskId,
      envelopeDigest: envelope.digest,
      covenantDigest: submitted.covenant.digest,
      graphDigest,
      verifiedAgainstParent: parentCovenant !== null,
      signatureVerified,
      signedBy,
      warnings,
    };
  }

  return { handoff, handoffs, acceptHandoff };
}
