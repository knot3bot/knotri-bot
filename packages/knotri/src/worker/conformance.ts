import assert from "node:assert/strict";
import type { DispatchMessage } from "../dispatch/message.js";
import { DispatchMessageSchema } from "../dispatch/message.js";
import { WorkerDescriptorSchema } from "./descriptor.js";
import type { WorkerProvider } from "./provider.js";

export type ConformanceCase = { name: string; run(): Promise<void> };

/** The dispatch every conformance run uses. Small enough for any provider to accept. */
export function conformanceMessage(overrides: Partial<DispatchMessage> = {}): DispatchMessage {
  return DispatchMessageSchema.parse({
    msgId: "kt-conformance-1",
    traceId: "harmony-conformance",
    taskId: "task-conformance",
    covenant: {
      covenantId: "cv-conformance",
      version: 1,
      digest: "sha256:0",
      objective: "Open a public page and note its title",
      successCriteria: [{ kind: "text_present", value: "Example" }],
      forbidden: [],
      approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
      valuePriority: [],
    },
    subgraph: {
      rootGoal: "Read a title",
      steps: [
        { id: "s1", intent: "Open the page", action: "navigate", target: "https://example.com" },
        { id: "s2", intent: "Capture the title", action: "extract", requires: ["s1"] },
      ],
      rollbackPoint: "s1",
    },
    targetHandle: "test://node/sandbox/ephemeral",
    output: { expectEvidence: ["action_log", "text_result"], ttlMs: 60_000 },
    callbacks: { onComplete: "kernel://harmony/evidence" },
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  });
}

/**
 * Every provider must satisfy these before the kernel may dispatch to it. The suite lives in the
 * kernel package so a new backend is judged by the same rules as the first one.
 */
export function workerConformance(provider: WorkerProvider): ConformanceCase[] {
  return [
    {
      name: "describes a valid worker with at least one capability",
      async run() {
        const descriptor = WorkerDescriptorSchema.parse(provider.describe());
        assert.ok(descriptor.capabilities.length > 0, "worker declares no capability");
      },
    },
    {
      name: "returns a task reference tied to the dispatch it accepted",
      async run() {
        const message = conformanceMessage();
        const ref = await provider.dispatch(message);
        assert.equal(ref.dispatchId, message.msgId);
        assert.equal(ref.traceId, message.traceId);
        assert.equal(ref.nodeId, provider.describe().nodeId);
        assert.ok(ref.handle.length > 0);
      },
    },
    {
      name: "polls events as an array",
      async run() {
        const message = conformanceMessage({ msgId: "kt-conformance-poll" });
        const ref = await provider.dispatch(message);
        const events = await provider.poll(ref);
        assert.ok(Array.isArray(events));
        for (const event of events) {
          assert.ok(typeof event.kind === "string" && event.kind.length > 0);
        }
      },
    },
    {
      name: "cancels the same dispatch twice without failing",
      async run() {
        const message = conformanceMessage({ msgId: "kt-conformance-cancel" });
        const ref = await provider.dispatch(message);
        await provider.cancel(ref);
        await provider.cancel(ref);
      },
    },
    {
      name: "resolves an approval when it advertises one",
      async run() {
        if (!provider.resolveApproval) return;
        const message = conformanceMessage({ msgId: "kt-conformance-approval" });
        const ref = await provider.dispatch(message);
        await provider.resolveApproval(ref, "approval-1", {
          traceId: message.traceId,
          decision: "deny",
          comment: "conformance",
        });
      },
    },
  ];
}
