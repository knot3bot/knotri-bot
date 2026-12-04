import type { AuditOutcome } from "@rakazo/contracts";
import type { KnotriClient } from "@rakazo/db";
import { appendAudit, recordAuditEvent } from "@rakazo/db";
import type { AuditEntry, TaskEvent, TaskState } from "@rakazo/knotri";
import { TaskEventSchema } from "@rakazo/knotri";

/**
 * The KNOTRI chain, and the organization's audit log, written together.
 *
 * The chain in `knotri_audit_entry` proves what a task did, hop by hop, and a receipt commits to its
 * head. That is the right shape to verify a task with, and the wrong shape to run a deployment with:
 * it is per task, it has no actor, and the audit screen an admin exports for compliance never shows
 * it. So every hop a person would care about is also written to `audit_events`, under `knotri.*`,
 * with the person who caused it.
 *
 * Two rules keep the mirror honest:
 * - It names its own rows (`knotri:<task>:<seq>`), so re-running an append — which happens on every
 *   reader that rebuilds the chain — is a replay the table drops, not a second row.
 * - It is written through the composition root's client, not the caller's transaction. A caller
 *   inside a transaction therefore appends with `mirror: false` and mirrors once it commits; a
 *   rolled-back transaction must not leave an audit row claiming something happened.
 */

type Mirror = {
  action: string;
  outcome: AuditOutcome;
  /** A verdict is the deployment's, an approval is a person's. The row says which. */
  by: "person" | "system";
};

/**
 * Keyed by the kernel's event, not by the state it lands in: the event is what happened, and it is
 * a closed set, so a new transition cannot be added without deciding how the audit log reads it.
 *
 * `null` is a decision too: an executor starting work and reporting back is plumbing between two
 * transitions that are already recorded, and copying it into the audit log would bury them.
 */
export const MIRRORED_EVENTS: Record<TaskEvent, Mirror | null> = {
  plan: { action: "knotri.task.planned", outcome: "success", by: "person" },
  revise: { action: "knotri.plan.revised", outcome: "success", by: "person" },
  dispatch: { action: "knotri.task.dispatched", outcome: "success", by: "person" },
  block: { action: "knotri.task.blocked", outcome: "denied", by: "system" },
  start: null,
  await_human: { action: "knotri.task.awaiting_approval", outcome: "success", by: "system" },
  resume: { action: "knotri.approval.granted", outcome: "success", by: "person" },
  finish: null,
  harmonize: { action: "knotri.task.harmonized", outcome: "success", by: "system" },
  repair: { action: "knotri.task.repaired", outcome: "success", by: "system" },
  dissonate: { action: "knotri.task.dissonant", outcome: "failure", by: "system" },
  retry: { action: "knotri.task.retried", outcome: "success", by: "person" },
  fail: { action: "knotri.task.failed", outcome: "failure", by: "system" },
  cancel: { action: "knotri.task.cancelled", outcome: "success", by: "person" },
};

type JournalActor = { userId: string; spaceId: string };

/** Extra facts about one kind of hop, named per event so they cannot land on the wrong row. */
export type MirrorDetails = Partial<
  Record<TaskEvent, Record<string, string | number | boolean | null>>
>;

/**
 * The part of a chain hop this module reads. The same shape arrives from the kernel's memory and
 * from a row read back out of `knotri_audit`, and only one of those two has the event narrowed to
 * the transitions the kernel knows — so the event is parsed rather than trusted.
 */
export type ChainHop = {
  seq: number;
  from: TaskState;
  to: TaskState;
  event: string;
  digest: string;
};

/** One action that leaves no hop in a chain: a handoff, a quarantine lifted by a person. */
export interface KnotriAuditNote {
  /** Stable for the thing it records, so a retry of the same action writes one row. */
  id: string;
  action: string;
  target: { type: string; id: string };
  outcome?: AuditOutcome;
  metadata?: Record<string, string | number | boolean | null | undefined>;
}

/**
 * Appends a task's new hops and copies the ones the audit log records. Returns how many hops the
 * chain took, the same number `appendAudit` does.
 */
export async function appendWithAudit(
  client: KnotriClient,
  actor: JournalActor,
  input: {
    taskId: string;
    entries: readonly AuditEntry[];
    mirror?: boolean;
    details?: MirrorDetails;
  },
): Promise<number> {
  const written = await appendAudit(client, { taskId: input.taskId, entries: [...input.entries] });
  if (input.mirror !== false) {
    await mirrorTaskAudit(actor, input.taskId, input.entries, input.details);
  }
  return written;
}

/**
 * Copies the hops a person would look for into the organization's audit log.
 *
 * Safe to call with the whole chain: a hop already recorded is dropped by its id, so a caller that
 * cannot tell which hops are new does not have to.
 *
 * `details` exists for facts the chain does not carry — the worker a dispatch went to, and the score
 * that decided it. The score is a derived number and never an event of its own; what belongs in an
 * audit log is the decision, at the moment it was made, with the number that supported it.
 */
export async function mirrorTaskAudit(
  actor: JournalActor,
  taskId: string,
  entries: readonly ChainHop[],
  details?: MirrorDetails,
): Promise<void> {
  for (const entry of entries) {
    // A hop whose event this build does not know says nothing a reader could act on.
    const event = TaskEventSchema.safeParse(entry.event);
    if (!event.success) continue;
    const mirror = MIRRORED_EVENTS[event.data];
    if (!mirror) continue;
    await recordAuditEvent({
      id: `knotri:${taskId}:${entry.seq}`,
      action: mirror.action,
      actor:
        mirror.by === "person"
          ? { type: "user", id: actor.userId }
          : { type: "system", label: "knotri" },
      spaceId: actor.spaceId,
      target: { type: "knotri_task", id: taskId },
      outcome: mirror.outcome,
      metadata: {
        from: entry.from,
        to: entry.to,
        event: event.data,
        knotri_seq: entry.seq,
        // The chain digest, so a reader can line an audit row up against the task's own evidence.
        knotri_digest: entry.digest,
        ...(details?.[event.data] ?? {}),
      },
    });
  }
}

/** Records one action of the kind a chain never holds, named by the caller. */
export async function noteKnotriAudit(actor: JournalActor, note: KnotriAuditNote): Promise<void> {
  await recordAuditEvent({
    id: note.id,
    action: note.action,
    actor: { type: "user", id: actor.userId },
    spaceId: actor.spaceId,
    target: note.target,
    outcome: note.outcome ?? "success",
    ...(note.metadata ? { metadata: note.metadata } : {}),
  });
}
