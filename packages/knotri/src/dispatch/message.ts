import * as z from "zod";
import type { CovenantSnippet } from "../covenant/schema.js";
import { CovenantSnippetSchema } from "../covenant/schema.js";
import { Id, IsoDate } from "../primitives.js";
import type { SemblanceSubgraph } from "../semblance/schema.js";
import { SemblanceSubgraphSchema } from "../semblance/schema.js";

export const EvidenceKindSchema = z.enum(["text_result", "screenshot", "file", "action_log"]);
export type EvidenceKind = z.infer<typeof EvidenceKindSchema>;

export const CallbacksSchema = z.object({
  onComplete: z.string().min(1),
  onApproval: z.string().min(1).optional(),
});
export type Callbacks = z.infer<typeof CallbacksSchema>;

/**
 * The one message a worker ever receives. It carries the contract's boundaries, the plan, and where
 * to report back, so an executor never needs to know what a covenant is.
 */
export const DispatchMessageSchema = z.object({
  msgId: Id,
  traceId: Id,
  taskId: Id,
  covenant: CovenantSnippetSchema,
  subgraph: SemblanceSubgraphSchema,
  targetHandle: z.string().min(1),
  output: z.object({
    expectEvidence: z.array(EvidenceKindSchema).min(1),
    ttlMs: z.number().int().positive(),
  }),
  callbacks: CallbacksSchema,
  createdAt: IsoDate,
});
export type DispatchMessage = z.infer<typeof DispatchMessageSchema>;

export const TaskRefSchema = z.object({
  dispatchId: Id,
  traceId: Id,
  nodeId: Id,
  handle: z.string().min(1),
});
export type TaskRef = z.infer<typeof TaskRefSchema>;

export type DispatchMessageInput = {
  msgId: string;
  traceId: string;
  taskId: string;
  covenant: CovenantSnippet;
  subgraph: SemblanceSubgraph;
  targetHandle: string;
  expectEvidence: EvidenceKind[];
  ttlMs: number;
  callbacks: Callbacks;
  createdAt: string;
};

export function buildDispatchMessage(input: DispatchMessageInput): DispatchMessage {
  return DispatchMessageSchema.parse({
    msgId: input.msgId,
    traceId: input.traceId,
    taskId: input.taskId,
    covenant: input.covenant,
    subgraph: input.subgraph,
    targetHandle: input.targetHandle,
    output: { expectEvidence: input.expectEvidence, ttlMs: input.ttlMs },
    callbacks: input.callbacks,
    createdAt: input.createdAt,
  });
}

/**
 * Wire shape. Field names are snake_case on the wire by contract; this is the only place that
 * translation happens, so the rest of the kernel stays in one naming convention.
 */
export function dispatchToWire(message: DispatchMessage) {
  return {
    msg_id: message.msgId,
    trace_id: message.traceId,
    task_id: message.taskId,
    covenant_snippet: {
      covenant_id: message.covenant.covenantId,
      version: message.covenant.version,
      digest: message.covenant.digest,
      objective: message.covenant.objective,
      success_criteria: message.covenant.successCriteria,
      forbidden: message.covenant.forbidden,
      approval_policy: {
        auto_approve: message.covenant.approval.autoApprove,
        risk_triggers: message.covenant.approval.riskTriggers,
        risk_class: message.covenant.approval.riskClass,
      },
      priority: message.covenant.valuePriority,
    },
    semblance_subgraph: {
      root_goal: message.subgraph.rootGoal,
      steps: message.subgraph.steps.map((step) => ({
        id: step.id,
        intent: step.intent,
        action: step.action,
        target: step.target,
        requires: step.requires,
        risk: step.risk,
        optional: step.optional,
      })),
      rollback_point: message.subgraph.rollbackPoint,
    },
    target_handle: message.targetHandle,
    output_spec: {
      expect_evidence: message.output.expectEvidence,
      ttl: message.output.ttlMs,
    },
    callback: {
      on_complete: message.callbacks.onComplete,
      on_approval: message.callbacks.onApproval,
    },
    created_at: message.createdAt,
  };
}
export type DispatchWire = ReturnType<typeof dispatchToWire>;
