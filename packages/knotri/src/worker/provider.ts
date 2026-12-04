import type { DispatchMessage, TaskRef } from "../dispatch/message.js";
import type { ApprovalDecision } from "../dispatch/negotiation.js";
import type { EvidenceBundle } from "../evidence/schema.js";
import type { RiskClass } from "../primitives.js";
import { riskAtLeast } from "../primitives.js";
import type { WorkerScoreTable } from "../routing/worker-score.js";
import type { Capability, WorkerDescriptor } from "./descriptor.js";
import { missingCapabilities, WorkerDescriptorSchema } from "./descriptor.js";

/** Events a provider reports while a dispatch runs. Evidence only travels on `completed`. */
export type WorkerEvent =
  | { kind: "progress"; message: string }
  | { kind: "awaiting_human"; approvalId: string; reason: string }
  | { kind: "completed"; bundle: EvidenceBundle }
  | { kind: "failed"; reason: string }
  | { kind: "cancelled"; reason?: string };

/**
 * The single outbound port of the kernel. Every side effect a task causes goes through it, which is
 * what keeps the kernel independent of any one execution backend.
 */
export interface WorkerProvider {
  describe(): WorkerDescriptor;
  dispatch(message: DispatchMessage): Promise<TaskRef>;
  cancel(ref: TaskRef): Promise<void>;
  poll(ref: TaskRef): Promise<WorkerEvent[]>;
  /**
   * Optional: keep reading a dispatch this process did not start, after a restart rebuilt the task
   * from its tables. A provider that only answers for dispatches it made itself cannot resume, and
   * says so by leaving this out.
   */
  resume?(ref: TaskRef, message: DispatchMessage): Promise<void>;
  /** Optional: providers without a human gate simply never receive an approval. */
  resolveApproval?(ref: TaskRef, approvalId: string, decision: ApprovalDecision): Promise<void>;
}

export type WorkerRequirement = {
  capabilities: Capability[];
  riskClass: RiskClass;
};

export type WorkerSelection =
  | { ok: true; provider: WorkerProvider; descriptor: WorkerDescriptor }
  | {
      ok: false;
      reason: "no_worker" | "missing_capabilities" | "risk_too_low" | "quarantined";
      missing: Capability[];
    };

/** Registered executors, in a deterministic order so a dispatch picks the same worker twice. */
export class WorkerRegistry {
  readonly #workers = new Map<string, WorkerProvider>();

  register(provider: WorkerProvider): WorkerDescriptor {
    const descriptor = WorkerDescriptorSchema.parse(provider.describe());
    const existing = this.#workers.get(descriptor.nodeId);
    if (existing) {
      throw new Error(`Worker ${descriptor.nodeId} is already registered`);
    }
    this.#workers.set(descriptor.nodeId, provider);
    return descriptor;
  }

  unregister(nodeId: string): void {
    this.#workers.delete(nodeId);
  }

  get(nodeId: string): WorkerProvider | null {
    return this.#workers.get(nodeId) ?? null;
  }

  list(): WorkerDescriptor[] {
    return [...this.#workers.values()]
      .map((provider) => provider.describe())
      .sort((left, right) =>
        left.nodeId < right.nodeId ? -1 : left.nodeId > right.nodeId ? 1 : 0,
      );
  }

  /**
   * Prefer the least risky worker that can do the job. Capability gaps are reported before risk so
   * the negotiation names the real obstacle.
   *
   * Risk before score is deliberate: a clearance level is a permission, and no track record buys a
   * worker permission it does not have. Scores only order the workers that are already allowed.
   */
  select(requirement: WorkerRequirement, scores?: WorkerScoreTable): WorkerSelection {
    const descriptors = this.list();
    if (descriptors.length === 0) return { ok: false, reason: "no_worker", missing: [] };

    // A quarantined worker is not a candidate, whatever its capabilities say. Pretending it is
    // absent keeps the reason the operator sees ("quarantined") separate from "never registered".
    const quarantined = new Set(
      Object.values(scores ?? {})
        .filter((score) => score.quarantined)
        .map((score) => score.nodeId),
    );
    const available = descriptors.filter((descriptor) => !quarantined.has(descriptor.nodeId));
    if (available.length === 0) return { ok: false, reason: "quarantined", missing: [] };

    const capable = available.filter(
      (descriptor) => missingCapabilities(descriptor, requirement.capabilities).length === 0,
    );
    if (capable.length === 0) {
      const missing = new Set<Capability>();
      for (const descriptor of available) {
        for (const capability of missingCapabilities(descriptor, requirement.capabilities)) {
          missing.add(capability);
        }
      }
      return { ok: false, reason: "missing_capabilities", missing: [...missing].sort() };
    }

    const allowed = capable.filter((descriptor) =>
      riskAtLeast(descriptor.riskClass, requirement.riskClass),
    );
    if (allowed.length === 0) {
      return { ok: false, reason: "risk_too_low", missing: [] };
    }

    const order: Record<RiskClass, number> = { low: 0, medium: 1, high: 2 };
    const [chosen] = allowed.sort((left, right) => {
      const byRisk = order[left.riskClass] - order[right.riskClass];
      if (byRisk !== 0) return byRisk;
      // A worker with no history has no score and loses no ties it did not earn.
      const leftScore = scores?.[left.nodeId]?.score ?? 0;
      const rightScore = scores?.[right.nodeId]?.score ?? 0;
      if (leftScore !== rightScore) return rightScore - leftScore;
      return left.nodeId < right.nodeId ? -1 : left.nodeId > right.nodeId ? 1 : 0;
    });
    if (!chosen) return { ok: false, reason: "no_worker", missing: [] };
    const provider = this.#workers.get(chosen.nodeId);
    if (!provider) return { ok: false, reason: "no_worker", missing: [] };
    return { ok: true, provider, descriptor: chosen };
  }
}
