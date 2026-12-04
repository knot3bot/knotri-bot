import type {
  ApprovalDecision,
  Capability,
  DispatchMessage,
  RiskClass,
  TaskRef,
  WorkerDescriptor,
  WorkerEvent,
  WorkerProvider,
} from "@rakazo/knotri";
import { snapshotToEvent } from "./evidence.js";
import { buildRunPrompt } from "./prompt.js";
import type { KnotriRunGateway } from "./run-gateway.js";

/**
 * The default worker: a Rakazo run started in the same process, read back from Rakazo's own tables.
 * This is what makes full evidence fidelity possible — effects, artifacts and step events are read
 * after the fact instead of being reconstructed from a callback.
 */

export type WorkerTarget = {
  spaceId: string;
  botId: string;
  threadId: string;
  userId: string;
};

export type InProcessWorkerOptions = {
  gateway: KnotriRunGateway;
  /** Where a KNOTRI task runs. Resolved from `knotri_tasks`; never guessed from the plan. */
  resolveTarget(taskId: string): Promise<WorkerTarget | null>;
  nodeId?: string;
  capabilities?: Capability[];
  riskClass?: RiskClass;
  now?: () => string;
};

type Entry = { message: DispatchMessage; runId: string; settled: boolean };

const DEFAULT_CAPABILITIES: Capability[] = [
  "web_browse",
  "desktop_automation",
  "terminal_run",
  "file_read_write",
  "file_upload",
  "human_approval",
];

export function createInProcessWorker(options: InProcessWorkerOptions): WorkerProvider {
  const nodeId = options.nodeId ?? "rakazo-in-process";
  const now = options.now ?? (() => new Date().toISOString());
  const entries = new Map<string, Entry>();

  const descriptor: WorkerDescriptor = {
    nodeId,
    provider: "rakazo",
    capabilities: options.capabilities ?? DEFAULT_CAPABILITIES,
    riskClass: options.riskClass ?? "high",
    endpoint: "in-process",
  };

  return {
    describe() {
      return descriptor;
    },

    async dispatch(message: DispatchMessage): Promise<TaskRef> {
      const target = await options.resolveTarget(message.taskId);
      if (!target) {
        throw new Error(`Task ${message.taskId} has no Rakazo target to run in`);
      }
      const { runId } = await options.gateway.start({
        ...target,
        prompt: buildRunPrompt(message),
      });
      entries.set(message.msgId, { message, runId, settled: false });
      return {
        dispatchId: message.msgId,
        traceId: message.traceId,
        nodeId,
        handle: `run:${runId}`,
      };
    },

    async cancel(ref: TaskRef): Promise<void> {
      const entry = entries.get(ref.dispatchId);
      if (!entry) return;
      await options.gateway.cancel(entry.runId);
    },

    async poll(ref: TaskRef): Promise<WorkerEvent[]> {
      const entry = entries.get(ref.dispatchId);
      if (!entry || entry.settled) return [];

      const snapshot = await options.gateway.snapshot(entry.runId);
      if (!snapshot) return [];

      const event = snapshotToEvent({
        dispatch: entry.message,
        snapshot,
        receivedAt: now(),
      });
      if (!event) return [];

      // A terminal run stays terminal: reading it twice must not produce two bundles.
      entry.settled = true;
      return [event];
    },

    /**
     * Re-attaches to a dispatch that outlived this process. The handle carries the run id, which is
     * all the read-back needs: Rakazo's tables are the record, not this map.
     */
    async resume(ref: TaskRef, message: DispatchMessage): Promise<void> {
      entries.set(ref.dispatchId, {
        message,
        runId: ref.handle.startsWith("run:") ? ref.handle.slice("run:".length) : ref.handle,
        settled: false,
      });
    },

    async resolveApproval(_ref: TaskRef, _approvalId: string, _decision: ApprovalDecision) {
      // Rakazo owns the approval card and its resume path. KNOTRI records the decision separately;
      // forwarding it here would be a second, competing source of truth.
    },
  };
}
