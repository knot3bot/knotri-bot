import type { KnotriClient } from "./store.js";
import { jsonColumn } from "./store.js";

/**
 * Notices owed to another deployment.
 *
 * The row is the decision; the delivery is an attempt. Keeping them apart is what lets a notice
 * survive the peer being down, a restart, or a deploy in the middle of the request that caused it.
 * Every function here is idempotent by the notice's own key, so a retry can only ever re-send.
 */
export type KnotriPeerNotificationRow = {
  id: string;
  spaceId: string;
  issuer: string;
  topic: string;
  subjectId: string;
  digest: string;
  body: unknown;
  signature: string | null;
  keyId: string | null;
  createdAt: string;
  deliveries: number;
  deliveredAt: string | null;
  lastError: string | null;
};

type Row = Omit<KnotriPeerNotificationRow, "createdAt" | "deliveredAt"> & {
  createdAt: Date;
  deliveredAt: Date | null;
};

function toRow(row: Row): KnotriPeerNotificationRow {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    deliveredAt: row.deliveredAt?.toISOString() ?? null,
  };
}

type NoticeKey = { spaceId: string; issuer: string; topic: string; subjectId: string };

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  return error.code === "P2002";
}

/**
 * Writes the notice, or returns the one already written for the same decision.
 *
 * A repeated decision is not a second notice: the peer only has to hear "this card is revoked"
 * once, and a retried request must not turn into two webhooks. `inserted` lets the caller decide
 * whether a delivery attempt is worth making now.
 */
export async function insertPeerNotification(
  client: KnotriClient,
  input: NoticeKey & {
    id: string;
    digest: string;
    body: unknown;
    signature: string | null;
    keyId: string | null;
  },
): Promise<{ row: KnotriPeerNotificationRow; inserted: boolean }> {
  try {
    const row = await client.knotriPeerNotification.create({
      data: {
        id: input.id,
        spaceId: input.spaceId,
        issuer: input.issuer,
        topic: input.topic,
        subjectId: input.subjectId,
        digest: input.digest,
        body: jsonColumn(input.body),
        signature: input.signature,
        keyId: input.keyId,
      },
    });
    return { row: toRow(row), inserted: true };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const existing = await client.knotriPeerNotification.findUnique({
      where: {
        spaceId_issuer_topic_subjectId: {
          spaceId: input.spaceId,
          issuer: input.issuer,
          topic: input.topic,
          subjectId: input.subjectId,
        },
      },
    });
    if (!existing) throw error;
    return { row: toRow(existing), inserted: false };
  }
}

export async function listPeerNotifications(
  client: KnotriClient,
  input: { spaceId: string; limit?: number },
): Promise<KnotriPeerNotificationRow[]> {
  const rows = await client.knotriPeerNotification.findMany({
    where: { spaceId: input.spaceId },
    orderBy: { createdAt: "desc" },
    take: input.limit ?? 50,
  });
  return rows.map(toRow);
}

/**
 * Every undelivered notice, across Spaces. Only the delivery sweep calls this, under an explicit
 * system context: a request has no business looking at another Space's correspondence.
 */
export async function listPendingPeerNotifications(
  client: KnotriClient,
  input: { limit?: number } = {},
): Promise<KnotriPeerNotificationRow[]> {
  const rows = await client.knotriPeerNotification.findMany({
    where: { deliveredAt: null },
    orderBy: { createdAt: "asc" },
    take: input.limit ?? 50,
  });
  return rows.map(toRow);
}

export async function markPeerNotificationDelivered(
  client: KnotriClient,
  input: { id: string; at: string },
): Promise<void> {
  await client.knotriPeerNotification.updateMany({
    where: { id: input.id },
    data: { deliveredAt: new Date(input.at), deliveries: { increment: 1 }, lastError: null },
  });
}

/** A failed attempt is counted and explained; the row stays owed, which is the point. */
export async function markPeerNotificationFailed(
  client: KnotriClient,
  input: { id: string; error: string },
): Promise<void> {
  await client.knotriPeerNotification.updateMany({
    where: { id: input.id },
    data: { deliveries: { increment: 1 }, lastError: input.error.slice(0, 500) },
  });
}
