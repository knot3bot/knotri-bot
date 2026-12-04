import * as z from "zod";
import { Id } from "../primitives.js";

export const NEGOTIATION_REASONS = [
  "capability_mismatch",
  "forbidden_conflict",
  "risk_escalation",
  "no_healthy_worker",
  "malformed_evidence",
] as const;
export const NegotiationReasonSchema = z.enum(NEGOTIATION_REASONS);
export type NegotiationReason = z.infer<typeof NegotiationReasonSchema>;

export const NEGOTIATION_SUGGESTIONS = [
  "switch_worker",
  "drop_step",
  "raise_approval",
  "revise_covenant",
  "retry",
] as const;
export const NegotiationSuggestionSchema = z.enum(NEGOTIATION_SUGGESTIONS);
export type NegotiationSuggestion = z.infer<typeof NegotiationSuggestionSchema>;

/** What the kernel says when it cannot dispatch: a reason and the moves that could unblock it. */
export const NegotiationRequestSchema = z.object({
  traceId: Id,
  kind: z.literal("negotiate"),
  reason: NegotiationReasonSchema,
  detail: z.string().min(1),
  suggest: z.array(NegotiationSuggestionSchema).min(1),
});
export type NegotiationRequest = z.infer<typeof NegotiationRequestSchema>;

export const ApprovalDecisionSchema = z.object({
  traceId: Id,
  decision: z.enum(["allow", "deny", "revise_covenant"]),
  comment: z.string().min(1).optional(),
  /** Which step or action this answers. Absent means the whole task, which is the older behaviour. */
  actionKey: z.string().min(1).optional(),
  /** A new covenant version. Never applied in place to a running task. */
  patchCovenant: z.unknown().optional(),
  at: z.string().min(1).optional(),
});
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

export function negotiation(
  traceId: string,
  reason: NegotiationReason,
  detail: string,
  suggest: NegotiationSuggestion[],
): NegotiationRequest {
  return NegotiationRequestSchema.parse({ traceId, kind: "negotiate", reason, detail, suggest });
}
