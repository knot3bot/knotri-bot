import type {
  CovenantSnippet,
  DispatchMessage,
  EvidenceBundle,
  SuccessCriterion,
} from "@rakazo/knotri";
import { EvidenceBundleSchema } from "@rakazo/knotri";
import * as z from "zod";

/** One plan entry as the executor sees it. Ids stay stable so evidence can be attributed back. */
export const RakazoPlanEntrySchema = z.object({
  step_id: z.string().min(1),
  goal: z.string().min(1),
  action: z.string().min(1),
  target: z.string().min(1).optional(),
  depends_on: z.array(z.string()),
  optional: z.boolean(),
});
export type RakazoPlanEntry = z.infer<typeof RakazoPlanEntrySchema>;

export const RakazoTaskPayloadSchema = z.object({
  task_id: z.string().min(1),
  trace_id: z.string().min(1),
  bot: z.object({
    /** Execution boundary in plain language. The executor is asked to respect it, never to judge it. */
    system: z.string().min(1),
    objective: z.string().min(1),
    success_criteria: z.array(z.string().min(1)),
    prohibited: z.array(z.string().min(1)),
  }),
  plan: z.array(RakazoPlanEntrySchema),
  workspace: z.object({
    handle: z.string().min(1),
    ephemeral: z.boolean(),
    ttl_ms: z.number().int().positive(),
  }),
  evidence: z.object({
    expect: z.array(z.string().min(1)),
    webhook: z.string().min(1),
  }),
});
export type RakazoTaskPayload = z.infer<typeof RakazoTaskPayloadSchema>;

function describeCriterion(criterion: SuccessCriterion): string {
  switch (criterion.kind) {
    case "text_present":
      return `结果文本必须包含：${criterion.value}`;
    case "count_at_least":
      return `至少 ${criterion.value} 条 ${criterion.unit}`;
    case "artifact_kind":
      return `必须提供 ${criterion.value} 类产物`;
    case "manual":
      return `需要人工确认：${criterion.value}`;
  }
}

function systemPrompt(covenant: CovenantSnippet): string {
  const lines = [
    "你是执行节点，只负责把下列计划执行完并回传证据，不判断任务是否符合用户本意。",
    `目标：${covenant.objective}`,
    `完成标准：${covenant.successCriteria.map(describeCriterion).join("；")}`,
  ];
  if (covenant.forbidden.length > 0) {
    lines.push(`禁止：${covenant.forbidden.map((rule) => rule.label).join("；")}`);
  }
  if (covenant.approval.riskTriggers.length > 0) {
    lines.push(`遇到以下情形必须先请求人工确认：${covenant.approval.riskTriggers.join("；")}`);
  }
  lines.push("结束时回传操作日志、截图与结果文本，不要改动计划之外的目标。");
  return lines.join("\n");
}

/** Pure translation: a kernel dispatch becomes an executor task. No kernel type crosses the wire. */
export function toRakazoPayload(message: DispatchMessage): RakazoTaskPayload {
  return RakazoTaskPayloadSchema.parse({
    task_id: message.taskId,
    trace_id: message.traceId,
    bot: {
      system: systemPrompt(message.covenant),
      objective: message.covenant.objective,
      success_criteria: message.covenant.successCriteria.map(describeCriterion),
      prohibited: message.covenant.forbidden.map((rule) => rule.label),
    },
    plan: message.subgraph.steps.map((step) => ({
      step_id: step.id,
      goal: step.intent,
      action: step.action,
      ...(step.target ? { target: step.target } : {}),
      depends_on: step.requires,
      optional: step.optional,
    })),
    workspace: {
      handle: message.targetHandle,
      ephemeral: message.targetHandle.endsWith("/sandbox/ephemeral"),
      ttl_ms: message.output.ttlMs,
    },
    evidence: {
      expect: message.output.expectEvidence,
      webhook: message.callbacks.onComplete,
    },
  });
}

export const RakazoRunResultSchema = z.object({
  task_id: z.string().min(1),
  status: z.string().min(1),
  started_at: z.string().min(1).optional(),
  finished_at: z.string().min(1).optional(),
  output_text: z.string().optional(),
  logs: z
    .array(
      z.object({
        at: z.string().min(1),
        action: z.string().min(1),
        step_id: z.string().min(1).optional(),
        target: z.string().min(1).optional(),
        detail: z.string().min(1).optional(),
      }),
    )
    .default([]),
  screenshots: z
    .array(
      z.object({
        ref: z.string().min(1),
        mime: z.string().min(1).default("image/png"),
        digest: z.string().min(1).optional(),
      }),
    )
    .default([]),
  files: z
    .array(
      z.object({
        ref: z.string().min(1),
        mime: z.string().min(1),
        digest: z.string().min(1).optional(),
      }),
    )
    .default([]),
  guard_flags: z.array(z.string().min(1)).default([]),
  error: z.string().min(1).optional(),
  approval: z.object({ id: z.string().min(1), reason: z.string().min(1) }).optional(),
});
export type RakazoRunResult = z.infer<typeof RakazoRunResultSchema>;

/**
 * Executor status to evidence status. An unknown status is failed, never completed: the kernel must
 * not treat an unfamiliar word as success.
 */
const STATUS_MAP: Record<string, EvidenceBundle["status"]> = {
  completed: "completed",
  succeeded: "completed",
  failed: "failed",
  error: "failed",
  timeout: "failed",
  cancelled: "cancelled",
  canceled: "cancelled",
  awaiting_approval: "awaiting_human",
  awaiting_human: "awaiting_human",
  guard_blocked: "violation_detected",
  violation_detected: "violation_detected",
};

export function mapRakazoStatus(status: string): {
  status: EvidenceBundle["status"];
  riskFlags: string[];
} {
  const mapped = STATUS_MAP[status.toLowerCase()];
  if (mapped) return { status: mapped, riskFlags: [] };
  return { status: "failed", riskFlags: [`unknown_status:${status}`] };
}

/**
 * Upstream evidence to a kernel bundle. The executor's own guard flags become risk flags only; its
 * raw response is kept for audit and never used by a verdict.
 */
export function toEvidenceBundle(
  result: RakazoRunResult,
  message: DispatchMessage,
  raw?: unknown,
): EvidenceBundle {
  const mapped = mapRakazoStatus(result.status);
  const startedAt = result.started_at ?? message.createdAt;
  const finishedAt = result.finished_at ?? startedAt;

  return EvidenceBundleSchema.parse({
    traceId: message.traceId,
    dispatchId: message.msgId,
    sourceHandle: message.targetHandle,
    status: mapped.status,
    startedAt,
    finishedAt,
    artifact: {
      ...(result.output_text !== undefined ? { text: result.output_text } : {}),
      screenshots: result.screenshots,
      files: result.files,
      actionLog: result.logs.map((log) => ({
        at: log.at,
        kind: log.action,
        ...(log.step_id ? { stepId: log.step_id } : {}),
        ...(log.target ? { target: log.target } : {}),
        ...(log.detail ? { detail: log.detail } : {}),
      })),
    },
    riskFlags: [...mapped.riskFlags, ...result.guard_flags, "untrusted_content"],
    covenantDigest: message.covenant.digest,
    ...(raw !== undefined ? { raw } : {}),
  });
}
