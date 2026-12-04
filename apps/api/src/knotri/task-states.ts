import type { KnotriApproval, KnotriTaskState, KnotriVerdictKind } from "@rakazo/contracts";
import type { ApprovalDecision } from "@rakazo/knotri";

/** States in which a run is (or should be) moving and nobody has decided the outcome yet. */
export const IN_FLIGHT: KnotriTaskState[] = ["dispatched", "executing", "verifying"];

/** The approvals a person already gave, in the kernel's shape. Only decided ones count. */
export function decisionsOf(rows: KnotriApproval[], traceId: string): ApprovalDecision[] {
  const decisions: ApprovalDecision[] = [];
  for (const row of rows) {
    if (row.decision !== "allow" && row.decision !== "deny") continue;
    decisions.push({
      traceId,
      decision: row.decision,
      ...(row.actionKey ? { actionKey: row.actionKey } : {}),
      ...(row.comment ? { comment: row.comment } : {}),
    });
  }
  return decisions;
}

/** The state a decided verdict leaves behind. Used when a verdict is replayed after a restart. */
export function settledState(kind: KnotriVerdictKind): KnotriTaskState {
  if (kind === "harmonized") return "harmonized";
  if (kind === "repaired") return "repaired";
  return "dissonant";
}
