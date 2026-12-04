import type {
  Capability,
  DispatchMessage,
  RiskClass,
  TaskRef,
  WorkerDescriptor,
  WorkerEvent,
  WorkerProvider,
} from "@rakazo/knotri";
import { TaskRefSchema, WorkerDescriptorSchema } from "@rakazo/knotri";
import type { RakazoRunResult } from "./rakazo-payload.js";
import {
  mapRakazoStatus,
  RakazoRunResultSchema,
  toEvidenceBundle,
  toRakazoPayload,
} from "./rakazo-payload.js";

export type RakazoWorkerOptions = {
  nodeId: string;
  /** Base URL of the executor's HTTP API, without a trailing slash. */
  baseUrl: string;
  token?: string;
  /** Injectable for tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
  capabilities?: Capability[];
  riskClass?: RiskClass;
  version?: string;
};

const DEFAULT_CAPABILITIES: Capability[] = [
  "web_browse",
  "desktop_automation",
  "terminal_run",
  "file_read_write",
  "human_approval",
];

/**
 * Executor provider for the HTTP API described in the protocol spec. It only translates and
 * transports: every judgment about intent stays in the kernel.
 */
export function createRakazoWorker(options: RakazoWorkerOptions): WorkerProvider {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  const dispatched = new Map<string, DispatchMessage>();

  const descriptor: WorkerDescriptor = WorkerDescriptorSchema.parse({
    nodeId: options.nodeId,
    provider: "rakazo",
    capabilities: options.capabilities ?? DEFAULT_CAPABILITIES,
    riskClass: options.riskClass ?? "medium",
    endpoint: baseUrl,
    ...(options.version ? { version: options.version } : {}),
  });

  async function request(path: string, init: RequestInit = {}): Promise<Response> {
    // The caller passes request headers, not a stored column that happens to share the name.
    const extra: unknown = init.headers;
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...((extra as Record<string, string> | undefined) ?? {}),
    };
    const response = await fetchImpl(`${baseUrl}${path}`, { ...init, headers });
    if (!response.ok && response.status !== 404) {
      throw new Error(`Executor ${init.method ?? "GET"} ${path} failed with ${response.status}`);
    }
    return response;
  }

  function evidenceFor(ref: TaskRef, result: RakazoRunResult): WorkerEvent[] {
    const message = dispatched.get(ref.dispatchId);
    if (!message) return [{ kind: "failed", reason: "Dispatch is no longer tracked" }];

    if (result.status.toLowerCase() === "awaiting_approval") {
      return [
        {
          kind: "awaiting_human",
          approvalId: result.approval?.id ?? ref.handle,
          reason: result.approval?.reason ?? "The executor needs a person to decide",
        },
      ];
    }

    const mapped = mapRakazoStatus(result.status);
    if (mapped.status === "failed") {
      return [{ kind: "failed", reason: result.error ?? result.status }];
    }
    if (mapped.status === "cancelled") return [{ kind: "cancelled" }];

    // `violation_detected` still arrives as a bundle: a guard flag is a signal, not the verdict.
    return [{ kind: "completed", bundle: toEvidenceBundle(result, message, result) }];
  }

  return {
    describe() {
      return descriptor;
    },

    async dispatch(message) {
      const payload = toRakazoPayload(message);
      const response = await request("/tasks", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      const body = (await response.json()) as { task_id?: string; id?: string };
      const handle = body.task_id ?? body.id;
      if (!handle) throw new Error("Executor accepted the task but returned no task id");

      dispatched.set(message.msgId, message);
      return TaskRefSchema.parse({
        dispatchId: message.msgId,
        traceId: message.traceId,
        nodeId: descriptor.nodeId,
        handle,
      });
    },

    async poll(ref) {
      const response = await request(`/tasks/${encodeURIComponent(ref.handle)}`);
      if (response.status === 404) return [];
      const result = RakazoRunResultSchema.parse(await response.json());
      return evidenceFor(ref, result);
    },

    async cancel(ref) {
      await request(`/tasks/${encodeURIComponent(ref.handle)}/cancel`, { method: "POST" });
    },

    async resolveApproval(ref, approvalId, decision) {
      await request(
        `/tasks/${encodeURIComponent(ref.handle)}/approvals/${encodeURIComponent(approvalId)}`,
        {
          method: "POST",
          body: JSON.stringify({
            decision: decision.decision,
            ...(decision.comment ? { comment: decision.comment } : {}),
          }),
        },
      );
    },
  };
}
