import type { KnotriClient } from "./store.js";

/**
 * The children of one task, each with the receipt it has produced so far.
 *
 * This is what lets a parent receipt fold its delegates' roots into its own: the parent asks for
 * every child row, not for the ones it remembers handing off. A child created by a path the parent
 * never saw (a retry, an operator) still shows up here, which is the whole point — a receipt that
 * only covers the delegations it can recall is not evidence of coverage.
 */
export type ChildReceiptRow = {
  taskId: string;
  state: string;
  /** The newest receipt for that child, or null while it is still running or failed. */
  receipt: { digest: string; merkleRoot: string; version: number } | null;
};

export async function listChildReceipts(
  client: KnotriClient,
  input: { spaceId: string; parentTaskId: string },
): Promise<ChildReceiptRow[]> {
  const rows = await client.knotriTask.findMany({
    where: { spaceId: input.spaceId, parentTaskId: input.parentTaskId },
    select: {
      id: true,
      state: true,
      receipts: {
        orderBy: { version: "desc" },
        take: 1,
        select: { digest: true, merkleRoot: true, version: true },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  return rows.map((row) => {
    const latest = row.receipts[0];
    return {
      taskId: row.id,
      state: row.state,
      receipt: latest
        ? { digest: latest.digest, merkleRoot: latest.merkleRoot, version: latest.version }
        : null,
    };
  });
}

/** One stored receipt including its document, which the caller has to read to know what it covers. */
export type ReceiptRow = {
  id: string;
  version: number;
  merkleRoot: string;
  digest: string;
  keyId: string | null;
  issuedAt: string;
  /** The signed envelope as stored, or a bare body for rows written before signing existed. */
  body: unknown;
};

/**
 * Every seal of one task's receipt, newest first.
 *
 * Sealing again adds a row rather than updating one, so "what did this task's receipt claim, and
 * when" is a query rather than an audit. Old rows are never touched, which is what lets a reader
 * check that a later seal extended the earlier one instead of replacing it.
 */
export async function listReceiptRows(
  client: KnotriClient,
  input: { spaceId: string; taskId: string },
): Promise<ReceiptRow[]> {
  const rows = await client.knotriReceipt.findMany({
    where: { taskId: input.taskId, task: { spaceId: input.spaceId } },
    orderBy: { version: "desc" },
    select: {
      id: true,
      version: true,
      merkleRoot: true,
      digest: true,
      keyId: true,
      issuedAt: true,
      body: true,
    },
  });
  return rows.map((row) => ({
    id: row.id,
    version: row.version,
    merkleRoot: row.merkleRoot,
    digest: row.digest,
    keyId: row.keyId,
    issuedAt: row.issuedAt.toISOString(),
    body: row.body,
  }));
}
