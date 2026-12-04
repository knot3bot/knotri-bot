import { describe, expect, it } from "vitest";
import { digestOf } from "../primitives.js";
import { receiptMerkleRoot } from "./merkle.js";

const auditHead = digestOf({ chain: "audit", head: 1 });
const childA = { taskId: "task-a", receiptDigest: digestOf({ receipt: "a" }) };
const childB = { taskId: "task-b", receiptDigest: digestOf({ receipt: "b" }) };

describe("receiptMerkleRoot", () => {
  it("derives a root from the audit head even with nothing delegated", () => {
    const root = receiptMerkleRoot({ auditHead, children: [] });
    expect(root).toMatch(/^sha256:[a-f0-9]{64}$/);
    // The root is a fold over the head, never the head itself: a leaf-only receipt must not be
    // mistakable for a bare chain pointer.
    expect(root).not.toBe(auditHead);
  });

  it("changes when the chain it commits to changes", () => {
    const other = digestOf({ chain: "audit", head: 2 });
    expect(receiptMerkleRoot({ auditHead, children: [] })).not.toBe(
      receiptMerkleRoot({ auditHead: other, children: [] }),
    );
  });

  it("does not depend on the order children are given in", () => {
    const forward = receiptMerkleRoot({ auditHead, children: [childA, childB] });
    const backward = receiptMerkleRoot({ auditHead, children: [childB, childA] });
    expect(forward).toBe(backward);
  });

  it("changes when a child receipt changes, so a swapped digest cannot hide", () => {
    const once = receiptMerkleRoot({ auditHead, children: [childA] });
    const swapped = receiptMerkleRoot({
      auditHead,
      children: [{ ...childA, receiptDigest: childB.receiptDigest }],
    });
    expect(once).not.toBe(swapped);
  });

  it("changes when an extra child is folded in", () => {
    const one = receiptMerkleRoot({ auditHead, children: [childA] });
    const two = receiptMerkleRoot({ auditHead, children: [childA, childB] });
    expect(one).not.toBe(two);
  });

  it("does not let a duplicate child cancel out", () => {
    const once = receiptMerkleRoot({ auditHead, children: [childA] });
    const twice = receiptMerkleRoot({ auditHead, children: [childA, childA] });
    expect(twice).not.toBe(once);
  });

  it("folds an odd number of leaves without dropping the last one", () => {
    const three = receiptMerkleRoot({
      auditHead,
      children: [childA, childB, { taskId: "task-c", receiptDigest: digestOf({ receipt: "c" }) }],
    });
    const withoutLast = receiptMerkleRoot({ auditHead, children: [childA, childB] });
    expect(three).not.toBe(withoutLast);
  });

  it("is reproducible from the same inputs alone", () => {
    const first = receiptMerkleRoot({ auditHead, children: [childA, childB] });
    const second = receiptMerkleRoot({ auditHead, children: [childB, childA] });
    expect(first).toBe(second);
  });
});
