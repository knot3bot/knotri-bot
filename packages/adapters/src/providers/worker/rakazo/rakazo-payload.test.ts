import { conformanceMessage } from "@rakazo/knotri";
import { describe, expect, it } from "vitest";
import {
  mapRakazoStatus,
  RakazoRunResultSchema,
  toEvidenceBundle,
  toRakazoPayload,
} from "./rakazo-payload.js";

describe("dispatch translation", () => {
  it("turns the plan into stable step ids with dependencies", () => {
    const payload = toRakazoPayload(conformanceMessage());

    expect(payload.plan).toEqual([
      {
        step_id: "s1",
        goal: "Open the page",
        action: "navigate",
        target: "https://example.com",
        depends_on: [],
        optional: false,
      },
      {
        step_id: "s2",
        goal: "Capture the title",
        action: "extract",
        depends_on: ["s1"],
        optional: false,
      },
    ]);
  });

  it("passes the objective and completion standards to the executor", () => {
    const payload = toRakazoPayload(conformanceMessage());

    expect(payload.bot.objective).toBe("Open a public page and note its title");
    expect(payload.bot.success_criteria).toEqual(["结果文本必须包含：Example"]);
    expect(payload.bot.system).toContain("结果文本必须包含：Example");
  });

  it("passes red lines as labels only", () => {
    const message = conformanceMessage();
    const payload = toRakazoPayload({
      ...message,
      covenant: {
        ...message.covenant,
        forbidden: [{ id: "no-pay", label: "不要付款" }],
      },
    });

    expect(payload.bot.prohibited).toEqual(["不要付款"]);
    expect(payload.bot.system).toContain("禁止：不要付款");
    expect(JSON.stringify(payload)).not.toContain("reason");
  });

  it("treats only an ephemeral handle as disposable", () => {
    const ephemeral = toRakazoPayload(conformanceMessage());
    const persistent = toRakazoPayload(
      conformanceMessage({ targetHandle: "rakazo://pool/bot/persistent-1" }),
    );

    expect(ephemeral.workspace.ephemeral).toBe(true);
    expect(persistent.workspace.ephemeral).toBe(false);
  });

  it("forwards the evidence contract and the callback", () => {
    const payload = toRakazoPayload(conformanceMessage());

    expect(payload.evidence.expect).toEqual(["action_log", "text_result"]);
    expect(payload.evidence.webhook).toBe("kernel://harmony/evidence");
    expect(payload.task_id).toBe("task-conformance");
    expect(payload.trace_id).toBe("harmony-conformance");
  });

  it("never sends a kernel covenant field it was not given", () => {
    const payload = toRakazoPayload(conformanceMessage());

    expect(Object.keys(payload.bot).sort()).toEqual([
      "objective",
      "prohibited",
      "success_criteria",
      "system",
    ]);
  });
});

describe("status mapping", () => {
  it("maps known statuses and refuses to call an unknown one success", () => {
    expect(mapRakazoStatus("completed").status).toBe("completed");
    expect(mapRakazoStatus("SUCCEEDED").status).toBe("completed");
    expect(mapRakazoStatus("timeout").status).toBe("failed");
    expect(mapRakazoStatus("cancelled").status).toBe("cancelled");
    expect(mapRakazoStatus("awaiting_approval").status).toBe("awaiting_human");
    expect(mapRakazoStatus("guard_blocked").status).toBe("violation_detected");

    const unknown = mapRakazoStatus("partially_done");
    expect(unknown.status).toBe("failed");
    expect(unknown.riskFlags).toEqual(["unknown_status:partially_done"]);
  });
});

describe("evidence normalisation", () => {
  const message = conformanceMessage();

  function result(overrides: Record<string, unknown> = {}) {
    return RakazoRunResultSchema.parse({
      task_id: "sandbox-1",
      status: "completed",
      started_at: "2026-01-01T00:00:01.000Z",
      finished_at: "2026-01-01T00:00:09.000Z",
      output_text: "Example Domain",
      logs: [{ at: "2026-01-01T00:00:02.000Z", action: "navigate", step_id: "s1" }],
      ...overrides,
    });
  }

  it("keeps the kernel addressing so the bundle can be verified", () => {
    const bundle = toEvidenceBundle(result(), message);

    expect(bundle.traceId).toBe(message.traceId);
    expect(bundle.dispatchId).toBe(message.msgId);
    expect(bundle.covenantDigest).toBe(message.covenant.digest);
    expect(bundle.sourceHandle).toBe(message.targetHandle);
  });

  it("maps logs to attributed actions", () => {
    const bundle = toEvidenceBundle(result(), message);

    expect(bundle.artifact.actionLog).toEqual([
      { at: "2026-01-01T00:00:02.000Z", kind: "navigate", stepId: "s1" },
    ]);
  });

  it("marks upstream content as untrusted", () => {
    const bundle = toEvidenceBundle(result(), message);

    expect(bundle.riskFlags).toContain("untrusted_content");
  });

  it("keeps the executor's guard flags as warnings, not as a verdict", () => {
    const bundle = toEvidenceBundle(
      result({ status: "guard_blocked", guard_flags: ["payment_form_filled"] }),
      message,
    );

    expect(bundle.status).toBe("violation_detected");
    expect(bundle.riskFlags).toEqual(["payment_form_filled", "untrusted_content"]);
  });

  it("falls back to the dispatch time when the executor omits timestamps", () => {
    const bundle = toEvidenceBundle(
      result({ started_at: undefined, finished_at: undefined }),
      message,
    );

    expect(bundle.startedAt).toBe(message.createdAt);
    expect(bundle.finishedAt).toBe(message.createdAt);
  });

  it("keeps the raw response for audit only", () => {
    const raw = { id: "sandbox-1", secretish: true };
    const bundle = toEvidenceBundle(result(), message, raw);

    expect(bundle.raw).toEqual(raw);
  });
});
