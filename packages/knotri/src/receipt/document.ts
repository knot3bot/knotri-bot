import type { ReceiptChildLink } from "./merkle.js";
import { receiptMerkleRoot } from "./merkle.js";

/**
 * The receipt document's shape, as far as verification is concerned.
 *
 * The body is opaque to the signer, so the coverage fields have to be read defensively: a receipt
 * written by an older deployment has no `children` at all, and a hand-edited file may have anything.
 * Everything here is a narrow read of untrusted JSON, never a cast.
 */

/** The version that folds child receipts into the root. Anything else is read as a bare chain. */
export const RECEIPT_VERSION = "knotri.receipt/2";

/** A child that existed when the receipt was sealed but had not produced one of its own yet. */
export type PendingChild = { taskId: string; state: string };

export type ReceiptCoverage = {
  version: string;
  auditHead: string;
  children: ReceiptChildLink[];
  pending: PendingChild[];
};

/**
 * What a sealed body says it covers. A version 1 receipt named the chain head as the root itself
 * and knew nothing about children, so it reads back as "this chain, no delegates" — honest about
 * its age rather than retro-fitted with delegates it never had a chance to see.
 */
export function receiptCoverageOf(body: unknown, fallbackRoot: string): ReceiptCoverage {
  const candidate = body as Record<string, unknown> | null;
  if (!candidate || typeof candidate !== "object") {
    return { version: "knotri.receipt/1", auditHead: fallbackRoot, children: [], pending: [] };
  }
  const version = typeof candidate.version === "string" ? candidate.version : "knotri.receipt/1";
  return {
    version,
    auditHead: typeof candidate.auditHead === "string" ? candidate.auditHead : fallbackRoot,
    children: readChildren(candidate.children),
    pending: readPending(candidate.pendingChildren),
  };
}

/**
 * Recomputes the root from what the document claims to cover.
 *
 * This is the check that makes "the parent vouches for the child's work" arithmetic rather than
 * prose: change one child digest and the fold no longer matches. A version 1 receipt is not folded
 * at all, so there is nothing to recompute and nothing to hold it to.
 */
export function receiptRootProblems(envelope: { body: unknown; merkleRoot: string }): string[] {
  const coverage = receiptCoverageOf(envelope.body, envelope.merkleRoot);
  if (coverage.version !== RECEIPT_VERSION) return [];
  const recomputed = receiptMerkleRoot({
    auditHead: coverage.auditHead,
    children: coverage.children,
  });
  return recomputed === envelope.merkleRoot ? [] : ["merkle_root_mismatch"];
}

/**
 * A receipt is sealed once, at the moment the task was verified. Delegations that finish afterwards
 * cannot be folded into a document that has already been handed to somebody — so a second seal is
 * issued instead, and it says which one it replaces.
 *
 * This is not a correction. The first seal was true about the moment it described; the second is
 * true about a later moment, and names its predecessor so a reader can see both and check that the
 * history was extended rather than rewritten.
 */
export type ReceiptSupersede = { receiptId: string; digest: string };

export type ReceiptSeal = {
  /** 1 for the seal issued with the receipt; each re-seal is one more. */
  seal: number;
  supersedes: ReceiptSupersede | null;
};

/**
 * What a body says about its own seal. A body from before re-sealing existed reads as seal 1 with
 * nothing replaced — honest about its age rather than retro-fitted with a predecessor.
 */
export function receiptSealOf(body: unknown): ReceiptSeal {
  const candidate = body as Record<string, unknown> | null;
  if (!candidate || typeof candidate !== "object") return { seal: 1, supersedes: null };
  const rawSeal = candidate.seal;
  const seal =
    typeof rawSeal === "number" && Number.isInteger(rawSeal) && rawSeal > 0 ? rawSeal : 1;
  const raw = candidate.supersedes;
  if (raw && typeof raw === "object") {
    const entry = raw as Record<string, unknown>;
    if (typeof entry.receiptId === "string" && typeof entry.digest === "string") {
      return { seal, supersedes: { receiptId: entry.receiptId, digest: entry.digest } };
    }
  }
  return { seal, supersedes: null };
}

/**
 * Checks a re-seal against the seal it replaces, using only what the verifier already read.
 *
 * Three things have to hold. The document must name a predecessor (a second seal that names nothing
 * is a replacement, not an extension). The predecessor's chain head must still be part of this
 * task's chain: a re-seal extends the same history, it does not start a new one. And it must not
 * drop a delegate the earlier seal vouched for — coverage may grow, never shrink.
 *
 * A child whose digest changed is allowed: a delegate can be re-sealed too, and its new document
 * supersedes the old one the same way. The caller reports that as a note rather than a failure,
 * because the arithmetic is sound and only the reader needs to know.
 */
export function receiptSealProblems(input: {
  seal: number;
  supersedes: ReceiptSupersede | null;
  /** The coverage of the named receipt, when the verifier could find it. */
  previous: { auditHead: string; children: readonly ReceiptChildLink[] } | null;
  current: { children: readonly ReceiptChildLink[] };
  /** Every digest the task's chain holds, oldest first. */
  chain: readonly string[];
}): string[] {
  const problems: string[] = [];
  if (input.seal > 1 && !input.supersedes) problems.push("supersedes_missing");
  if (input.seal === 1 && input.supersedes) problems.push("supersedes_unexpected");
  if (!input.supersedes) return problems;

  if (!input.previous) {
    problems.push("supersedes_unknown");
    return problems;
  }
  // A head that is no longer on the chain means the re-seal describes a different account of the
  // same task. That is the one thing a later seal must never be able to do.
  if (!input.chain.includes(input.previous.auditHead)) {
    problems.push("supersedes_rewrites_history");
  }
  const current = new Set(input.current.children.map((child) => child.taskId));
  for (const child of input.previous.children) {
    if (!current.has(child.taskId)) problems.push(`supersedes_drops_child:${child.taskId}`);
  }
  return problems;
}

function readChildren(value: unknown): ReceiptChildLink[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const entry = item as Record<string, unknown>;
    if (typeof entry.taskId !== "string" || typeof entry.receiptDigest !== "string") return [];
    return [{ taskId: entry.taskId, receiptDigest: entry.receiptDigest }];
  });
}

function readPending(value: unknown): PendingChild[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const entry = item as Record<string, unknown>;
    if (typeof entry.taskId !== "string") return [];
    return [{ taskId: entry.taskId, state: typeof entry.state === "string" ? entry.state : "" }];
  });
}
