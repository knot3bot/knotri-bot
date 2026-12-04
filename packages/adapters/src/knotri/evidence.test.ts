import type { DispatchMessage } from "@rakazo/knotri";
import { DispatchMessageSchema, EvidenceBundleSchema } from "@rakazo/knotri";
import { describe, expect, it } from "vitest";
import { snapshotToBundle, snapshotToEvent } from "./evidence.js";
import type { RakazoRunSnapshot } from "./run-gateway.js";

const dispatch: DispatchMessage = DispatchMessageSchema.parse({
  msgId: "kt-1",
  traceId: "harmony-1",
  taskId: "task-1",
  covenant: {
    covenantId: "cv-1",
    version: 1,
    digest: "sha256:covenant",
    objective: "比价",
    successCriteria: [{ kind: "text_present", value: "¥999" }],
    forbidden: [],
    approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
    valuePriority: [],
  },
  subgraph: {
    rootGoal: "比价",
    steps: [
      {
        id: "s1",
        intent: "打开页面",
        action: "navigate",
        requires: [],
        risk: "low",
        optional: false,
      },
    ],
    rollbackPoint: "s1",
  },
  targetHandle: "ephemeral",
  output: { expectEvidence: ["screenshot"], ttlMs: 60_000 },
  callbacks: { onComplete: "kernel://harmony/evidence" },
  createdAt: "2026-12-03T02:00:00.000Z",
});

const snapshot: RakazoRunSnapshot = {
  runId: "run-1",
  status: "completed",
  error: null,
  startedAt: "2026-12-03T02:00:10.000Z",
  completedAt: "2026-12-03T02:05:00.000Z",
  holdReason: null,
  effects: [
    {
      id: "effect-1",
      kind: "message.send",
      status: "completed",
      reviewDecision: "pass",
      reviewReason: null,
      request: { toolName: "send_message", args: {} },
      createdAt: "2026-12-03T02:03:00.000Z",
    },
  ],
  artifacts: [
    {
      id: "artifact-1",
      name: "price.png",
      mimeType: "image/png",
      hash: "sha256:png",
      size: 1024,
      createdAt: "2026-12-03T02:02:00.000Z",
    },
    {
      id: "artifact-2",
      name: "report.md",
      mimeType: "text/markdown",
      hash: "sha256:md",
      size: 2048,
      createdAt: "2026-12-03T02:04:00.000Z",
    },
  ],
  events: [
    {
      type: "agent.tool.called",
      payload: { name: "browser.open" },
      createdAt: "2026-12-03T02:01:00.000Z",
    },
    {
      type: "thread.progress",
      payload: { text: "working" },
      createdAt: "2026-12-03T02:01:30.000Z",
    },
  ],
};

const receivedAt = "2026-12-03T02:05:01.000Z";

describe("snapshotToBundle", () => {
  it("turns artifacts, effects and tool calls into a well-formed bundle", () => {
    const bundle = snapshotToBundle({ dispatch, snapshot, receivedAt });
    expect(EvidenceBundleSchema.parse(bundle)).toBeTruthy();
    expect(bundle.status).toBe("completed");
    expect(bundle.covenantDigest).toBe("sha256:covenant");
    expect(bundle.artifact.screenshots).toEqual([
      { ref: "artifact-1", mime: "image/png", digest: "sha256:png" },
    ]);
    expect(bundle.artifact.files).toEqual([
      { ref: "artifact-2", mime: "text/markdown", digest: "sha256:md" },
    ]);
    // Sorted by time: tool call, effect. Progress events are not actions.
    expect(bundle.artifact.actionLog.map((action) => action.kind)).toEqual([
      "tool_called",
      "message.send",
    ]);
    expect(bundle.artifact.actionLog[1]?.target).toBe("send_message");
    expect(bundle.artifact.actionLog[1]?.detail).toBe("completed");
  });

  it("reports a failed run as failed evidence, so the verdict can explain it", () => {
    const bundle = snapshotToBundle({
      dispatch,
      snapshot: { ...snapshot, status: "failed", error: "crashed", completedAt: null },
      receivedAt,
    });
    expect(bundle.status).toBe("failed");
    expect(bundle.riskFlags).toContain("run_failed");
    expect(bundle.finishedAt).toBe(receivedAt);
  });

  it("flags a denied effect without treating it as compliance", () => {
    const bundle = snapshotToBundle({
      dispatch,
      snapshot: {
        ...snapshot,
        effects: [{ ...snapshot.effects[0]!, reviewDecision: "denied", kind: "checkout" }],
      },
      receivedAt,
    });
    expect(bundle.riskFlags).toEqual(["effect_denied:checkout"]);
    expect(bundle.status).toBe("completed");
  });

  it("marks a takeover, which means the run no longer owns its actions", () => {
    const bundle = snapshotToBundle({
      dispatch,
      snapshot: { ...snapshot, status: "waiting_takeover", holdReason: "takeover" },
      receivedAt,
    });
    expect(bundle.status).toBe("awaiting_human");
    expect(bundle.riskFlags).toContain("user_takeover");
  });
});

describe("snapshotToEvent", () => {
  it("says nothing while the run is still moving", () => {
    expect(
      snapshotToEvent({
        dispatch,
        snapshot: { ...snapshot, status: "running", completedAt: null },
        receivedAt,
      }),
    ).toBeNull();
  });

  it("asks for a person when the run waits for input", () => {
    const event = snapshotToEvent({
      dispatch,
      snapshot: { ...snapshot, status: "waiting_input", holdReason: "input" },
      receivedAt,
    });
    expect(event).toMatchObject({ kind: "awaiting_human", approvalId: "rakazo:run-1:input" });
  });

  it("reports a cancelled run as cancelled", () => {
    expect(
      snapshotToEvent({
        dispatch,
        snapshot: { ...snapshot, status: "cancelled" },
        receivedAt,
      }),
    ).toEqual({ kind: "cancelled", reason: "run cancelled" });
  });

  it("returns the bundle once, on completion", () => {
    const event = snapshotToEvent({ dispatch, snapshot, receivedAt });
    expect(event?.kind).toBe("completed");
    if (event?.kind === "completed") {
      expect(event.bundle.artifact.actionLog).toHaveLength(2);
    }
  });
});
