import { describe, expect, it } from "vitest";
import { digestOf } from "../primitives.js";
import {
  RECEIPT_VERSION,
  receiptCoverageOf,
  receiptRootProblems,
  receiptSealOf,
  receiptSealProblems,
} from "./document.js";
import { receiptMerkleRoot } from "./merkle.js";

const auditHead = digestOf({ chain: "audit" });
const child = { taskId: "task-child", receiptDigest: digestOf({ receipt: "child" }) };

function body(overrides: Record<string, unknown> = {}) {
  return {
    version: RECEIPT_VERSION,
    auditHead,
    children: [child],
    pendingChildren: [],
    merkleRoot: receiptMerkleRoot({ auditHead, children: [child] }),
    ...overrides,
  };
}

describe("receiptCoverageOf", () => {
  it("reads a bare body as a version 1 receipt with nothing delegated", () => {
    const coverage = receiptCoverageOf({ taskId: "task-1" }, "root-1");
    expect(coverage.version).toBe("knotri.receipt/1");
    expect(coverage.auditHead).toBe("root-1");
    expect(coverage.children).toEqual([]);
  });

  it("falls back to the stored root when the body is not an object", () => {
    expect(receiptCoverageOf(null, "root-2").auditHead).toBe("root-2");
    expect(receiptCoverageOf("nonsense", "root-2").auditHead).toBe("root-2");
  });

  it("reads child links and pending children out of a sealed body", () => {
    const coverage = receiptCoverageOf(
      body({ pendingChildren: [{ taskId: "task-open", state: "dispatched" }] }),
      "ignored",
    );
    expect(coverage.version).toBe(RECEIPT_VERSION);
    expect(coverage.auditHead).toBe(auditHead);
    expect(coverage.children).toEqual([child]);
    expect(coverage.pending).toEqual([{ taskId: "task-open", state: "dispatched" }]);
  });

  it("drops malformed entries instead of trusting the shape", () => {
    const coverage = receiptCoverageOf(
      body({ children: [child, { taskId: 1 }, null, { taskId: "x" }] }),
      "ignored",
    );
    expect(coverage.children).toEqual([child]);
  });
});

describe("receiptRootProblems", () => {
  it("accepts a document whose root is the fold of its own contents", () => {
    expect(receiptRootProblems({ body: body(), merkleRoot: body().merkleRoot })).toEqual([]);
  });

  it("refuses a child digest that was swapped after sealing", () => {
    const sealed = body();
    const edited = body({ children: [{ ...child, receiptDigest: digestOf({ forged: true }) }] });
    expect(receiptRootProblems({ body: edited, merkleRoot: sealed.merkleRoot })).toEqual([
      "merkle_root_mismatch",
    ]);
  });

  it("refuses a child that was added after sealing", () => {
    const sealed = body();
    const edited = body({ children: [child, { taskId: "task-extra", receiptDigest: "sha256:x" }] });
    expect(receiptRootProblems({ body: edited, merkleRoot: sealed.merkleRoot })).toEqual([
      "merkle_root_mismatch",
    ]);
  });

  it("refuses a rewrite of the chain head it claims to start from", () => {
    const sealed = body();
    const edited = body({ auditHead: digestOf({ chain: "other" }) });
    expect(receiptRootProblems({ body: edited, merkleRoot: sealed.merkleRoot })).toEqual([
      "merkle_root_mismatch",
    ]);
  });

  it("holds a version 1 receipt to nothing it never claimed", () => {
    expect(
      receiptRootProblems({ body: { version: "knotri.receipt/1" }, merkleRoot: auditHead }),
    ).toEqual([]);
  });
});

describe("receiptSealOf", () => {
  it("reads a body from before re-sealing existed as the first seal", () => {
    expect(receiptSealOf(body())).toEqual({ seal: 1, supersedes: null });
  });

  it("reads the seal number and the document it replaces", () => {
    const supersedes = { receiptId: "receipt-old", digest: digestOf({ receipt: "old" }) };
    expect(receiptSealOf(body({ seal: 3, supersedes }))).toEqual({ seal: 3, supersedes });
  });

  it("does not read a predecessor out of a half-written field", () => {
    expect(receiptSealOf(body({ seal: 2, supersedes: { receiptId: "receipt-old" } }))).toEqual({
      seal: 2,
      supersedes: null,
    });
  });
});

describe("receiptSealProblems", () => {
  const previous = { auditHead, children: [child] };
  const chain = [digestOf({ hop: 1 }), auditHead];
  const laterHead = digestOf({ hop: 2 });
  const supersedes = { receiptId: "receipt-1", digest: digestOf({ receipt: "first" }) };

  it("accepts a second seal that folds in work the first could not have seen", () => {
    const extra = { taskId: "task-late", receiptDigest: digestOf({ receipt: "late" }) };
    expect(
      receiptSealProblems({
        seal: 2,
        supersedes,
        previous,
        current: { children: [child, extra] },
        chain,
      }),
    ).toEqual([]);
  });

  it("refuses a second seal that names no predecessor", () => {
    expect(
      receiptSealProblems({
        seal: 2,
        supersedes: null,
        previous,
        current: { children: [child] },
        chain,
      }),
    ).toEqual(["supersedes_missing"]);
  });

  it("refuses a predecessor the chain no longer contains", () => {
    // The earlier seal claimed a head this task's chain never had: a different account of the same
    // work, wearing an extension's clothes.
    expect(
      receiptSealProblems({
        seal: 2,
        supersedes,
        previous: { auditHead: digestOf({ chain: "invented" }), children: [child] },
        current: { children: [child] },
        chain,
      }),
    ).toEqual(["supersedes_rewrites_history"]);
  });

  it("refuses coverage that shrinks", () => {
    const other = { taskId: "task-other", receiptDigest: digestOf({ receipt: "other" }) };
    expect(
      receiptSealProblems({
        seal: 2,
        supersedes,
        previous: { auditHead, children: [child, other] },
        current: { children: [child, { ...other, taskId: "task-renamed" }] },
        chain,
      }),
    ).toEqual(["supersedes_drops_child:task-other"]);
  });

  it("allows a child that was re-sealed itself, so its digest moved on", () => {
    expect(
      receiptSealProblems({
        seal: 2,
        supersedes,
        previous,
        current: { children: [{ ...child, receiptDigest: digestOf({ receipt: "child-v2" }) }] },
        chain,
      }),
    ).toEqual([]);
  });

  it("refuses a predecessor pointing at a receipt this verifier cannot see", () => {
    expect(
      receiptSealProblems({
        seal: 2,
        supersedes,
        previous: null,
        current: { children: [child] },
        chain: [laterHead],
      }),
    ).toEqual(["supersedes_unknown"]);
  });

  it("leaves the first seal alone", () => {
    expect(
      receiptSealProblems({
        seal: 1,
        supersedes: null,
        previous: null,
        current: { children: [] },
        chain,
      }),
    ).toEqual([]);
  });
});
