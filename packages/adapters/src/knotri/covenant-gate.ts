import type { Db } from "@rakazo/db";
import type { EffectiveCovenant } from "@rakazo/knotri";
import { decideGate, EffectiveCovenantSchema } from "@rakazo/knotri";
import { actionKindsForTool, actionTargetOf } from "./action-kinds.js";

/**
 * The executor-side half of the covenant gate. Rakazo asks this before running a tool that could
 * change something; the answer comes from the frozen covenant of the KNOTRI task whose run this is.
 *
 * Binding is by run, not by conversation: `knotri_dispatches.rakazoRunId` is written before the run
 * starts, so the lookup is a primary-key read. A run with no KNOTRI task gets `null`, and the gate
 * stays out of the way — an ordinary Rakazo run must not behave differently because KNOTRI exists.
 */
export type CovenantGateInput = {
  runId: string;
  spaceId: string;
  userId: string;
  tool: string;
  args: Record<string, unknown>;
  /** What the approval machinery already decided. The gate may tighten it, never loosen it. */
  plan: "allow" | "ask" | "judge" | "deny";
};

export type CovenantGateDecision = "allow" | "ask" | "deny" | null;
export type CovenantGate = (input: CovenantGateInput) => Promise<CovenantGateDecision>;

type Binding = { taskId: string; covenant: EffectiveCovenant };

/**
 * Reads the binding for a run. Cached for a minute because a tool-heavy turn asks on every call,
 * and a task's covenant cannot change under a running dispatch (a revision creates a new task).
 */
export function createCovenantGate(
  db: Db,
  options: { ttlMs?: number; approvalTtlMs?: number } = {},
): CovenantGate {
  const ttlMs = options.ttlMs ?? 60_000;
  const approvalTtlMs = options.approvalTtlMs ?? 10_000;
  const bindings = new Map<string, { value: Binding | null; expires: number }>();
  const approvals = new Map<string, { value: boolean; expires: number }>();

  async function bindingFor(input: CovenantGateInput): Promise<Binding | null> {
    const cached = bindings.get(input.runId);
    const nowMs = Date.now();
    if (cached && cached.expires > nowMs) return cached.value;

    const dispatch = await db.knotriDispatch.findFirst({
      where: { rakazoRunId: input.runId, task: { spaceId: input.spaceId } },
      select: { taskId: true },
    });
    let value: Binding | null = null;
    if (dispatch) {
      const task = await db.knotriTask.findUnique({
        where: { id: dispatch.taskId },
        select: { covenantId: true },
      });
      if (task) {
        const covenant = await db.knotriCovenant.findUnique({
          where: { id: task.covenantId },
          select: { body: true },
        });
        const parsed = covenant ? EffectiveCovenantSchema.safeParse(covenant.body) : null;
        if (parsed?.success) value = { taskId: dispatch.taskId, covenant: parsed.data };
      }
    }
    bindings.set(input.runId, { value, expires: nowMs + ttlMs });
    return value;
  }

  async function approvedFor(taskId: string): Promise<boolean> {
    const cached = approvals.get(taskId);
    const nowMs = Date.now();
    if (cached && cached.expires > nowMs) return cached.value;
    const row = await db.knotriApproval.findFirst({
      where: { taskId, state: "decided", decision: "allow" },
      select: { id: true },
    });
    const value = row !== null;
    approvals.set(taskId, { value, expires: nowMs + approvalTtlMs });
    return value;
  }

  return async (input) => {
    const binding = await bindingFor(input);
    if (!binding) return null;

    const verdict = decideGate({
      covenant: binding.covenant,
      action: {
        kinds: actionKindsForTool(input.tool),
        ...(actionTargetOf(input.args) ? { target: actionTargetOf(input.args) } : {}),
        // Risk is carried by the plan's steps, not guessed from a tool name. Guessing here would
        // duplicate Rakazo's own risk rules and make every file write ask twice.
        risk: "low",
      },
      approved: await approvedFor(binding.taskId),
    });

    if (verdict.decision === "deny") return "deny";
    // `judge` already means "a person decides"; only a plain allow needs lifting.
    if (verdict.decision === "ask" && input.plan === "allow") return "ask";
    return null;
  };
}
