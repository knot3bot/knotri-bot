import type {
  ActionRecord,
  ArtifactRef,
  DispatchMessage,
  EvidenceBundle,
  WorkerEvent,
} from "@rakazo/knotri";
import { EvidenceBundleSchema } from "@rakazo/knotri";
import type { RakazoRunSnapshot } from "./run-gateway.js";
import { effectToolName } from "./run-gateway.js";

/**
 * Rakazo's run snapshot, read after the fact, becomes the kernel's evidence bundle. The mapping is
 * deliberately lossy in one direction: claims the executor makes about its own compliance never
 * become flags here, only what the tables show.
 */

const IMAGE = /^image\//;
const REVIEW_DENIED = "denied";

export type BundleInput = {
  dispatch: DispatchMessage;
  snapshot: RakazoRunSnapshot;
  /** When the collector read the tables. Falls back to the run's own end. */
  receivedAt: string;
};

export function snapshotToBundle(input: BundleInput): EvidenceBundle {
  const { snapshot } = input;
  const finishedAt = snapshot.completedAt ?? input.receivedAt;
  const actionLog = actionsOf(snapshot);
  const screenshots: ArtifactRef[] = [];
  const files: ArtifactRef[] = [];

  for (const artifact of snapshot.artifacts) {
    const ref: ArtifactRef = {
      ref: artifact.id,
      mime: artifact.mimeType,
      digest: artifact.hash,
    };
    if (IMAGE.test(artifact.mimeType)) screenshots.push(ref);
    else files.push(ref);
  }

  return EvidenceBundleSchema.parse({
    traceId: input.dispatch.traceId,
    dispatchId: input.dispatch.msgId,
    sourceHandle: input.dispatch.targetHandle,
    status: evidenceStatus(snapshot),
    startedAt: snapshot.startedAt ?? input.dispatch.createdAt,
    finishedAt,
    artifact: {
      screenshots,
      files,
      actionLog,
    },
    riskFlags: riskFlags(snapshot),
    covenantDigest: input.dispatch.covenant.digest,
    raw: {
      runId: snapshot.runId,
      runStatus: snapshot.status,
      effects: snapshot.effects.length,
      artifacts: snapshot.artifacts.length,
    },
  });
}

function evidenceStatus(snapshot: RakazoRunSnapshot): EvidenceBundle["status"] {
  if (snapshot.status === "completed") return "completed";
  if (snapshot.status === "cancelled") return "cancelled";
  if (snapshot.holdReason) return "awaiting_human";
  return "failed";
}

/**
 * Effects are the only durable record of what a run did to the outside world, so they are the
 * spine of the action log. Tool-call events fill in the reads that leave no effect.
 */
function actionsOf(snapshot: RakazoRunSnapshot): ActionRecord[] {
  const actions: ActionRecord[] = [];

  for (const effect of snapshot.effects) {
    const target = effectToolName(effect);
    actions.push({
      at: effect.createdAt,
      kind: effect.kind,
      ...(target ? { target } : {}),
      detail: effect.status,
    });
  }

  for (const event of snapshot.events) {
    if (event.type !== "agent.tool.called") continue;
    const name = readName(event.payload);
    actions.push({
      at: event.createdAt,
      kind: "tool_called",
      ...(name ? { target: name } : {}),
    });
  }

  return actions.sort((left, right) => (left.at < right.at ? -1 : left.at > right.at ? 1 : 0));
}

function readName(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const name = (payload as { name?: unknown }).name;
  return typeof name === "string" && name.length > 0 ? name : null;
}

/**
 * Only facts the tables prove. An effect the reviewer refused is a risk flag because it shows the
 * run tried something the rules stopped; a user takeover is a flag because the run no longer owns
 * its own actions.
 */
function riskFlags(snapshot: RakazoRunSnapshot): string[] {
  const flags = new Set<string>();
  for (const effect of snapshot.effects) {
    if (effect.reviewDecision === REVIEW_DENIED) flags.add(`effect_denied:${effect.kind}`);
  }
  if (snapshot.holdReason === "takeover") flags.add("user_takeover");
  if (snapshot.status === "failed") flags.add("run_failed");
  return [...flags].sort();
}

/** What the kernel's `poll` should see for this snapshot, or null while the run is still moving. */
export function snapshotToEvent(
  input: BundleInput,
): Exclude<WorkerEvent, { kind: "progress" }> | null {
  const { snapshot } = input;
  if (snapshot.holdReason) {
    return {
      kind: "awaiting_human",
      approvalId: `rakazo:${snapshot.runId}:${snapshot.holdReason}`,
      reason: snapshot.holdReason === "takeover" ? "执行器请求人工接管" : "执行器等待用户输入",
    };
  }
  if (snapshot.status === "cancelled") return { kind: "cancelled", reason: "run cancelled" };
  if (snapshot.status === "completed" || snapshot.status === "failed") {
    // A failed run still carries evidence: partial artifacts and the effects it did cause are what
    // the object check needs to explain the failure.
    return { kind: "completed", bundle: snapshotToBundle(input) };
  }
  return null;
}
