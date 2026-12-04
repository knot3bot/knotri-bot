import type { KnotriVerdict } from "@rakazo/contracts";
import type {
  EffectiveCovenant,
  PendingChild,
  ReceiptChildLink,
  SignedReceipt,
} from "@rakazo/knotri";
import { digestOf, RECEIPT_VERSION } from "@rakazo/knotri";

/**
 * The receipt document itself: a claim plus the chain that supports it, written so a third party can
 * check it offline. It holds summaries and digests, never screenshots or tool arguments: a receipt
 * has to stay quotable long after the evidence behind it has expired.
 *
 * Version 2 adds the child receipts this task vouched for. A parent that handed work to another
 * agent is only as trustworthy as the documents its delegate produced, so those digests become part
 * of the root instead of a note beside it.
 *
 * Reading a document back lives in the kernel (`receipt/document.ts`): the offline verifier has to
 * agree with this writer about what a coverage list means, and the only way to keep them agreeing
 * is to have one implementation.
 */

export type ReceiptDocumentInput = {
  spaceId: string;
  taskId: string;
  covenant: EffectiveCovenant;
  verdict: KnotriVerdict;
  /** The audit head the chain had reached when the verdict was decided. */
  auditHead: string;
  /** Child receipts folded into this one's merkle root. */
  children: readonly ReceiptChildLink[];
  /** Children still in flight. Named, so nobody reads "no child listed" as "no child exists". */
  pending: readonly PendingChild[];
  /** The folded root. Passed in rather than recomputed so the document cannot disagree with the row. */
  merkleRoot: string;
  issuedAt: string;
  /** 1 for the seal issued with the verdict; each re-seal adds one. */
  seal: number;
  /** The document this seal replaces. Null for the first one. */
  supersedes: { receiptId: string; digest: string } | null;
};

export function receiptDocument(input: ReceiptDocumentInput): Record<string, unknown> {
  const { covenant, verdict } = input;
  return {
    version: RECEIPT_VERSION,
    spaceId: input.spaceId,
    taskId: input.taskId,
    objective: covenant.objective,
    covenant: {
      id: covenant.covenantId,
      version: covenant.version,
      digest: covenant.digest,
    },
    /**
     * The Space floor this task ran under, when there was one. The digest rather than the rules:
     * the merged red lines are already quoted below, and a reader who needs the pack itself can ask
     * for the version whose digest matches. Null means the Space had no pack, which is not the same
     * claim as "it had no rules".
     */
    policy: covenant.policyDigest ? { digest: covenant.policyDigest } : null,
    successCriteria: covenant.successCriteria,
    forbidden: covenant.forbidden.map((rule) => rule.id),
    verdict: {
      kind: verdict.verdict,
      object: verdict.object.severity,
      semblance: verdict.semblance.severity,
      covenant: verdict.covenant.severity,
      reasons: [
        ...verdict.object.reasons,
        ...verdict.semblance.reasons,
        ...verdict.covenant.reasons,
      ],
    },
    evidence: { dispatchId: verdict.dispatchId },
    auditHead: input.auditHead,
    children: input.children,
    pendingChildren: input.pending,
    merkleRoot: input.merkleRoot,
    issuedAt: input.issuedAt,
    seal: input.seal,
    supersedes: input.supersedes,
  };
}

/**
 * The judged half of a document, carried forward by a re-seal. A body is whatever the writer put
 * there, so this asserts only "a plain object" and keeps every field the earlier seal committed to:
 * a re-seal may add coverage, never rewrite what was already claimed.
 */
export function receiptBodyFields(body: unknown): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return {};
  return Object.fromEntries(Object.entries(body));
}

/**
 * Old receipts stored the bare body; new ones store the signed envelope. Reading both means a row
 * written before signing existed still opens, and reports itself as unsigned rather than forged.
 */
export function asEnvelope(body: unknown, merkleRoot: string, issuer: string): SignedReceipt {
  const candidate = body as Partial<SignedReceipt> | null;
  if (candidate && typeof candidate === "object" && "bodyDigest" in candidate) {
    return candidate as SignedReceipt;
  }
  return {
    body,
    bodyDigest: digestOf(body),
    merkleRoot,
    issuer,
    signature: null,
  };
}
