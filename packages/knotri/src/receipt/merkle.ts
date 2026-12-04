import { digestOf } from "../primitives.js";

/**
 * One child receipt the parent vouches for. The digest is the child's `bodyDigest`, not its row id:
 * a parent has to be checkable from documents alone, without the child's database.
 */
export type ReceiptChildLink = {
  taskId: string;
  receiptDigest: string;
};

/**
 * The root a receipt commits to: its own audit head folded together with the root of every child
 * receipt it covers.
 *
 * Children are sorted by task id before folding, so the same set always produces the same root on
 * any machine regardless of the order rows happened to come back in. The audit head is always a
 * leaf of its own, which means a receipt with no children still hashes to something strictly
 * derived from its chain rather than to the chain head itself — a parent receipt can never be
 * mistaken for a leaf-only receipt, and re-labelling one as the other changes the root.
 */
export function receiptMerkleRoot(input: {
  auditHead: string;
  children: readonly ReceiptChildLink[];
}): string {
  const leaves: string[] = [
    digestOf({ leaf: "audit", digest: input.auditHead }),
    ...[...input.children]
      .sort((left, right) => (left.taskId < right.taskId ? -1 : left.taskId > right.taskId ? 1 : 0))
      .map((child) =>
        digestOf({ leaf: "child", taskId: child.taskId, receiptDigest: child.receiptDigest }),
      ),
  ];

  let level = leaves;
  while (level.length > 1) {
    const next: string[] = [];
    for (let index = 0; index < level.length; index += 2) {
      const left = level[index];
      const right = level[index + 1];
      if (left === undefined) break;
      // An odd leaf rides up to the next level unchanged; nothing is duplicated, because a
      // duplicated leaf would let the same child be counted twice.
      next.push(right === undefined ? left : digestOf({ left, right }));
    }
    level = next;
  }

  const root = level[0];
  if (root === undefined) throw new Error("receiptMerkleRoot: a receipt must cover its own chain");
  return root;
}
