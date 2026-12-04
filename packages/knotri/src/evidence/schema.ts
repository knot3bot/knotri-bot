import * as z from "zod";
import { EvidenceKindSchema } from "../dispatch/message.js";
import { Id, IsoDate } from "../primitives.js";

/** One thing the executor did. `stepId` is the only way a record is attributed to a plan step. */
export const ActionRecordSchema = z.object({
  at: IsoDate,
  kind: z.string().min(1),
  stepId: Id.optional(),
  target: z.string().min(1).optional(),
  detail: z.string().min(1).optional(),
});
export type ActionRecord = z.infer<typeof ActionRecordSchema>;

/** A binary artifact by reference. The kernel never inlines bytes, only addresses them. */
export const ArtifactRefSchema = z.object({
  ref: z.string().min(1),
  mime: z.string().min(1),
  /** Optional content digest; when present it is checked against the ref's digest. */
  digest: z.string().min(1).optional(),
});
export type ArtifactRef = z.infer<typeof ArtifactRefSchema>;

export const EvidenceStatusSchema = z.enum([
  "completed",
  "failed",
  "awaiting_human",
  "cancelled",
  "violation_detected",
]);
export type EvidenceStatus = z.infer<typeof EvidenceStatusSchema>;

/**
 * What came back from a worker. Immutable once received: raw provider output stays in `raw` for
 * audit and never takes part in a verdict.
 */
export const EvidenceBundleSchema = z.object({
  traceId: Id,
  dispatchId: Id,
  sourceHandle: z.string().min(1),
  status: EvidenceStatusSchema,
  startedAt: IsoDate,
  finishedAt: IsoDate,
  artifact: z.object({
    text: z.string().optional(),
    screenshots: z.array(ArtifactRefSchema).default([]),
    files: z.array(ArtifactRefSchema).default([]),
    actionLog: z.array(ActionRecordSchema).default([]),
  }),
  /** Content-derived flags only. A worker's own compliance claim belongs here, never in a verdict. */
  riskFlags: z.array(z.string().min(1)).default([]),
  /** Echo of the covenant digest the dispatch carried; a mismatch means the run used another contract. */
  covenantDigest: z.string().min(1),
  raw: z.unknown().optional(),
});
export type EvidenceBundle = z.infer<typeof EvidenceBundleSchema>;

export const EvidenceExpectationSchema = z.object({
  traceId: Id,
  dispatchId: Id,
  covenantDigest: z.string().min(1),
  expectEvidence: z.array(EvidenceKindSchema).min(1),
});
export type EvidenceExpectation = z.infer<typeof EvidenceExpectationSchema>;

export function artifactCounts(bundle: EvidenceBundle) {
  return {
    actions: bundle.artifact.actionLog.length,
    files: bundle.artifact.files.length,
    screenshots: bundle.artifact.screenshots.length,
    text: bundle.artifact.text ? 1 : 0,
  };
}
