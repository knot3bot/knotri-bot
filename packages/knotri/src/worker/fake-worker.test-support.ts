import type { DispatchMessage, TaskRef } from "../dispatch/message.js";
import { TaskRefSchema } from "../dispatch/message.js";
import type { ApprovalDecision } from "../dispatch/negotiation.js";
import type { WorkerDescriptor } from "./descriptor.js";
import { WorkerDescriptorSchema } from "./descriptor.js";
import type { WorkerEvent, WorkerProvider } from "./provider.js";

export type FakeWorker = WorkerProvider & {
  readonly dispatched: DispatchMessage[];
  readonly cancelled: TaskRef[];
  readonly approvals: { ref: TaskRef; approvalId: string; decision: ApprovalDecision }[];
  enqueue(dispatchId: string, event: WorkerEvent): void;
};

export type FakeWorkerOptions = {
  descriptor?: Partial<WorkerDescriptor>;
  /** Simulate a backend that refuses the dispatch itself. */
  failDispatch?: boolean;
};

/** Deterministic provider for kernel tests and for exercising the conformance suite twice. */
export function createFakeWorker(options: FakeWorkerOptions = {}): FakeWorker {
  const descriptor = WorkerDescriptorSchema.parse({
    nodeId: "fake-1",
    provider: "fake",
    capabilities: ["web_browse", "terminal_run", "file_read_write", "human_approval"],
    riskClass: "medium",
    ...options.descriptor,
  });
  const dispatched: DispatchMessage[] = [];
  const cancelled: TaskRef[] = [];
  const approvals: { ref: TaskRef; approvalId: string; decision: ApprovalDecision }[] = [];
  const events = new Map<string, WorkerEvent[]>();

  const provider: FakeWorker = {
    dispatched,
    cancelled,
    approvals,
    describe() {
      return descriptor;
    },
    async dispatch(message) {
      if (options.failDispatch) throw new Error("fake worker refused the dispatch");
      dispatched.push(message);
      return TaskRefSchema.parse({
        dispatchId: message.msgId,
        traceId: message.traceId,
        nodeId: descriptor.nodeId,
        handle: `${descriptor.nodeId}://sandbox/${message.msgId}`,
      });
    },
    async cancel(ref) {
      if (!cancelled.some((entry) => entry.dispatchId === ref.dispatchId)) cancelled.push(ref);
    },
    async poll(ref) {
      const queued = events.get(ref.dispatchId) ?? [];
      events.set(ref.dispatchId, []);
      return queued;
    },
    async resolveApproval(ref, approvalId, decision) {
      approvals.push({ ref, approvalId, decision });
    },
    enqueue(dispatchId, event) {
      const queued = events.get(dispatchId);
      if (queued) queued.push(event);
      else events.set(dispatchId, [event]);
    },
  };

  return provider;
}
