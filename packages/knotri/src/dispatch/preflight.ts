import type { EffectiveCovenant } from "../covenant/schema.js";
import { toSnippet } from "../covenant/schema.js";
import type { WorkerScoreTable } from "../routing/worker-score.js";
import { capabilitiesForSteps, findForbiddenConflicts } from "../semblance/graph.js";
import type { SemblanceGraph, SemblanceSubgraph } from "../semblance/schema.js";
import type { Capability, WorkerDescriptor } from "../worker/descriptor.js";
import type { WorkerProvider, WorkerRegistry } from "../worker/provider.js";
import type { DispatchMessage, EvidenceKind } from "./message.js";
import { buildDispatchMessage } from "./message.js";
import type { NegotiationRequest } from "./negotiation.js";
import { negotiation } from "./negotiation.js";

export type PreflightInput = {
  msgId: string;
  traceId: string;
  taskId: string;
  covenant: EffectiveCovenant;
  graph: SemblanceGraph;
  subgraph: SemblanceSubgraph;
  ttlMs: number;
  callbacks: { onComplete: string; onApproval?: string };
  /** Defaults to a one-off sandbox on the chosen worker. */
  targetHandle?: string;
  now: string;
  /** Overrides the derived evidence list when a caller knows better. */
  expectEvidence?: EvidenceKind[];
};

export type PreflightOutcome =
  | {
      kind: "ready";
      provider: WorkerProvider;
      descriptor: WorkerDescriptor;
      message: DispatchMessage;
    }
  | { kind: "blocked"; negotiation: NegotiationRequest };

/** The evidence a completed run must carry to be judged at all. */
export function deriveExpectedEvidence(covenant: EffectiveCovenant): EvidenceKind[] {
  const kinds = new Set<EvidenceKind>(["action_log"]);
  for (const criterion of covenant.successCriteria) {
    if (criterion.kind === "text_present") kinds.add("text_result");
    if (criterion.kind === "artifact_kind") {
      if (criterion.value === "text") kinds.add("text_result");
      if (criterion.value === "screenshot") kinds.add("screenshot");
      if (criterion.value === "file") kinds.add("file");
    }
  }
  return [...kinds].sort();
}

/**
 * Everything that can be decided before an executor runs. A blocked preflight must leave zero
 * side effects: no sandbox started, no request sent, nothing to clean up.
 */
export function preflight(
  registry: WorkerRegistry,
  input: PreflightInput,
  workerScores?: WorkerScoreTable,
): PreflightOutcome {
  const conflicts = findForbiddenConflicts(input.subgraph.steps, input.covenant.forbidden);
  if (conflicts.length > 0) {
    const [first] = conflicts;
    const rule = input.covenant.forbidden.find((candidate) => candidate.id === first?.ruleId);
    return {
      kind: "blocked",
      negotiation: negotiation(
        input.traceId,
        "forbidden_conflict",
        `Step ${first?.stepId ?? "?"} conflicts with red line "${rule?.label ?? first?.ruleId ?? "?"}"`,
        ["drop_step", "revise_covenant"],
      ),
    };
  }

  const needed = new Set<Capability>(capabilitiesForSteps(input.subgraph.steps));
  if (!input.covenant.approval.autoApprove) needed.add("human_approval");
  const capabilities = [...needed].sort();

  const selection = registry.select(
    {
      capabilities,
      riskClass: input.covenant.approval.riskClass,
    },
    workerScores,
  );
  if (!selection.ok) {
    if (selection.reason === "quarantined") {
      return {
        kind: "blocked",
        negotiation: negotiation(
          input.traceId,
          "no_healthy_worker",
          "Every worker that can do this is out of rotation",
          ["switch_worker", "retry"],
        ),
      };
    }
    if (selection.reason === "missing_capabilities") {
      return {
        kind: "blocked",
        negotiation: negotiation(
          input.traceId,
          "capability_mismatch",
          `No worker provides ${selection.missing.join(", ")}`,
          ["switch_worker", "drop_step", "raise_approval"],
        ),
      };
    }
    if (selection.reason === "risk_too_low") {
      return {
        kind: "blocked",
        negotiation: negotiation(
          input.traceId,
          "risk_escalation",
          `No worker is cleared for ${input.covenant.approval.riskClass} risk`,
          ["switch_worker", "raise_approval"],
        ),
      };
    }
    return {
      kind: "blocked",
      negotiation: negotiation(input.traceId, "no_healthy_worker", "No worker is registered", [
        "switch_worker",
        "retry",
      ]),
    };
  }

  const message = buildDispatchMessage({
    msgId: input.msgId,
    traceId: input.traceId,
    taskId: input.taskId,
    covenant: toSnippet(input.covenant),
    subgraph: input.subgraph,
    targetHandle: input.targetHandle ?? ephemeralHandle(selection.descriptor),
    expectEvidence: input.expectEvidence ?? deriveExpectedEvidence(input.covenant),
    ttlMs: input.ttlMs,
    callbacks: input.callbacks,
    createdAt: input.now,
  });

  return {
    kind: "ready",
    provider: selection.provider,
    descriptor: selection.descriptor,
    message,
  };
}

/** Address of a one-off sandbox on a worker. Defaults to ephemeral; explicit for persistent bots. */
export function ephemeralHandle(descriptor: WorkerDescriptor): string {
  return `${descriptor.provider}://${descriptor.nodeId}/sandbox/ephemeral`;
}
